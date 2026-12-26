// The ReminderHood account: GET = who is signed in (with plans and access); POST action = signup | login | logout.
import { send, sameSitePost, accountsOn, googleOn, paymentsOn, okEmail, emailKey, sessionCookie, clearCookie, sessionUid,
  readJson, writeJson, hashPassword, checkPassword, readUser, newUid, readPlans, publicUser } from './_lib.js';

const NOT_READY = 'Accounts are being set up. Please try again soon.';

export default async function handler(req, res) {
  try {
    const flags = { configured: accountsOn(), google: googleOn(), payments: paymentsOn() };
    if (req.method === 'GET') {
      if (!flags.configured) return send(res, 200, { user: null, ...flags });
      const uid = sessionUid(req); if (!uid) return send(res, 200, { user: null, ...flags });
      const u = await readUser(uid); if (!u) return send(res, 200, { user: null, ...flags }, { 'set-cookie': clearCookie });
      return send(res, 200, { user: publicUser(uid, u, await readPlans(uid)), ...flags });
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    if (!sameSitePost(req)) return send(res, 403, { error: 'Refused' });
    const { action, email, password, name } = req.body || {};
    if (action === 'logout') return send(res, 200, { ok: true }, { 'set-cookie': clearCookie });
    if (!flags.configured) return send(res, 503, { error: NOT_READY });
    if (!okEmail(email)) return send(res, 400, { error: 'Enter a valid email address.' });
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) return send(res, 400, { error: 'Use a password of at least 8 characters.' });
    const mail = email.trim().toLowerCase(), key = `users/${emailKey(mail)}.json`, existing = await readJson(key);
    if (action === 'signup') {
      if (existing) return send(res, 409, { error: 'An account with this email already exists. Sign in instead.' });
      const uid = newUid(), { salt, hash } = hashPassword(password);
      const clean = String(name || '').trim().slice(0, 80) || mail.split('@')[0];
      await writeJson(key, { uid, email: mail, salt, hash, createdAt: Date.now() });
      await writeJson(`ids/${uid}.json`, { name: clean, email: mail, createdAt: Date.now() });
      return send(res, 200, { user: publicUser(uid, { name: clean, email: mail }, null, { isNew: true }) }, { 'set-cookie': sessionCookie(uid) });
    }
    if (action === 'login') {
      if (existing && !existing.hash) return send(res, 401, { error: 'This account uses Continue with Google. Use that button instead.' });
      if (!existing || !checkPassword(password, existing.salt, existing.hash)) return send(res, 401, { error: 'That email and password do not match.' });
      const u = (await readUser(existing.uid)) || { email: existing.email };
      return send(res, 200, { user: publicUser(existing.uid, u, await readPlans(existing.uid)) }, { 'set-cookie': sessionCookie(existing.uid) });
    }
    return send(res, 400, { error: 'Unknown action' });
  } catch (e) { console.error(e); return send(res, 500, { error: 'Something went wrong on the server. Try again.' }); }
}
