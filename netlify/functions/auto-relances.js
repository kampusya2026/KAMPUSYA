// netlify/functions/auto-relances.js
// Tâche programmée, chaque jour à 8h (Abidjan) : relances automatiques de scolarité.
//  - 3 jours avant une échéance encore impayée : rappel
//  - le lendemain de l'échéance si impayé, puis chaque semaine : 4 relances au plus
// Destinataires : les parents liés à l'élève et l'élève lui-même.
// Elle envoie aussi un rappel la veille des événements de l'agenda (réunions, rendez-vous…).
// Chaque relance n'est envoyée qu'une fois (journal relance_log).

const { createClient } = require('@supabase/supabase-js');
const { sendToUsers } = require('../lib/push-core');

const DAY = 86400000;
const fcfa = (n) => Math.round(n || 0).toLocaleString('fr-FR').replace(/ | /g, ' ') + ' F';
const frDate = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' });

function dueItems(stu, data, year) {
  const fin = data.finance || {};
  const paid = (fin.paiementsScolarite || []).filter((p) => p.studentId === stu.id && !p.annule && (!year || p.year === year))
    .reduce((s, p) => s + (Number(p.montant) || 0), 0);
  const tranches = (fin.tranches || []).filter((t) => t.classId === stu.classId && (!year || t.year === year)).sort((a, b) => (a.ordre || 0) - (b.ordre || 0));
  const items = [];
  if (tranches.length) {
    let cumul = 0;
    for (const t of tranches) {
      const debut = cumul; cumul += Number(t.montant) || 0;
      const reste = Math.min(Number(t.montant) || 0, Math.max(0, cumul - Math.max(paid, debut)));
      if (reste > 0 && t.echeance) items.push({ key: t.id || t.label, label: t.label || 'Tranche', echeance: t.echeance, reste });
    }
  } else {
    const sc = (fin.scolarite || []).find((s) => s.studentId === stu.id && (!year || s.year === year));
    if (sc && sc.echeance) { const reste = (Number(sc.fraisTotal) || 0) - paid; if (reste > 0) items.push({ key: 'total', label: 'Scolarité', echeance: sc.echeance, reste }); }
  }
  return items;
}

function stepFor(echeance, today) {
  const diff = Math.round((Date.parse(today) - Date.parse(echeance)) / DAY); // > 0 : échéance dépassée
  if (diff >= -3 && diff <= -1) return 'avant';
  if (diff >= 1) return 'r' + Math.min(4, Math.floor((diff - 1) / 7) + 1);
  return null;
}

exports.handler = async () => {
  const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const today = new Date().toISOString().slice(0, 10);
  const { data: schools, error } = await supabaseAdmin.from('schools').select('id, name, year, status').in('status', ['actif', 'essai']);
  if (error) { console.error('auto-relances', error.message); return { statusCode: 500 }; }
  const summary = [];
  for (const school of schools || []) {
    try {
      const { data: row } = await supabaseAdmin.from('school_data').select('data').eq('school_id', school.id).maybeSingle();
      const data = (row && row.data) || {};
      if (data.finance && data.finance.autoRelance && data.finance.autoRelance.enabled === false) { summary.push({ school: school.name, skipped: 'désactivé' }); continue; }
      const year = school.year || (data.school && data.school.year) || '';
      let sent = 0;
      for (const stu of data.students || []) {
        for (const it of dueItems(stu, data, year)) {
          const step = stepFor(it.echeance, today);
          if (!step) continue;
          // Réserve la relance dans le journal ; si elle existe déjà, on ne renvoie rien
          const { data: ins } = await supabaseAdmin.from('relance_log')
            .upsert({ school_id: school.id, student_id: stu.id, student_name: stu.name, tranche_key: String(it.key), step, montant: it.reste },
              { onConflict: 'school_id,student_id,tranche_key,step', ignoreDuplicates: true }).select('id');
          if (!ins || !ins.length) continue;
          const parents = (data.parents || []).filter((p) => (p.studentIds || []).includes(stu.id)).map((p) => p.id);
          const title = step === 'avant' ? 'Rappel de paiement · ' + school.name : 'Scolarité en retard · ' + school.name;
          const body = step === 'avant'
            ? it.label + ' de ' + stu.name + ' : ' + fcfa(it.reste) + ' à régler avant le ' + frDate(it.echeance) + '.'
            : 'Il reste ' + fcfa(it.reste) + ' à régler pour ' + stu.name + ' (' + it.label + ', échéance du ' + frDate(it.echeance) + '). Merci de passer à l\'économat.';
          try {
            const r = await sendToUsers(supabaseAdmin, [...parents, stu.id], { title, body, tag: 'relance-' + stu.id, url: '/' });
            await supabaseAdmin.from('relance_log').update({ recipients: r.devices }).eq('id', ins[0].id);
            sent++;
          } catch (e) { console.error('envoi', school.name, stu.name, e.message); }
        }
      }
      // Rappel la veille des événements de l'agenda
      const tomorrow = new Date(Date.parse(today) + DAY).toISOString().slice(0, 10);
      let rappels = 0;
      for (const ev of data.events || []) {
        if (ev.date !== tomorrow) continue;
        const { data: ins } = await supabaseAdmin.from('relance_log')
          .upsert({ school_id: school.id, student_id: '-', student_name: ev.title, tranche_key: 'event:' + ev.id, step: 'veille' },
            { onConflict: 'school_id,student_id,tranche_key,step', ignoreDuplicates: true }).select('id');
        if (!ins || !ins.length) continue;
        const aud = ev.audience || [];
        const inClass = (cid) => !ev.classId || cid === ev.classId;
        const ids = [];
        if (ev.recipientId) {
          ids.push(ev.recipientId);
          if (ev.recipientType === 'eleve') (data.parents || []).filter((p) => (p.studentIds || []).includes(ev.recipientId)).forEach((p) => ids.push(p.id));
        }
        if (aud.includes('profs')) (data.profs || []).filter((p) => !ev.classId || (p.classIds || []).includes(ev.classId)).forEach((p) => ids.push(p.id));
        if (aud.includes('eleves')) (data.students || []).filter((s) => inClass(s.classId)).forEach((s) => ids.push(s.id));
        if (aud.includes('parents')) (data.parents || []).filter((p) => (p.studentIds || []).some((sid) => { const s = (data.students || []).find((x) => x.id === sid); return s && inClass(s.classId); })).forEach((p) => ids.push(p.id));
        try {
          const r = await sendToUsers(supabaseAdmin, ids, { title: (ev.recipientId ? 'Rendez-vous demain · ' : 'Demain · ') + ev.title, body: school.name + ', le ' + frDate(ev.date) + (ev.time ? ' à ' + ev.time.replace(':', 'h') : '') + '.' + (ev.description ? ' ' + ev.description.slice(0, 140) : ''), tag: 'event-' + ev.id, url: '/' });
          await supabaseAdmin.from('relance_log').update({ recipients: r.devices }).eq('id', ins[0].id);
          rappels++;
        } catch (e) { console.error('rappel', school.name, ev.title, e.message); }
      }
      summary.push({ school: school.name, relances: sent, rappels });
    } catch (e) { summary.push({ school: school.name, error: e.message }); }
  }
  console.log('auto-relances', today, JSON.stringify(summary));
  return { statusCode: 200 };
};
