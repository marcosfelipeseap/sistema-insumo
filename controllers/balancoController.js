const BalancoService = require('../services/balancoService');

const balancoController = {
    index: async (req, res) => {
        try {
            const oficinaId = req.query.oficina || null;
            const local = req.query.local || null;
            const dados = await BalancoService.obterDadosBalanco(oficinaId, local);
            res.render('balanco/index', { dados, user: res.locals.user });
        } catch (error) {
            console.error('Erro ao carregar balanço financeiro:', error);
            res.status(500).send("Erro ao carregar o balanço financeiro da UGTR.");
        }
    }
};

module.exports = balancoController;