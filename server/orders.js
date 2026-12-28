import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { config } from './config.js';
import { one, query, transaction } from './db.js';
import { HttpError, fields, parse } from './http.js';
import { requireUser } from './auth.js';
import { price } from './pricing.js';
import { orderChanged, orderPlaced, refundNeeded } from './mail.js';
import { checkoutSignatureIsValid, createRazorpayOrder, fetchPayment, webhookSignatureIsValid } from './razorpay.js';

export const STATUS = {
  awaiting_payment: 'Awaiting Payment', received: 'Order Received', confirmed: 'Order Confirmed', processing: 'Processing',
  shipped: 'Shipped', out_for_delivery: 'Out for Delivery', delivered: 'Delivered', cancelled: 'Cancelled',
};
const FORWARD = ['received', 'confirmed', 'processing', 'shipped', 'out_for_delivery', 'delivered'];

const withItems = async (db, order) => ({ ...order, items: await db.query('select name, price, quantity from order_items where order_id = $1 order by id', [order.id]) });

/** Changes an order's status and records it. Cancelling returns stock and flags a refund if money was taken. */
export async function moveOrder(db, order, status, adminId = null) {
  let payment = order.payment_status;
  if (status === 'cancelled') {
    // Locked in the same order as a checkout locks them, so the two cannot deadlock.
    await db.query('select id from products where id in (select product_id from order_items where order_id = $1) order by id for update', [order.id]);
    await db.query('update products p set stock = p.stock + i.quantity from (select product_id, sum(quantity)::int as quantity from order_items where order_id = $1 group by 1) i where p.id = i.product_id and p.stock is not null', [order.id]);
    payment = order.payment_status === 'paid' ? 'refund_due' : order.payment_status === 'pending' ? 'failed' : order.payment_status;
  }
  if (status === 'delivered' && order.payment_method === 'cod') payment = 'paid';
  if (payment !== order.payment_status) await db.query('update payments set status = $2, updated_at = now() where order_id = $1', [order.id, payment]);
  await db.query('insert into order_events (order_id, status, admin_id) values ($1, $2, $3)', [order.id, status, adminId]);
  return db.one('update orders set status = $2, payment_status = $3, updated_at = now() where id = $1 returning *', [order.id, status, payment]);
}

export function nextStatuses(order) {
  const at = FORWARD.indexOf(order.status);
  if (order.status === 'awaiting_payment') return ['cancelled'];
  if (at < 0 || order.status === 'delivered') return [];
  return [...FORWARD.slice(at + 1), 'cancelled'];
}

/** Frees stock held by online orders nobody paid for. A late payment on one is flagged for refund. */
export async function expireUnpaid() {
  const stale = await query("select id from orders where status = 'awaiting_payment' and created_at < now() - interval '30 minutes'");
  for (const { id } of stale) {
    await transaction(async (db) => {
      const order = await db.one("select * from orders where id = $1 and status = 'awaiting_payment' for update", [id]);
      if (order) await moveOrder(db, order, 'cancelled');
    });
  }
}

const emptyCart = (db, userId) => db.query('delete from cart_items where cart_id = (select id from carts where user_id = $1)', [userId]);

/** Records a captured payment once, whichever of the browser and the webhook reports it first. */
async function markPaid(razorpayOrderId, payment) {
  const result = await transaction(async (db) => {
    const p = await db.one('select * from payments where provider_order_id = $1', [razorpayOrderId]);
    if (!p) return null;
    const order = await db.one('select * from orders where id = $1 for update', [p.order_id]);
    if (['paid', 'refund_due', 'refunded'].includes(order.payment_status)) return { order };
    if (payment.amount !== p.amount || payment.currency !== 'INR') throw new Error(`Payment ${payment.id} does not match the amount of order ${order.number}`);
    const late = order.status !== 'awaiting_payment';
    const status = late ? 'refund_due' : 'paid';
    await db.query('update payments set status = $2, provider_payment_id = $3, updated_at = now() where id = $1', [p.id, status, payment.id]);
    const paid = await db.one('update orders set payment_status = $2, updated_at = now() where id = $1 returning *', [order.id, status]);
    if (late) return { order: paid, late };
    await emptyCart(db, order.user_id);
    return { order: await withItems(db, await moveOrder(db, paid, 'received')), placed: true };
  });
  if (result?.placed) orderPlaced(result.order);
  if (result?.late) refundNeeded(result.order);
  return result?.order;
}

const checkoutPayload = (order, razorpayOrderId) => ({
  key: config.razorpay.keyId, order_id: razorpayOrderId, amount: order.total, currency: 'INR', name: "Meera's Bistro", description: `Order ${order.number}`,
  prefill: { name: order.customer_name, email: order.customer_email, contact: `+91${order.customer_phone}` },
});
const publicOrder = ({ id, user_id, idempotency_key, ...o }) => ({ ...o, status_label: STATUS[o.status] });
const newNumber = () => {
  const letters = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(2).replaceAll('-', '');
  return `MB${day}-${Array.from({ length: 6 }, () => letters[crypto.randomInt(letters.length)]).join('')}`;
};
const cartOf = (db, userId) => db.one('select id from carts where user_id = $1', [userId]).then((c) => c?.id);

