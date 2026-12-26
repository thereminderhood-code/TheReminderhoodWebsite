// The ReminderHood plans. One place for names, what each plan unlocks, and prices.
// Prices are in naira (whole naira, not kobo). Yearly = 10 months (two months free).
// Prices set by the owner (26 Dec 2026). Changing a number here is enough:
// the next checkout creates a matching Paystack plan by itself (old subscribers keep their old price).
export const CURRENCY = 'NGN';

export const TIERS = {
  learners: { name: 'Learners', access: ['learn'], blurb: 'The Deen in Bits courses on the Learn page.' },
  creators: { name: 'Creators', access: ['pro'], blurb: 'The Pro features in Cave Ash\u2019ari and AjrHunter.' },
  all:      { name: 'All access', access: ['learn', 'pro'], blurb: 'Everything in Learners and Creators.' }
};

export const PRICES = {
  learners: { monthly: 1999, yearly: 19990 },
  creators: { monthly: 2999, yearly: 29990 },
  all:      { monthly: 4999, yearly: 49990 }
};

export const INTERVALS = { monthly: 'monthly', yearly: 'annually' };   // our word -> Paystack's word
export const isTier = t => Object.prototype.hasOwnProperty.call(TIERS, t);
export const isInterval = i => i === 'monthly' || i === 'yearly';
