// netlify/functions/backup-daily.js
//
// Sauvegarde automatique quotidienne. Programmée dans netlify.toml
// (schedule = "0 3 * * *" — tous les jours à 3h00 UTC).
//
// Récupère l'ensemble des données (écoles, blocs pédagogiques, comptes,
// paiements), les regroupe dans un seul fichier JSON horodaté, et le
// dépose dans le stockage Supabase (bucket privé "backups"). Conserve
// les 14 dernières sauvegardes, supprime les plus anciennes.

const { createClient } = require('@supabase/supabase-js');

const RETENTION_DAYS = 14;

exports.handler = async () => {
  try {
    const supabaseAdmin = createClient(
      process.env.SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );

    const [{ data: schools }, { data: schoolData }, { data: profiles }, { data: payments }] = await Promise.all([
      supabaseAdmin.from('schools').select('*'),
      supabaseAdmin.from('school_data').select('*'),
      supabaseAdmin.from('profiles').select('id, school_id, role, full_name, email, created_at'),
      supabaseAdmin.from('payments').select('*'),
    ]);

    const backup = {
      generated_at: new Date().toISOString(),
      schools: schools || [],
      school_data: schoolData || [],
      profiles: profiles || [],
      payments: payments || [],
    };

    const dateStr = new Date().toISOString().slice(0, 10);
    const fileName = `backup-${dateStr}.json`;
    const fileBuffer = Buffer.from(JSON.stringify(backup), 'utf-8');

    const { error: uploadError } = await supabaseAdmin.storage
      .from('backups')
      .upload(fileName, fileBuffer, { contentType: 'application/json', upsert: true });

    if (uploadError) {
      console.error('Erreur upload sauvegarde :', uploadError.message);
      return { statusCode: 500, body: 'Erreur upload : ' + uploadError.message };
    }

    // Nettoyage : supprime les sauvegardes plus vieilles que RETENTION_DAYS
    const { data: existingFiles } = await supabaseAdmin.storage.from('backups').list('', { limit: 200 });
    if (existingFiles && existingFiles.length) {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - RETENTION_DAYS);
      const toDelete = existingFiles
        .filter(f => {
          const m = f.name.match(/backup-(\d{4}-\d{2}-\d{2})\.json/);
          if (!m) return false;
          return new Date(m[1]) < cutoff;
        })
        .map(f => f.name);
      if (toDelete.length) {
        await supabaseAdmin.storage.from('backups').remove(toDelete);
      }
    }

    console.log(`Sauvegarde ${fileName} créée — ${(schools||[]).length} écoles, ${(schoolData||[]).length} blocs de données.`);
    return { statusCode: 200, body: JSON.stringify({ ok: true, file: fileName }) };
  } catch (e) {
    console.error('Erreur sauvegarde quotidienne :', e.message);
    return { statusCode: 500, body: 'Erreur : ' + e.message };
  }
};
