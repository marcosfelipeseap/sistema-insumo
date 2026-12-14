// middlewares/auth.js

const requireLogin = (req, res, next) => {
    if (!req.session.user) {
        return res.redirect('/login');
    }

    // Restringe o cargo Monitor ao Seu(s) Almoxarifado(s), Outro(s) Almoxarifado(s), Histórico de Estoque, Perfil e Logout
    if (req.session.user.cargo === 'Monitor') {
        const url = req.originalUrl || '';
        const rotaPermitida =
            url.startsWith('/insumos-sem-vinculo') ||
            url.startsWith('/perfil') ||
            url.startsWith('/logout');

        if (!rotaPermitida) {
            return res.redirect('/insumos-sem-vinculo');
        }
    }

    next();
};

const requireAdmin = (req, res, next) => {
    if (!req.session.user || req.session.user.cargo !== 'admin') {
        return res.status(403).send(`
            <script>
                alert('Acesso negado. Apenas administradores podem acessar esta área.');
                window.history.back();
            </script>
        `);
    }
    next();
};

const requireRoleAcoes = (req, res, next) => {
    const cargo = req.session.user ? req.session.user.cargo : null;

    // Bloqueia ações críticas (como edição, deleção e ajustes) para Monitores, Solicitantes e usuários comuns
    // Coordenador e Admin passam direto
    if (cargo === 'Monitor' || cargo === 'solicitante' || cargo === 'usuario' || !cargo) {
        return res.status(403).send(`
            <script>
                alert('Acesso negado. Apenas Coordenadores ou Administradores podem realizar esta ação.');
                window.history.back();
            </script>
        `);
    }
    next();
};

module.exports = { requireLogin, requireAdmin, requireRoleAcoes };