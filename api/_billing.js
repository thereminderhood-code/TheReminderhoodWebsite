// Billing helpers shared by api/billing.js and the Paystack webhook (api/paystack.js).
import { readPlans, updatePlans, paystack, planByCode, applyGrant, addInterval } from './_lib.js';
import { PRICES } from './_plans.js';

// Find the Paystack subscription behind a plan we recorded (the webhook normally fills code/token in).
export async function subFor(s) {
  if (s.code && s.token) return s;
  if (!s.customerId) return s;
  const list = await paystack(`/subscription?customer=${encodeURIComponent(s.customerId)}&perPage=50`);
  const want = s.planCode;
  const hit = (list || []).filter(x => (!want || (x.plan && x.plan.plan_code === want)) && x.status !== 'complete' && x.status !== 'cancelled')
    .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0))[0];
  if (hit) { s.code = hit.subscription_code; s.token = hit.email_token; }
  return s;
}
// Stop a plan renewing at Paystack. Throws NOT_READY when Paystack hasn't created the subscription yet,
// so we never say "stopped" while Paystack would still charge.
export class NotReady extends Error {}
export async function stopRenewal(s) {
  if (s.status === 'cancelled') return;
  await subFor(s);
  if (!s.code) throw new NotReady('Paystack is still setting up this plan. Try again in a minute.');
  if (!s.token) { const f = await paystack(`/subscription/${encodeURIComponent(s.code)}`); s.token = f.email_token; }
  await paystack('/subscription/disable', { method: 'POST', body: { code: s.code, token: s.token } }).catch(e => { if (!/already|inactive|not active/i.test(e.message)) throw e; });
  s.status = 'cancelled'; s.stopPending = false; s.updated = Date.now();
}
// Apply changes to some plans: Paystack calls first, then one safe update so concurrent
// webhooks (subscription.create right after checkout) aren't overwritten.
async function stopMany(uid, keys) {
  const rec = await readPlans(uid), done = {};
  for (const k of keys) {
    const s = { ...rec.subs[k] }; if (!rec.subs[k]) continue;
    try { await stopRenewal(s); done[k] = { status: 'cancelled', code: s.code, token: s.token, stopPending: false }; }
    catch (e) { console.error('stop renewal', k, e.message); done[k] = { stopPending: true, code: s.code, token: s.token }; }
  }
  await updatePlans(uid, fresh => { for (const [k, v] of Object.entries(done)) if (fresh.subs[k]) Object.assign(fresh.subs[k], Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)), { updated: Date.now() }); });
  return done;
}
// After a new plan is bought, the others stop renewing so nobody pays twice; their paid time stays.
// A plan Paystack hasn't set up yet is marked stopPending and stopped when its subscription.create arrives.
export async function switchTo(uid, key) {
  const rec = await readPlans(uid), me = rec.subs[key];
  const keys = Object.entries(rec.subs).filter(([k, s]) => k !== key && s.status !== 'cancelled' && (s.boughtAt || 0) < ((me && me.boughtAt) || Infinity)).map(([k]) => k);
  if (keys.length) await stopMany(uid, keys);
}
export async function stopOne(uid, key) { return (await stopMany(uid, [key]))[key]; }

// Paystack returns the metadata we sent as an object, but older integrations can see it as a JSON string
export function metaOf(d) {
  let m = d && d.metadata;
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch (e) { m = null; } }
  return m && typeof m === 'object' ? m : {};
}
// Turn a successful Paystack charge into a paid period. Only charges on one of our own plan codes count,
// in naira, for at least that plan's price. Returns { uid, key, isNew } where isNew = first time this reference is seen
// and it is the newest purchase (only then may it replace the other plans).
export async function recordCharge(d, uidHint) {
  const meta = metaOf(d);
  const pc = d.plan && typeof d.plan === 'object' ? d.plan.plan_code : (typeof d.plan === 'string' ? d.plan : null);
  const known = await planByCode(pc);
  if (!known) return null;
  const { tier, interval } = known;
  if (d.currency && d.currency !== 'NGN') return null;
  if (typeof d.amount === 'number' && d.amount < Math.round(known.naira * 100)) return null;
  if (!PRICES[tier]) return null;
  const uid = uidHint || meta.uid; if (!/^[a-f0-9]{32}$/.test(String(uid))) return null;
  const paidAt = Date.parse(d.paid_at || d.paidAt || d.transaction_date) || Date.now();
  const ref = String(d.reference || '');
  const first = !!meta.uid;   // our checkout sets metadata; renewals carry none
  // the paid period and its reference are saved in one step, so the webhook and the return page can't both count as "new"
  let isNew = false;
  await updatePlans(uid, rec => {
    const seen = !!ref && (rec.refs || []).includes(ref);
    const newest = !Object.values(rec.subs).some(s => (s.boughtAt || 0) > paidAt);
    isNew = first && !seen && newest;
    applyGrant(rec, { tier, interval, paidUntil: addInterval(paidAt, interval), status: 'active', planCode: pc,
      customerId: d.customer && d.customer.id, customer: d.customer && d.customer.customer_code, boughtAt: first ? paidAt : undefined });
    if (ref && !seen) rec.refs = [...(rec.refs || []), ref].slice(-200);
  });
  return { uid, key: `${tier}:${interval}`, isNew };
}
