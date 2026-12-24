// Wrongside shop server. It serves the site and opens Stripe's payment page.
// The Stripe key is a Cloudflare secret called STRIPE_KEY and is never in this file.
// Real payments stay off until the setting ORDERS_OPEN is "yes".
const PRODUCTS = {
  // both: { name: 'Wrongside longsleeve', cents: 2500 },
  one: { name: 'Wrongside longsleeve', cents: 2500 },
  tee: { name: 'Wrongside T-shirt', cents: 2000 },
  // two: { name: 'Wrong By Choice longsleeve', cents: 2500 }, // returns later
};
// White is not on sale for now. To bring it back: { black: 'Black', white: 'White' }, here and in index.html
const COLOURS = { black: 'Black' };
const SIZES = ['S', 'M', 'L'];
const MAX = 10;
const COUNTRIES = ['ES'];
const DELIVERY = [
  { name: 'Delivery, mainland Spain', cents: 500 },
  { name: 'Collect in Madrid', cents: 0 },
];

const reply = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

function mode(env) {
  const key = env.STRIPE_KEY || '';
  if (/^(sk|rk)_test_/.test(key)) return 'test';
  if (/^(sk|rk)_live_/.test(key) && env.ORDERS_OPEN === 'yes') return 'live';
  return 'closed';
}

// Prices always come from the list above, never from the visitor's browser.
function readCart(body) {
  const cart = body && body.cart;
  if (!Array.isArray(cart) || !cart.length || cart.length > 16) return null;
  const lines = new Map();
  for (const item of cart) {
    if (!item || !Object.hasOwn(PRODUCTS, item.id) || !Object.hasOwn(COLOURS, item.c)) return null;
    if (!SIZES.includes(item.size) || !Number.isInteger(item.q) || item.q < 1) return null;
    const key = `${item.id}-${item.c}-${item.size}`;
    const q = (lines.has(key) ? lines.get(key).q : 0) + item.q;
    if (q > MAX) return null;
    lines.set(key, { id: item.id, c: item.c, size: item.size, q });
  }
  return [...lines.values()];
}

async function checkout(request, env, url) {
  const now = mode(env);
  if (now === 'closed') return reply({ error: 'closed' }, 503);
  if (request.headers.get('origin') !== url.origin) return reply({ error: 'origin' }, 403);

  let body = null;
  try { body = await request.json(); } catch {}
  const cart = readCart(body);
  if (!cart) return reply({ error: 'cart' }, 400);
  const total = cart.reduce((sum, l) => sum + l.q * PRODUCTS[l.id].cents, 0);
  if (body.total !== total) return reply({ error: 'price' }, 409);

  const form = new URLSearchParams({
    mode: 'payment',
    success_url: `${url.origin}/#thanks`,
    cancel_url: `${url.origin}/#checkout`,
    'phone_number_collection[enabled]': 'true',
    'allowed_payment_method_types[0]': 'card',
  });
  COUNTRIES.forEach((c, i) => form.set(`shipping_address_collection[allowed_countries][${i}]`, c));
  DELIVERY.forEach((d, i) => {
    const at = `shipping_options[${i}][shipping_rate_data]`;
    form.set(`${at}[type]`, 'fixed_amount');
    form.set(`${at}[display_name]`, d.name);
    form.set(`${at}[fixed_amount][amount]`, d.cents);
    form.set(`${at}[fixed_amount][currency]`, 'eur');
  });
  cart.forEach((l, i) => {
    const p = PRODUCTS[l.id], at = `line_items[${i}]`;
    form.set(`${at}[quantity]`, l.q);
    form.set(`${at}[price_data][currency]`, 'eur');
    form.set(`${at}[price_data][unit_amount]`, p.cents);
    form.set(`${at}[price_data][product_data][name]`, `${p.name}, ${COLOURS[l.c]}, ${l.size}`);
  });

  let session = null;
  try {
    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.STRIPE_KEY}`,
        'stripe-version': '2026-12-16.endive',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: form,
    });
    session = await res.json();
    if (!res.ok) console.error('Stripe refused:', session.error && session.error.code, session.error && session.error.type);
  } catch {
    console.error('Stripe could not be reached');
  }
  if (!session || !session.url) return reply({ error: 'payment' }, 502);
  return reply({ url: session.url });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/shop' && request.method === 'GET') return reply({ mode: mode(env) });
    if (url.pathname === '/api/checkout' && request.method === 'POST') return checkout(request, env, url);
    if (url.pathname.startsWith('/api/')) return reply({ error: 'not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};
