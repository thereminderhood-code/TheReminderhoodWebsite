// Shared server helpers for The ReminderHood account (one account for the website, Cave Ash'ari and AjrHunter).
// Accounts live in the same private Vercel Blob store AjrHunter has always used (users/, ids/, u/<uid>/),
// so existing AjrHunter accounts and their cloud edits carry over unchanged. Plans live in plans/<uid>.json.
// The session cookie rh_s is signed with SESSION_SECRET; AjrHunter's functions check it with the same secret.
import crypto from 'node:crypto';
import { get, put } from '@vercel/blob';
import { TIERS, INTERVALS } from './_plans.js';

const SECRET = process.env.SESSION_SECRET || '';
const COOKIE = 'rh_s';
const MONTH = 30 * 24 * 3600;
export const SITE = (process.env.SITE_URL || 'https://thereminderhood.com').replace(/\/$/, '');
export const GRACE = 3 * 24 * 3600 * 1000;   // a late renewal keeps access this long before it lapses

export function send(res, status, data, headers = {}) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(data));
}
export const accountsOn = () => !!(SECRET && process.env.BLOB_READ_WRITE_TOKEN);
export const googleOn = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
export const paymentsOn = () => /^sk_(test|live)_/.test(process.env.PAYSTACK_SECRET_KEY || '');
export const paymentsMode = () => (process.env.PAYSTACK_SECRET_KEY || '').startsWith('sk_live_') ? 'live' : 'test';
// Password reset emails go through Resend (https://resend.com). Needs RESEND_API_KEY; RESEND_FROM must be an address on a domain verified in Resend.
export const mailOn = () => !!process.env.RESEND_API_KEY;
const MAIL_FROM = () => process.env.RESEND_FROM || 'The ReminderHood <onboarding@resend.dev>';
export async function sendEmail(to, subject, html, text) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: MAIL_FROM(), to: [to], subject, html, text })
  });
  if (!r.ok) { const j = await r.json().catch(() => ({})); const e = new Error(j.message || `Email ${r.status}`); e.status = r.status; throw e; }
  return true;
}
export const RESET_TTL = 30 * 60 * 1000;   // a reset link works once and expires 30 minutes after it is sent
export const tokenHash = t => crypto.createHash('sha256').update(String(t)).digest('hex');

export const emailKey = email => crypto.createHash('sha256').update(String(email).trim().toLowerCase()).digest('hex');
export const okEmail = e => typeof e === 'string' && e.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
// only a path on this site may follow sign-in ("//evil.com" and "/\evil.com" are other sites to a browser)
// (browsers also drop tabs and spaces when parsing, so "/\t/evil.com" is refused too)
export function safeNext(n) {
  if (typeof n !== 'string' || n.length >= 300 || !/^\/(?![\/\\])/.test(n) || /[\x00-\x20\x7f\\]/.test(n)) return '/account';
  try { const u = new URL(n, SITE); return u.origin === new URL(SITE).origin ? u.pathname + u.search + u.hash : '/account'; } catch (e) { return '/account'; }
}
// POSTs must be same-site JSON fetches: a cross-site form (login CSRF) can't send application/json or pass Sec-Fetch-Site
export function sameSitePost(req) {
  const ct = String(req.headers['content-type'] || ''), sfs = req.headers['sec-fetch-site'];
  return ct.startsWith('application/json') && (!sfs || sfs === 'same-origin');
}

const b64u = buf => Buffer.from(buf).toString('base64url');
const sign = value => b64u(crypto.createHmac('sha256', SECRET).update(value).digest());
// Path=/ so the cookie reaches the website and both apps (all on thereminderhood.com)
export function sessionCookie(uid) {
  const exp = Math.floor(Date.now() / 1000) + MONTH, v = `${uid}.${exp}`;
  return `${COOKIE}=${v}.${sign(v)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${MONTH}`;
}
export const clearCookie = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
export function sessionUid(req) {
  if (!SECRET) return null;
  const raw = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='));
  if (!raw) return null;
  const [uid, exp, sig] = raw.slice(COOKIE.length + 1).split('.');
  if (!uid || !exp || !sig) return null;
  const good = sign(`${uid}.${exp}`);
  if (good.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(good), Buffer.from(sig))) return null;
  if (+exp < Date.now() / 1000) return null;
  return /^[a-f0-9]{32}$/.test(uid) ? uid : null;
}

export async function readJson(pathname) {
  const r = await get(pathname, { access: 'private', useCache: false }).catch(e => { if (e && e.name === 'BlobNotFoundError') return null; throw e; });
  if (!r || r.statusCode !== 200) return null;
  return JSON.parse(await new Response(r.stream).text());
}
export async function writeJson(pathname, data) {
  await put(pathname, JSON.stringify(data), { access: 'private', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: true });
}

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex') };
}
export function checkPassword(password, salt, hash) {
  if (!salt || !hash) return false;
  const h = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }), want = Buffer.from(hash, 'hex');
  return want.length === h.length && crypto.timingSafeEqual(h, want);
}
export const readUser = uid => readJson(`ids/${uid}.json`);
export const newUid = () => crypto.randomBytes(16).toString('hex');

