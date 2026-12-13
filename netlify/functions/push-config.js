// netlify/functions/push-config.js
// Donne à l'app la clé PUBLIQUE des notifications (VAPID_PUBLIC_KEY).
// La clé privée reste uniquement dans les variables Netlify.
exports.handler = async () => ({
  statusCode: 200,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
  body: JSON.stringify({ publicKey: process.env.VAPID_PUBLIC_KEY || null }),
});
