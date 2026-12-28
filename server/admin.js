import { Router } from 'express';
import { z } from 'zod';
import { config } from './config.js';
import { one, query, transaction } from './db.js';
import { HttpError, fields, parse } from './http.js';
import { changePassword, checkLogin, endSession, requireAdmin, startSession } from './auth.js';
import { STATUS, expireUnpaid, moveOrder, nextStatuses } from './orders.js';
import { orderChanged, refundNeeded } from './mail.js';
import { missingBusinessDetails } from './pages.js';

const id = z.object({ id: z.coerce.number().int().positive() });
const rupee = (label) => z.number({ error: `Enter ${label} in rupees.` }).min(0, `Enter ${label} in rupees.`).max(1_000_000).transform((n) => Math.round(n * 100));
const day = z.iso.date('Use a real date.').optional();
const product = z.object({
  category_id: z.number({ error: 'Choose a section.' }).int().positive(),
  group_name: z.string({ error: 'Enter a group.' }).trim().min(1, 'Enter a group, for example Paneer.').max(60),
  name: z.string({ error: 'Enter the dish name.' }).trim().min(2, 'Enter the dish name.').max(100),
  description: z.string().trim().max(300).default(''),
  diet: z.enum(['veg', 'non-veg', 'egg'], { error: 'Choose veg, non-veg or egg.' }),
  price: rupee('the price').refine((n) => n > 0, 'The price must be more than zero.'),
  stock: z.number({ error: 'Enter the stock as a whole number, or leave it empty.' }).int().min(0).max(100_000).nullable().default(null),
  is_available: z.boolean().default(true),
});
const columns = ['category_id', 'group_name', 'name', 'description', 'diet', 'price', 'stock', 'is_available'];
const slugify = (s) => s.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().toLowerCase().replace(/[\s_-]+/g, '-') || 'dish';
const like = (s) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

