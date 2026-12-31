// Paystack billing for the signed-in user. POST op:
//   checkout {tier, interval}      -> { url } (Paystack's payment page; it returns to /account?paid=1&reference=…)
//   verify   {reference}           -> records the paid plan straight away (the webhook does the same, whichever comes first)
//   cancel   {tier, interval}      -> stops renewals; the paid time is kept
//   card     {tier, interval}      -> { url } Paystack's page for changing the card on that plan
import { send, accountsOn, paymentsOn, signedIn, sameSitePost, readPlans, updatePlans, publicUser, paystack, planCode, SITE } from './_lib.js';
import { subFor, stopOne, switchTo, recordCharge, metaOf } from './_billing.js';
import { TIERS, PRICES, isTier, isInterval } from './_plans.js';

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    if (!sameSitePost(req)) return send(res, 403, { error: 'Refused' });
    if (!accountsOn()) return send(res, 503, { error: 'Accounts are being set up. Please try again soon.' });
    const me = await signedIn(req); if (!me) return send(res, 401, { error: 'Sign in to choose a plan.' });
    const { uid, u } = me;
    if (!paymentsOn()) return send(res, 503, { error: 'Payments open soon. Your account is ready for when they do.' });
    const { op, tier, interval, reference } = req.body || {};

    if (op === 'checkout') {
      if (!isTier(tier) || !isInterval(interval)) return send(res, 400, { error: 'Choose a plan.' });
      const key = `${tier}:${interval}`, rec = await readPlans(uid), cur = rec.subs[key];
      if (cur && cur.status === 'active' && cur.paidUntil > Date.now()) return send(res, 409, { error: `You are already on ${TIERS[tier].name} (${interval}).` });
      // an earlier subscription to this same plan (e.g. a failed renewal still retrying) is stopped first, so only one can charge
      if (cur && cur.status !== 'cancelled') {
        const r = await stopOne(uid, key);
        if (!r || r.status !== 'cancelled') return send(res, 409, { error: 'Your earlier payment for this plan is still being retried. Use Change card on your account page instead.' });
      }
      const naira = PRICES[tier][interval], plan = await planCode(tier, interval, naira);
      const d = await paystack('/transaction/initialize', { method: 'POST', body: {
        email: u.email, amount: Math.round(naira * 100), plan, currency: 'NGN',
        callback_url: `${SITE}/account?paid=1`, metadata: { uid, tier, interval }
      } });
      return send(res, 200, { url: d.authorization_url });
    }
    if (op === 'verify') {
      if (typeof reference !== 'string' || !/^[\w.=-]{4,100}$/.test(reference)) return send(res, 400, { error: 'Missing payment reference.' });
      const d = await paystack(`/transaction/verify/${encodeURIComponent(reference)}`);
      if (!d || d.status !== 'success') return send(res, 402, { error: d && d.status === 'abandoned' ? 'The payment was not finished.' : 'The payment has not gone through yet.' });
      const meta = metaOf(d);
      const mine = meta.uid ? meta.uid === uid : !!(d.customer && String(d.customer.email).toLowerCase() === u.email);
      if (!mine) return send(res, 403, { error: 'That payment belongs to another account.' });
      const r = await recordCharge(d, uid);
      if (!r) return send(res, 400, { error: 'That payment is not for a ReminderHood plan.' });
      if (r.isNew) await switchTo(uid, r.key);   // only a fresh, newest purchase replaces the other plans
      return send(res, 200, { user: publicUser(uid, u, await readPlans(uid)) });
    }
    if (op === 'cancel' || op === 'card') {
      if (!isTier(tier) || !isInterval(interval)) return send(res, 400, { error: 'Choose a plan.' });
      const rec = await readPlans(uid), s = rec.subs[`${tier}:${interval}`];
      if (!s) return send(res, 404, { error: 'You are not on that plan.' });
      if (op === 'cancel') {
        const r = await stopOne(uid, `${tier}:${interval}`);
        if (!r || r.status !== 'cancelled') return send(res, 409, { error: 'Paystack is still setting up this plan. Try again in a minute.' });
        return send(res, 200, { user: publicUser(uid, u, await readPlans(uid)) });
      }
      await subFor(s);
      await updatePlans(uid, r => { const x = r.subs[`${tier}:${interval}`]; if (x && s.code) { x.code = s.code; x.token = s.token; } });
      if (!s.code) return send(res, 409, { error: 'Paystack is still setting up this plan. Try again in a minute.' });
      const l = await paystack(`/subscription/${encodeURIComponent(s.code)}/manage/link`);
      return send(res, 200, { url: l.link });
    }
    return send(res, 400, { error: 'Unknown request' });
  } catch (e) { console.error(e); return send(res, 502, { error: 'Paystack could not be reached. Try again in a moment.' }); }
}
