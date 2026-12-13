// netlify/lib/weekly-report-core.js
//
// Moteur du « Rapport du lundi » : calcule, pour une école, le résumé de la
// semaine écoulée (absences, impayés, notes non saisies) et fabrique l'e-mail.
// Utilisé par :
//   - weekly-report.js          (tâche programmée, chaque lundi)
//   - send-weekly-report-now.js (bouton « Recevoir un aperçu maintenant »)
// Ce fichier n'est pas une fonction Netlify (il est hors de netlify/functions).

const GENERATED_DOMAIN = '@login.kampusya.site';

function isoDay(d) { return d.toISOString().slice(0, 10); }
function fcfa(n) { return Math.round(n || 0).toLocaleString('fr-FR').replace(/ | /g, ' ') + ' F'; }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function frDate(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' });
}

// Semaine écoulée : du lundi précédent au dimanche (veille du rapport)
function lastWeekRange(now) {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dow = (today.getUTCDay() + 6) % 7; // 0 = lundi
  const thisMonday = new Date(today); thisMonday.setUTCDate(today.getUTCDate() - dow);
  const start = new Date(thisMonday); start.setUTCDate(thisMonday.getUTCDate() - 7);
  const end = new Date(thisMonday); end.setUTCDate(thisMonday.getUTCDate() - 1);
  return { start: isoDay(start), end: isoDay(end), today: isoDay(today) };
}

