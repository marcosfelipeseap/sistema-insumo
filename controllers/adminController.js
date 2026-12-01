const supabase = require('../config/db');

const LOCAIS_VALIDOS = ['SEDE', 'COMPLEXO', 'REGIONAL'];

exports.listarUsuarios = async (req, res) => {
    const { data: usuarios, error } = await supabase
        .schema('insumo')
        .from('usuarios')
        .select('*')
        .order('created_at', { ascending: false });

    res.render('admin/usuarios', { usuarios: usuarios || [] });
};

exports.alterarStatus = async (req, res) => {
    const { status } = req.body;
    await supabase.schema('insumo').from('usuarios').update({ status }).eq('id', req.params.id);
    res.redirect('/admin/usuarios');
};

exports.promover = async (req, res) => {
    const { cargo } = req.body;
    const updateData = { cargo };

    if (cargo === 'Monitor') {
        const { data: atual } = await supabase
            .schema('insumo')
            .from('usuarios')
            .select('locais_acesso')
            .eq('id', req.params.id)
            .single();

        if (!atual || !Array.isArray(atual.locais_acesso) || atual.locais_acesso.length === 0) {
            updateData.locais_acesso = ['COMPLEXO'];
        }
    }

    await supabase.schema('insumo').from('usuarios').update(updateData).eq('id', req.params.id);
    res.redirect('/admin/usuarios');
};

exports.alterarLocais = async (req, res) => {
    const raw = req.body.locais_acesso;
    const lista = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    const locaisLimpos = [...new Set(
        lista
            .map(l => String(l).trim().toUpperCase())
            .filter(l => LOCAIS_VALIDOS.includes(l))
    )];

    await supabase
        .schema('insumo')
        .from('usuarios')
        .update({ locais_acesso: locaisLimpos })
        .eq('id', req.params.id);

    res.redirect('/admin/usuarios');
};

exports.excluir = async (req, res) => {
    await supabase.schema('insumo').from('usuarios').delete().eq('id', req.params.id);
    res.redirect('/admin/usuarios');
};