/* ---------- plans ----------
   plans/<uid>.json = { subs: { "<tier>:<interval>": { tier, interval, code, token, customer, status, paidUntil, updated } } }
   Access depends only on what has been paid for: a plan unlocks its features until paidUntil (+ GRACE).
   Cancelling only stops renewals, so the paid time is always kept. */
export const plansPath = uid => `plans/${uid}.json`;
export async function readPlans(uid) { return (await readJson(plansPath(uid))) || { subs: {} }; }
export const writePlans = (uid, rec) => writeJson(plansPath(uid), rec);
export function activeSubs(rec, now = Date.now()) {
  return Object.values((rec && rec.subs) || {}).filter(s => TIERS[s.tier] && s.paidUntil && s.paidUntil + GRACE > now);
}
export function accessOf(rec, now) {
  const a = { learn: false, pro: false };
  for (const s of activeSubs(rec, now)) for (const k of TIERS[s.tier].access) a[k] = true;
  return a;
}
export function addInterval(ms, interval) {
  const d = new Date(ms); d.setUTCMonth(d.getUTCMonth() + (interval === 'yearly' ? 12 : 1)); return d.getTime();
}
export const publicPlans = rec => activeSubs(rec).map(s => ({
  tier: s.tier, name: TIERS[s.tier].name, interval: s.interval, paidUntil: s.paidUntil,
  renews: s.status === 'active', status: s.status
}));
export const publicUser = (uid, u, rec, extra = {}) => ({
  id: uid, name: (u && u.name) || '', email: (u && u.email) || '', google: !!(u && u.google),
  plans: publicPlans(rec), access: accessOf(rec), ...extra
});

/* ---------- Paystack ---------- */
export async function paystack(path, { method = 'GET', body } = {}) {
  const r = await fetch('https://api.paystack.co' + path, {
    method, headers: { authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.status === false) { const e = new Error(j.message || `Paystack ${r.status}`); e.status = r.status; throw e; }
  return j.data;
}
// Paystack plan codes are created on first use and remembered per key mode and price,
// so changing a price in _plans.js makes a new plan without touching existing subscribers.
const planMapPath = () => `billing/plans-${paymentsMode()}.json`;
export async function planCode(tier, interval, naira) {
  const map = (await readJson(planMapPath())) || {};
  const k = `${tier}:${interval}:NGN:${naira}`;
  if (map[k]) return map[k].code;
  const p = await paystack('/plan', { method: 'POST', body: { name: `The ReminderHood ${TIERS[tier].name} (${interval})`, interval: INTERVALS[interval], amount: Math.round(naira * 100), currency: 'NGN' } });
  const fresh = (await readJson(planMapPath())) || {};   // another checkout may have added one meanwhile: keep both
  if (fresh[k]) fresh[k + ':' + p.plan_code] = fresh[k];
  fresh[k] = { code: p.plan_code, tier, interval, naira, created: Date.now() };
  await writeJson(planMapPath(), fresh);
  return p.plan_code;
}
export async function planByCode(code) {
  if (!code) return null;
  for (const mode of ['test', 'live']) {
    const map = (await readJson(`billing/plans-${mode}.json`)) || {};
    for (const v of Object.values(map)) if (v.code === code) return v;
  }
  return null;
}
// Record a paid period for a user's plan (idempotent: repeats of the same event change nothing).
export async function grant(uid, { tier, interval, paidUntil, code, token, customer, customerId, planCode: pc, status, boughtAt }) {
  const rec = await readPlans(uid), key = `${tier}:${interval}`, s = rec.subs[key] || { tier, interval };
  // a repeated or older event (same or earlier paid period) must not undo a later change such as a cancel
  const fresh = !paidUntil || paidUntil > (s.paidUntil || 0);
  if (paidUntil) s.paidUntil = Math.max(s.paidUntil || 0, paidUntil);
  if (code) s.code = code;
  if (token) s.token = token;
  if (customer) s.customer = customer;
  if (customerId) s.customerId = customerId;
  if (pc) s.planCode = pc;
  if (boughtAt) s.boughtAt = Math.max(s.boughtAt || 0, boughtAt);
  if (status && fresh) s.status = status; else if (!s.status) s.status = 'active';
  s.updated = Date.now(); rec.subs[key] = s; await writePlans(uid, rec);
  return rec;
}
export async function uidForEmail(email) {
  const rec = email ? await readJson(`users/${emailKey(email)}.json`) : null;
  return rec ? rec.uid : null;
}
