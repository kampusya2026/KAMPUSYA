// netlify/functions/send-weekly-report-now.js
//
// Bouton « Recevoir un aperçu maintenant » : l'admin d'une école reçoit tout de
// suite le rapport de la semaine écoulée, pour vérifier son contenu.

const { createClient } = require('@supabase/supabase-js');
const { sendReportForSchool } = require('../lib/weekly-report-core');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Méthode non autorisée' };
  try {
    const { schoolId, requesterToken } = JSON.parse(event.body || '{}');
    if (!schoolId || !requesterToken) return { statusCode: 400, body: 'Champs manquants' };

    const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { data: requesterData, error: authError } = await supabaseAdmin.auth.getUser(requesterToken);
    if (authError || !requesterData?.user) return { statusCode: 401, body: 'Non authentifié' };

    const { data: profile } = await supabaseAdmin.from('profiles').select('role, school_id').eq('id', requesterData.user.id).single();
    const allowed = profile?.role === 'super_admin' || (profile?.role === 'admin' && profile.school_id === schoolId);
    if (!allowed) return { statusCode: 403, body: 'Action interdite pour ce compte' };

    const { data: school } = await supabaseAdmin.from('schools').select('id, name, year, contact').eq('id', schoolId).single();
    if (!school) return { statusCode: 404, body: 'École introuvable' };

    const r = await sendReportForSchool(supabaseAdmin, school, { force: true, preview: true });
    if (!r.sent) return { statusCode: 400, body: 'Rapport non envoyé : ' + r.reason };
    return { statusCode: 200, body: JSON.stringify(r) };
  } catch (e) {
    return { statusCode: 500, body: 'Erreur serveur : ' + e.message };
  }
};