export function adminRoutes(limits) {
  const r = Router();

  r.post('/login', limits.login, async (req, res) => {
    const v = parse(z.object({ email: fields.email, password: z.string({ error: 'Enter your password.' }).min(1, 'Enter your password.').max(200) }), req.body);
    const admin = await checkLogin('admin', v.email, v.password);
    await startSession(res, 'admin', admin.id);
    res.json({ ok: true });
  });
  r.post('/logout', async (req, res) => {
    await endSession(req, res, 'admin');
    res.json({ ok: true });
  });

  r.use(requireAdmin); // everything below needs an administrator

  r.post('/password', limits.login, async (req, res) => {
    const v = parse(z.object({ current: z.string().min(1, 'Enter your current password.').max(200), password: z.string().min(12, 'Use at least 12 characters.').max(200) }), req.body);
    await changePassword('admin', req.admin, v.current, v.password);
    await startSession(res, 'admin', req.admin.id);
    res.json({ ok: true });
  });

  r.get('/overview', async (req, res) => {
    await expireUnpaid();
    const totals = await one(`select
      count(*) filter (where status <> 'awaiting_payment') as orders,
      coalesce(sum(total) filter (where payment_status = 'paid'), 0)::bigint as revenue,
      count(*) filter (where status in ('received', 'confirmed', 'processing', 'shipped', 'out_for_delivery')) as pending,
      count(*) filter (where status = 'delivered') as completed,
      count(*) filter (where payment_status = 'refund_due') as refunds from orders`);
    const { accepting_orders } = await one('select accepting_orders from settings');
    const todo = [
      ...(accepting_orders ? [] : ['Online ordering is closed. Check the charges under Settings, then open it.']),
      ...(config.mail ? [] : ['Email is not set up, so customers cannot sign up or get order updates.']),
      ...(config.razorpay ? [] : ['Razorpay is not set up, so customers can only pay cash on delivery.']),
      ...(config.razorpay?.keyId.startsWith('rzp_test_') ? ['Razorpay is in test mode. No real money is taken.'] : []),
      ...(missingBusinessDetails.length ? [`The policy pages still have blanks: ${missingBusinessDetails.join(', ')}. Fill them in views/business.json.`] : []),
    ];
    res.json({ ...totals, todo, email: req.admin.email });
  });

  r.get('/orders', async (req, res) => {
    await expireUnpaid();
    const q = parse(z.object({ search: z.string().trim().max(100).default(''), status: z.enum(['', ...Object.keys(STATUS)]).default(''), from: day, to: day, page: z.coerce.number().int().min(1).default(1) }),
      Object.fromEntries(Object.entries(req.query).filter(([, v]) => v !== '')));
    const rows = await query(
      `select number, customer_name, customer_phone, total, status, payment_method, payment_status, created_at, count(*) over () as matches from orders
       where ($1 = '' or number ilike $2 or customer_name ilike $2 or customer_phone ilike $2 or customer_email ilike $2)
         and ($3 = '' or status = $3)
         and ($4::date is null or created_at >= $4::date::timestamp at time zone 'Asia/Kolkata')
         and ($5::date is null or created_at < ($5::date + 1)::timestamp at time zone 'Asia/Kolkata')
       order by created_at desc, id desc limit 50 offset $6`, [q.search, like(q.search), q.status, q.from ?? null, q.to ?? null, (q.page - 1) * 50]);
    res.json({ matches: rows[0]?.matches ?? 0, orders: rows.map(({ matches, ...o }) => ({ ...o, status_label: STATUS[o.status] })) });
  });

  const detail = async (number) => {
    const o = await one('select * from orders where number = $1', [number]);
    if (!o) throw new HttpError(404, 'No order has that number.');
    const { id: orderId, idempotency_key, user_id, ...order } = o;
    return {
      ...order, status_label: STATUS[o.status],
      items: await query('select name, price, quantity from order_items where order_id = $1 order by id', [orderId]),
      events: (await query('select e.status, e.created_at, a.email as by from order_events e left join admin_users a on a.id = e.admin_id where e.order_id = $1 order by e.id', [orderId])).map((e) => ({ ...e, label: STATUS[e.status] })),
      payments: await query('select provider, provider_order_id, provider_payment_id, amount, status, updated_at from payments where order_id = $1 order by id', [orderId]),
      next: nextStatuses(o).map((s) => ({ status: s, label: STATUS[s] })),
    };
  };
  r.get('/orders/:number', async (req, res) => res.json(await detail(req.params.number)));

  r.patch('/orders/:number', async (req, res) => {
    const { status } = parse(z.object({ status: z.enum(Object.keys(STATUS), { error: 'Choose a status.' }) }), req.body);
    const order = await transaction(async (db) => {
      const o = await db.one('select * from orders where number = $1 for update', [req.params.number]);
      if (!o) throw new HttpError(404, 'No order has that number.');
      if (!nextStatuses(o).includes(status)) throw new HttpError(409, `An order that is ${STATUS[o.status]} cannot become ${STATUS[status]}.`);
      return moveOrder(db, o, status, req.admin.id);
    });
    orderChanged(order, STATUS[status]);
    if (status === 'cancelled' && order.payment_status === 'refund_due') refundNeeded(order);
    res.json(await detail(order.number));
  });

  r.get('/products', async (req, res) => {
    res.json({
      categories: await query('select id, title from categories order by position'),
      products: await query(`select p.id, ${columns.map((c) => `p.${c}`).join(', ')}, c.title as category from products p join categories c on c.id = p.category_id where p.deleted_at is null order by c.position, p.id`),
    });
  });
  r.post('/products', async (req, res) => {
    const v = parse(product, req.body);
    const base = slugify(v.name);
    const taken = await one('select 1 from products where slug = $1', [base]);
    const row = await one(`insert into products (slug, ${columns.join(', ')}) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`, [taken ? `${base}-${Date.now().toString(36)}` : base, ...columns.map((c) => v[c])]);
    res.status(201).json(row);
  });
  r.put('/products/:id', async (req, res) => {
    const p = parse(id, req.params), v = parse(product, req.body);
    const row = await one(`update products set ${columns.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1 and deleted_at is null returning id`, [p.id, ...columns.map((c) => v[c])]);
    if (!row) throw new HttpError(404, 'That dish no longer exists.');
    res.json(row);
  });
  r.delete('/products/:id', async (req, res) => {
    const p = parse(id, req.params);
    await query('update products set deleted_at = now() where id = $1', [p.id]); // kept, so past orders still point at it
    res.json({ ok: true });
  });

  r.get('/customers', async (req, res) => {
    const search = String(req.query.search ?? '').trim().slice(0, 100);
    res.json(await query(
      `select u.name, u.email, u.phone, u.created_at, count(o.id) as orders, coalesce(sum(o.total) filter (where o.payment_status = 'paid'), 0)::bigint as spent
       from users u left join orders o on o.user_id = u.id and o.status <> 'awaiting_payment'
       where $1 = '' or u.name ilike $2 or u.email ilike $2 or u.phone ilike $2 group by u.id order by u.created_at desc limit 200`, [search, like(search)]));
  });

  r.get('/coupons', async (req, res) => res.json(await query('select * from coupons order by created_at desc')));
  r.post('/coupons', async (req, res) => {
    const v = parse(z.object({
      code: z.string({ error: 'Enter a code.' }).trim().toUpperCase().regex(/^[A-Z0-9]{3,20}$/, 'Use 3 to 20 letters and numbers.'),
      kind: z.enum(['percent', 'amount']), value: z.number({ error: 'Enter the discount.' }).positive('Enter the discount.').max(100_000),
      min_subtotal: rupee('the smallest basket').default(0),
    }).refine((c) => c.kind === 'amount' || (Number.isInteger(c.value) && c.value <= 100), { message: 'Enter a whole percentage from 1 to 100.', path: ['value'] }), req.body);
    const row = await one('insert into coupons (code, percent, amount, min_subtotal) values ($1, $2, $3, $4) on conflict do nothing returning code',
      [v.code, v.kind === 'percent' ? v.value : null, v.kind === 'amount' ? Math.round(v.value * 100) : null, v.min_subtotal]);
    if (!row) throw new HttpError(409, 'That code already exists.', 'code');
    res.status(201).json(row);
  });
  r.patch('/coupons/:code', async (req, res) => {
    const v = parse(z.object({ is_active: z.boolean() }), req.body);
    await query('update coupons set is_active = $2 where code = $1', [req.params.code, v.is_active]);
    res.json({ ok: true });
  });

  r.get('/settings', async (req, res) => {
    const { id: _, ...s } = await one("select *, to_char(opens_at, 'HH24:MI') as opens_at, to_char(closes_at, 'HH24:MI') as closes_at from settings");
    res.json(s);
  });
  r.put('/settings', async (req, res) => {
    const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a time.');
    const v = parse(z.object({
      accepting_orders: z.boolean(), cod_enabled: z.boolean(), opens_at: time, closes_at: time,
      tax_percent: z.number({ error: 'Enter the tax rate.' }).min(0).max(100), delivery_fee: rupee('the delivery fee'),
      free_delivery_over: rupee('the free delivery amount').nullable().transform((n) => n || null), min_order: rupee('the smallest order'),
      pincodes: z.array(z.string().regex(/^[1-9]\d{5}$/, 'Each PIN code needs 6 digits.')).max(200),
    }).refine((s) => s.opens_at < s.closes_at, { message: 'Closing time must be after opening time.', path: ['closes_at'] }), req.body);
    const keys = Object.keys(v);
    await query(`update settings set ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}`, keys.map((k) => v[k]));
    res.json({ ok: true });
  });
  return r;
}
