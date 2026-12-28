/* Runs the whole server against a real, throwaway Postgres database. Only Razorpay and Brevo are stood in for. */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl || !/test/.test(new URL(databaseUrl).pathname)) throw new Error('Set TEST_DATABASE_URL to a database with "test" in its name. It is wiped.');
Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: databaseUrl, SITE_URL: 'http://localhost', APP_SECRET: 'x'.repeat(40), CLIENT_IP_HEADER: 'cf-connecting-ip',
  ADMIN_EMAIL: 'owner@example.com', ADMIN_PASSWORD: 'a long admin password', BREVO_API_KEY: 'brevo', MAIL_FROM: 'bistro@example.com',
  RAZORPAY_KEY_ID: 'rzp_test_1', RAZORPAY_KEY_SECRET: 'key-secret', RAZORPAY_WEBHOOK_SECRET: 'hook-secret',
});

const { migrate, one, pool, query } = await import('../server/db.js');
await query('drop schema public cascade');
await query('create schema public');
const { bootstrapAdmin } = await import('../server/auth.js');
const { createApp } = await import('../server/app.js');

const mail = [], realFetch = globalThis.fetch, razorpay = { payments: {}, orders: 0, down: false };
globalThis.fetch = async (url, options) => {
  if (url.startsWith('https://api.brevo.com')) {
    const m = JSON.parse(options.body);
    mail.push({ to: m.to[0].email, subject: m.subject, html: m.htmlContent });
    return Response.json({}, { status: 201 });
  }
  if (url === 'https://api.razorpay.com/v1/orders') return razorpay.down ? new Response('down', { status: 500 }) : Response.json({ id: `order_${++razorpay.orders}` });
  if (url.startsWith('https://api.razorpay.com/v1/payments/')) return Response.json(razorpay.payments[url.split('/').pop()] ?? {}, { status: razorpay.payments[url.split('/').pop()] ? 200 : 404 });
  return realFetch(url, options);
};

