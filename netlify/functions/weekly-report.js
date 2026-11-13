// netlify/functions/weekly-report.js
//
// Tâche programmée : chaque lundi à 7h00 (heure d'Abidjan = UTC), envoie le
// « Rapport du lundi » au directeur de chaque école active ou en essai.
// Planification déclarée dans netlify.toml ([functions."weekly-report"]).

const { createClient } = require('@supabase/supabase-js');
const { sendReportForSchool } = require('../lib/weekly-report-core');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

exports.handler = async () => {
  const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { data: schools, error } = await supabaseAdmin
    .from('schools').select('id, name, year, contact, status').in('status', ['actif', 'essai']);
  if (error) {
    console.error('weekly-report : lecture des écoles impossible', error.message);
    return { statusCode: 500 };
  }
  const results = [];
  for (const school of schools || []) {
    try {
      const r = await sendReportForSchool(supabaseAdmin, school);
      results.push({ school: school.name, ...r });
    } catch (e) {
      results.push({ school: school.name, sent: false, reason: e.message });
    }
    await wait(600); // Resend : 2 envois par seconde maximum
  }
  console.log('weekly-report', JSON.stringify(results));
  return { statusCode: 200 };
};
