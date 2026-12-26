// Public: the plans, what they unlock, their prices, and whether payments are switched on.
import { send, paymentsOn, paymentsMode } from './_lib.js';
import { TIERS, PRICES, CURRENCY } from './_plans.js';

export default function handler(req, res) {
  const plans = Object.entries(TIERS).map(([id, t]) => ({ id, name: t.name, blurb: t.blurb, access: t.access, prices: PRICES[id] }));
  send(res, 200, { currency: CURRENCY, plans, payments: paymentsOn(), mode: paymentsOn() ? paymentsMode() : null });
}