function computeReport(data, school, now = new Date()) {
  const range = lastWeekRange(now);
  const year = school.year || (data.school && data.school.year) || '';
  const students = data.students || [];
  const classes = data.classes || [];
  const subjects = data.subjects || [];
  const profs = data.profs || [];
  const className = (id) => (classes.find((c) => c.id === id) || {}).name || '—';
  const subjectName = (id) => (subjects.find((s) => s.id === id) || {}).name || '—';
  const studentById = Object.fromEntries(students.map((s) => [s.id, s]));

  // ---------- 1. ABSENCES DE LA SEMAINE ----------
  const recs = (data.attendance || []).filter((a) => a.date >= range.start && a.date <= range.end);
  let nbAbs = 0, nbRet = 0, heures = 0;
  const perStudent = {}; const perClass = {};
  recs.forEach((r) => {
    Object.entries(r.statuses || {}).forEach(([sid, st]) => {
      if (st !== 'absent' && st !== 'retard') return;
      if (!studentById[sid]) return;
      const ps = (perStudent[sid] = perStudent[sid] || { abs: 0, ret: 0, h: 0 });
      const pc = (perClass[r.classId] = perClass[r.classId] || { abs: 0, ret: 0 });
      if (st === 'absent') { nbAbs++; ps.abs++; pc.abs++; const h = Number(r.duree) || 1; heures += h; ps.h += h; }
      else { nbRet++; ps.ret++; pc.ret++; }
    });
  });
  const topAbsents = Object.entries(perStudent)
    .filter(([, v]) => v.abs >= 2)
    .sort((a, b) => b[1].abs - a[1].abs || b[1].h - a[1].h)
    .slice(0, 8)
    .map(([sid, v]) => ({ name: studentById[sid].name, classe: className(studentById[sid].classId), abs: v.abs, ret: v.ret, h: v.h }));

  // ---------- 2. IMPAYÉS ----------
  const fin = data.finance || {};
  const pays = (fin.paiementsScolarite || []).filter((p) => !p.annule && (!year || p.year === year));
  const paidFor = (sid) => pays.filter((p) => p.studentId === sid).reduce((s, p) => s + (Number(p.montant) || 0), 0);
  const tranchesFor = (cid) => (fin.tranches || []).filter((t) => t.classId === cid && (!year || t.year === year)).sort((a, b) => a.ordre - b.ordre);
  const scolFor = (sid) => (fin.scolarite || []).find((s) => s.studentId === sid && (!year || s.year === year));
  let totalAttendu = 0, totalEncaisse = 0, encaisseSemaine = 0;
  const retards = [];
  students.forEach((stu) => {
    const tr = tranchesFor(stu.classId);
    const sc = scolFor(stu.id);
    const du = tr.length ? tr.reduce((s, t) => s + (Number(t.montant) || 0), 0) : (sc ? Number(sc.fraisTotal) || 0 : 0);
    const paye = paidFor(stu.id);
    totalAttendu += du; totalEncaisse += paye;
    // Montant exigible à ce jour (échéances dépassées) non couvert
    let exigible = 0;
    if (tr.length) exigible = tr.filter((t) => t.echeance && t.echeance < range.today).reduce((s, t) => s + (Number(t.montant) || 0), 0);
    else if (sc && sc.echeance && sc.echeance < range.today) exigible = du;
    const enRetard = exigible - paye;
    if (enRetard > 0) retards.push({ name: stu.name, classe: className(stu.classId), montant: enRetard, reste: Math.max(du - paye, 0) });
  });
  pays.forEach((p) => { if (p.date >= range.start && p.date <= range.end) encaisseSemaine += Number(p.montant) || 0; });
  retards.sort((a, b) => b.montant - a.montant);
  const totalRetard = retards.reduce((s, r) => s + r.montant, 0);

  // ---------- 3. NOTES NON SAISIES ----------
  const grades = data.grades || [];
  const missing = [];
  (data.evals || []).forEach((ev) => {
    if (!ev.date || ev.date > range.today) return;
    const classStudents = students.filter((s) => s.classId === ev.classId);
    if (!classStudents.length) return;
    const nbManquantes = classStudents.filter((s) => {
      const g = grades.find((x) => x.evalId === ev.id && x.studentId === s.id);
      return !(g && ((g.value !== undefined && g.value !== null && g.value !== '') || g.justification));
    }).length;
    if (!nbManquantes) return;
    const prof = profs.find((p) => (p.classIds || []).includes(ev.classId) && (p.subjectIds || []).includes(ev.subjectId));
    missing.push({ prof: prof ? prof.name : 'Non attribué', classe: className(ev.classId), matiere: subjectName(ev.subjectId),
      label: ev.label, date: ev.date, manquantes: nbManquantes, effectif: classStudents.length });
  });
  missing.sort((a, b) => a.prof.localeCompare(b.prof) || a.date.localeCompare(b.date));
  const profsConcernes = [...new Set(missing.map((m) => m.prof))];

  // Appels non faits : cours prévus à l'emploi du temps sans appel enregistré
  const DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
  let coursPrevus = 0, appelsManquants = 0;
  const sched = data.schedule || [];
  for (let i = 0; i < 6; i++) {
    const d = new Date(range.start + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + i);
    const day = isoDay(d);
    sched.filter((sl) => sl.day === DAYS[i]).forEach((sl) => {
      coursPrevus++;
      const done = (data.attendance || []).some((a) => a.date === day && a.classId === sl.classId && (!sl.subjectId || a.subjectId === sl.subjectId));
      if (!done) appelsManquants++;
    });
  }

  // Semaine sans aucun appel enregistré (vacances, fermeture) : on ne compte pas d'appels manquants
  if (!recs.length) appelsManquants = 0;

  return {
    range, schoolName: school.name || (data.school && data.school.name) || 'Votre établissement',
    effectif: students.length,
    absences: { nbAbs, nbRet, heures, topAbsents, perClass: Object.entries(perClass).map(([cid, v]) => ({ classe: className(cid), ...v })).sort((a, b) => b.abs - a.abs).slice(0, 6) },
    finances: { totalAttendu, totalEncaisse, encaisseSemaine, totalRetard, nbRetard: retards.length, top: retards.slice(0, 8) },
    notes: { missing: missing.slice(0, 15), total: missing.length, profsConcernes },
    appels: { coursPrevus, appelsManquants },
  };
}

// Empêche les messageries (Apple Mail, Gmail) de transformer les dates en liens
const noLink = (t) => String(t).replace(/ /g, '&#8203; ');

