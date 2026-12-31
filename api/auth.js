// The ReminderHood account: GET = who is signed in (with plans and access); POST action = signup | login | logout | forgot | reset.
import crypto from 'node:crypto';
import { send, sameSitePost, accountsOn, googleOn, paymentsOn, mailOn, okEmail, emailKey, sessionCookie, clearCookie, signedIn, hasSession, nowSec,
  readJson, writeJson, updateJson, countTry, clearTries, hashPassword, checkPassword, readUser, newUid, readPlans, publicUser,
  sendEmail, tokenHash, RESET_TTL, SITE } from './_lib.js';

const NOT_READY = 'Accounts are being set up. Please try again soon.';
const RESET_SENT = 'If an account exists for that email, a reset link is on its way. Check your inbox and spam.';
const BAD_LINK = 'That reset link has expired or was already used. Ask for a new one.';

function resetMail(link) {
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;background:#000000;color:#F9F9F9;padding:32px;border-radius:16px">
  <h2 style="margin:0 0 12px;font-size:22px;color:#F9F9F9">Reset your ReminderHood password</h2>
  <p style="margin:0 0 20px;line-height:1.6">Assalamu alaykum. Tap the button below to choose a new password. The link works once and expires in 30 minutes.</p>
  <p style="margin:0 0 22px"><a href="${link}" style="display:inline-block;background:#E85002;color:#ffffff;text-decoration:none;padding:13px 24px;border-radius:999px;font-weight:600">Choose a new password</a></p>
  <p style="margin:0;color:#9a9a9a;font-size:13px;line-height:1.6">If you did not ask for this, ignore this email. Your password stays the same.</p>
</div>`;
  const text = `Reset your ReminderHood password\n\nOpen this link to choose a new password (works once, expires in 30 minutes):\n${link}\n\nIf you did not ask for this, ignore this email.`;
  return { html, text };
}
function googleMail() {
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;background:#000000;color:#F9F9F9;padding:32px;border-radius:16px">
  <h2 style="margin:0 0 12px;font-size:22px;color:#F9F9F9">Your ReminderHood account uses Google</h2>
  <p style="margin:0;line-height:1.6">Assalamu alaykum. There is no password on this account. On the sign-in page, tap <b>Continue with Google</b>. If you did not ask for this, ignore this email.</p>
</div>`;
  return { html, text: 'Your ReminderHood account uses Continue with Google. There is no password on this account.' };
}

export default async function handler(req, res) {
  try {
    const flags = { configured: accountsOn(), google: googleOn(), payments: paymentsOn(), mail: mailOn() };
    if (req.method === 'GET') {
      if (!flags.configured) return send(res, 200, { user: null, ...flags });
      const me = await signedIn(req);
      // a cookie we no longer accept (deleted account, or signed out by a password reset) is cleared
      if (!me) return send(res, 200, { user: null, ...flags }, hasSession(req) ? { 'set-cookie': clearCookie } : {});
      return send(res, 200, { user: publicUser(me.uid, me.u, await readPlans(me.uid)), ...flags });
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    if (!sameSitePost(req)) return send(res, 403, { error: 'Refused' });
    const { action, email, password, name } = req.body || {};
    if (action === 'logout') return send(res, 200, { ok: true }, { 'set-cookie': clearCookie });
    if (!flags.configured) return send(res, 503, { error: NOT_READY });

    // Forgot password: always the same answer and the same throttle, so it does not reveal which emails have accounts.
    if (action === 'forgot') {
      if (!okEmail(email)) return send(res, 400, { error: 'Enter a valid email address.' });
      if (!flags.mail) return send(res, 503, { error: 'Password reset is not switched on yet.' });
      const mail = email.trim().toLowerCase(), throttle = `resets/email-${emailKey(mail)}.json`, last = await readJson(throttle);
      if (last && Date.now() - (last.sentAt || 0) < 60 * 1000) return send(res, 429, { error: 'A reset email was sent a moment ago. Wait a minute, then try again.' });
      const existing = await readJson(`users/${emailKey(mail)}.json`);
      if (existing) {
        try {
          if (!existing.hash) { const m = googleMail(); await sendEmail(mail, 'Your ReminderHood account uses Google', m.html, m.text); }
          else {
            const token = crypto.randomBytes(32).toString('base64url');
            await writeJson(`resets/${tokenHash(token)}.json`, { uid: existing.uid, email: mail, exp: Date.now() + RESET_TTL, createdAt: Date.now() });
            const link = `${SITE}/account?reset=${token}`, m = resetMail(link);
            await sendEmail(mail, 'Reset your ReminderHood password', m.html, m.text);
          }
        } catch (e) { console.error(e); return send(res, 502, { error: 'We could not send the email just now. Try again in a minute.' }); }
      }
      // remembered for unknown addresses too, so the throttle cannot be used to guess who has an account
      await writeJson(throttle, { sentAt: Date.now() });
      return send(res, 200, { ok: true, message: RESET_SENT });
    }

    // Use a reset link: set the new password and sign in.
    if (action === 'reset') {
      const token = typeof req.body?.token === 'string' ? req.body.token : '';
      if (!/^[A-Za-z0-9_-]{32,100}$/.test(token)) return send(res, 400, { error: BAD_LINK });
      if (typeof password !== 'string' || password.length < 8 || password.length > 200) return send(res, 400, { error: 'Use a password of at least 8 characters.' });
      const rp = `resets/${tokenHash(token)}.json`, rec = await readJson(rp);
      if (!rec || rec.used || !rec.uid || !rec.email || !(rec.exp > Date.now())) return send(res, 400, { error: BAD_LINK });
      const key = `users/${emailKey(rec.email)}.json`, acct = await readJson(key), u = await readUser(rec.uid);
      if (!acct || acct.uid !== rec.uid || !u) return send(res, 400, { error: BAD_LINK });
      const { salt, hash } = hashPassword(password);
      acct.salt = salt; acct.hash = hash; acct.passwordChangedAt = Date.now();
      await writeJson(key, acct);
      await updateJson(`ids/${acct.uid}.json`, cur => ({ ...(cur || u), sessionsFrom: nowSec() }));   // signs out every device
      await clearTries(req, rec.email);   // the owner is back: past wrong guesses no longer count
      rec.used = true; rec.usedAt = Date.now();
      await writeJson(rp, rec);
      return send(res, 200, { user: publicUser(acct.uid, u, await readPlans(acct.uid)), message: 'Your password is changed. You are signed in.' }, { 'set-cookie': sessionCookie(acct.uid) });
    }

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
      if (!await countTry(req, mail)) return send(res, 429, { error: 'Too many tries. Wait 15 minutes, or use Forgot password to choose a new one.' });
      if (existing && !existing.hash) return send(res, 401, { error: 'This account uses Continue with Google. Use that button instead.' });
      if (!existing || !checkPassword(password, existing.salt, existing.hash)) return send(res, 401, { error: 'That email and password do not match.' });
      await clearTries(req, mail);
      const u = (await readUser(existing.uid)) || { email: existing.email };
      return send(res, 200, { user: publicUser(existing.uid, u, await readPlans(existing.uid)) }, { 'set-cookie': sessionCookie(existing.uid) });
    }
    return send(res, 400, { error: 'Unknown action' });
  } catch (e) { console.error(e); return send(res, 500, { error: 'Something went wrong on the server. Try again.' }); }
}
