// netlify/lib/push-core.js
// Envoi de notifications sur téléphone (Web Push, gratuit) à une liste de comptes.
// Clés VAPID dans les variables Netlify : VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY.

const webpush = require('web-push');

let configured = false;
function configure() {
  if (configured) return true;
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return false;
  webpush.setVapidDetails('mailto:info@kampusya.site', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  configured = true;
  return true;
}

// Renvoie { devices, users } : nombre de téléphones et de personnes atteints
async function sendToUsers(supabaseAdmin, userIds, payload) {
  if (!configure()) throw new Error('Clés VAPID manquantes dans Netlify');
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (!ids.length) return { devices: 0, users: 0 };
  const { data: subs } = await supabaseAdmin.from('push_subscriptions').select('id, user_id, subscription').in('user_id', ids);
  let devices = 0; const reached = new Set();
  for (const s of subs || []) {
    try {
      await webpush.sendNotification(s.subscription, JSON.stringify(payload), { TTL: 60 * 60 * 24 * 3 });
      devices++; reached.add(s.user_id);
    } catch (e) {
      // Abonnement expiré (téléphone changé, notifications désactivées) : on le retire
      if (e.statusCode === 404 || e.statusCode === 410) await supabaseAdmin.from('push_subscriptions').delete().eq('id', s.id);
    }
  }
  return { devices, users: reached.size };
}

module.exports = { sendToUsers };
