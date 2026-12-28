import { Router } from 'express';
import { z } from 'zod';
import { one, query, transaction } from './db.js';
import { HttpError, parse } from './http.js';
import { cookie, hashToken, newToken, readCookie, sessionOwner } from './auth.js';
import { price } from './pricing.js';

const CART = 'cart', LIFE = 30 * 24 * 3_600_000;
const id = z.coerce.number().int().positive();
const quantity = z.number({ error: 'Choose a quantity.' }).int().min(1, 'Choose at least 1.').max(50, 'Order at most 50 of one dish online. Call the bistro for more.');

/** Finds the visitor's cart: by account when signed in, otherwise by cookie. */
async function findCart(req, res, create) {
  const user = await sessionOwner(req, 'user');
  if (user) {
    if (create) await query('insert into carts (user_id) values ($1) on conflict do nothing', [user.id]);
    return one('select id from carts where user_id = $1', [user.id]);
  }
  const token = readCookie(req, CART);
  const cart = token && (await one('select id from carts where token_hash = $1', [hashToken(token)]));
  if (cart || !create) return cart;
  const fresh = newToken();
  await query("delete from carts where token_hash is not null and updated_at < now() - interval '30 days'");
  res.cookie(CART, fresh, cookie(LIFE));
  return one('insert into carts (token_hash) values ($1) returning id', [hashToken(fresh)]);
}

/** After login, moves what was in the visitor's basket into the account's basket. */
export async function adoptCart(req, res, userId) {
  const token = readCookie(req, CART);
  if (!token) return;
  await transaction(async (db) => {
    const guest = await db.one('select id from carts where token_hash = $1 for update', [hashToken(token)]);
    if (!guest) return;
    await db.query('insert into carts (user_id) values ($1) on conflict do nothing', [userId]);
    await db.query(
      `insert into cart_items (cart_id, product_id, quantity)
       select c.id, i.product_id, i.quantity from cart_items i, carts c where i.cart_id = $1 and c.user_id = $2
       on conflict (cart_id, product_id) do update set quantity = least(50, cart_items.quantity + excluded.quantity)`, [guest.id, userId]);
    await db.query('delete from carts where id = $1', [guest.id]);
  });
  res.clearCookie(CART, cookie());
}

const summary = async (cart) => {
  const { settings, couponProblem, coupon, ...totals } = await price({ query, one }, cart?.id);
  return { ...totals, count: totals.items.reduce((n, i) => n + i.quantity, 0) };
};

/** For the navigation on every page: who is signed in, and how full the basket is. */
export async function visitor(req, res) {
  const [user, cart] = [await sessionOwner(req, 'user'), await findCart(req, res, false)];
  const { subtotal, count } = await summary(cart);
  return { name: user?.name ?? null, subtotal, count };
}

export function cartRoutes() {
  const r = Router();
  r.get('/', async (req, res) => res.json(await summary(await findCart(req, res, false))));

  r.post('/items', async (req, res) => {
    const v = parse(z.object({ productId: id, quantity: quantity.default(1) }), req.body);
    const product = await one('select name, stock, is_available from products where id = $1 and deleted_at is null', [v.productId]);
    if (!product) throw new HttpError(404, 'That dish is no longer on the menu.');
    if (!product.is_available || product.stock === 0) throw new HttpError(409, `${product.name} is not available right now.`);
    const cart = await findCart(req, res, true);
    const row = await transaction(async (db) => {
      const added = await db.one(
        `insert into cart_items (cart_id, product_id, quantity) values ($1, $2, $3)
         on conflict (cart_id, product_id) do update set quantity = least(50, cart_items.quantity + excluded.quantity) returning quantity`, [cart.id, v.productId, v.quantity]);
      if (product.stock !== null && added.quantity > product.stock) throw new HttpError(409, `Only ${product.stock} of ${product.name} left today.`);
      await db.query('update carts set updated_at = now() where id = $1', [cart.id]);
      return added;
    });
    res.status(201).json({ ...(await summary(cart)), added: product.name, quantity: row.quantity });
  });

  r.patch('/items/:id', async (req, res) => {
    const v = parse(z.object({ id, quantity }), { ...req.body, id: req.params.id });
    const cart = await findCart(req, res, false);
    const product = cart && (await one('select p.name, p.stock from cart_items i join products p on p.id = i.product_id where i.cart_id = $1 and p.id = $2', [cart.id, v.id]));
    if (!product) throw new HttpError(404, 'That dish is not in your basket.');
    if (product.stock !== null && v.quantity > product.stock) throw new HttpError(409, `Only ${product.stock} of ${product.name} left today.`);
    await query('update cart_items set quantity = $3 where cart_id = $1 and product_id = $2', [cart.id, v.id, v.quantity]);
    res.json(await summary(cart));
  });

  r.delete('/items/:id', async (req, res) => {
    const v = parse(z.object({ id }), req.params);
    const cart = await findCart(req, res, false);
    if (cart) await query('delete from cart_items where cart_id = $1 and product_id = $2', [cart.id, v.id]);
    res.json(await summary(cart));
  });
  return r;
}
