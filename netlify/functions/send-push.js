// netlify/functions/send-push.js
// Notifications immédiates envoyées depuis l'app : relances, cahier de texte, absences,
// notes, bulletins, agenda, messages, comportement.
// Réservé à l'administration et aux professeurs ; destinataires limités à LEUR école.

const { createClient } = require('@supabase/supabase-js');
const { sendToUsers } = require('../lib/push-core');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Méthode non autorisée' };
  try {
    const { requesterToken, targetIds, title, body, tag, includeAdmins } = JSON.parse(event.body || '{}');
    if (!requesterToken || !title || (!(Array.isArray(targetIds) && targetIds.length) && !includeAdmins)) return { statusCode: 400, body: 'Champs manquants' };
    const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { data: who, error } = await supabaseAdmin.auth.getUser(requesterToken);
    if (error || !who?.user) return { statusCode: 401, body: 'Non authentifié' };
    const { data: me } = await supabaseAdmin.from('profiles').select('role, school_id').eq('id', who.user.id).single();
    if (!me || !['admin', 'prof'].includes(me.role)) return { statusCode: 403, body: 'Action non autorisée' };

    // Ne garder que les destinataires de la même école (par paquets de 200)
    const wanted = [...new Set((targetIds || []).filter((x) => typeof x === 'string'))].slice(0, 3000);
    let ids = [];
    for (let i = 0; i < wanted.length; i += 200) {
      const { data: members } = await supabaseAdmin.from('profiles').select('id').in('id', wanted.slice(i, i + 200)).eq('school_id', me.school_id);
      ids = ids.concat((members || []).map((m) => m.id));
    }
    if (includeAdmins) {
      const { data: admins } = await supabaseAdmin.from('profiles').select('id').eq('school_id', me.school_id).eq('role', 'admin');
      ids = ids.concat((admins || []).map((a) => a.id).filter((id) => id !== who.user.id));
    }
    const r = await sendToUsers(supabaseAdmin, ids, { title: String(title).slice(0, 80), body: String(body || '').slice(0, 300), tag: tag || 'kampusya', url: '/' });
    return { statusCode: 200, body: JSON.stringify(r) };
  } catch (e) {
    return { statusCode: 500, body: 'Erreur serveur : ' + e.message };
  }
};
