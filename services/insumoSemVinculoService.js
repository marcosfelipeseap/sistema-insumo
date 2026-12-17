// services/insumoSemVinculoService.js
const supabase = require('../config/db');

const LOCAIS_VALIDOS = ['SEDE', 'COMPLEXO', 'REGIONAL'];

class InsumoSemVinculoService {

    static normalizarBusca(str) {
        return String(str || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim();
    }

    static normalizarLocais(locaisRaw, fallback = ['COMPLEXO']) {
        const arr = Array.isArray(locaisRaw) ? locaisRaw : (locaisRaw ? [locaisRaw] : []);
        const limpos = [...new Set(
            arr
                .map(l => String(l).trim().toUpperCase())
                .filter(l => LOCAIS_VALIDOS.includes(l))
        )];
        return limpos.length > 0 ? limpos : [...fallback];
    }

    static obterLocaisEfetivosItem(item) {
        const base = Array.isArray(item.locais) && item.locais.length > 0
            ? this.normalizarLocais(item.locais, ['COMPLEXO'])
            : ['COMPLEXO'];

        const set = new Set(base);
        if (Number(item.qtd_sede || 0) > 0) set.add('SEDE');
        if (Number(item.qtd_complexo || 0) > 0) set.add('COMPLEXO');
        if (Number(item.qtd_regional || 0) > 0) set.add('REGIONAL');

        return LOCAIS_VALIDOS.filter(l => set.has(l));
    }

    static async obterLocaisAcessoUsuario(user) {
        if (!user || user.cargo !== 'Monitor') {
            return [...LOCAIS_VALIDOS];
        }

        const { data, error } = await supabase
            .schema('insumo')
            .from('usuarios')
            .select('locais_acesso')
            .eq('id', user.id)
            .single();

        if (!error && data && Array.isArray(data.locais_acesso)) {
            return [...new Set(
                data.locais_acesso
                    .map(l => String(l).trim().toUpperCase())
                    .filter(l => LOCAIS_VALIDOS.includes(l))
            )];
        }

        if (Array.isArray(user.locais_acesso)) {
            return [...new Set(
                user.locais_acesso
                    .map(l => String(l).trim().toUpperCase())
                    .filter(l => LOCAIS_VALIDOS.includes(l))
            )];
        }

        return [];
    }

    static parseValorUnitario(valor) {
        if (valor === undefined || valor === null || String(valor).trim() === '') {
            return 0;
        }
        const normalizado = String(valor).trim().replace(',', '.');
        const numero = Number(normalizado);
        if (isNaN(numero) || numero < 0) {
            throw new Error('O valor unitário deve ser um número válido maior ou igual a zero.');
        }
        return Number(numero.toFixed(2));
    }

    static extrairDataYYYYMMDD(dataRaw) {
        if (!dataRaw) return new Date().toISOString().slice(0, 10);
        const str = String(dataRaw).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
        const d = new Date(str);
        if (isNaN(d.getTime())) return str.slice(0, 10);
        // Ajusta para fuso -03:00 (Brasil)
        const ajustada = new Date(d.getTime() - 3 * 60 * 60 * 1000);
        return ajustada.toISOString().slice(0, 10);
    }

    static extrairProcessoEObservacao(obsRaw) {
        const texto = (obsRaw || '').trim();
        const match = texto.match(/^\[Processo:\s*(.+?)\]\s*(.*)$/i);
        if (match) {
            return {
                processo_destino: match[1].trim(),
                observacao: match[2].trim() || '-'
            };
        }
        return {
            processo_destino: 'Sem Vínculo / Não informado',
            observacao: texto || '-'
        };
    }

    // ==================== MOTOR DE PREÇOS E REFERÊNCIAS POR DATA (PEPS / FIFO) ====================

    static obterVigenciaNaData(precosAsc, dataMov, fallbackValor = 0, fallbackRef = null) {
        if (!precosAsc || precosAsc.length === 0) {
            return {
                valor_unitario: Number(fallbackValor || 0),
                ref: fallbackRef || null,
                data_vigencia: null
            };
        }

        const dataStr = this.extrairDataYYYYMMDD(dataMov);
        let escolhido = null;

        for (const p of precosAsc) {
            const pData = this.extrairDataYYYYMMDD(p.data_vigencia);
            if (pData <= dataStr) {
                escolhido = p;
            } else {
                break;
            }
        }

        // Se a movimentação for anterior à primeira vigência cadastrada, aplica a primeira vigência
        if (!escolhido) {
            escolhido = precosAsc[0];
        }

        return {
            valor_unitario: Number(escolhido.valor_unitario || 0),
            ref: escolhido.ref || null,
            data_vigencia: this.extrairDataYYYYMMDD(escolhido.data_vigencia)
        };
    }

    static calcularValoracaoPorCamadas(insumo, movsDoInsumo = [], precosDoInsumo = [], locaisPermitidos = null) {
        const precosAsc = [...(precosDoInsumo || [])].sort((a, b) => {
            const da = this.extrairDataYYYYMMDD(a.data_vigencia);
            const db = this.extrairDataYYYYMMDD(b.data_vigencia);
            if (da !== db) return da.localeCompare(db);
            return Number(a.id || 0) - Number(b.id || 0);
        });

        const vigenciaAtual = precosAsc.length > 0
            ? {
                valor_unitario: Number(precosAsc[precosAsc.length - 1].valor_unitario || 0),
                ref: precosAsc[precosAsc.length - 1].ref || null,
                data_vigencia: this.extrairDataYYYYMMDD(precosAsc[precosAsc.length - 1].data_vigencia)
            }
            : {
                valor_unitario: Number(insumo.valor_unitario || 0),
                ref: insumo.ref || null,
                data_vigencia: null
            };

        const movsAsc = [...(movsDoInsumo || [])].sort((a, b) => {
            const ta = new Date(a.data_movimentacao || 0).getTime();
            const tb = new Date(b.data_movimentacao || 0).getTime();
            if (ta !== tb) return ta - tb;
            return Number(a.id || 0) - Number(b.id || 0);
        });

        const filas = { SEDE: [], COMPLEXO: [], REGIONAL: [] };
        const custosSaidasPorMovId = {};

        for (const m of movsAsc) {
            const local = String(m.local || '').toUpperCase();
            if (!LOCAIS_VALIDOS.includes(local)) continue;

            if (m.tipo === 'ENTRADA') {
                const qtd = Math.abs(Number(m.quantidade || 0));
                if (qtd <= 0) continue;

                const vig = this.obterVigenciaNaData(precosAsc, m.data_movimentacao, insumo.valor_unitario, insumo.ref);
                filas[local].push({
                    qtd,
                    valor_unitario: vig.valor_unitario,
                    ref: vig.ref,
                    data_vigencia: vig.data_vigencia
                });
            } else if (m.tipo === 'SAIDA') {
                let restante = Math.abs(Number(m.quantidade || 0));
                let custoSaida = 0;

                while (restante > 0.0001 && filas[local].length > 0) {
                    const camada = filas[local][0];
                    if (camada.qtd <= restante + 0.0001) {
                        custoSaida += camada.qtd * camada.valor_unitario;
                        restante -= camada.qtd;
                        filas[local].shift();
                    } else {
                        custoSaida += restante * camada.valor_unitario;
                        camada.qtd = Number((camada.qtd - restante).toFixed(4));
                        restante = 0;
                    }
                }

                // Se houve saída sem entrada anterior registrada no histórico, valoriza pelo preço vigente na data da saída
                if (restante > 0.0001) {
                    const vigSaida = this.obterVigenciaNaData(precosAsc, m.data_movimentacao, insumo.valor_unitario, insumo.ref);
                    custoSaida += restante * vigSaida.valor_unitario;
                }

                if (m.id !== undefined) {
                    custosSaidasPorMovId[m.id] = Number(custoSaida.toFixed(2));
                }
            }
        }

        // Reconcilia as camadas com o saldo físico atual de cada almoxarifado (cobre ajustes manuais e saldos legados)
        const saldosReais = {
            SEDE: Number(insumo.qtd_sede || 0),
            COMPLEXO: Number(insumo.qtd_complexo || 0),
            REGIONAL: Number(insumo.qtd_regional || 0)
        };

        for (const loc of LOCAIS_VALIDOS) {
            const real = saldosReais[loc];
            let somaFila = filas[loc].reduce((acc, c) => acc + c.qtd, 0);

            if (somaFila > real + 0.0001) {
                let excesso = somaFila - real;
                while (excesso > 0.0001 && filas[loc].length > 0) {
                    const camada = filas[loc][0];
                    if (camada.qtd <= excesso + 0.0001) {
                        excesso -= camada.qtd;
                        filas[loc].shift();
                    } else {
                        camada.qtd = Number((camada.qtd - excesso).toFixed(4));
                        excesso = 0;
                    }
                }
            } else if (real > somaFila + 0.0001) {
                const falta = Number((real - somaFila).toFixed(4));
                filas[loc].push({
                    qtd: falta,
                    valor_unitario: vigenciaAtual.valor_unitario,
                    ref: vigenciaAtual.ref,
                    data_vigencia: vigenciaAtual.data_vigencia
                });
            }
        }

        const locaisConsiderados = Array.isArray(locaisPermitidos) ? locaisPermitidos : LOCAIS_VALIDOS;
        const valorPorLocal = { SEDE: 0, COMPLEXO: 0, REGIONAL: 0 };
        const camadasAgrupadas = {};

        for (const loc of LOCAIS_VALIDOS) {
            for (const c of filas[loc]) {
                if (c.qtd <= 0.0001) continue;
                const valCamada = c.qtd * c.valor_unitario;
                valorPorLocal[loc] += valCamada;

                if (!locaisConsiderados.includes(loc)) continue;

                const chave = `${c.valor_unitario.toFixed(2)}|${c.ref || ''}|${c.data_vigencia || ''}`;
                if (!camadasAgrupadas[chave]) {
                    camadasAgrupadas[chave] = {
                        valor_unitario: c.valor_unitario,
                        ref: c.ref || 'S/REF',
                        data_vigencia: c.data_vigencia,
                        qtd_sede: 0,
                        qtd_complexo: 0,
                        qtd_regional: 0,
                        qtd_total: 0,
                        valor_total: 0
                    };
                }
                if (loc === 'SEDE') camadasAgrupadas[chave].qtd_sede += c.qtd;
                else if (loc === 'COMPLEXO') camadasAgrupadas[chave].qtd_complexo += c.qtd;
                else if (loc === 'REGIONAL') camadasAgrupadas[chave].qtd_regional += c.qtd;

                camadasAgrupadas[chave].qtd_total += c.qtd;
                camadasAgrupadas[chave].valor_total += valCamada;
            }
        }

        const camadasEstoque = Object.values(camadasAgrupadas)
            .map(c => ({
                ...c,
                qtd_sede: Number(c.qtd_sede.toFixed(2)),
                qtd_complexo: Number(c.qtd_complexo.toFixed(2)),
                qtd_regional: Number(c.qtd_regional.toFixed(2)),
                qtd_total: Number(c.qtd_total.toFixed(2)),
                valor_total: Number(c.valor_total.toFixed(2))
            }))
            .sort((a, b) => (a.data_vigencia || '').localeCompare(b.data_vigencia || ''));

        const valorTotalVisivel = locaisConsiderados.reduce((acc, loc) => acc + (valorPorLocal[loc] || 0), 0);
        const qtdTotalVisivel = locaisConsiderados.reduce((acc, loc) => acc + (saldosReais[loc] || 0), 0);

        return {
            valor_unitario_atual: vigenciaAtual.valor_unitario,
            ref_atual: vigenciaAtual.ref,
            valor_por_local: {
                SEDE: Number(valorPorLocal.SEDE.toFixed(2)),
                COMPLEXO: Number(valorPorLocal.COMPLEXO.toFixed(2)),
                REGIONAL: Number(valorPorLocal.REGIONAL.toFixed(2))
            },
            valor_total_estoque: Number(valorTotalVisivel.toFixed(2)),
            valor_medio_unitario: qtdTotalVisivel > 0
                ? Number((valorTotalVisivel / qtdTotalVisivel).toFixed(2))
                : vigenciaAtual.valor_unitario,
            camadas_estoque: camadasEstoque,
            custos_saidas_por_mov_id: custosSaidasPorMovId
        };
    }

    static async sincronizarUltimoPrecoNoInsumo(insumoId) {
        const { data: precos } = await supabase
            .schema('insumo')
            .from('insumos_sem_vinculo_precos')
            .select('*')
            .eq('insumo_id', insumoId)
            .order('data_vigencia', { ascending: false })
            .order('id', { ascending: false })
            .limit(1);

        if (precos && precos.length > 0) {
            const ultimo = precos[0];
            await supabase
                .schema('insumo')
                .from('insumos_sem_vinculo')
                .update({
                    valor_unitario: Number(ultimo.valor_unitario || 0),
                    ref: ultimo.ref || null,
                    updated_at: new Date().toISOString()
                })
                .eq('id', insumoId);
        } else {
            await supabase
                .schema('insumo')
                .from('insumos_sem_vinculo')
                .update({
                    valor_unitario: 0,
                    updated_at: new Date().toISOString()
                })
                .eq('id', insumoId);
        }
    }

    static async criarPrecoHistorico(insumoId, { data_vigencia, ref, valor_unitario, observacao }, usuario) {
        if (!data_vigencia || !/^\d{4}-\d{2}-\d{2}$/.test(String(data_vigencia).trim())) {
            throw new Error('Informe uma data de vigência válida.');
        }

        const valor = this.parseValorUnitario(valor_unitario);
        const refLimpa = ref && String(ref).trim() !== '' ? String(ref).trim() : null;

        const { error } = await supabase
            .schema('insumo')
            .from('insumos_sem_vinculo_precos')
            .insert([{
                insumo_id: Number(insumoId),
                data_vigencia: String(data_vigencia).trim(),
                ref: refLimpa,
                valor_unitario: valor,
                observacao: observacao ? String(observacao).trim() : null,
                criado_por: usuario || 'Admin'
            }]);

        if (error) throw new Error(`Erro ao salvar vigência de preço: ${error.message}`);

        await this.sincronizarUltimoPrecoNoInsumo(insumoId);
    }

    static async editarPrecoHistorico(insumoId, precoId, { data_vigencia, ref, valor_unitario, observacao }) {
        if (!data_vigencia || !/^\d{4}-\d{2}-\d{2}$/.test(String(data_vigencia).trim())) {
            throw new Error('Informe uma data de vigência válida.');
        }

        const valor = this.parseValorUnitario(valor_unitario);
        const refLimpa = ref && String(ref).trim() !== '' ? String(ref).trim() : null;

        const { error } = await supabase
            .schema('insumo')
            .from('insumos_sem_vinculo_precos')
            .update({
                data_vigencia: String(data_vigencia).trim(),
                ref: refLimpa,
                valor_unitario: valor,
                observacao: observacao ? String(observacao).trim() : null,
                updated_at: new Date().toISOString()
            })
            .eq('id', precoId)
            .eq('insumo_id', insumoId);

        if (error) throw new Error(`Erro ao atualizar vigência de preço: ${error.message}`);

        await this.sincronizarUltimoPrecoNoInsumo(insumoId);
    }

    static async excluirPrecoHistorico(insumoId, precoId) {
        const { error } = await supabase
            .schema('insumo')
            .from('insumos_sem_vinculo_precos')
            .delete()
            .eq('id', precoId)
            .eq('insumo_id', insumoId);

        if (error) throw new Error(`Erro ao excluir vigência de preço: ${error.message}`);

        await this.sincronizarUltimoPrecoNoInsumo(insumoId);
    }

    // ==================== GRUPOS DE ANÁLISE ====================

    static async listarGruposAnalise() {
        const [{ data: grupos, error: errGrupos }, { data: vinculos, error: errVinc }] = await Promise.all([
            supabase
                .schema('insumo')
                .from('grupos_analise')
                .select('*')
                .order('nome', { ascending: true }),
            supabase
                .schema('insumo')
                .from('grupos_analise_itens')
                .select('grupo_id, insumo_id')
        ]);

        if (errGrupos || !grupos) return [];

        const mapaItens = {};
        if (!errVinc && vinculos) {
            vinculos.forEach(v => {
                const gId = String(v.grupo_id);
                if (!mapaItens[gId]) mapaItens[gId] = [];
                mapaItens[gId].push(Number(v.insumo_id));
            });
        }

        return grupos
            .map(g => ({
                ...g,
                insumo_ids: mapaItens[String(g.id)] || []
            }))
            .sort((a, b) => (a.nome || '').localeCompare(b.nome || '', 'pt-BR'));
    }

    static async criarGrupoAnalise({ nome, descricao, insumo_ids }, usuario) {
        if (!nome || nome.trim() === '') {
            throw new Error('O nome do grupo é obrigatório.');
        }

        const idsLimpos = [...new Set(
            (Array.isArray(insumo_ids) ? insumo_ids : (insumo_ids ? [insumo_ids] : []))
                .map(id => Number(id))
                .filter(id => !isNaN(id) && id > 0)
        )];

        const { data: novoGrupo, error } = await supabase
            .schema('insumo')
            .from('grupos_analise')
            .insert([{
                nome: nome.trim(),
                descricao: descricao ? descricao.trim() : null,
                criado_por: usuario || 'Admin'
            }])
            .select()
            .single();

        if (error) throw new Error(`Erro ao criar grupo: ${error.message}`);

        if (idsLimpos.length > 0) {
            const inserts = idsLimpos.map(insumo_id => ({
                grupo_id: novoGrupo.id,
                insumo_id
            }));
            const { error: errVinc } = await supabase
                .schema('insumo')
                .from('grupos_analise_itens')
                .insert(inserts);

            if (errVinc) throw new Error(`Grupo criado, mas houve erro ao vincular insumos: ${errVinc.message}`);
        }

        return novoGrupo;
    }

    static async editarGrupoAnalise(grupoId, { nome, descricao, insumo_ids }) {
        if (!nome || nome.trim() === '') {
            throw new Error('O nome do grupo é obrigatório.');
        }

        const idsLimpos = [...new Set(
            (Array.isArray(insumo_ids) ? insumo_ids : (insumo_ids ? [insumo_ids] : []))
                .map(id => Number(id))
                .filter(id => !isNaN(id) && id > 0)
        )];

        const { error: errUpd } = await supabase
            .schema('insumo')
            .from('grupos_analise')
            .update({
                nome: nome.trim(),
                descricao: descricao ? descricao.trim() : null,
                updated_at: new Date().toISOString()
            })
            .eq('id', grupoId);

        if (errUpd) throw new Error(`Erro ao atualizar grupo: ${errUpd.message}`);

        await supabase
            .schema('insumo')
            .from('grupos_analise_itens')
            .delete()
            .eq('grupo_id', grupoId);

        if (idsLimpos.length > 0) {
            const inserts = idsLimpos.map(insumo_id => ({
                grupo_id: Number(grupoId),
                insumo_id
            }));
            const { error: errIns } = await supabase
                .schema('insumo')
                .from('grupos_analise_itens')
                .insert(inserts);

            if (errIns) throw new Error(`Erro ao salvar itens do grupo: ${errIns.message}`);
        }
    }

    static async excluirGrupoAnalise(grupoId) {
        const { error } = await supabase
            .schema('insumo')
            .from('grupos_analise')
            .delete()
            .eq('id', grupoId);

        if (error) throw new Error(`Erro ao excluir grupo: ${error.message}`);
    }

    // ==================== CONSULTAS PRINCIPAIS ====================

    static async listarOficinas() {
        const { data: oficinas, error } = await supabase
            .schema('orcamento')
            .from('oficinas')
            .select('id, nome')
            .order('nome');
        if (error) return [];
        return (oficinas || []).sort((a, b) => (a.nome || '').localeCompare(b.nome || '', 'pt-BR'));
    }

    static async listarProcessos() {
        const { data: processos, error } = await supabase
            .schema('insumo')
            .from('processos')
            .select('id, numero, nome, status')
            .not('status', 'in', '("Pendente","Recusado")');

        if (error || !processos) return [];

        return processos.sort((a, b) =>
            (a.nome || '').localeCompare(b.nome || '', 'pt-BR', { sensitivity: 'base' })
        );
    }

    static async listarTodos(locaisPermitidos = null) {
        const [
            { data, error },
            { data: todosPrecos },
            { data: todasMovs }
        ] = await Promise.all([
            supabase
                .schema('insumo')
                .from('insumos_sem_vinculo')
                .select('*')
                .or('excluido.is.null,excluido.eq.false')
                .order('descricao', { ascending: true }),
            supabase
                .schema('insumo')
                .from('insumos_sem_vinculo_precos')
                .select('id, insumo_id, data_vigencia, ref, valor_unitario')
                .order('data_vigencia', { ascending: true })
                .order('id', { ascending: true }),
            supabase
                .schema('insumo')
                .from('movimentacoes_sem_vinculo')
                .select('id, insumo_id, tipo, local, quantidade, data_movimentacao')
                .in('tipo', ['ENTRADA', 'SAIDA'])
                .order('data_movimentacao', { ascending: true })
                .order('id', { ascending: true })
        ]);

        if (error) throw error;

        const mapaPrecos = {};
        (todosPrecos || []).forEach(p => {
            if (!mapaPrecos[p.insumo_id]) mapaPrecos[p.insumo_id] = [];
            mapaPrecos[p.insumo_id].push(p);
        });

        const mapaMovs = {};
        (todasMovs || []).forEach(m => {
            if (!mapaMovs[m.insumo_id]) mapaMovs[m.insumo_id] = [];
            mapaMovs[m.insumo_id].push(m);
        });

        const filtrarPorLocal = Array.isArray(locaisPermitidos);

        return (data || [])
            .map(item => {
                const qtdSede = Number(item.qtd_sede || 0);
                const qtdComp = Number(item.qtd_complexo || 0);
                const qtdReg = Number(item.qtd_regional || 0);
                const locais = this.obterLocaisEfetivosItem(item);

                const totalGeral = qtdSede + qtdComp + qtdReg;
                let totalVisivel = totalGeral;
                if (filtrarPorLocal) {
                    totalVisivel =
                        (locaisPermitidos.includes('SEDE') ? qtdSede : 0) +
                        (locaisPermitidos.includes('COMPLEXO') ? qtdComp : 0) +
                        (locaisPermitidos.includes('REGIONAL') ? qtdReg : 0);
                }

                const val = this.calcularValoracaoPorCamadas(
                    item,
                    mapaMovs[item.id] || [],
                    mapaPrecos[item.id] || [],
                    filtrarPorLocal ? locaisPermitidos : null
                );

                return {
                    ...item,
                    ref: val.ref_atual !== null ? val.ref_atual : item.ref,
                    locais,
                    qtd_sede: qtdSede,
                    qtd_complexo: qtdComp,
                    qtd_regional: qtdReg,
                    total_geral: totalGeral,
                    total_visivel: totalVisivel,
                    valor_unitario: val.valor_unitario_atual,
                    valor_medio_unitario: val.valor_medio_unitario,
                    valor_total_estoque: val.valor_total_estoque,
                    qtd_camadas_preco: val.camadas_estoque.length
                };
            })
            .filter(item => {
                if (!filtrarPorLocal) return true;
                if (locaisPermitidos.length === 0) return false;
                return item.locais.some(loc => locaisPermitidos.includes(loc));
            });
    }

    static async listarExcluidos() {
        const { data, error } = await supabase
            .schema('insumo')
            .from('insumos_sem_vinculo')
            .select('*')
            .eq('excluido', true)
            .order('excluido_em', { ascending: false });

        if (error) return [];

        return (data || []).map(item => {
            const qtdSede = Number(item.qtd_sede || 0);
            const qtdComp = Number(item.qtd_complexo || 0);
            const qtdReg = Number(item.qtd_regional || 0);
            const totalGeral = qtdSede + qtdComp + qtdReg;
            const valorUnitario = Number(item.valor_unitario || 0);

            return {
                ...item,
                locais: this.obterLocaisEfetivosItem(item),
                qtd_sede: qtdSede,
                qtd_complexo: qtdComp,
                qtd_regional: qtdReg,
                total_geral: totalGeral,
                total_visivel: totalGeral,
                valor_unitario: valorUnitario,
                valor_total_estoque: Number((totalGeral * valorUnitario).toFixed(2))
            };
        });
    }

    static async obterDetalhesInsumo(id, locaisPermitidos = null) {
        const [
            { data: insumo, error },
            { data: todosMovs },
            { data: historicoPrecos }
        ] = await Promise.all([
            supabase
                .schema('insumo')
                .from('insumos_sem_vinculo')
                .select('*')
                .eq('id', id)
                .single(),
            supabase
                .schema('insumo')
                .from('movimentacoes_sem_vinculo')
                .select('*')
                .eq('insumo_id', id)
                .order('data_movimentacao', { ascending: false })
                .order('id', { ascending: false }),
            supabase
                .schema('insumo')
                .from('insumos_sem_vinculo_precos')
                .select('*')
                .eq('insumo_id', id)
                .order('data_vigencia', { ascending: false })
                .order('id', { ascending: false })
        ]);

        if (error || !insumo) return null;

        insumo.locais = this.obterLocaisEfetivosItem(insumo);

        const filtrarPorLocal = Array.isArray(locaisPermitidos);
        if (filtrarPorLocal) {
            const temAcesso = insumo.locais.some(loc => locaisPermitidos.includes(loc));
            if (!temAcesso) {
                throw new Error('ACESSO_NEGADO_LOCAL');
            }
        }

        insumo.qtd_sede = Number(insumo.qtd_sede || 0);
        insumo.qtd_complexo = Number(insumo.qtd_complexo || 0);
        insumo.qtd_regional = Number(insumo.qtd_regional || 0);
        insumo.total_geral = insumo.qtd_sede + insumo.qtd_complexo + insumo.qtd_regional;
        insumo.total_visivel = filtrarPorLocal
            ? (locaisPermitidos.includes('SEDE') ? insumo.qtd_sede : 0) +
              (locaisPermitidos.includes('COMPLEXO') ? insumo.qtd_complexo : 0) +
              (locaisPermitidos.includes('REGIONAL') ? insumo.qtd_regional : 0)
            : insumo.total_geral;

        const val = this.calcularValoracaoPorCamadas(
            insumo,
            todosMovs || [],
            historicoPrecos || [],
            filtrarPorLocal ? locaisPermitidos : null
        );

        insumo.ref = val.ref_atual !== null ? val.ref_atual : insumo.ref;
        insumo.valor_unitario = val.valor_unitario_atual;
        insumo.valor_medio_unitario = val.valor_medio_unitario;
        insumo.valor_total_estoque = val.valor_total_estoque;
        insumo.camadas_estoque = val.camadas_estoque;
        insumo.historico_precos = historicoPrecos || [];

        if (filtrarPorLocal) {
            if (locaisPermitidos.length === 0) {
                insumo.historico_movimentacoes = [];
            } else {
                const permitidosComGeral = [...locaisPermitidos, 'GERAL'];
                insumo.historico_movimentacoes = (todosMovs || []).filter(m =>
                    permitidosComGeral.includes(String(m.local || '').toUpperCase())
                );
            }
        } else {
            insumo.historico_movimentacoes = todosMovs || [];
        }

        return insumo;
    }

    static async listarUltimasMovimentacoes(limite = 100, locaisPermitidos = null) {
        const filtrarPorLocal = Array.isArray(locaisPermitidos);
        if (filtrarPorLocal && locaisPermitidos.length === 0) return [];

        let query = supabase
            .schema('insumo')
            .from('movimentacoes_sem_vinculo')
            .select('*')
            .order('data_movimentacao', { ascending: false })
            .limit(limite);

        if (filtrarPorLocal) {
            query = query.in('local', locaisPermitidos);
        }

        const { data: movs, error } = await query;
        if (error) throw error;

        const { data: insumos } = await supabase
            .schema('insumo')
            .from('insumos_sem_vinculo')
            .select('id, descricao, unidade, ref, oficina, excluido');

        const mapaInsumos = {};
        (insumos || []).forEach(i => { mapaInsumos[i.id] = i; });

        return (movs || []).map(m => {
            const ins = mapaInsumos[m.insumo_id] || {};
            return {
                ...m,
                insumo_nome: ins.descricao ? (ins.excluido ? `${ins.descricao} [Apagado]` : ins.descricao) : 'Insumo Removido',
                unidade: ins.unidade || 'UN',
                ref: ins.ref || '-',
                oficina: ins.oficina || 'Uso Geral'
            };
        });
    }

    static async obterHistoricoGeral(filtros = {}, locaisPermitidos = null) {
        const {
            data_inicio = '',
            data_fim = '',
            local = '',
            tipo = '',
            insumos = [],
            busca_geral = ''
        } = filtros;

        const filtrarPorLocalUsuario = Array.isArray(locaisPermitidos);
        if (filtrarPorLocalUsuario && locaisPermitidos.length === 0) {
            return { movimentacoes: [], insumosDisponiveis: [] };
        }

        const idsInsumos = (Array.isArray(insumos) ? insumos : (insumos ? [insumos] : []))
            .map(id => Number(id))
            .filter(id => !isNaN(id) && id > 0);

        let queryMovs = supabase
            .schema('insumo')
            .from('movimentacoes_sem_vinculo')
            .select('*')
            .order('data_movimentacao', { ascending: false });

        if (data_inicio) {
            queryMovs = queryMovs.gte('data_movimentacao', `${data_inicio}T00:00:00-03:00`);
        }
        if (data_fim) {
            queryMovs = queryMovs.lte('data_movimentacao', `${data_fim}T23:59:59-03:00`);
        }

        const localUpper = String(local || '').trim().toUpperCase();
        if (filtrarPorLocalUsuario) {
            if (localUpper && locaisPermitidos.includes(localUpper)) {
                queryMovs = queryMovs.eq('local', localUpper);
            } else {
                queryMovs = queryMovs.in('local', locaisPermitidos);
            }
        } else if (localUpper && ['SEDE', 'COMPLEXO', 'REGIONAL', 'GERAL'].includes(localUpper)) {
            queryMovs = queryMovs.eq('local', localUpper);
        }

        const tipoUpper = String(tipo || '').trim().toUpperCase();
        if (tipoUpper && ['ENTRADA', 'SAIDA', 'AJUSTE_MANUAL', 'EXCLUSAO'].includes(tipoUpper)) {
            queryMovs = queryMovs.eq('tipo', tipoUpper);
        }

        if (idsInsumos.length > 0) {
            queryMovs = queryMovs.in('insumo_id', idsInsumos);
        }

        const limite = (data_inicio || data_fim || idsInsumos.length > 0) ? 2000 : 500;
        queryMovs = queryMovs.limit(limite);

        const [{ data: movs, error: errMovs }, { data: listaInsumos, error: errIns }] = await Promise.all([
            queryMovs,
            supabase
                .schema('insumo')
                .from('insumos_sem_vinculo')
                .select('id, descricao, unidade, ref, oficina, locais, qtd_sede, qtd_complexo, qtd_regional, excluido')
                .order('descricao', { ascending: true })
        ]);

        if (errMovs) throw errMovs;
        if (errIns) throw errIns;

        const mapaInsumos = {};
        (listaInsumos || []).forEach(i => { mapaInsumos[i.id] = i; });

        const insumosDisponiveis = filtrarPorLocalUsuario
            ? (listaInsumos || []).filter(i => this.obterLocaisEfetivosItem(i).some(loc => locaisPermitidos.includes(loc)))
            : (listaInsumos || []);

        const termosBusca = this.normalizarBusca(busca_geral).split(/\s+/).filter(Boolean);

        const movimentacoes = (movs || [])
            .map(m => {
                const ins = mapaInsumos[m.insumo_id] || {};
                const parsed = m.tipo === 'SAIDA'
                    ? this.extrairProcessoEObservacao(m.observacao)
                    : { processo_destino: null, observacao: m.observacao || '-' };

                const nomeInsumo = ins.descricao
                    ? (ins.excluido ? `${ins.descricao} [Apagado]` : ins.descricao)
                    : 'Insumo Removido';

                return {
                    id: m.id,
                    insumo_id: m.insumo_id,
                    lote_id: m.lote_id || null,
                    data: m.data_movimentacao,
                    tipo: m.tipo || 'AJUSTE_MANUAL',
                    local: m.local || 'GERAL',
                    insumo_nome: nomeInsumo,
                    ref: ins.ref || 'S/REF',
                    unidade: ins.unidade || 'UN',
                    oficina: ins.oficina || 'Uso Geral',
                    quantidade_exibicao: Number(m.quantidade || 0),
                    saldo_momento: m.saldo_momento !== null && m.saldo_momento !== undefined ? m.saldo_momento : '-',
                    usuario: m.responsavel || 'Sistema',
                    recebedor: m.retirado_por || null,
                    processo_destino: parsed.processo_destino,
                    observacao: parsed.observacao || '-',
                    documento_url: m.documento_url || null
                };
            })
            .filter(m => {
                if (termosBusca.length === 0) return true;
                const alvo = this.normalizarBusca([
                    m.insumo_nome,
                    m.ref,
                    m.oficina,
                    m.tipo,
                    m.local,
                    m.usuario,
                    m.recebedor || '',
                    m.processo_destino || '',
                    m.observacao,
                    m.lote_id || ''
                ].join(' '));
                return termosBusca.every(t => alvo.includes(t));
            });

        return {
            movimentacoes,
            insumosDisponiveis
        };
    }

    static async obterHistoricoLotesSaida(limite = 50, locaisPermitidos = null) {
        const filtrarPorLocal = Array.isArray(locaisPermitidos);
        if (filtrarPorLocal && locaisPermitidos.length === 0) return [];

        let query = supabase
            .schema('insumo')
            .from('movimentacoes_sem_vinculo')
            .select('*')
            .eq('tipo', 'SAIDA')
            .order('data_movimentacao', { ascending: false })
            .limit(limite * 4);

        if (filtrarPorLocal) {
            query = query.in('local', locaisPermitidos);
        }

        const { data: movs, error } = await query;
        if (error || !movs || movs.length === 0) return [];

        const { data: insumos } = await supabase
            .schema('insumo')
            .from('insumos_sem_vinculo')
            .select('id, descricao, unidade, ref, oficina, excluido');

        const mapaInsumos = {};
        (insumos || []).forEach(i => { mapaInsumos[i.id] = i; });

        const lotesMap = {};
        movs.forEach(m => {
            const chaveLote = m.lote_id || String(m.id);
            if (!lotesMap[chaveLote]) {
                const parsed = this.extrairProcessoEObservacao(m.observacao);
                lotesMap[chaveLote] = {
                    lote_id: chaveLote,
                    data: m.data_movimentacao,
                    entregue_por: m.responsavel || 'Sistema',
                    recebido_por: m.retirado_por || 'Não informado',
                    processo_destino: parsed.processo_destino,
                    observacao: parsed.observacao,
                    itens: []
                };
            }
            const ins = mapaInsumos[m.insumo_id] || {};
            lotesMap[chaveLote].itens.push({
                insumo_id: m.insumo_id,
                nome: ins.descricao || 'Insumo Removido',
                unidade: ins.unidade || 'UN',
                local: m.local,
                quantidade: Math.abs(Number(m.quantidade || 0))
            });
        });

        return Object.values(lotesMap)
            .sort((a, b) => new Date(b.data) - new Date(a.data))
            .slice(0, limite);
    }

    static async criarInsumo({ descricao, unidade, ref, oficina, qtd_sede, qtd_complexo, qtd_regional, valor_unitario, locais }, usuario, isAdmin = false, locaisPermitidos = null) {
        if (!descricao || descricao.trim() === '') {
            throw new Error('A descrição do insumo é obrigatória.');
        }

        const restrito = Array.isArray(locaisPermitidos);
        if (restrito && locaisPermitidos.length === 0) {
            throw new Error('Seu usuário não possui nenhum almoxarifado vinculado. Solicite ao administrador.');
        }

        const sede = (!restrito || locaisPermitidos.includes('SEDE')) ? Math.max(0, Number(qtd_sede || 0)) : 0;
        const comp = (!restrito || locaisPermitidos.includes('COMPLEXO')) ? Math.max(0, Number(qtd_complexo || 0)) : 0;
        const reg = (!restrito || locaisPermitidos.includes('REGIONAL')) ? Math.max(0, Number(qtd_regional || 0)) : 0;

        let locaisSelecionados = this.normalizarLocais(locais, restrito ? locaisPermitidos : ['COMPLEXO']);
        if (restrito) {
            locaisSelecionados = locaisSelecionados.filter(l => locaisPermitidos.includes(l));
            if (locaisSelecionados.length === 0) {
                locaisSelecionados = [...locaisPermitidos];
            }
        }

        const setLocais = new Set(locaisSelecionados);
        if (sede > 0) setLocais.add('SEDE');
        if (comp > 0) setLocais.add('COMPLEXO');
        if (reg > 0) setLocais.add('REGIONAL');
        const locaisFinais = LOCAIS_VALIDOS.filter(l => setLocais.has(l));

        const valorUnit = isAdmin ? this.parseValorUnitario(valor_unitario) : 0;
        const refLimpa = ref ? ref.trim() : null;

        const { data: novo, error } = await supabase
            .schema('insumo')
            .from('insumos_sem_vinculo')
            .insert([{
                descricao: descricao.trim(),
                unidade: (unidade || 'UN').trim().toUpperCase(),
                ref: refLimpa,
                oficina: oficina ? oficina.trim() : 'Uso Geral',
                qtd_sede: sede,
                qtd_complexo: comp,
                qtd_regional: reg,
                valor_unitario: valorUnit,
                locais: locaisFinais,
                excluido: false
            }])
            .select()
            .single();

        if (error) throw new Error(`Erro ao cadastrar insumo: ${error.message}`);

        // Registra a vigência inicial se foi informado valor ou referência
        if (valorUnit > 0 || refLimpa) {
            await supabase
                .schema('insumo')
                .from('insumos_sem_vinculo_precos')
                .insert([{
                    insumo_id: novo.id,
                    data_vigencia: this.extrairDataYYYYMMDD(new Date()),
                    ref: refLimpa,
                    valor_unitario: valorUnit,
                    observacao: 'Valor/Referência inicial no cadastro',
                    criado_por: usuario || 'Admin'
                }]);
        }

        const movsIniciais = [];
        let saldoAcumulado = 0;

        if (sede > 0) {
            saldoAcumulado += sede;
            movsIniciais.push({
                insumo_id: novo.id,
                tipo: 'ENTRADA',
                local: 'SEDE',
                quantidade: sede,
                saldo_momento: saldoAcumulado,
                responsavel: usuario,
                observacao: 'Saldo inicial no cadastro'
            });
        }
        if (comp > 0) {
            saldoAcumulado += comp;
            movsIniciais.push({
                insumo_id: novo.id,
                tipo: 'ENTRADA',
                local: 'COMPLEXO',
                quantidade: comp,
                saldo_momento: saldoAcumulado,
                responsavel: usuario,
                observacao: 'Saldo inicial no cadastro'
            });
        }
        if (reg > 0) {
            saldoAcumulado += reg;
            movsIniciais.push({
                insumo_id: novo.id,
                tipo: 'ENTRADA',
                local: 'REGIONAL',
                quantidade: reg,
                saldo_momento: saldoAcumulado,
                responsavel: usuario,
                observacao: 'Saldo inicial no cadastro'
            });
        }

        if (movsIniciais.length > 0) {
            await supabase.schema('insumo').from('movimentacoes_sem_vinculo').insert(movsIniciais);
        }

        return novo;
    }

    static async editarInsumo(id, { descricao, unidade, ref, oficina, qtd_sede, qtd_complexo, qtd_regional, observacao_ajuste, valor_unitario, locais }, usuario, documentoPath = null, isAdmin = false, locaisPermitidos = null) {
        if (!descricao || descricao.trim() === '') {
            throw new Error('A descrição do insumo é obrigatória.');
        }

        const { data: atual, error: errBusca } = await supabase
            .schema('insumo')
            .from('insumos_sem_vinculo')
            .select('*')
            .eq('id', id)
            .single();

        if (errBusca || !atual || atual.excluido) throw new Error('Insumo não encontrado.');

        const locaisAtuais = this.obterLocaisEfetivosItem(atual);
        const restrito = Array.isArray(locaisPermitidos);

        if (restrito && !locaisAtuais.some(l => locaisPermitidos.includes(l))) {
            throw new Error('Você não tem permissão para editar insumos de outro almoxarifado.');
        }

        const refNova = ref ? ref.trim() : null;
        const updates = {
            descricao: descricao.trim(),
            unidade: (unidade || 'UN').trim().toUpperCase(),
            ref: refNova,
            oficina: oficina ? oficina.trim() : 'Uso Geral',
            updated_at: new Date().toISOString()
        };

        if (locais !== undefined) {
            const recebidos = this.normalizarLocais(locais, []);
            if (restrito) {
                const preservados = locaisAtuais.filter(l => !locaisPermitidos.includes(l));
                const permitidosMarcados = recebidos.filter(l => locaisPermitidos.includes(l));
                const combinados = [...new Set([...preservados, ...permitidosMarcados])];
                if (combinados.length === 0) {
                    throw new Error('O insumo precisa estar vinculado a pelo menos um almoxarifado.');
                }
                updates.locais = LOCAIS_VALIDOS.filter(l => combinados.includes(l));
            } else {
                if (recebidos.length === 0) {
                    throw new Error('Selecione pelo menos um local (Sede, Complexo ou Regional) para o insumo.');
                }
                updates.locais = LOCAIS_VALIDOS.filter(l => recebidos.includes(l));
            }
        }

        let mudouValorAdmin = false;
        if (isAdmin && valor_unitario !== undefined) {
            const novoValor = this.parseValorUnitario(valor_unitario);
            if (novoValor !== Number(atual.valor_unitario || 0) || refNova !== (atual.ref || null)) {
                mudouValorAdmin = true;
            }
            updates.valor_unitario = novoValor;
        }

        const temAjusteSaldo = qtd_sede !== undefined && qtd_complexo !== undefined && qtd_regional !== undefined;

        if (temAjusteSaldo) {
            const nSede = Number(qtd_sede);
            const nComp = Number(qtd_complexo);
            const nReg = Number(qtd_regional);

            if (isNaN(nSede) || isNaN(nComp) || isNaN(nReg) || nSede < 0 || nComp < 0 || nReg < 0) {
                throw new Error('Os saldos informados devem ser valores válidos maiores ou iguais a zero.');
            }

            const diffSede = nSede - Number(atual.qtd_sede || 0);
            const diffComp = nComp - Number(atual.qtd_complexo || 0);
            const diffReg = nReg - Number(atual.qtd_regional || 0);
            const totalDiff = diffSede + diffComp + diffReg;

            updates.qtd_sede = nSede;
            updates.qtd_complexo = nComp;
            updates.qtd_regional = nReg;

            const setLoc = new Set(updates.locais || locaisAtuais);
            if (nSede > 0) setLoc.add('SEDE');
            if (nComp > 0) setLoc.add('COMPLEXO');
            if (nReg > 0) setLoc.add('REGIONAL');
            updates.locais = LOCAIS_VALIDOS.filter(l => setLoc.has(l));

            const { error: errUpd } = await supabase
                .schema('insumo')
                .from('insumos_sem_vinculo')
                .update(updates)
                .eq('id', id);

            if (errUpd) throw new Error(`Erro ao salvar alterações: ${errUpd.message}`);

            if (diffSede !== 0 || diffComp !== 0 || diffReg !== 0) {
                const novoTotal = nSede + nComp + nReg;
                const partes = [];
                if (diffSede !== 0) partes.push(`Sede: ${diffSede > 0 ? '+' : ''}${diffSede}`);
                if (diffComp !== 0) partes.push(`Complexo: ${diffComp > 0 ? '+' : ''}${diffComp}`);
                if (diffReg !== 0) partes.push(`Regional: ${diffReg > 0 ? '+' : ''}${diffReg}`);

                await supabase.schema('insumo').from('movimentacoes_sem_vinculo').insert([{
                    insumo_id: id,
                    tipo: 'AJUSTE_MANUAL',
                    local: 'GERAL',
                    quantidade: totalDiff,
                    saldo_momento: novoTotal,
                    responsavel: usuario,
                    documento_url: documentoPath,
                    observacao: `${observacao_ajuste || 'Ajuste manual de estoque'} [Alterou: ${partes.join(' | ')}]`
                }]);
            }
        } else {
            const { error: errUpd } = await supabase
                .schema('insumo')
                .from('insumos_sem_vinculo')
                .update(updates)
                .eq('id', id);

            if (errUpd) throw new Error(`Erro ao atualizar cadastro: ${errUpd.message}`);

            // Se o admin alterou o valor unitário ou ref pelo modal rápido, registra vigência na data de hoje
            if (mudouValorAdmin) {
                await supabase
                    .schema('insumo')
                    .from('insumos_sem_vinculo_precos')
                    .insert([{
                        insumo_id: Number(id),
                        data_vigencia: this.extrairDataYYYYMMDD(new Date()),
                        ref: refNova,
                        valor_unitario: updates.valor_unitario,
                        observacao: 'Atualizado pela edição do insumo',
                        criado_por: usuario || 'Admin'
                    }]);
            }
        }
    }

    static async ajustarEstoqueDireto(id, { qtd_sede, qtd_complexo, qtd_regional, justificativa }, usuario, documentoPath = null) {
        const { data: atual, error } = await supabase
            .schema('insumo')
            .from('insumos_sem_vinculo')
            .select('*')
            .eq('id', id)
            .single();

        if (error || !atual || atual.excluido) throw new Error('Insumo não encontrado.');

        await this.editarInsumo(
            id,
            {
                descricao: atual.descricao,
                unidade: atual.unidade,
                ref: atual.ref,
                oficina: atual.oficina,
                qtd_sede,
                qtd_complexo,
                qtd_regional,
                observacao_ajuste: justificativa
            },
            usuario,
            documentoPath,
            false
        );
    }

    static async registrarEntradaLote(itensEntrada, observacaoGeral, usuario, locaisPermitidos = null) {
        if (!itensEntrada || itensEntrada.length === 0) {
            throw new Error('Informe a quantidade de entrada para pelo menos um insumo.');
        }

        const restrito = Array.isArray(locaisPermitidos);
        const loteId = 'ENT-' + Date.now().toString();
        const insercoesMov = [];

        for (const item of itensEntrada) {
            const insumoId = Number(item.insumo_id);
            const addSede = Math.max(0, Number(item.qtd_sede || 0));
            const addComp = Math.max(0, Number(item.qtd_complexo || 0));
            const addReg = Math.max(0, Number(item.qtd_regional || 0));

            if (restrito) {
                if (addSede > 0 && !locaisPermitidos.includes('SEDE')) {
                    throw new Error('Você não tem permissão para registrar entrada no Almoxarifado Sede.');
                }
                if (addComp > 0 && !locaisPermitidos.includes('COMPLEXO')) {
                    throw new Error('Você não tem permissão para registrar entrada no Almoxarifado Complexo.');
                }
                if (addReg > 0 && !locaisPermitidos.includes('REGIONAL')) {
                    throw new Error('Você não tem permissão para registrar entrada no Almoxarifado Regional.');
                }
            }

            if (addSede === 0 && addComp === 0 && addReg === 0) continue;

            const { data: atual, error } = await supabase
                .schema('insumo')
                .from('insumos_sem_vinculo')
                .select('*')
                .eq('id', insumoId)
                .single();

            if (error || !atual || atual.excluido) continue;

            let sede = Number(atual.qtd_sede || 0);
            let comp = Number(atual.qtd_complexo || 0);
            let reg = Number(atual.qtd_regional || 0);
            const setLocais = new Set(this.obterLocaisEfetivosItem(atual));

            if (addSede > 0) {
                sede += addSede;
                setLocais.add('SEDE');
                insercoesMov.push({
                    insumo_id: insumoId,
                    tipo: 'ENTRADA',
                    local: 'SEDE',
                    quantidade: addSede,
                    saldo_momento: sede + comp + reg,
                    responsavel: usuario,
                    lote_id: loteId,
                    observacao: observacaoGeral || 'Entrada no Almoxarifado Sede'
                });
            }
            if (addComp > 0) {
                comp += addComp;
                setLocais.add('COMPLEXO');
                insercoesMov.push({
                    insumo_id: insumoId,
                    tipo: 'ENTRADA',
                    local: 'COMPLEXO',
                    quantidade: addComp,
                    saldo_momento: sede + comp + reg,
                    responsavel: usuario,
                    lote_id: loteId,
                    observacao: observacaoGeral || 'Entrada no Almoxarifado Complexo'
                });
            }
            if (addReg > 0) {
                reg += addReg;
                setLocais.add('REGIONAL');
                insercoesMov.push({
                    insumo_id: insumoId,
                    tipo: 'ENTRADA',
                    local: 'REGIONAL',
                    quantidade: addReg,
                    saldo_momento: sede + comp + reg,
                    responsavel: usuario,
                    lote_id: loteId,
                    observacao: observacaoGeral || 'Entrada no Almoxarifado Regional'
                });
            }

            await supabase
                .schema('insumo')
                .from('insumos_sem_vinculo')
                .update({
                    qtd_sede: sede,
                    qtd_complexo: comp,
                    qtd_regional: reg,
                    locais: LOCAIS_VALIDOS.filter(l => setLocais.has(l)),
                    updated_at: new Date().toISOString()
                })
                .eq('id', insumoId);
        }

        if (insercoesMov.length === 0) {
            throw new Error('Nenhuma quantidade válida foi informada para entrada.');
        }

        const { error: errMov } = await supabase
            .schema('insumo')
            .from('movimentacoes_sem_vinculo')
            .insert(insercoesMov);

        if (errMov) throw new Error(`Erro ao gravar histórico de entradas: ${errMov.message}`);

        return loteId;
    }

    static async registrarSaidaLote(loteSaidas, entreguePor, recebidoPor, observacaoGeral, loteIdPersonalizado = null, processoDestino = null, locaisPermitidos = null) {
        if (!recebidoPor || recebidoPor.trim() === '') {
            throw new Error('É obrigatório informar quem está recebendo/retirando o material.');
        }
        if (!loteSaidas || loteSaidas.length === 0) {
            throw new Error('Selecione pelo menos um insumo para registrar a saída.');
        }

        const restrito = Array.isArray(locaisPermitidos);
        const loteId = loteIdPersonalizado || Date.now().toString();
        const operacoesValidadas = [];

        for (const item of loteSaidas) {
            const insumoId = Number(item.insumo_id);
            const qtd = Number(item.quantidade);
            const local = String(item.origem || '').trim().toUpperCase();

            if (isNaN(qtd) || qtd <= 0) {
                throw new Error('Todas as quantidades de saída devem ser maiores que zero.');
            }
            if (!LOCAIS_VALIDOS.includes(local)) {
                throw new Error('Selecione a origem (Sede, Complexo ou Regional) para todos os itens.');
            }
            if (restrito && !locaisPermitidos.includes(local)) {
                throw new Error(`Você não tem permissão para registrar saída pelo almoxarifado ${local}.`);
            }

            const { data: insumo, error } = await supabase
                .schema('insumo')
                .from('insumos_sem_vinculo')
                .select('*')
                .eq('id', insumoId)
                .single();

            if (error || !insumo || insumo.excluido) {
                throw new Error(`Insumo ID ${insumoId} não encontrado.`);
            }

            let sede = Number(insumo.qtd_sede || 0);
            let comp = Number(insumo.qtd_complexo || 0);
            let reg = Number(insumo.qtd_regional || 0);

            if (local === 'SEDE') {
                if (sede < qtd) throw new Error(`Saldo insuficiente na Sede para "${insumo.descricao}". Disponível: ${sede}, Solicitado: ${qtd}`);
                sede -= qtd;
            } else if (local === 'COMPLEXO') {
                if (comp < qtd) throw new Error(`Saldo insuficiente no Complexo para "${insumo.descricao}". Disponível: ${comp}, Solicitado: ${qtd}`);
                comp -= qtd;
            } else if (local === 'REGIONAL') {
                if (reg < qtd) throw new Error(`Saldo insuficiente na Regional para "${insumo.descricao}". Disponível: ${reg}, Solicitado: ${qtd}`);
                reg -= qtd;
            }

            operacoesValidadas.push({
                insumo_id: insumo.id,
                local,
                qtd,
                novo_sede: sede,
                novo_comp: comp,
                novo_reg: reg,
                novo_total: sede + comp + reg
            });
        }

        const obsLimpa = observacaoGeral && observacaoGeral.trim() !== '' ? observacaoGeral.trim() : '';
        const procLimpo = processoDestino && processoDestino.trim() !== '' ? processoDestino.trim() : null;

        const insercoesMov = [];
        for (const op of operacoesValidadas) {
            const { error: errUpd } = await supabase
                .schema('insumo')
                .from('insumos_sem_vinculo')
                .update({
                    qtd_sede: op.novo_sede,
                    qtd_complexo: op.novo_comp,
                    qtd_regional: op.novo_reg,
                    updated_at: new Date().toISOString()
                })
                .eq('id', op.insumo_id);

            if (errUpd) throw new Error(`Erro ao debitar estoque: ${errUpd.message}`);

            let observacaoFinal = obsLimpa || `Saída avulsa - Almoxarifado ${op.local}`;
            if (procLimpo) {
                observacaoFinal = `[Processo: ${procLimpo}] ${obsLimpa}`;
            }

            insercoesMov.push({
                insumo_id: op.insumo_id,
                tipo: 'SAIDA',
                local: op.local,
                quantidade: -op.qtd,
                saldo_momento: op.novo_total,
                responsavel: entreguePor,
                retirado_por: recebidoPor.trim(),
                lote_id: loteId,
                observacao: observacaoFinal
            });
        }

        const { error: errMov } = await supabase
            .schema('insumo')
            .from('movimentacoes_sem_vinculo')
            .insert(insercoesMov);

        if (errMov) throw new Error(`Erro ao registrar saída: ${errMov.message}`);

        return loteId;
    }

    static async obterComprovanteSaida(loteId) {
        let movs = [];
        const { data: movsPorLote } = await supabase
            .schema('insumo')
            .from('movimentacoes_sem_vinculo')
            .select('*')
            .eq('lote_id', String(loteId))
            .eq('tipo', 'SAIDA');

        if (movsPorLote && movsPorLote.length > 0) {
            movs = movsPorLote;
        } else if (!isNaN(Number(loteId))) {
            const { data: movUnica } = await supabase
                .schema('insumo')
                .from('movimentacoes_sem_vinculo')
                .select('*')
                .eq('id', Number(loteId))
                .single();
            if (movUnica) movs = [movUnica];
        }

        if (movs.length === 0) return null;

        const insumoIds = [...new Set(movs.map(m => m.insumo_id))];
        const { data: insumos } = await supabase
            .schema('insumo')
            .from('insumos_sem_vinculo')
            .select('*')
            .in('id', insumoIds);

        const mapaInsumos = {};
        (insumos || []).forEach(i => { mapaInsumos[i.id] = i; });

        const mapaOrigem = {
            'SEDE': 'Almoxarifado Sede',
            'COMPLEXO': 'Almoxarifado Complexo',
            'REGIONAL': 'Almoxarifado Regional'
        };

        const itens = movs.map(m => {
            const ins = mapaInsumos[m.insumo_id] || {};
            return {
                descricao: ins.descricao || `Insumo ID ${m.insumo_id}`,
                ref: ins.ref || '-',
                oficina: ins.oficina || 'Uso Geral',
                unidade: ins.unidade || 'UN',
                quantidade: Math.abs(Number(m.quantidade || 0)),
                origem: mapaOrigem[m.local] || m.local
            };
        });

        const parsed = this.extrairProcessoEObservacao(movs[0].observacao);

        return {
            lote_id: movs[0].lote_id || movs[0].id,
            data_movimentacao: movs[0].data_movimentacao,
            entregue_por: movs[0].responsavel || 'Sistema',
            recebido_por: movs[0].retirado_por || 'Não informado',
            processo_destino: parsed.processo_destino,
            observacao: parsed.observacao,
            itens
        };
    }

    static async excluirInsumo(id, motivoExclusao, usuario) {
        if (!motivoExclusao || motivoExclusao.trim() === '') {
            throw new Error('É obrigatório informar o motivo para apagar o insumo.');
        }

        const { data: atual, error: errBusca } = await supabase
            .schema('insumo')
            .from('insumos_sem_vinculo')
            .select('*')
            .eq('id', id)
            .single();

        if (errBusca || !atual) {
            throw new Error('Insumo não encontrado.');
        }

        const { error } = await supabase
            .schema('insumo')
            .from('insumos_sem_vinculo')
            .update({
                excluido: true,
                motivo_exclusao: motivoExclusao.trim(),
                excluido_por: usuario || 'Admin',
                excluido_em: new Date().toISOString(),
                updated_at: new Date().toISOString()
            })
            .eq('id', id);

        if (error) throw new Error(`Erro ao apagar insumo: ${error.message}`);

        const saldoTotal = Number(atual.qtd_sede || 0) + Number(atual.qtd_complexo || 0) + Number(atual.qtd_regional || 0);
        await supabase
            .schema('insumo')
            .from('movimentacoes_sem_vinculo')
            .insert([{
                insumo_id: id,
                tipo: 'EXCLUSAO',
                local: 'GERAL',
                quantidade: 0,
                saldo_momento: saldoTotal,
                responsavel: usuario || 'Admin',
                observacao: `Insumo apagado. Motivo: ${motivoExclusao.trim()}`
            }]);
    }
}

module.exports = InsumoSemVinculoService;