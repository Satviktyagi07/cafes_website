import { rupees } from './mail.js';

const cartItems = (db, cartId) => db.query(
  `select p.id, p.name, p.diet, p.price, i.quantity, p.stock,
          (p.deleted_at is null and p.is_available and (p.stock is null or p.stock >= i.quantity)) as can_order
   from cart_items i join products p on p.id = i.product_id where i.cart_id = $1 order by i.added_at, p.id`, [cartId]);


/** Works out what a cart costs. All sums happen here, never in the browser. */
export async function price(db, cartId, couponCode, now = new Date()) {
  const s = await db.one('select *, to_char(opens_at, \'HH24:MI\') as opens, to_char(closes_at, \'HH24:MI\') as closes from settings');
  const items = cartId ? await cartItems(db, cartId) : [];
  const problems = [];
  const clock = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  if (!s.accepting_orders) problems.push('Online ordering is closed right now. Call the bistro to order.');
  else if (clock < s.opens || clock >= s.closes) problems.push(`Online orders are taken from ${s.opens} to ${s.closes}.`);
  if (!items.length) problems.push('Your basket is empty.');
  for (const i of items) if (!i.can_order) problems.push(`${i.name} is not available in that quantity. Change or remove it.`);

  const subtotal = items.reduce((n, i) => n + i.price * i.quantity, 0);
  if (items.length && subtotal < s.min_order) problems.push(`The smallest online order is ${rupees(s.min_order)}.`);
  let discount = 0, coupon = null, couponProblem = null;
  if (couponCode) {
    coupon = await db.one('select * from coupons where code = $1 and is_active', [couponCode.trim().toUpperCase()]);
    if (!coupon) couponProblem = 'That code is not valid.';
    else if (subtotal < coupon.min_subtotal) couponProblem = `That code needs a basket of ${rupees(coupon.min_subtotal)} or more.`;
    else discount = Math.min(subtotal, coupon.amount ?? Math.round((subtotal * coupon.percent) / 100));
    if (couponProblem) coupon = null;
  }
  const food = subtotal - discount;
  const tax = Math.round((food * s.tax_percent) / 100);
  const delivery = !items.length || (s.free_delivery_over !== null && food >= s.free_delivery_over) ? 0 : s.delivery_fee;
  return { settings: s, items, problems, subtotal, discount, coupon: coupon?.code ?? null, couponProblem, taxPercent: s.tax_percent, tax, delivery, total: food + tax + delivery };
}
