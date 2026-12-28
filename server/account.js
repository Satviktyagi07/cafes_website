import { Router } from 'express';
import { z } from 'zod';
import { query } from './db.js';
import { HttpError, fields, parse } from './http.js';
import { changePassword, requireUser, startSession } from './auth.js';

export function accountRoutes(limits) {
  const r = Router();
  r.use(requireUser);

  r.get('/', async (req, res) => {
    const { name, email, phone } = req.user;
    res.json({ name, email, phone, addresses: await query('select id, line1, line2, city, pincode from addresses where user_id = $1 order by id desc', [req.user.id]) });
  });
  r.patch('/', async (req, res) => {
    const v = parse(z.object({ name: fields.name, phone: fields.phone }), req.body);
    await query('update users set name = $1, phone = $2 where id = $3', [v.name, v.phone, req.user.id]);
    res.json({ ok: true });
  });
  r.post('/password', limits.login, async (req, res) => {
    const v = parse(z.object({ current: z.string({ error: 'Enter your current password.' }).min(1, 'Enter your current password.').max(200), password: fields.password }), req.body);
    await changePassword('user', req.user, v.current, v.password);
    await startSession(res, 'user', req.user.id);
    res.json({ ok: true });
  });
  r.post('/addresses', async (req, res) => {
    const a = parse(fields.address, req.body);
    const [{ n }] = await query('select count(*) as n from addresses where user_id = $1', [req.user.id]);
    if (n >= 20) throw new HttpError(409, 'Remove an old address first.');
    await query('insert into addresses (user_id, line1, line2, city, pincode) values ($1, $2, $3, $4, $5)', [req.user.id, a.line1, a.line2, a.city, a.pincode]);
    res.status(201).json({ ok: true });
  });
  r.delete('/addresses/:id', async (req, res) => {
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    await query('delete from addresses where id = $1 and user_id = $2', [id, req.user.id]);
    res.json({ ok: true });
  });
  return r;
}