function buildEmail(r) {
  const card = (n, l, color) => `<td style="padding:5px;width:50%;"><div style="background:#FAFAF7;border:1px solid #E6E2D6;border-radius:8px;padding:12px 8px;text-align:center;">
    <div style="font-size:${String(n).length > 10 ? 17 : 20}px;font-weight:700;color:${color};white-space:nowrap;">${n}</div><div style="font-size:11.5px;color:#6B6B63;margin-top:2px;">${l}</div></div></td>`;
  const h2 = (t, color) => `<h2 style="font-size:15px;color:${color};margin:26px 0 8px;padding-bottom:6px;border-bottom:2px solid ${color};">${t}</h2>`;
  const table = (heads, rows) => `<table style="width:100%;border-collapse:collapse;font-size:13px;">
    <tr>${heads.map((h, i) => `<th style="text-align:${i ? 'right' : 'left'};padding:6px 4px;color:#6B6B63;font-weight:600;font-size:11.5px;border-bottom:1px solid #E6E2D6;">${h}</th>`).join('')}</tr>
    ${rows.map((row) => `<tr>${row.map((c, i) => `<td style="text-align:${i ? 'right' : 'left'};padding:6px 4px;border-bottom:1px solid #F0EDE4;color:#1B2A4A;">${c}</td>`).join('')}</tr>`).join('')}</table>`;
  const ok = (t) => `<p style="font-size:13px;color:#2F6B4F;margin:6px 0;">✓ ${t}</p>`;

  const a = r.absences, f = r.finances, n = r.notes;
  // Points d'attention en tête : ce qui coince, en une phrase chacun
  const alerts = [];
  if (a.topAbsents.length) alerts.push(`${a.topAbsents.length} élève(s) absent(s) 2 fois ou plus cette semaine`);
  if (f.nbRetard) alerts.push(`${f.nbRetard} élève(s) en retard de paiement, ${fcfa(f.totalRetard)} à recouvrer`);
  if (n.total) alerts.push(`${n.total} évaluation(s) avec des notes non saisies (${n.profsConcernes.length} enseignant(s))`);
  if (r.appels.appelsManquants) alerts.push(`${r.appels.appelsManquants} appel(s) non fait(s) sur ${r.appels.coursPrevus} cours prévus`);

  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="format-detection" content="telephone=no,date=no,address=no,email=no"><meta name="x-apple-disable-message-reformatting"></head><body style="margin:0;background:#F4F1E8;">
<div style="max-width:620px;margin:0 auto;padding:20px 12px;font-family:Arial,Helvetica,sans-serif;">
 <div style="background:#1B2A4A;color:#fff;border-radius:12px 12px 0 0;padding:20px 22px;">
  <div style="font-size:12px;letter-spacing:.08em;color:#C9952C;font-weight:700;">RAPPORT DU LUNDI</div>
  <div style="font-size:20px;font-weight:700;margin-top:4px;">${esc(r.schoolName)}</div>
  <div style="font-size:13px;color:#C9CFDB;margin-top:4px;">Semaine du ${frDate(r.range.start)} au ${frDate(r.range.end)}</div>
 </div>
 <div style="background:#fff;border-radius:0 0 12px 12px;padding:18px 22px 24px;">
  <div style="background:${alerts.length ? '#FBF1DE' : '#E3F0E8'};border-radius:8px;padding:12px 14px;margin-bottom:8px;">
   <div style="font-weight:700;font-size:13.5px;color:${alerts.length ? '#A87820' : '#2F6B4F'};margin-bottom:${alerts.length ? '6px' : '0'};">${alerts.length ? 'Points d\'attention' : 'Rien à signaler cette semaine'}</div>
   ${alerts.map((t) => `<div style="font-size:13px;color:#1B2A4A;margin:3px 0;">• ${t}</div>`).join('')}
  </div>

  ${h2('Absences et retards', '#B23A33')}
  <table style="width:100%;border-collapse:collapse;"><tr>${card(a.nbAbs, 'absences', '#B23A33')}${card(a.nbRet, 'retards', '#A87820')}</tr><tr>${card(a.heures, 'heures manquées', '#1B2A4A')}${card(r.appels.appelsManquants, 'appels non faits', '#6B6B63')}</tr></table>
  ${a.topAbsents.length ? '<p style="font-size:12.5px;color:#6B6B63;margin:10px 0 4px;">Élèves à suivre (2 absences ou plus) :</p>' + table(['Élève', 'Classe', 'Absences', 'Heures'], a.topAbsents.map((s) => [esc(s.name), esc(s.classe), s.abs, s.h])) : ok('Aucun élève avec 2 absences ou plus.')}

  ${h2('Scolarité et impayés', '#2F6B4F')}
  <table style="width:100%;border-collapse:collapse;"><tr>${card(fcfa(f.encaisseSemaine), 'encaissé cette semaine', '#2F6B4F')}${card(fcfa(f.totalEncaisse), 'encaissé sur l\'année', '#1B2A4A')}</tr><tr>${card(fcfa(f.totalRetard), 'en retard', '#B23A33')}${card(f.nbRetard, 'élèves en retard', '#B23A33')}</tr></table>
  ${f.top.length ? '<p style="font-size:12.5px;color:#6B6B63;margin:10px 0 4px;">Plus gros retards :</p>' + table(['Élève', 'Classe', 'En retard', 'Reste total'], f.top.map((s) => [esc(s.name), esc(s.classe), fcfa(s.montant), fcfa(s.reste)])) : ok('Aucun retard de paiement.')}

  ${h2('Notes non saisies', '#C9952C')}
  ${n.missing.length ? n.missing.map((m) => `<div style="border:1px solid #E6E2D6;border-left:4px solid #C9952C;border-radius:8px;padding:10px 12px;margin:8px 0;background:#FDFCF8;">
    <table style="width:100%;border-collapse:collapse;"><tr>
     <td style="font-size:14px;font-weight:700;color:#1B2A4A;">${esc(m.prof)}</td>
     <td style="text-align:right;font-size:12px;font-weight:700;color:#B23A33;white-space:nowrap;">${m.manquantes} / ${m.effectif} manquante(s)</td>
    </tr></table>
    <div style="font-size:12.5px;color:#1B2A4A;margin-top:3px;">${esc(m.classe)} · ${esc(m.matiere)}</div>
    <div style="font-size:12px;color:#6B6B63;margin-top:2px;">${esc(m.label)} · ${noLink(frDate(m.date))}</div>
   </div>`).join('')
    + (n.total > n.missing.length ? `<p style="font-size:12px;color:#6B6B63;">… et ${n.total - n.missing.length} autre(s) dans la plateforme.</p>` : '')
    : ok('Toutes les notes des évaluations passées sont saisies.')}

  <div style="text-align:center;margin-top:28px;">
   <a href="https://kampusya.net/" style="display:inline-block;background:#C9952C;color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:8px;">Ouvrir Kampusya</a>
  </div>
 </div>
 <p style="font-size:11px;color:#8A877C;text-align:center;margin-top:14px;line-height:1.5;">Rapport envoyé automatiquement chaque lundi par Kampusya.<br>Pour changer les destinataires ou désactiver ce rapport : Tableau de bord, section « Rapport du lundi ».</p>
</div></body></html>`;

  const subject = `Rapport du lundi : ${r.schoolName} (${alerts.length ? alerts.length + ' point(s) d\'attention' : 'rien à signaler'})`;
  return { subject, html };
}

// Destinataires : ceux réglés par l'école, sinon les admins ayant un vrai e-mail
async function resolveRecipients(supabaseAdmin, schoolId, data, school) {
  const settings = data.reportSettings || {};
  const valid = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && !e.toLowerCase().endsWith(GENERATED_DOMAIN);
  let list = (settings.emails || []).map((e) => String(e).trim()).filter(valid);
  if (!list.length) {
    const { data: admins } = await supabaseAdmin.from('profiles').select('email').eq('school_id', schoolId).eq('role', 'admin');
    list = (admins || []).map((a) => (a.email || '').trim()).filter(valid);
    if (!list.length && school.contact && valid(school.contact.trim())) list = [school.contact.trim()];
  }
  return [...new Set(list.map((e) => e.toLowerCase()))].slice(0, 10);
}

async function sendEmail(to, subject, html) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'Kampusya <no-reply@kampusya.site>', to, subject, html }),
  });
  if (!res.ok) throw new Error('Resend : ' + (await res.text()));
  return true;
}

// Prépare et envoie le rapport d'une école. Renvoie { sent, to, reason }
async function sendReportForSchool(supabaseAdmin, school, opts = {}) {
  const { data: row } = await supabaseAdmin.from('school_data').select('data').eq('school_id', school.id).maybeSingle();
  const data = (row && row.data) || {};
  const settings = data.reportSettings || {};
  if (!opts.force && settings.enabled === false) return { sent: false, reason: 'désactivé' };
  if (!(data.students || []).length) return { sent: false, reason: 'aucun élève' };
  const to = opts.to && opts.to.length ? opts.to : await resolveRecipients(supabaseAdmin, school.id, data, school);
  if (!to.length) return { sent: false, reason: 'aucun destinataire' };
  const report = computeReport(data, school, opts.now || new Date());
  const { subject, html } = buildEmail(report);
  await sendEmail(to, (opts.preview ? '[Aperçu] ' : '') + subject, html);
  return { sent: true, to };
}

module.exports = { computeReport, buildEmail, resolveRecipients, sendReportForSchool, lastWeekRange };
