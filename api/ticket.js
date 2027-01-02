// A short-lived ticket that proves to Trackihood's team service (on Supabase) which ReminderHood account is signed in.
// GET          -> { user: { id } , ticket } for the signed-in person, or { user: null }
// GET ?key=1   -> { key }: the public half. The service checks tickets with it, so SESSION_SECRET never leaves this project.
// Reads nothing from the Blob store: this is asked for often, and the store's free allowance is small.
import crypto from 'node:crypto';
import { send, accountsOn, sessionUid } from './_lib.js';

const HOUR = 3600;
let pair;
function keys() {   // made from SESSION_SECRET (slow on purpose), so there is no second secret to keep
  if (!pair) {
    const seed = crypto.scryptSync(process.env.SESSION_SECRET, 'reminderhood-ticket-v1', 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const secret = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
    pair = { secret, open: crypto.createPublicKey(secret).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url') };
  }
  return pair;
}
export default function handler(req, res) {
  try {
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    if (!accountsOn()) return send(res, 503, { error: 'Accounts are being set up. Please try again soon.' });
    if (new URL(req.url, 'https://x').searchParams.get('key')) return send(res, 200, { key: keys().open });
    const uid = sessionUid(req); if (!uid) return send(res, 200, { user: null });
    const body = Buffer.from(JSON.stringify({ sub: uid, aud: 'trackihood', exp: Math.floor(Date.now() / 1000) + HOUR })).toString('base64url');
    return send(res, 200, { user: { id: uid }, ticket: `${body}.${crypto.sign(null, Buffer.from(body), keys().secret).toString('base64url')}`, exp: Date.now() + HOUR * 1000 });
  } catch (e) { console.error(e); return send(res, 500, { error: 'Something went wrong on the server. Please try again.' }); }
}
