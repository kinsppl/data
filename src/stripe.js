// Stripe, with one secret: STRIPE_KEY (sk_... or rk_...). Without it nothing here runs and bookings stay free.
// The card is held when someone asks, charged when Jaywhy says yes, and let go or refunded when a plan ends. The card itself is only ever on Stripe's page.
const form = (o, pre = '') => Object.entries(o).flatMap(([k, v]) => { const n = pre ? `${pre}[${k}]` : k; return v == null ? [] : typeof v === 'object' ? form(v, n) : [[n, String(v)]]; });
export const keyOf = env => env.STRIPE_KEY?.trim() || '';
export const mode = env => (/^[sr]k_live_/.test(keyOf(env)) ? 'live' : /^[sr]k_test_/.test(keyOf(env)) ? 'test' : '');

/** `once`: the same word never does the same thing twice, also after a lost connection. */
export async function stripe(env, method, path, body, once) {
  try {
    const r = await fetch(`${env.STRIPE_API ?? 'https://api.stripe.com'}/v1/${path}`, {
      method, headers: { authorization: `Bearer ${keyOf(env)}`, ...(body && { 'content-type': 'application/x-www-form-urlencoded' }), ...(once && { 'idempotency-key': once }) },
      ...(body && { body: new URLSearchParams(form(body)).toString() }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) console.error('Stripe', method, path.split('/')[0], r.status, data.error?.code ?? data.error?.type ?? '');
    return { ok: r.ok, status: r.status, data };
  } catch { return { ok: false, status: 0, data: {} }; }
}

export const session = (env, { id, cents, title, when, site, cid, ask }) => stripe(env, 'POST', 'checkout/sessions', {
  mode: 'payment', submit_type: 'book', payment_method_types: { 0: 'card' }, client_reference_id: id, expires_at: Math.floor(Date.now() / 1000) + 1860,
  line_items: { 0: { quantity: 1, price_data: { currency: 'cad', unit_amount: cents, product_data: { name: title.slice(0, 120), description: when } } } },
  payment_intent_data: { capture_method: 'manual', description: `Kinsppl: ${title}`.slice(0, 200), metadata: { booking: id } },
  custom_text: { submit: { message: ask ? 'Your card is held now and charged only when Jaywhy says yes. If he says no or does not answer in 24 hours, you pay nothing.' : 'You are charged now. Cancel 24 hours or more before the start for a full refund.' } },
  success_url: `${site}/my.html#paid/${id}`, cancel_url: `${site}/my.html#${ask ? 'pay' : `booking/${id}`}`,
}, 'pay-' + cid);

/** Takes the held money. True also when it was already taken. */
export async function take(env, pi) {
  const r = await stripe(env, 'POST', `payment_intents/${pi}/capture`, {}, 'take-' + pi);
  if (r.ok) return r.data.status === 'succeeded';
  const now = await stripe(env, 'GET', `payment_intents/${pi}`); return now.ok && now.data.status === 'succeeded';
}

/** Ends the hold, or refunds what was charged. True when the money is on its way back. */
export async function giveBack(env, pi) {
  const now = await stripe(env, 'GET', `payment_intents/${pi}`); if (!now.ok) return false;
  if (now.data.status === 'canceled') return true;
  if (now.data.status === 'succeeded') { const r = await stripe(env, 'POST', 'refunds', { payment_intent: pi }, 'back-' + pi); return r.ok || r.data.error?.code === 'charge_already_refunded'; }
  return (await stripe(env, 'POST', `payment_intents/${pi}/cancel`, {}, 'free-' + pi)).ok;
}
