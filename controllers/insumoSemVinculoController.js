// controllers/insumoSemVinculoController.js
const InsumoSemVinculoService = require('../services/insumoSemVinculoService');

const TODOS_LOCAIS = ['SEDE', 'COMPLEXO', 'REGIONAL'];

const insumoSemVinculoController = {
    index: async (req, res) => {
        try {
            const user = res.locals.user;
            const isAdmin = user && user.cargo === 'admin';
            const isMonitor = user && user.cargo === 'Monitor';

            const locaisPermitidos = await InsumoSemVinculoService.obterLocaisAcessoUsuario(user);
            const filtroLocais = isMonitor ? locaisPermitidos : null;

            const [insumos, oficinas, movimentacoes, lotesSaida, processos, insumosExcluidos, gruposAnalise] = await Promise.all([
                InsumoSemVinculoService.listarTodos(filtroLocais),
                InsumoSemVinculoService.listarOficinas(),
                InsumoSemVinculoService.listarUltimasMovimentacoes(100, filtroLocais),
                InsumoSemVinculoService.obterHistoricoLotesSaida(50, filtroLocais),
                InsumoSemVinculoService.listarProcessos(),
                isAdmin ? InsumoSemVinculoService.listarExcluidos() : Promise.resolve([]),
                InsumoSemVinculoService.listarGruposAnalise()
            ]);

            res.render('insumos-sem-vinculo/index', {
                insumos,
                oficinas,
                movimentacoes,
                lotesSaida,
                processos,
                insumosExcluidos,
                gruposAnalise,
                locaisPermitidos,
                user
            });
        } catch (error) {
            console.error('Erro ao carregar Almoxarifado Atualizado:', error);
            res.status(500).send('Erro ao carregar a página de Almoxarifado Atualizado.');
        }
    },

    criarGrupo: async (req, res) => {
        try {
            if (!res.locals.user || res.locals.user.cargo !== 'admin') {
                req.session.erro = 'Acesso negado: somente administradores podem criar grupos de análise.';
                return res.redirect('/insumos-sem-vinculo');
            }
            const usuario = res.locals.user.username || 'Admin';
            await InsumoSemVinculoService.criarGrupoAnalise(req.body, usuario);
            req.session.sucesso = 'Grupo de análise criado com sucesso!';
            res.redirect('/insumos-sem-vinculo');
        } catch (error) {
            console.error('Erro ao criar grupo de análise:', error);
            req.session.erro = error.message;
            res.redirect('/insumos-sem-vinculo');
        }
    },

    editarGrupo: async (req, res) => {
        try {
            if (!res.locals.user || res.locals.user.cargo !== 'admin') {
                req.session.erro = 'Acesso negado: somente administradores podem editar grupos de análise.';
                return res.redirect('/insumos-sem-vinculo');
            }
            await InsumoSemVinculoService.editarGrupoAnalise(req.params.grupoId, req.body);
            req.session.sucesso = 'Grupo de análise atualizado com sucesso!';
            res.redirect('/insumos-sem-vinculo');
        } catch (error) {
            console.error('Erro ao editar grupo de análise:', error);
            req.session.erro = error.message;
            res.redirect('/insumos-sem-vinculo');
        }
    },

    excluirGrupo: async (req, res) => {
        try {
            if (!res.locals.user || res.locals.user.cargo !== 'admin') {
                req.session.erro = 'Acesso negado: somente administradores podem excluir grupos de análise.';
                return res.redirect('/insumos-sem-vinculo');
            }
            await InsumoSemVinculoService.excluirGrupoAnalise(req.params.grupoId);
            req.session.sucesso = 'Grupo de análise excluído com sucesso!';
            res.redirect('/insumos-sem-vinculo');
        } catch (error) {
            console.error('Erro ao excluir grupo de análise:', error);
            req.session.erro = error.message;
            res.redirect('/insumos-sem-vinculo');
        }
    },

    criarPrecoHistorico: async (req, res) => {
        const insumoId = req.params.id;
        try {
            if (!res.locals.user || res.locals.user.cargo !== 'admin') {
                req.session.erro = 'Acesso negado: somente administradores podem cadastrar valores/referências por data.';
                return res.redirect(`/insumos-sem-vinculo/${insumoId}/detalhes`);
            }
            const usuario = res.locals.user.username || 'Admin';
            await InsumoSemVinculoService.criarPrecoHistorico(insumoId, req.body, usuario);
            req.session.sucesso = 'Vigência de preço/referência cadastrada com sucesso! Saldos recalculados.';
            res.redirect(`/insumos-sem-vinculo/${insumoId}/detalhes`);
        } catch (error) {
            console.error('Erro ao cadastrar preço histórico:', error);
            req.session.erro = error.message;
            res.redirect(`/insumos-sem-vinculo/${insumoId}/detalhes`);
        }
    },

    editarPrecoHistorico: async (req, res) => {
        const { id: insumoId, precoId } = req.params;
        try {
            if (!res.locals.user || res.locals.user.cargo !== 'admin') {
                req.session.erro = 'Acesso negado: somente administradores podem editar valores/referências.';
                return res.redirect(`/insumos-sem-vinculo/${insumoId}/detalhes`);
            }
            await InsumoSemVinculoService.editarPrecoHistorico(insumoId, precoId, req.body);
            req.session.sucesso = 'Vigência de preço/referência atualizada com sucesso! Saldos recalculados.';
            res.redirect(`/insumos-sem-vinculo/${insumoId}/detalhes`);
        } catch (error) {
            console.error('Erro ao editar preço histórico:', error);
            req.session.erro = error.message;
            res.redirect(`/insumos-sem-vinculo/${insumoId}/detalhes`);
        }
    },

    excluirPrecoHistorico: async (req, res) => {
        const { id: insumoId, precoId } = req.params;
        try {
            if (!res.locals.user || res.locals.user.cargo !== 'admin') {
                req.session.erro = 'Acesso negado: somente administradores podem excluir valores/referências.';
                return res.redirect(`/insumos-sem-vinculo/${insumoId}/detalhes`);
            }
            await InsumoSemVinculoService.excluirPrecoHistorico(insumoId, precoId);
            req.session.sucesso = 'Vigência de preço/referência excluída com sucesso! Saldos recalculados.';
            res.redirect(`/insumos-sem-vinculo/${insumoId}/detalhes`);
        } catch (error) {
            console.error('Erro ao excluir preço histórico:', error);
            req.session.erro = error.message;
            res.redirect(`/insumos-sem-vinculo/${insumoId}/detalhes`);
        }
    },

    outros: async (req, res) => {
        try {
            const user = res.locals.user;
            const isMonitor = user && user.cargo === 'Monitor';

            if (!isMonitor) {
                return res.redirect('/insumos-sem-vinculo');
            }

            const locaisPermitidos = await InsumoSemVinculoService.obterLocaisAcessoUsuario(user);
            const outrosLocais = TODOS_LOCAIS.filter(loc => !locaisPermitidos.includes(loc));

            const [insumos, oficinas] = await Promise.all([
                InsumoSemVinculoService.listarTodos(outrosLocais),
                InsumoSemVinculoService.listarOficinas()
            ]);

            res.render('insumos-sem-vinculo/outros', {
                insumos,
                oficinas,
                outrosLocais,
                locaisPermitidos,
                user
            });
        } catch (error) {
            console.error('Erro ao carregar Outro(s) Almoxarifado(s):', error);
            res.status(500).send('Erro ao carregar a página de Outro(s) Almoxarifado(s).');
        }
    },

    historico: async (req, res) => {
        try {
            const user = res.locals.user;
            const isMonitor = user && user.cargo === 'Monitor';
            const locaisPermitidos = await InsumoSemVinculoService.obterLocaisAcessoUsuario(user);
            const filtroLocais = isMonitor ? locaisPermitidos : null;

            const insumosParam = req.query.insumos;
            const insumosSelecionados = Array.isArray(insumosParam)
                ? insumosParam.map(String)
                : (insumosParam ? [String(insumosParam)] : []);

            const filtros = {
                data_inicio: req.query.data_inicio || '',
                data_fim: req.query.data_fim || '',
                local: req.query.local || '',
                tipo: req.query.tipo || '',
                insumos: insumosSelecionados,
                busca_geral: req.query.busca_geral || ''
            };

            const { movimentacoes, insumosDisponiveis } = await InsumoSemVinculoService.obterHistoricoGeral(filtros, filtroLocais);

            res.render('insumos-sem-vinculo/historico', {
                movimentacoes,
                insumosDisponiveis,
                filtros,
                locaisPermitidos,
                user
            });
        } catch (error) {
            console.error('Erro ao carregar histórico geral:', error);
            res.status(500).send('Erro ao carregar histórico geral de estoque.');
        }
    },

    detalhes: async (req, res) => {
        try {
            const user = res.locals.user;
            const isMonitor = user && user.cargo === 'Monitor';
            const locaisPermitidos = await InsumoSemVinculoService.obterLocaisAcessoUsuario(user);
            const filtroLocais = isMonitor ? locaisPermitidos : null;

            const [insumo, oficinas, processos] = await Promise.all([
                InsumoSemVinculoService.obterDetalhesInsumo(req.params.id, filtroLocais),
                InsumoSemVinculoService.listarOficinas(),
                InsumoSemVinculoService.listarProcessos()
            ]);

            if (!insumo) {
                req.session.erro = 'Insumo não encontrado no Almoxarifado Atualizado.';
                return res.redirect('/insumos-sem-vinculo');
            }

            res.render('insumos-sem-vinculo/detalhes', {
                insumo,
                oficinas,
                processos,
                locaisPermitidos,
                user
            });
        } catch (error) {
            if (error.message === 'ACESSO_NEGADO_LOCAL') {
                req.session.erro = 'Você não tem permissão para visualizar detalhes ou realizar ações em insumos de outro almoxarifado.';
                return res.redirect('/insumos-sem-vinculo');
            }
            console.error('Erro ao carregar detalhes do insumo:', error);
            res.status(500).send('Erro ao carregar detalhes do insumo.');
        }
    },

    criar: async (req, res) => {
        try {
            const user = res.locals.user;
            const usuario = user ? user.username : 'Sistema';
            const isAdmin = user && user.cargo === 'admin';
            const isMonitor = user && user.cargo === 'Monitor';
            const filtroLocais = isMonitor
                ? await InsumoSemVinculoService.obterLocaisAcessoUsuario(user)
                : null;

            await InsumoSemVinculoService.criarInsumo(req.body, usuario, isAdmin, filtroLocais);
            req.session.sucesso = 'Insumo cadastrado com sucesso!';
            res.redirect('/insumos-sem-vinculo');
        } catch (error) {
            console.error('Erro ao criar insumo:', error);
            req.session.erro = error.message;
            res.redirect('/insumos-sem-vinculo');
        }
    },

    editar: async (req, res) => {
        const redirectUrl = req.body.return_to === 'detalhes'
            ? `/insumos-sem-vinculo/${req.params.id}/detalhes`
            : '/insumos-sem-vinculo';
        try {
            const user = res.locals.user;
            const usuario = user ? user.username : 'Sistema';
            const isAdmin = user && user.cargo === 'admin';
            const isMonitor = user && user.cargo === 'Monitor';
            const filtroLocais = isMonitor
                ? await InsumoSemVinculoService.obterLocaisAcessoUsuario(user)
                : null;

            await InsumoSemVinculoService.editarInsumo(req.params.id, req.body, usuario, null, isAdmin, filtroLocais);
            req.session.sucesso = 'Insumo atualizado com sucesso!';
            res.redirect(redirectUrl);
        } catch (error) {
            console.error('Erro ao editar insumo:', error);
            req.session.erro = error.message;
            res.redirect(redirectUrl);
        }
    },

    ajustarEstoque: async (req, res) => {
        const id = req.params.id;
        try {
            const usuario = res.locals.user ? res.locals.user.username : 'Sistema';
            const cargo = res.locals.user ? res.locals.user.cargo : null;

            let documentoPath = null;
            if (req.file) {
                documentoPath = '/uploads/ajustes/' + req.file.filename;
            }

            if (cargo !== 'admin' && !documentoPath) {
                throw new Error('O upload de um documento PDF justificando a alteração é obrigatório para o seu nível de acesso.');
            }

            await InsumoSemVinculoService.ajustarEstoqueDireto(id, req.body, usuario, documentoPath);
            req.session.sucesso = 'Saldos físicos ajustados com sucesso!';
            res.redirect(`/insumos-sem-vinculo/${id}/detalhes`);
        } catch (error) {
            console.error('Erro ao ajustar estoque:', error);
            req.session.erro = error.message;
            res.redirect(`/insumos-sem-vinculo/${id}/detalhes`);
        }
    },

    registrarEntradaLote: async (req, res) => {
        const redirectUrl = req.body.return_to || '/insumos-sem-vinculo';
        try {
            const user = res.locals.user;
            const usuario = user ? user.username : 'Sistema';
            const isMonitor = user && user.cargo === 'Monitor';
            const filtroLocais = isMonitor
                ? await InsumoSemVinculoService.obterLocaisAcessoUsuario(user)
                : null;

            const { insumos_ids, qtd_sede, qtd_complexo, qtd_regional, observacao } = req.body;

            const itensEntrada = [];
            if (insumos_ids) {
                const ids = Array.isArray(insumos_ids) ? insumos_ids : [insumos_ids];
                const sedes = Array.isArray(qtd_sede) ? qtd_sede : (qtd_sede !== undefined ? [qtd_sede] : []);
                const comps = Array.isArray(qtd_complexo) ? qtd_complexo : (qtd_complexo !== undefined ? [qtd_complexo] : []);
                const regs = Array.isArray(qtd_regional) ? qtd_regional : (qtd_regional !== undefined ? [qtd_regional] : []);

                for (let i = 0; i < ids.length; i++) {
                    const s = Number(sedes[i] || 0);
                    const c = Number(comps[i] || 0);
                    const r = Number(regs[i] || 0);
                    if (s > 0 || c > 0 || r > 0) {
                        itensEntrada.push({
                            insumo_id: ids[i],
                            qtd_sede: s,
                            qtd_complexo: c,
                            qtd_regional: r
                        });
                    }
                }
            }

            await InsumoSemVinculoService.registrarEntradaLote(itensEntrada, observacao, usuario, filtroLocais);
            req.session.sucesso = `Entrada registrada com sucesso (${itensEntrada.length} item(ns) atualizado(s))!`;
            res.redirect(redirectUrl);
        } catch (error) {
            console.error('Erro ao registrar entrada em lote:', error);
            req.session.erro = error.message;
            res.redirect(redirectUrl);
        }
    },

    registrarSaidaLote: async (req, res) => {
        const redirectUrl = req.body.return_to || '/insumos-sem-vinculo';
        try {
            const user = res.locals.user;
            const entregue_por = user ? user.username : 'Sistema';
            const isMonitor = user && user.cargo === 'Monitor';
            const filtroLocais = isMonitor
                ? await InsumoSemVinculoService.obterLocaisAcessoUsuario(user)
                : null;

            const { selecionados, recebido_por, processo_destino, observacao } = req.body;

            if (!selecionados) {
                throw new Error('Selecione pelo menos um insumo para registrar a saída.');
            }
            if (!processo_destino || processo_destino.trim() === '') {
                throw new Error('É obrigatório selecionar o Processo de Destino (ou a opção Outros).');
            }
            if (!observacao || observacao.trim() === '') {
                throw new Error('O campo de Observação / Finalidade é obrigatório.');
            }

            const idsSelecionados = Array.isArray(selecionados) ? selecionados : [selecionados];
            const loteSaidas = [];

            for (const id of idsSelecionados) {
                const qtd = req.body[`qtd_${id}`];
                const origem = req.body[`origem_${id}`];
                loteSaidas.push({
                    insumo_id: id,
                    quantidade: qtd,
                    origem: origem
                });
            }

            const loteId = await InsumoSemVinculoService.registrarSaidaLote(
                loteSaidas,
                entregue_por,
                recebido_por,
                observacao,
                null,
                processo_destino,
                filtroLocais
            );

            res.redirect(`/insumos-sem-vinculo/comprovante/${loteId}`);
        } catch (error) {
            console.error('Erro ao registrar saída em lote:', error);
            req.session.erro = error.message;
            res.redirect(redirectUrl);
        }
    },

    comprovante: async (req, res) => {
        try {
            const comprovante = await InsumoSemVinculoService.obterComprovanteSaida(req.params.loteId);
            if (!comprovante) {
                return res.status(404).send('Comprovante de saída não encontrado.');
            }
            res.render('insumos-sem-vinculo/comprovante', { comprovante });
        } catch (error) {
            console.error('Erro ao gerar comprovante:', error);
            res.status(500).send('Erro ao gerar comprovante de saída.');
        }
    },

    excluir: async (req, res) => {
        try {
            if (!res.locals.user || res.locals.user.cargo !== 'admin') {
                req.session.erro = 'Acesso negado: somente administradores podem apagar insumos.';
                return res.redirect('/insumos-sem-vinculo');
            }

            const usuario = res.locals.user.username || 'Admin';
            const { motivo_exclusao } = req.body;

            if (!motivo_exclusao || motivo_exclusao.trim() === '') {
                throw new Error('O motivo para apagar o insumo é obrigatório.');
            }

            await InsumoSemVinculoService.excluirInsumo(req.params.id, motivo_exclusao, usuario);
            req.session.sucesso = 'Insumo apagado e registrado na auditoria com sucesso!';
            res.redirect('/insumos-sem-vinculo');
        } catch (error) {
            console.error('Erro ao apagar insumo:', error);
            req.session.erro = error.message;
            res.redirect('/insumos-sem-vinculo');
        }
    }
};

module.exports = insumoSemVinculoController;