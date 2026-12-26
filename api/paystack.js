// Paystack webhook. Set this URL in Paystack → Settings → API Keys & Webhooks: https://thereminderhood.com/api/paystack
// Every event is checked with the x-paystack-signature header (HMAC SHA-512 of the raw body, keyed with the secret key).
import crypto from 'node:crypto';
import { send, paymentsOn, accountsOn, grant, uidForEmail, planByCode } from './_lib.js';
import { recordCharge, switchTo, stopOne, metaOf } from './_billing.js';
import { readPlans } from './_lib.js';

// Read the raw bytes without touching req.body (that getter parses and consumes the stream).
async function rawBody(req) {
  const chunks = []; for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return Buffer.concat(chunks);
}
const sig = (buf) => crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(buf).digest('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (!paymentsOn() || !accountsOn()) return send(res, 503, { error: 'Not set up' });
  const got = String(req.headers['x-paystack-signature'] || '');
  let raw = await rawBody(req);
  // if the platform already consumed the stream, fall back to the parsed body (Paystack sends compact JSON)
  if (!raw.length && req.body) raw = Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
  if (!got || !same(got, sig(raw))) return send(res, 401, { error: 'Bad signature' });
  let ev; try { ev = JSON.parse(raw.toString('utf8')); } catch (e) { return send(res, 400, { error: 'Bad body' }); }
  const d = ev.data || {};
  try {
    const email = d.customer && d.customer.email;
    const m = metaOf(d).uid, uid = (/^[a-f0-9]{32}$/.test(String(m)) ? m : null) || await uidForEmail(email);
    if (!uid) { console.warn('paystack webhook: no account for', ev.event); return send(res, 200, { ok: true }); }
    if (ev.event === 'charge.success') {
      const r = await recordCharge(d, uid);
      if (r && r.isNew) await switchTo(uid, r.key);   // a fresh, newest purchase (not a renewal or a retry) replaces the other plans
    } else if (/^subscription\.|^invoice\./.test(ev.event)) {
      const sub = ev.event.startsWith('invoice.') ? (d.subscription || {}) : d;
      // invoice events carry no plan: find it by the subscription code we stored
      let pc = (d.plan && d.plan.plan_code) || (sub.plan && sub.plan.plan_code), p = await planByCode(pc);
      if (!p && sub.subscription_code) {
        const s = Object.values((await readPlans(uid)).subs).find(x => x.code === sub.subscription_code);
        if (s) { p = { tier: s.tier, interval: s.interval }; pc = s.planCode; }
      }
      if (!p) { console.warn('paystack webhook: unknown plan', pc); return send(res, 200, { ok: true }); }
      const base = { tier: p.tier, interval: p.interval, code: sub.subscription_code, token: sub.email_token, planCode: pc,
        customer: d.customer && d.customer.customer_code, customerId: d.customer && d.customer.id };
      if (ev.event === 'subscription.create' || ev.event === 'subscription.enable') {
        const rec = await grant(uid, { ...base, status: 'active', paidUntil: Date.parse(sub.next_payment_date) || undefined });
        // this plan was replaced before Paystack had set it up: stop it now
        if (rec.subs[`${p.tier}:${p.interval}`].stopPending) await stopOne(uid, `${p.tier}:${p.interval}`);
      }
      else if (ev.event === 'subscription.not_renew') await grant(uid, { ...base, status: 'cancelled' });
      else if (ev.event === 'subscription.disable') await grant(uid, { ...base, status: 'cancelled' });
      else if (ev.event === 'invoice.payment_failed') await grant(uid, { ...base, status: 'attention' });
    }
    return send(res, 200, { ok: true });
  } catch (e) { console.error('paystack webhook', ev.event, e); return send(res, 500, { error: 'Try again' }); }
}