export function orderRoutes(limits) {
  const r = Router();

  r.get('/checkout', requireUser, async (req, res) => {
    const db = { query, one };
    const { settings, ...totals } = await price(db, await cartOf(db, req.user.id), String(req.query.coupon ?? '').slice(0, 40));
    res.json({
      ...totals,
      methods: [...(config.razorpay ? ['razorpay'] : []), ...(settings.cod_enabled ? ['cod'] : [])],
      testMode: config.razorpay?.keyId.startsWith('rzp_test_') ?? false,
      addresses: await query('select id, line1, line2, city, pincode from addresses where user_id = $1 order by id desc', [req.user.id]),
      customer: { name: req.user.name, phone: req.user.phone, email: req.user.email },
    });
  });

  r.post('/orders', requireUser, limits.order, async (req, res) => {
    const v = parse(z.object({
      name: fields.name, phone: fields.phone, email: fields.email, address: fields.address,
      payment: z.enum(['cod', 'razorpay'], { error: 'Choose how to pay.' }),
      coupon: z.string().trim().max(40).nullish(), notes: z.string().trim().max(300, 'Keep the note under 300 characters.').default(''),
      total: z.number().int(), key: z.uuid(),
    }), req.body);
    if (v.payment === 'razorpay' && !config.razorpay) throw new HttpError(400, 'Online payment is not available yet.');
    await expireUnpaid();

    const { order, repeat } = await transaction(async (db) => {
      // One checkout at a time per customer, so a double click cannot order twice.
      await db.query('select 1 from users where id = $1 for update', [req.user.id]);
      const before = await db.one('select * from orders where user_id = $1 and idempotency_key = $2', [req.user.id, v.key]);
      if (before) return { order: before, repeat: true };
      const cartId = await cartOf(db, req.user.id);
      await db.query('select p.id from products p join cart_items i on i.product_id = p.id where i.cart_id = $1 order by p.id for update of p', [cartId ?? 0]);
      const t = await price(db, cartId, v.coupon);
      if (t.problems.length) throw new HttpError(409, t.problems[0]);
      if (t.couponProblem) throw new HttpError(409, t.couponProblem, 'coupon');
      if (t.settings.pincodes.length && !t.settings.pincodes.includes(v.address.pincode)) throw new HttpError(409, `The bistro does not deliver to ${v.address.pincode} yet.`, 'address.pincode');
      if (v.payment === 'cod' && !t.settings.cod_enabled) throw new HttpError(409, 'Cash on delivery is not available right now.');
      if (t.total !== v.total) throw new HttpError(409, 'Prices changed while you were checking out. Look at the new total, then order again.');
      if (v.payment === 'razorpay' && t.total < 100) throw new HttpError(409, 'Online payment starts at ₹1. Choose cash on delivery.');
      const status = v.payment === 'cod' ? 'received' : 'awaiting_payment';
      const o = await db.one(
        `insert into orders (number, user_id, status, payment_method, customer_name, customer_phone, customer_email, delivery_address, notes,
           subtotal, discount, coupon_code, tax_percent, tax, delivery_fee, total, idempotency_key)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) returning *`,
        [newNumber(), req.user.id, status, v.payment, v.name, v.phone, v.email, v.address, v.notes, t.subtotal, t.discount, t.coupon, t.taxPercent, t.tax, t.delivery, t.total, v.key]);
      for (const i of t.items) {
        await db.query('insert into order_items (order_id, product_id, name, price, quantity) values ($1, $2, $3, $4, $5)', [o.id, i.id, i.name, i.price, i.quantity]);
        await db.query('update products set stock = stock - $2 where id = $1 and stock is not null', [i.id, i.quantity]);
      }
      await db.query('insert into order_events (order_id, status) values ($1, $2)', [o.id, status]);
      await db.query('insert into payments (order_id, provider, amount) values ($1, $2, $3)', [o.id, v.payment, o.total]);
      const a = v.address;
      await db.query(
        `insert into addresses (user_id, line1, line2, city, pincode) select $1, $2, $3, $4, $5
         where not exists (select 1 from addresses where user_id = $1 and line1 = $2 and line2 = $3 and city = $4 and pincode = $5)`, [req.user.id, a.line1, a.line2, a.city, a.pincode]);
      if (v.payment === 'cod') await emptyCart(db, req.user.id);
      return { order: await withItems(db, o) };
    });

    if (order.payment_method === 'cod' && !repeat) orderPlaced(order);
    if (order.status !== 'awaiting_payment') return res.status(201).json({ number: order.number });
    res.status(201).json({ number: order.number, razorpay: await startPayment(order) });
  });

  /** Returns what Razorpay's checkout needs, creating the Razorpay order the first time. */
  async function startPayment(order) {
    try {
      return await transaction(async (db) => {
        const p = await db.one("select * from payments where order_id = $1 and provider = 'razorpay' for update", [order.id]);
        if (!p.provider_order_id) {
          p.provider_order_id = (await createRazorpayOrder(order.total, order.number)).id;
          await db.query('update payments set provider_order_id = $2 where id = $1', [p.id, p.provider_order_id]);
        }
        return checkoutPayload(order, p.provider_order_id);
      });
    } catch (err) {
      console.error(`Could not start payment for ${order.number}:`, err.message);
      throw new HttpError(502, `Payment could not be started. Your order ${order.number} is waiting under Orders, where you can try again.`);
    }
  }

  const ownOrder = async (req) => {
    const order = await one('select * from orders where number = $1 and user_id = $2', [String(req.params.number), req.user.id]);
    if (!order) throw new HttpError(404, 'That order was not found in your account.');
    return order;
  };

  r.get('/orders', requireUser, async (req, res) => {
    await expireUnpaid();
    const orders = await query('select number, status, payment_status, total, created_at from orders where user_id = $1 order by created_at desc limit 100', [req.user.id]);
    res.json(orders.map((o) => ({ ...o, status_label: STATUS[o.status] })));
  });

  r.get('/orders/:number', requireUser, async (req, res) => {
    await expireUnpaid();
    const order = await ownOrder(req);
    const events = await query('select status, created_at from order_events where order_id = $1 order by id', [order.id]);
    res.json({ ...publicOrder(await withItems({ query }, order)), steps: FORWARD.map((s) => ({ status: s, label: STATUS[s], at: events.find((e) => e.status === s)?.created_at ?? null })) });
  });

  r.post('/orders/:number/pay', requireUser, limits.order, async (req, res) => {
    await expireUnpaid();
    const order = await ownOrder(req);
    if (order.status !== 'awaiting_payment' || !config.razorpay) throw new HttpError(409, 'This order is not waiting for a payment.');
    res.json(await startPayment(order));
  });

  r.post('/orders/:number/cancel', requireUser, async (req, res) => {
    const { id } = await ownOrder(req);
    const order = await transaction(async (db) => {
      const o = await db.one('select * from orders where id = $1 for update', [id]);
      if (!['received', 'awaiting_payment'].includes(o.status)) throw new HttpError(409, 'The bistro has already confirmed this order. Call to change it.');
      return moveOrder(db, o, 'cancelled');
    });
    orderChanged(order, STATUS.cancelled);
    if (order.payment_status === 'refund_due') refundNeeded(order);
    res.json({ ok: true });
  });

  r.post('/payments/verify', requireUser, async (req, res) => {
    const v = parse(z.object({ razorpay_order_id: z.string().max(100), razorpay_payment_id: z.string().max(100), razorpay_signature: z.string().max(200) }), req.body);
    const p = config.razorpay && (await one('select p.provider_order_id from payments p join orders o on o.id = p.order_id where p.provider_order_id = $1 and o.user_id = $2', [v.razorpay_order_id, req.user.id]));
    if (!p || !checkoutSignatureIsValid(p.provider_order_id, v.razorpay_payment_id, v.razorpay_signature)) throw new HttpError(400, 'The payment could not be verified.');
    // The signature proves the message came from Razorpay. Only a captured payment counts as money received.
    const payment = await fetchPayment(v.razorpay_payment_id).catch((err) => (console.error(err.message), null));
    if (payment?.status !== 'captured' || payment.order_id !== p.provider_order_id) return res.status(202).json({ paid: false });
    const order = await markPaid(p.provider_order_id, payment);
    res.json({ paid: order.payment_status === 'paid' });
  });
  return r;
}

