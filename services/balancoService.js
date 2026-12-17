const supabase = require('../config/db');
const InsumoSemVinculoService = require('./insumoSemVinculoService');

const LOCAIS_VALIDOS = ['SEDE', 'COMPLEXO', 'REGIONAL'];

class BalancoService {
    static extrairProcesso(obsRaw) {
        const texto = (obsRaw || '').trim();
        const match = texto.match(/^\[Processo:\s*(.+?)\]\s*(.*)$/i);
        return match ? match[1].trim() : null;
    }

    static normalizarTexto(str) {
        return String(str || '').trim().toLowerCase().replace(/\s+/g, ' ');
    }

    static async buscarPorIdsEmLotes(schema, tabela, colunas, campoFiltro, ids) {
        if (!ids || ids.length === 0) return [];
        const unicos = [...new Set(ids)];
        const tamanhoLote = 500;
        const promessas = [];

        for (let i = 0; i < unicos.length; i += tamanhoLote) {
            const slice = unicos.slice(i, i + tamanhoLote);
            promessas.push(
                supabase
                    .schema(schema)
                    .from(tabela)
                    .select(colunas)
                    .in(campoFiltro, slice)
                    .limit(10000)
            );
        }

        const resultados = await Promise.all(promessas);
        const linhas = [];
        for (const r of resultados) {
            if (r.data) linhas.push(...r.data);
        }
        return linhas;
    }

