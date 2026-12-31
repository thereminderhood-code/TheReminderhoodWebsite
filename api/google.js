// Continue with Google (OAuth 2.0 authorization code flow). Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.
// Redirect URI to register with Google: https://thereminderhood.com/api/google
import crypto from 'node:crypto';
import { accountsOn, googleOn, emailKey, sessionCookie, readJson, writeJson, updateJson, nowSec, newUid, safeNext, SITE } from './_lib.js';

const STATE = 'rh_g';
const clearState = `${STATE}=; Path=/api/google; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
const go = (res, url, cookies = []) => { res.statusCode = 302; res.setHeader('location', url); if (cookies.length) res.setHeader('set-cookie', cookies); res.setHeader('cache-control', 'no-store'); res.end(); };
const back = (res, msg) => go(res, '/account?auth_error=' + encodeURIComponent(msg), [clearState]);

export default async function handler(req, res) {
  try {
    if (!googleOn() || !accountsOn()) return back(res, 'Continue with Google is not switched on yet.');
    const redirect = `${SITE}/api/google`;
    const q = new URL(req.url, redirect).searchParams;
    if (q.get('start')) {
      // the state cookie carries the random check and where to go afterwards
      const state = crypto.randomBytes(18).toString('base64url'), next = Buffer.from(safeNext(q.get('next') || '/account')).toString('base64url');
      const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      u.search = new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: redirect, response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account' });
      return go(res, u.toString(), [`${STATE}=${state}.${next}; Path=/api/google; HttpOnly; Secure; SameSite=Lax; Max-Age=600`]);
    }
    if (q.get('error')) return back(res, 'Google sign-in was cancelled.');
    const raw = ((req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(STATE + '=')) || '').slice(STATE.length + 1);
    const [want, nextB64] = raw.split('.');
    if (!want || want !== q.get('state')) return back(res, 'That sign-in link expired. Try again.');
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: q.get('code') || '', client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, redirect_uri: redirect, grant_type: 'authorization_code' }) });
    const tok = await r.json(); if (!r.ok || !tok.id_token) return back(res, 'Google did not confirm the sign-in. Try again.');
    // the ID token came straight from Google's token endpoint over TLS, so its claims can be read directly
    const claims = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64url').toString());
    if (claims.aud !== process.env.GOOGLE_CLIENT_ID || !/accounts\.google\.com$/.test(claims.iss || '') || !claims.email || !claims.email_verified) return back(res, 'Google did not confirm this email address.');
    const email = String(claims.email).toLowerCase(), key = `users/${emailKey(email)}.json`;
    let rec = await readJson(key), uid, isNew = false;
    if (rec) {
      uid = rec.uid;
      if (!rec.google) {
        // Email sign-ups aren't verified, so someone else could have made this account with this person's address.
        // Google has just proved who owns the email: drop any password set before, so only the owner can sign in.
        rec.google = claims.sub; if (rec.hash) { rec.salt = null; rec.hash = null; rec.passwordClearedAt = Date.now(); }
        await writeJson(key, rec);
      }
    }
    else {
      isNew = true; uid = newUid();
      await writeJson(key, { uid, email, salt: null, hash: null, google: claims.sub, createdAt: Date.now() });
      await writeJson(`ids/${uid}.json`, { name: String(claims.name || email.split('@')[0]).slice(0, 80), email, google: true, createdAt: Date.now() });
    }
    // whoever set that password may still be signed in, so their sessions end too
    // (compared with passwordClearedAt, so if this step ever fails the next Google sign-in finishes it)
    if (!isNew) await updateJson(`ids/${uid}.json`, u => {
      if (!u) return undefined;
      const endOld = rec.passwordClearedAt && (u.sessionsFrom || 0) < Math.floor(rec.passwordClearedAt / 1000);
      return u.google && !endOld ? undefined : { ...u, google: true, ...(endOld ? { sessionsFrom: nowSec() } : {}) };
    });
    let next = '/account'; try { next = safeNext(Buffer.from(nextB64 || '', 'base64url').toString()); } catch (e) {}
    if (isNew && next === '/account') next = '/account?welcome=1';
    return go(res, next, [sessionCookie(uid), clearState]);
  } catch (e) { console.error(e); return back(res, 'Google sign-in failed on the server. Try again.'); }
}