/** Mounted with a raw body parser: the signature covers the exact bytes. */
export async function razorpayWebhook(req, res) {
  if (!config.razorpay || !Buffer.isBuffer(req.body) || !webhookSignatureIsValid(req.body, req.get('x-razorpay-signature'))) return res.status(400).json({ error: 'Bad signature' });
  const { event, payload } = JSON.parse(req.body);
  const eventId = req.get('x-razorpay-event-id');
  if (eventId && (await one('select 1 from webhook_events where event_id = $1', [eventId]))) return res.json({ ok: true });

  const payment = payload.payment?.entity;
  if (['payment.captured', 'order.paid'].includes(event) && payment?.status === 'captured') await markPaid(payment.order_id, payment);
  if (event === 'refund.processed') {
    await transaction(async (db) => {
      const p = await db.one('select * from payments where provider_payment_id = $1 for update', [payload.refund.entity.payment_id]);
      if (!p || p.status !== 'refund_due' || payment?.amount_refunded !== p.amount) return;
      await db.query("update payments set status = 'refunded', updated_at = now() where id = $1", [p.id]);
      await db.query("update orders set payment_status = 'refunded', updated_at = now() where id = $1", [p.order_id]);
    });
  }
  // payment.failed needs no change: the order stays unpaid, and the customer can try again until it expires.
  // Recorded last, so an event that failed half way is processed again when Razorpay resends it.
  if (eventId) await query('insert into webhook_events (event_id) values ($1) on conflict do nothing', [eventId]);
  res.json({ ok: true });
}
