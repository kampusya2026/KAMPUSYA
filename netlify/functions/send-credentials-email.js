// netlify/functions/send-credentials-email.js
//
// Envoie un e-mail avec les identifiants de connexion (nom d'utilisateur/e-mail
// + mot de passe) à une personne dont le compte vient d'être créé. Utilisé
// après l'import Excel en masse, uniquement pour les comptes qui ont un
// vrai e-mail renseigné (pas pour les noms d'utilisateur générés).
//
// Nécessite la variable d'environnement RESEND_API_KEY sur Netlify, et un
// domaine vérifié sur Resend (voir schema-update-delta-8, section notes).

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Méthode non autorisée' };
  }

  try {
    const { to, fullName, password, schoolName, role } = JSON.parse(event.body || '{}');
    if (!to || !fullName || !password) {
      return { statusCode: 400, body: 'Champs manquants' };
    }

    const roleLabels = { eleve: 'élève/étudiant', prof: 'professeur', parent: 'parent' };
    const roleLabel = roleLabels[role] || 'utilisateur';

    const html = `
      <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;">
        <h2 style="color:#1B2A4A;">Bienvenue sur Kampusya</h2>
        <p>Bonjour ${fullName},</p>
        <p>Un compte ${roleLabel} vient d'être créé pour vous${schoolName ? ' par ' + schoolName : ''} sur Kampusya, la plateforme de gestion scolaire.</p>
        <div style="background:#FAFAF7;border:1px solid #D8D5C9;border-radius:8px;padding:16px;margin:20px 0;">
          <p style="margin:4px 0;"><b>Adresse de connexion :</b> ${to}</p>
          <p style="margin:4px 0;"><b>Mot de passe :</b> ${password}</p>
        </div>
        <p>Connectez-vous sur <a href="https://kampusya.net/" style="color:#C9952C;">kampusya.net</a> avec ces identifiants.</p>
        <p style="color:#6B6B63;font-size:13px;margin-top:24px;">Pour votre sécurité, nous vous conseillons de changer ce mot de passe après votre première connexion (menu ⋮ → "Changer mon mot de passe").</p>
      </div>
    `;

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + process.env.RESEND_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: 'Kampusya <no-reply@kampusya.site>',
        to: [to],
        subject: 'Vos identifiants de connexion Kampusya',
        html,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      return { statusCode: 502, body: 'Erreur Resend : ' + errText };
    }

    return { statusCode: 200, body: JSON.stringify({ ok: true }) };
  } catch (e) {
    return { statusCode: 500, body: 'Erreur serveur : ' + e.message };
  }
};
