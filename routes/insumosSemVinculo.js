// routes/insumosSemVinculo.js
const express = require('express');
const router = express.Router();
const insumoSemVinculoController = require('../controllers/insumoSemVinculoController');
const { requireRoleAcoes, requireAdmin } = require('../middlewares/auth');
const multer = require('multer');
const fs = require('fs');
const path = require('path');

// Configuração do Multer para salvar os PDFs de ajuste em public/uploads/ajustes/
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const dir = path.join(__dirname, '../public/uploads/ajustes');
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        cb(null, dir);
    },
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname);
        cb(null, 'doc-sv-' + Date.now() + '-' + Math.round(Math.random() * 1E9) + ext);
    }
});
const upload = multer({ storage });

router.get('/', insumoSemVinculoController.index);
router.get('/outros', insumoSemVinculoController.outros);
router.get('/historico', insumoSemVinculoController.historico);
router.get('/comprovante/:loteId', insumoSemVinculoController.comprovante);
router.get('/:id/detalhes', insumoSemVinculoController.detalhes);

router.post('/criar', insumoSemVinculoController.criar);
router.post('/entrada/lote', insumoSemVinculoController.registrarEntradaLote);
router.post('/saida/lote', insumoSemVinculoController.registrarSaidaLote);

// Rotas de Grupos de Análise (somente Admin)
router.post('/grupos/criar', requireAdmin, insumoSemVinculoController.criarGrupo);
router.post('/grupos/:grupoId/editar', requireAdmin, insumoSemVinculoController.editarGrupo);
router.post('/grupos/:grupoId/excluir', requireAdmin, insumoSemVinculoController.excluirGrupo);

// Rotas de Histórico de Preços e Referências por Data (somente Admin)
router.post('/:id/precos/criar', requireAdmin, insumoSemVinculoController.criarPrecoHistorico);
router.post('/:id/precos/:precoId/editar', requireAdmin, insumoSemVinculoController.editarPrecoHistorico);
router.post('/:id/precos/:precoId/excluir', requireAdmin, insumoSemVinculoController.excluirPrecoHistorico);

router.post('/:id/editar', insumoSemVinculoController.editar);
router.post('/:id/ajustar', requireRoleAcoes, upload.single('documento'), insumoSemVinculoController.ajustarEstoque);
router.post('/:id/excluir', requireAdmin, insumoSemVinculoController.excluir);

module.exports = router;