let server, base, ip = 0;
before(async () => {
  await migrate();
  await migrate(); // running it again changes nothing
  await bootstrapAdmin();
  await query("update settings set accepting_orders = true, opens_at = '00:00', closes_at = '23:59:59'");
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${server.address().port}`;
});
after(async () => { server.close(); await pool.end(); });
beforeEach(() => { mail.length = 0; });

/** A browser: keeps cookies, sends Origin, and has its own address so rate limits do not mix between tests. */
function browser() {
  const jar = {}, from = `10.0.${++ip >> 8}.${ip & 255}`;
  const go = async (method, path, body, headers = {}) => {
    const res = await realFetch(base + path, {
      method, redirect: 'manual', body: body && JSON.stringify(body),
      headers: { origin: base, 'cf-connecting-ip': from, cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(body && { 'content-type': 'application/json' }), ...headers },
    });
    for (const c of res.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); if (v) jar[k] = v; else delete jar[k]; }
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, data: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null };
  };
  return { jar, get: (p) => go('GET', `/api${p}`), post: (p, b, h) => go('POST', `/api${p}`, b, h), patch: (p, b) => go('PATCH', `/api${p}`, b), put: (p, b) => go('PUT', `/api${p}`, b), del: (p) => go('DELETE', `/api${p}`), page: (p) => go('GET', p) };
}
const codeIn = (m) => m.subject.match(/^\d{6}/)[0];
const PASSWORD = 'a good password';
let people = 0;
async function customer(b = browser()) {
  const email = `guest${++people}@example.com`;
  const s = await b.post('/auth/signup', { name: 'Asha Rao', phone: '98765 43210', email, password: PASSWORD });
  assert.equal(s.status, 200, s.text);
  assert.equal((await b.post('/auth/verify', { code: codeIn(mail.findLast((m) => m.to === email)) })).status, 200);
  return Object.assign(b, { email });
}
async function admin() {
  const b = browser();
  assert.equal((await b.post('/admin/login', { email: 'owner@example.com', password: 'a long admin password' })).status, 200);
  return b;
}
const product = (slug) => one('select * from products where slug = $1', [slug]);
const address = { line1: '12 Garden Road', line2: '', city: 'Meerut', pincode: '250001' };
async function order(b, payment = 'cod', extra = {}) {
  const { total } = (await b.get(`/checkout?coupon=${extra.coupon ?? ''}`)).data;
  return b.post('/orders', { name: 'Asha Rao', phone: '9876543210', email: b.email, address, payment, total, key: crypto.randomUUID(), ...extra });
}
const hmac = (text, secret) => crypto.createHmac('sha256', secret).update(text).digest('hex');
let events = 0;
async function webhook(event, payment, { id = `evt_${++events}`, secret = 'hook-secret', refund } = {}) {
  const body = JSON.stringify({ event, payload: { payment: { entity: payment }, ...(refund && { refund: { entity: refund } }) } });
  const res = await realFetch(`${base}/api/webhooks/razorpay`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-razorpay-signature': hmac(body, secret), 'x-razorpay-event-id': id } });
  return res.status;
}

test('every page opens, and no internal link is dead', async () => {
  const b = await customer(), seen = new Set(), queue = ['/', '/admin', '/cart', '/checkout', '/verify', '/reset'];
  while (queue.length) {
    const path = queue.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    const res = await b.page(path);
    assert.equal(res.status, 200, path);
    if (!res.headers.get('content-type').includes('html')) continue;
    assert.doesNotMatch(res.text, /\{\{|undefined|href="#?"/, path);
    for (const [, ref] of res.text.matchAll(/(?:href|src)="(\/[^"]*)"/g)) {
      const [target, hash] = ref.split('#');
      queue.push(target);
      if (hash) assert.match((await b.page(target)).text, new RegExp(`id="${hash}"`), ref);
    }
  }
  assert.ok(seen.has('/privacy') && seen.has('/refunds') && seen.has('/shipping'));
  assert.equal((await b.page('/nothing')).status, 404);
});

test('the menu page and home page show what is in the database, safely', async () => {
  const kofta = await product('malai-kofta');
  await query("update products set price = 51250, name = '<img src=x onerror=alert(1)>' where id = $1", [kofta.id]);
  for (const path of ['/', '/menu']) {
    const { text } = await browser().page(path);
    assert.match(text, /₹512\.50/);
    assert.doesNotMatch(text, /<img src=x/);
  }
  await query('update products set price = $2, name = $3, is_available = false where id = $1', [kofta.id, kofta.price, kofta.name]);
  assert.match((await browser().page('/')).text, /Malai Kofta.*Sold out/);
  assert.equal((await browser().post('/cart/items', { productId: kofta.id })).status, 409);
  await query('update products set is_available = true where id = $1', [kofta.id]);
  assert.ok((await browser().get('/products?search=kofta')).data.some((p) => p.name === 'Malai Kofta'));
  assert.equal((await browser().get("/products?search=%25' or 1=1 --")).data.length, 0);
});

test('sign-up needs the emailed code, and nothing is stored in the clear', async () => {
  const b = browser(), email = 'new@example.com';
  await b.post('/auth/signup', { name: 'New Person', phone: '+91 9876543210', email: ' New@Example.com ', password: PASSWORD });
  assert.equal(await one('select 1 from users where email = $1', [email]), undefined);
  const code = codeIn(mail[0]);
  assert.doesNotMatch(JSON.stringify(await query('select * from otps where email = $1', [email])), new RegExp(`${code}|${PASSWORD}`));
  assert.equal((await browser().post('/auth/verify', { code })).status, 400, 'the code is useless in another browser');
  assert.equal((await b.post('/auth/verify', { code: code === '000000' ? '000001' : '000000' })).status, 400);
  assert.equal((await b.get('/account')).status, 401);
  assert.equal((await b.post('/auth/verify', { code })).status, 200);
  assert.equal((await b.get('/account')).data.email, email);
  assert.equal((await b.post('/auth/verify', { code })).status, 400, 'a code works once');
  const user = await one('select * from users where email = $1', [email]);
  assert.equal(user.phone, '9876543210');
  assert.ok(!user.password_hash.includes(PASSWORD));
  assert.equal(await one('select 1 from sessions where token_hash = $1', [b.jar.session]), undefined);
});

test('a code stops working after five wrong guesses, and after ten minutes', async () => {
  const b = browser();
  await b.post('/auth/signup', { name: 'Guess Er', phone: '9876543210', email: 'guess@example.com', password: PASSWORD });
  const code = codeIn(mail[0]), wrong = code === '111111' ? '222222' : '111111';
  await Promise.all(Array.from({ length: 5 }, () => b.post('/auth/verify', { code: wrong })));
  assert.equal((await b.post('/auth/verify', { code })).status, 400);
  assert.equal((await b.post('/auth/resend', { purpose: 'signup' })).status, 200);
  await query("update otps set expires_at = now() - interval '1 second' where email = 'guess@example.com'");
  assert.equal((await b.post('/auth/verify', { code: codeIn(mail[1]) })).status, 400);
});

test('signing up again and forgetting a password do not reveal who has an account', async () => {
  const { email } = await customer();
  mail.length = 0;
  const known = await browser().post('/auth/signup', { name: 'Some One', phone: '9876543210', email, password: PASSWORD });
  const unknown = await browser().post('/auth/signup', { name: 'Some One', phone: '9876543210', email: 'unknown@example.com', password: PASSWORD });
  assert.deepEqual([known.status, known.data], [unknown.status, unknown.data]);
  assert.match(mail[0].subject, /already have an account/);
  const a = await browser().post('/auth/forgot', { email }), z = await browser().post('/auth/forgot', { email: 'nobody@example.com' });
  assert.deepEqual([a.status, a.data], [z.status, z.data]);
  assert.ok(!mail.some((m) => m.to === 'nobody@example.com'));
});

test('login, logout and password reset', async () => {
  const first = await customer(), { email } = first;
  const b = browser();
  assert.equal((await b.post('/auth/login', { email, password: 'wrong password' })).status, 401);
  assert.equal((await b.post('/auth/login', { email, password: PASSWORD })).status, 200);
  const old = b.jar.session;
  await b.post('/auth/logout');
  b.jar.session = old;
  assert.equal((await b.get('/account')).status, 401, 'logging out ends the session on the server');

  await b.post('/auth/forgot', { email });
  const code = codeIn(mail.findLast((m) => m.to === email));
  assert.equal((await b.post('/auth/reset', { code, password: 'short' })).data.field, 'password');
  assert.equal((await b.post('/auth/reset', { code, password: 'another good one' })).status, 200);
  assert.equal((await first.get('/account')).status, 401, 'a reset logs out every device');
  assert.equal((await browser().post('/auth/login', { email, password: PASSWORD })).status, 401);
  assert.equal((await browser().post('/auth/login', { email, password: 'another good one' })).status, 200);
});

test('repeated logins and codes are limited', async () => {
  const b = browser();
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await b.post('/auth/login', { email: 'victim@example.com', password: 'guess' })).status);
  assert.deepEqual([codes[9], codes[10]], [401, 429]);
  const sent = [];
  for (let i = 0; i < 6; i++) sent.push((await browser().post('/auth/forgot', { email: 'flood@example.com' })).status);
  assert.deepEqual([sent[4], sent[5]], [200, 429]);
});

test('requests from other sites and malformed requests are refused', async () => {
  const b = await customer();
  assert.equal((await b.post('/auth/logout', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await b.get('/account')).status, 200);
  assert.equal((await b.post('/cart/items', { productId: '1; drop table users' })).status, 400);
  assert.equal((await b.post('/cart/items', { productId: 1, quantity: -5 })).status, 400);
  const bad = await realFetch(`${base}/api/auth/login`, { method: 'POST', body: '{', headers: { origin: base, 'content-type': 'application/json' } });
  assert.equal(bad.status, 400);
  const csp = (await b.page('/')).headers.get('content-security-policy');
  assert.match(csp, /script-src 'self' 'sha256-/);
  assert.doesNotMatch(csp, /unsafe-inline|razorpay/);
});

test('the basket adds up, and follows the visitor into an account', async () => {
  const b = browser(), kofta = await product('malai-kofta'), jalebi = await product('jalebi-rabri');
  await b.post('/cart/items', { productId: kofta.id });
  await b.post('/cart/items', { productId: kofta.id, quantity: 2 });
  await b.post('/cart/items', { productId: jalebi.id });
  let cart = (await b.patch(`/cart/items/${kofta.id}`, { quantity: 2 })).data;
  assert.equal(cart.count, 3);
  assert.equal(cart.subtotal, 2 * 50900 + 29900);
  assert.equal(cart.tax, Math.round(131700 * 0.05));
  assert.equal(cart.total, cart.subtotal + cart.tax);
  await customer(b);
  assert.equal((await b.get('/cart')).data.count, 3);
  cart = (await b.del(`/cart/items/${kofta.id}`)).data;
  assert.deepEqual(cart.items.map((i) => i.name), ['Jalebi Rabri']);
  assert.equal((await browser().get('/cart')).data.count, 0);
});

test('cash order: right total, stock, emails, tracking and history', async () => {
  const b = await customer(), dish = await product('shahi-paneer');
  await query('update products set stock = 3 where id = $1', [dish.id]);
  await query('update settings set delivery_fee = 4000, free_delivery_over = 200000');
  await query("insert into coupons (code, percent, min_subtotal) values ('TEN', 10, 100000)");
  await b.post('/cart/items', { productId: dish.id, quantity: 1 });
  assert.match((await b.get('/checkout?coupon=ten')).data.couponProblem, /₹1,000/);
  assert.equal((await b.post('/cart/items', { productId: dish.id, quantity: 3 })).status, 409, 'more than the stock');
  await b.post('/cart/items', { productId: dish.id, quantity: 1 });
  assert.equal((await order(b, 'cod', { total: 100 })).status, 409, 'a total made up by the browser');
  mail.length = 0;
  const key = crypto.randomUUID();
  const [one_, two] = await Promise.all([order(b, 'cod', { key, coupon: 'ten' }), order(b, 'cod', { key, coupon: 'ten' })]);
  assert.equal(one_.status, 201, one_.text);
  assert.equal(two.data?.number ?? one_.data.number, one_.data.number, 'a double click makes one order');
  const o = (await b.get(`/orders/${one_.data.number}`)).data;
  assert.deepEqual([o.subtotal, o.discount, o.tax, o.delivery_fee, o.total], [105000, 10500, 4725, 4000, 103225]);
  assert.deepEqual([o.status, o.payment_status, o.items[0].quantity], ['received', 'pending', 2]);
  assert.equal((await product('shahi-paneer')).stock, 1);
  assert.equal((await b.get('/cart')).data.count, 0);
  assert.equal((await b.get('/orders')).data.length, 1);
  assert.equal((await b.get('/account')).data.addresses.length, 1);
  assert.deepEqual(mail.map((m) => m.to).sort(), [b.email, 'owner@example.com'].sort());

  assert.equal((await b.post(`/orders/${o.number}/cancel`)).status, 200);
  assert.equal((await b.post(`/orders/${o.number}/cancel`)).status, 409);
  assert.equal((await product('shahi-paneer')).stock, 3);
  await query('update settings set delivery_fee = 0, free_delivery_over = null');
  await query('update products set stock = null where id = $1', [dish.id]);
});

test('two customers cannot buy the last portion', async () => {
  const dish = await product('banana-split');
  await query('update products set stock = 1 where id = $1', [dish.id]);
  const buyers = [await customer(), await customer()];
  for (const b of buyers) await b.post('/cart/items', { productId: dish.id });
  const results = await Promise.all(buyers.map((b) => order(b)));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await product('banana-split')).stock, 0);
});

test('ordering respects closing, the smallest order, PIN codes and address checks', async () => {
  const b = await customer();
  await b.post('/cart/items', { productId: (await product('cappuccino')).id });
  for (const [change, undo, pattern] of [
    ['accepting_orders = false', 'accepting_orders = true', /closed/], ['min_order = 50000', 'min_order = 0', /smallest/],
    ["pincodes = '{110001}'", "pincodes = '{}'", /does not deliver/], ['cod_enabled = false', 'cod_enabled = true', /not available/]]) {
    await query(`update settings set ${change}`);
    const r = await order(b);
    await query(`update settings set ${undo}`);
    assert.equal(r.status, 409);
    assert.match(r.data.error, pattern);
  }
  assert.equal((await order(b, 'cod', { address: { ...address, pincode: '12' } })).data.field, 'address.pincode');
  assert.equal((await order(b)).status, 201);
});

test('customers cannot see or touch each other’s orders, and cannot reach the desk', async () => {
  const a = await customer(), z = await customer();
  await a.post('/cart/items', { productId: (await product('cappuccino')).id });
  const { number } = (await order(a)).data;
  const [saved] = (await a.get('/account')).data.addresses;
  assert.equal((await z.get(`/orders/${number}`)).status, 404);
  assert.equal((await z.post(`/orders/${number}/cancel`)).status, 404);
  assert.equal((await z.post(`/orders/${number}/pay`)).status, 404);
  await z.del(`/account/addresses/${saved.id}`);
  assert.equal((await a.get('/account')).data.addresses.length, 1);
  assert.equal((await browser().get('/orders')).status, 401);
  assert.equal((await browser().page('/account')).status, 302);
  for (const b of [z, browser()]) {
    for (const path of ['/overview', '/orders', `/orders/${number}`, '/products', '/customers', '/coupons', '/settings']) assert.equal((await b.get(`/admin${path}`)).status, 401, path);
    assert.equal((await b.patch(`/admin/orders/${number}`, { status: 'delivered' })).status, 401);
    assert.equal((await b.put('/admin/settings', {})).status, 401);
    assert.equal((await b.post('/admin/products', {})).status, 401);
  }
  z.jar.admin = z.jar.session;
  assert.equal((await z.get('/admin/orders')).status, 401, 'a customer login is not an admin login');
  assert.equal((await z.post('/admin/login', { email: z.email, password: PASSWORD })).status, 401);
});

test('the desk finds orders, moves them on, and the customer sees it', async () => {
  const b = await customer(), desk = await admin();
  await b.post('/cart/items', { productId: (await product('cappuccino')).id });
  const { number } = (await order(b, 'cod', { name: 'Zubin Findme' })).data;
  for (const q of [`search=${number}`, 'search=findme', 'search=findme&status=received', `search=findme&from=${new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)}`]) assert.equal((await desk.get(`/admin/orders?${q}`)).data.matches, 1, q);
  assert.equal((await desk.get('/admin/orders?search=findme&status=delivered')).data.matches, 0);
  assert.equal((await desk.get('/admin/orders?search=findme&to=2020-01-01')).data.matches, 0);
  assert.equal((await desk.get('/admin/orders?search=%25')).data.matches, 0);

  const before = (await desk.get('/admin/overview')).data;
  mail.length = 0;
  for (const status of ['confirmed', 'processing', 'shipped', 'out_for_delivery', 'delivered']) {
    assert.equal((await desk.patch(`/admin/orders/${number}`, { status })).status, 200, status);
    assert.equal((await b.get(`/orders/${number}`)).data.status, status);
  }
  assert.deepEqual(mail.map((m) => m.to), Array(5).fill(b.email));
  assert.equal((await desk.patch(`/admin/orders/${number}`, { status: 'received' })).status, 409);
  assert.equal((await b.post(`/orders/${number}/cancel`)).status, 409);
  const done = (await b.get(`/orders/${number}`)).data, now = (await desk.get('/admin/overview')).data;
  assert.equal(done.payment_status, 'paid');
  assert.ok(done.steps.every((s) => s.at));
  assert.deepEqual([now.revenue - before.revenue, now.pending - before.pending, now.completed - before.completed], [done.total, -1, 1]);
  assert.equal((await desk.get('/admin/customers?search=' + b.email)).data[0].spent, done.total);
});

test('the desk manages dishes, discounts and settings', async () => {
  const desk = await admin();
  const { categories } = (await desk.get('/admin/products')).data;
  const dish = { category_id: categories[0].id, group_name: 'From the tandoor', name: 'Test Kebab', diet: 'veg', price: 199.5, stock: 5, is_available: true };
  assert.equal((await desk.post('/admin/products', { ...dish, price: 0 })).status, 400);
  const { id } = (await desk.post('/admin/products', dish)).data;
  assert.match((await browser().page('/menu')).text, /Test Kebab.*₹199\.50/);
  const b = await customer();
  await b.post('/cart/items', { productId: id });
  await desk.put(`/admin/products/${id}`, { ...dish, price: 250 });
  assert.equal((await b.get('/cart')).data.subtotal, 25000);
  const { number } = (await order(b)).data;
  await desk.del(`/admin/products/${id}`);
  assert.doesNotMatch((await browser().page('/menu')).text, /Test Kebab/);
  assert.equal((await b.get(`/orders/${number}`)).data.items[0].name, 'Test Kebab');

  assert.equal((await desk.post('/admin/coupons', { code: 'fifty', kind: 'amount', value: 50 })).status, 201);
  assert.equal((await desk.post('/admin/coupons', { code: 'FIFTY', kind: 'amount', value: 50 })).status, 409);
  assert.equal((await desk.post('/admin/coupons', { code: 'ALL', kind: 'percent', value: 101 })).status, 400);
  await desk.patch('/admin/coupons/FIFTY', { is_active: false });
  assert.match((await b.get('/checkout?coupon=fifty')).data.couponProblem, /not valid/);
  const s = (await desk.get('/admin/settings')).data;
  assert.equal((await desk.put('/admin/settings', { ...s, closes_at: '23:59', delivery_fee: 30, free_delivery_over: null, min_order: 0 })).status, 200);
  assert.equal((await one('select delivery_fee from settings')).delivery_fee, 3000);
  await query("update settings set delivery_fee = 0, closes_at = '23:59:59'");
});

async function onlineOrder() {
  const b = await customer();
  await b.post('/cart/items', { productId: (await product('margherita')).id });
  const r = await order(b, 'razorpay');
  assert.equal(r.status, 201, r.text);
  const { number, razorpay: details } = r.data, id = `pay_${crypto.randomUUID().slice(0, 8)}`;
  const payment = { id, order_id: details.order_id, amount: details.amount, currency: 'INR', status: 'captured' };
  const proof = { razorpay_order_id: details.order_id, razorpay_payment_id: id, razorpay_signature: hmac(`${details.order_id}|${id}`, 'key-secret') };
  const state = async () => { const o = (await b.get(`/orders/${number}`)).data; return [o.status, o.payment_status]; };
  return { b, number, details, payment, proof, state };
}

test('an online order is paid only on proof from Razorpay', async () => {
  const { b, number, details, payment, proof, state } = await onlineOrder();
  assert.doesNotMatch(JSON.stringify(details), /secret/);
  assert.equal(details.amount, 60900);
  assert.deepEqual(await state(), ['awaiting_payment', 'pending']);
  await b.page(`/orders/${number}`);
  assert.deepEqual(await state(), ['awaiting_payment', 'pending'], 'opening the order page pays nothing');
  assert.equal((await b.get('/cart')).data.count, 1, 'the basket stays until it is paid');
  assert.ok(!mail.some((m) => /New order/.test(m.subject)), 'the kitchen hears nothing yet');

  assert.equal((await b.post('/payments/verify', { ...proof, razorpay_signature: 'f'.repeat(64) })).status, 400);
  assert.equal((await (await customer()).post('/payments/verify', proof)).status, 400, 'someone else’s payment');
  razorpay.payments[payment.id] = { ...payment, status: 'authorized' };
  assert.equal((await b.post('/payments/verify', proof)).data.paid, false);
  razorpay.payments[payment.id] = { ...payment, order_id: 'order_other' };
  assert.equal((await b.post('/payments/verify', proof)).data.paid, false);
  assert.deepEqual(await state(), ['awaiting_payment', 'pending']);
  razorpay.payments[payment.id] = payment;
  assert.equal((await b.post('/payments/verify', proof)).data.paid, true);
  assert.deepEqual(await state(), ['received', 'paid']);
  assert.equal((await b.get('/cart')).data.count, 0);

  assert.equal(await webhook('payment.captured', payment), 200);
  assert.equal(mail.filter((m) => /New order/.test(m.subject)).length, 1, 'announced once');
  assert.equal((await b.post(`/orders/${number}/pay`)).status, 409);
});

test('the webhook alone can confirm a payment, and a forged one cannot', async () => {
  const { payment, state } = await onlineOrder();
  assert.equal(await webhook('payment.captured', payment, { secret: 'guess' }), 400);
  assert.equal(await webhook('payment.failed', { ...payment, status: 'failed' }), 200);
  assert.deepEqual(await state(), ['awaiting_payment', 'pending'], 'a failed try can be tried again');
  assert.equal(await webhook('payment.captured', { ...payment, amount: 100 }), 500, 'the wrong amount');
  assert.deepEqual(await state(), ['awaiting_payment', 'pending']);
  assert.deepEqual(await Promise.all([webhook('order.paid', payment, { id: 'same' }), webhook('payment.captured', payment), webhook('order.paid', payment, { id: 'same' })]), [200, 200, 200]);
  assert.deepEqual(await state(), ['received', 'paid']);
  assert.equal(mail.filter((m) => /New order/.test(m.subject)).length, 1);
});

test('unpaid orders expire, and late or cancelled payments are flagged for refund', async () => {
  const late = await onlineOrder();
  await query("update orders set created_at = now() - interval '31 minutes' where number = $1", [late.number]);
  assert.deepEqual(await late.state(), ['cancelled', 'failed']);
  await webhook('payment.captured', late.payment);
  assert.deepEqual(await late.state(), ['cancelled', 'refund_due']);
  assert.ok(mail.some((m) => m.to === 'owner@example.com' && /Refund needed/.test(m.subject)));

  const paid = await onlineOrder(), desk = await admin();
  await webhook('payment.captured', paid.payment);
  assert.equal((await desk.patch(`/admin/orders/${paid.number}`, { status: 'cancelled' })).status, 200);
  assert.deepEqual(await paid.state(), ['cancelled', 'refund_due']);
  await webhook('refund.processed', { ...paid.payment, amount_refunded: 100 }, { refund: { payment_id: paid.payment.id } });
  assert.deepEqual(await paid.state(), ['cancelled', 'refund_due'], 'a part refund is not the whole');
  await webhook('refund.processed', { ...paid.payment, amount_refunded: paid.payment.amount }, { refund: { payment_id: paid.payment.id } });
  assert.deepEqual(await paid.state(), ['cancelled', 'refunded']);
});

test('if Razorpay is down the order waits, and paying again uses the same order', async () => {
  const b = await customer();
  await b.post('/cart/items', { productId: (await product('margherita')).id });
  razorpay.down = true;
  const r = await order(b, 'razorpay');
  razorpay.down = false;
  assert.equal(r.status, 502);
  const [o] = (await b.get('/orders')).data;
  const first = (await b.post(`/orders/${o.number}/pay`)).data, second = (await b.post(`/orders/${o.number}/pay`)).data;
  assert.equal(first.order_id, second.order_id);
});