    static async obterDadosBalanco(oficinaFiltroId = null, localFiltro = null, locaisPermitidos = null) {
        const filtrarPorLocalUsuario = Array.isArray(locaisPermitidos);
        const locaisEfetivos = filtrarPorLocalUsuario ? locaisPermitidos : LOCAIS_VALIDOS;

        if (filtrarPorLocalUsuario && locaisEfetivos.length === 0) {
            const { data: oficinasList } = await supabase.schema('orcamento').from('oficinas').select('id, nome').order('nome');
            const oficinas = (oficinasList || []).sort((a, b) => (a.nome || '').localeCompare(b.nome || '', 'pt-BR'));
            return {
                oficinas: oficinas.map(o => ({ id: o.id, nome: o.nome, nome_norm: this.normalizarTexto(o.nome) })),
                oficinaInicialNorm: '',
                localInicial: '',
                estoqueBase: [],
                saidasResumo: [],
                processosBase: []
            };
        }

        // LOTE 1: Todas as consultas independentes em paralelo
        const [
            { data: oficinasList },
            { data: todosInsumos, error: errInsumos },
            { data: todosPrecos },
            { data: todasMovs },
            { data: processos },
            { data: produtos },
            { data: grupos }
        ] = await Promise.all([
            supabase.schema('orcamento').from('oficinas').select('id, nome').order('nome'),
            supabase.schema('insumo').from('insumos_sem_vinculo').select('id, descricao, ref, oficina, unidade, qtd_sede, qtd_complexo, qtd_regional, valor_unitario, excluido').order('descricao', { ascending: true }),
            supabase.schema('insumo').from('insumos_sem_vinculo_precos').select('id, insumo_id, data_vigencia, ref, valor_unitario').order('data_vigencia', { ascending: true }).order('id', { ascending: true }),
            supabase.schema('insumo').from('movimentacoes_sem_vinculo').select('id, insumo_id, tipo, local, quantidade, data_movimentacao, observacao').in('tipo', ['ENTRADA', 'SAIDA']).order('data_movimentacao', { ascending: true }).order('id', { ascending: true }),
            supabase.schema('insumo').from('processos').select('id, numero, nome, status').not('status', 'in', '("Pendente","Recusado")'),
            supabase.schema('orcamento').from('produto').select('id, grupo_id'),
            supabase.schema('orcamento').from('grupos').select('id, oficina_id')
        ]);

        if (errInsumos) throw errInsumos;

        const oficinas = (oficinasList || []).sort((a, b) =>
            (a.nome || '').localeCompare(b.nome || '', 'pt-BR')
        );

        const mapaPrecos = {};
        (todosPrecos || []).forEach(p => {
            if (!mapaPrecos[p.insumo_id]) mapaPrecos[p.insumo_id] = [];
            mapaPrecos[p.insumo_id].push(p);
        });

        const mapaMovsPorInsumo = {};
        (todasMovs || []).forEach(m => {
            if (!mapaMovsPorInsumo[m.insumo_id]) mapaMovsPorInsumo[m.insumo_id] = [];
            mapaMovsPorInsumo[m.insumo_id].push(m);
        });

        const mapaInsumos = {};
        const mapaCustosSaidas = {};
        const estoqueBase = [];

        (todosInsumos || []).forEach(item => {
            mapaInsumos[item.id] = item;

            const val = InsumoSemVinculoService.calcularValoracaoPorCamadas(
                item,
                mapaMovsPorInsumo[item.id] || [],
                mapaPrecos[item.id] || [],
                filtrarPorLocalUsuario ? locaisEfetivos : null
            );

            Object.assign(mapaCustosSaidas, val.custos_saidas_por_mov_id);

            if (item.excluido) return;

            const qtdSede = locaisEfetivos.includes('SEDE') ? Number(item.qtd_sede || 0) : 0;
            const qtdComp = locaisEfetivos.includes('COMPLEXO') ? Number(item.qtd_complexo || 0) : 0;
            const qtdReg = locaisEfetivos.includes('REGIONAL') ? Number(item.qtd_regional || 0) : 0;

            if (qtdSede > 0 || qtdComp > 0 || qtdReg > 0) {
                const oficinaLabel = item.oficina || 'Uso Geral';
                const valorUnitAtual = Number(val.valor_unitario_atual || 0);
                const camadas = val.camadas_estoque || [];

                const temAntigoSede = camadas.some(c => c.qtd_sede > 0 && Math.abs(c.valor_unitario - valorUnitAtual) > 0.009);
                const temAntigoComp = camadas.some(c => c.qtd_complexo > 0 && Math.abs(c.valor_unitario - valorUnitAtual) > 0.009);
                const temAntigoReg = camadas.some(c => c.qtd_regional > 0 && Math.abs(c.valor_unitario - valorUnitAtual) > 0.009);
                const temAntigoGeral = temAntigoSede || temAntigoComp || temAntigoReg;

                estoqueBase.push({
                    insumo_id: item.id,
                    nome: item.descricao,
                    ref: (val.ref_atual !== null ? val.ref_atual : item.ref) || 'S/REF',
                    oficina: oficinaLabel,
                    oficina_norm: this.normalizarTexto(oficinaLabel),
                    unidade: item.unidade || 'UN',
                    qtd_sede: qtdSede,
                    qtd_complexo: qtdComp,
                    qtd_regional: qtdReg,
                    valor_sede: locaisEfetivos.includes('SEDE') ? Number(val.valor_por_local.SEDE || 0) : 0,
                    valor_complexo: locaisEfetivos.includes('COMPLEXO') ? Number(val.valor_por_local.COMPLEXO || 0) : 0,
                    valor_regional: locaisEfetivos.includes('REGIONAL') ? Number(val.valor_por_local.REGIONAL || 0) : 0,
                    valor_unitario: valorUnitAtual,
                    tem_preco_antigo: temAntigoGeral,
                    tem_preco_antigo_sede: temAntigoSede,
                    tem_preco_antigo_complexo: temAntigoComp,
                    tem_preco_antigo_regional: temAntigoReg,
                    qtd_camadas_preco: camadas.length
                });
            }
        });

        // LOTE 2: Produtos vinculados aos processos aprovados
        const processoIds = (processos || []).map(p => p.id);
        const procProdutos = await this.buscarPorIdsEmLotes(
            'insumo', 'processo_produtos', 'processo_id, produto_id, quantidade', 'processo_id', processoIds
        );

        const produtoIdsUsados = [...new Set(procProdutos.map(pp => pp.produto_id).filter(Boolean))];

        // LOTE 3: Composições e insumos do orçamento envolvidos
        const composicoes = await this.buscarPorIdsEmLotes(
            'orcamento', 'produto_composicao', 'produto_id, insumo_id, indice', 'produto_id', produtoIdsUsados
        );

        const insumoOrcIds = [...new Set(composicoes.map(c => c.insumo_id).filter(Boolean))];
        const insumosOrc = await this.buscarPorIdsEmLotes(
            'orcamento', 'insumo', 'id, descricao, valor_unit, ref', 'id', insumoOrcIds
        );

        const mapaProdGrupo = {};
        (produtos || []).forEach(p => { mapaProdGrupo[String(p.id)] = p.grupo_id; });

        const mapaGrupoOficina = {};
        (grupos || []).forEach(g => { mapaGrupoOficina[String(g.id)] = g.oficina_id; });

        const mapaOficinaNomePorId = {};
        oficinas.forEach(o => { mapaOficinaNomePorId[String(o.id)] = this.normalizarTexto(o.nome); });

        const mapaInsumoOrc = {};
        insumosOrc.forEach(i => { mapaInsumoOrc[String(i.id)] = i; });

        const mapaCompPorProd = {};
        composicoes.forEach(c => {
            const k = String(c.produto_id);
            if (!mapaCompPorProd[k]) mapaCompPorProd[k] = [];
            mapaCompPorProd[k].push(c);
        });

        const mapaProcProds = {};
        procProdutos.forEach(pp => {
            const k = String(pp.processo_id);
            if (!mapaProcProds[k]) mapaProcProds[k] = [];
            mapaProcProds[k].push(pp);
        });

        const mapaLabelParaProcessoId = {};
        (processos || []).forEach(proc => {
            const labelCompleto = (proc.numero ? `${proc.numero} - ` : '') + (proc.nome || 'Sem Nome');
            mapaLabelParaProcessoId[this.normalizarTexto(labelCompleto)] = proc.id;
            if (proc.nome) mapaLabelParaProcessoId[this.normalizarTexto(proc.nome)] = proc.id;
            if (proc.numero) mapaLabelParaProcessoId[this.normalizarTexto(proc.numero)] = proc.id;
        });

        // Agrega saídas usando o custo PEPS exato de cada movimentação de saída
        const saidasAgrupadasMap = {};
        (todasMovs || []).forEach(m => {
            if (m.tipo !== 'SAIDA') return;
            const ins = mapaInsumos[m.insumo_id];
            if (!ins) return;

            const local = String(m.local || 'GERAL').toUpperCase();
            if (filtrarPorLocalUsuario && !locaisEfetivos.includes(local)) return;

            const valorSaida = Number(mapaCustosSaidas[m.id] || 0);
            if (valorSaida <= 0) return;

            const oficinaNorm = this.normalizarTexto(ins.oficina || 'Uso Geral');
            const procTexto = this.extrairProcesso(m.observacao);
            const procId = procTexto ? (mapaLabelParaProcessoId[this.normalizarTexto(procTexto)] || null) : null;

            const chave = `${local}|${oficinaNorm}|${procId || 'OUTROS'}`;
            if (!saidasAgrupadasMap[chave]) {
                saidasAgrupadasMap[chave] = {
                    local,
                    oficina_norm: oficinaNorm,
                    processo_id: procId,
                    valor: 0
                };
            }
            saidasAgrupadasMap[chave].valor += valorSaida;
        });

        const saidasResumo = Object.values(saidasAgrupadasMap);

        const processosBase = (processos || []).map(proc => {
            const prods = mapaProcProds[String(proc.id)] || [];
            const oficinasNormSet = new Set();
            const insumosTotaisMap = {};

            prods.forEach(pp => {
                const grupoId = mapaProdGrupo[String(pp.produto_id)];
                const oficinaId = grupoId ? mapaGrupoOficina[String(grupoId)] : null;
                if (oficinaId && mapaOficinaNomePorId[String(oficinaId)]) {
                    oficinasNormSet.add(mapaOficinaNomePorId[String(oficinaId)]);
                }

                const comps = mapaCompPorProd[String(pp.produto_id)] || [];
                comps.forEach(pc => {
                    const oInsumo = mapaInsumoOrc[String(pc.insumo_id)] || { descricao: 'Desconhecido', valor_unit: 0, ref: null };
                    const qtdTotal = Number(pc.indice) * Number(pp.quantidade);

                    const refValida = (oInsumo.ref && String(oInsumo.ref).trim() !== '') ? String(oInsumo.ref).trim() : null;
                    const descNorm = (oInsumo.descricao || '').replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim().toUpperCase();
                    const chaveAgrup = refValida || descNorm;

                    if (!insumosTotaisMap[chaveAgrup]) {
                        insumosTotaisMap[chaveAgrup] = {
                            valor_unit: Number(oInsumo.valor_unit || 0),
                            qtd_exata: 0
                        };
                    }
                    insumosTotaisMap[chaveAgrup].qtd_exata += qtdTotal;
                });
            });

            let valorSolicitadoProc = 0;
            Object.values(insumosTotaisMap).forEach(ins => {
                valorSolicitadoProc += Math.ceil(ins.qtd_exata) * ins.valor_unit;
            });

            return {
                id: proc.id,
                numero: proc.numero || '-',
                nome: proc.nome || 'Sem Nome',
                status: proc.status || '-',
                valor_solicitado: valorSolicitadoProc,
                oficinas_norm: Array.from(oficinasNormSet)
            };
        });

        let oficinaInicialNorm = '';
        if (oficinaFiltroId === 'USO_GERAL') {
            oficinaInicialNorm = 'uso geral';
        } else if (oficinaFiltroId && mapaOficinaNomePorId[String(oficinaFiltroId)]) {
            oficinaInicialNorm = mapaOficinaNomePorId[String(oficinaFiltroId)];
        }

        const localUpper = localFiltro ? String(localFiltro).toUpperCase() : '';
        const localInicial = locaisEfetivos.includes(localUpper) ? localUpper : '';

        return {
            oficinas: oficinas.map(o => ({
                id: o.id,
                nome: o.nome,
                nome_norm: this.normalizarTexto(o.nome)
            })),
            oficinaInicialNorm,
            localInicial,
            estoqueBase,
            saidasResumo,
            processosBase
        };
    }
}

module.exports = BalancoService;