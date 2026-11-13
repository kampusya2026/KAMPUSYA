// netlify/functions/keep-supabase-awake.js
//
// Empêche la mise en pause automatique de Supabase (offre gratuite) :
// Supabase met en pause un projet qui ne reçoit pas assez de requêtes en 7 jours.
// Cette tâche programmée envoie deux fois par jour quelques vraies requêtes
// (base de données + authentification), ce qui suffit à garder le projet actif.
// Elle ne modifie aucune donnée.

const { createClient } = require('@supabase/supabase-js');

exports.handler = async () => {
  const started = Date.now();
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const report = {};
  try {
    const { count: schools, error: e1 } = await supabase.from('schools').select('id', { count: 'exact', head: true });
    report.schools = e1 ? 'erreur : ' + e1.message : schools;

    const { count: profiles, error: e2 } = await supabase.from('profiles').select('id', { count: 'exact', head: true });
    report.profiles = e2 ? 'erreur : ' + e2.message : profiles;

    const { error: e3 } = await supabase.from('school_data').select('school_id').limit(1);
    report.school_data = e3 ? 'erreur : ' + e3.message : 'ok';

    const { error: e4 } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1 });
    report.auth = e4 ? 'erreur : ' + e4.message : 'ok';
  } catch (e) {
    report.fatal = e.message;
  }
  report.ms = Date.now() - started;
  console.log('keep-supabase-awake', JSON.stringify(report));
  return { statusCode: 200 };
};
