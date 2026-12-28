import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { Router } from 'express';
import { z } from 'zod';
import { config, production } from './config.js';
import { one, query, transaction } from './db.js';
import { HttpError, fields, parse } from './http.js';
import { send, sendLater } from './mail.js';
import { adoptCart } from './cart.js';

const scrypt = promisify(crypto.scrypt);
const COST = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 2 ** 20 };
const HOUR = 3_600_000;

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('base64')}:${(await scrypt(password, salt, 32, COST)).toString('base64')}`;
}
async function passwordMatches(password, stored) {
  const [salt, hash] = stored.split(':').map((s) => Buffer.from(s, 'base64'));
  return crypto.timingSafeEqual(await scrypt(password, salt, 32, COST), hash);
}
// Compared against when no account exists, so both answers take the same time.
const nobody = await hashPassword(crypto.randomUUID());

export const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const hashCode = (flow, code) => crypto.createHmac('sha256', config.appSecret).update(`${flow}:${code}`).digest('hex');
export const newToken = () => crypto.randomBytes(32).toString('base64url');
export const cookie = (maxAge) => ({ httpOnly: true, sameSite: 'lax', secure: production, path: '/', maxAge });
export const readCookie = (req, name) => {
  const found = (req.headers.cookie ?? '').split('; ').find((c) => c.startsWith(`${name}=`));
  return found?.slice(name.length + 1);
};

const kinds = { user: { cookie: 'session', column: 'user_id', table: 'users', life: 30 * 24 * HOUR }, admin: { cookie: 'admin', column: 'admin_id', table: 'admin_users', life: 12 * HOUR } };

export async function startSession(res, kind, id) {
  const k = kinds[kind], token = newToken();
  await query('delete from sessions where expires_at < now()');
  await query(`insert into sessions (token_hash, ${k.column}, expires_at) values ($1, $2, $3)`, [hashToken(token), id, new Date(Date.now() + k.life)]);
  res.cookie(k.cookie, token, cookie(k.life));
}
export async function endSession(req, res, kind) {
  const token = readCookie(req, kinds[kind].cookie);
  if (token) await query('delete from sessions where token_hash = $1', [hashToken(token)]);
  res.clearCookie(kinds[kind].cookie, cookie());
}
export async function sessionOwner(req, kind) {
  const k = kinds[kind], token = readCookie(req, k.cookie);
  if (!token) return null;
  return (await one(`select o.* from sessions s join ${k.table} o on o.id = s.${k.column} where s.token_hash = $1 and s.expires_at > now()`, [hashToken(token)])) ?? null;
}
export const requireUser = async (req, res, next) => {
  req.user = await sessionOwner(req, 'user');
  if (!req.user) throw new HttpError(401, 'Log in to continue.');
  next();
};
export const requireAdmin = async (req, res, next) => {
  req.admin = await sessionOwner(req, 'admin');
  if (!req.admin) throw new HttpError(401, 'Log in as an administrator.');
  next();
};

export async function checkLogin(kind, email, password) {
  const account = await one(`select * from ${kinds[kind].table} where email = $1`, [email]);
  const ok = await passwordMatches(password, account?.password_hash ?? nobody);
  if (!account || !ok) throw new HttpError(401, 'That email and password do not match.');
  return account;
}
/** Sets a new password and signs out every other device. */
export async function changePassword(kind, account, current, next) {
  if (!(await passwordMatches(current, account.password_hash))) throw new HttpError(400, 'The current password is not right.', 'current');
  const k = kinds[kind], hash = await hashPassword(next);
  await query(`update ${k.table} set password_hash = $1 where id = $2`, [hash, account.id]);
  await query(`delete from sessions where ${k.column} = $1`, [account.id]);
}

export async function bootstrapAdmin() {
  const { email, password } = config.admin;
  if (!email || !password || (await one('select 1 from admin_users limit 1'))) return;
  await createAdmin(email, password);
  console.log(`Created the first administrator, ${email}. Remove ADMIN_PASSWORD from the environment now.`);
}
export async function createAdmin(email, password) {
  const v = parse(z.object({ email: fields.email, password: z.string().min(12, 'Use at least 12 characters for an administrator.').max(200) }), { email, password });
  await query('insert into admin_users (email, password_hash) values ($1, $2) on conflict (email) do update set password_hash = excluded.password_hash', [v.email, await hashPassword(v.password)]);
  await query('delete from sessions where admin_id = (select id from admin_users where email = $1)', [v.email]);
}

/* One-time codes. The browser holds a random flow cookie; the code only works together with it. */
const FLOW = 'flow', CODE_LIFE = 10 * 60_000;

async function startFlow(res, email, purpose, signup) {
  await query("delete from otps where created_at < now() - interval '1 day'");
  const { n } = await one("select count(*) as n from otps where email = $1 and created_at > now() - interval '1 hour'", [email]);
  if (n >= 5) throw new HttpError(429, 'Too many codes were sent to this email. Try again in an hour.');
  const flow = newToken(), code = String(crypto.randomInt(1_000_000)).padStart(6, '0');
  await query('insert into otps (flow_hash, email, purpose, code_hash, signup, expires_at) values ($1, $2, $3, $4, $5, $6)', [
    hashToken(flow), email, purpose, hashCode(flow, code), signup ?? null, new Date(Date.now() + CODE_LIFE)]);
  res.cookie(FLOW, flow, cookie(HOUR));
  return code;
}
async function currentFlow(req, purpose) {
  const flow = readCookie(req, FLOW);
  const row = flow && (await one('select * from otps where flow_hash = $1 and purpose = $2', [hashToken(flow), purpose]));
  if (!row) throw new HttpError(400, 'This code request has ended. Start again.');
  return { flow, row };
}
async function checkCode(req, purpose, code) {
  const { flow } = await currentFlow(req, purpose);
  // Counting and reading in one statement: parallel guesses cannot share an attempt.
  const row = await one('update otps set attempts = attempts + 1 where flow_hash = $1 and purpose = $2 and attempts < 5 and expires_at > now() returning *', [hashToken(flow), purpose]);
  if (!row) throw new HttpError(400, 'This code has expired. Ask for a new one.');
  const right = crypto.timingSafeEqual(Buffer.from(hashCode(flow, code)), Buffer.from(row.code_hash));
  if (!right) throw new HttpError(400, 'That code is not right.', 'code');
  const used = await one('delete from otps where flow_hash = $1 returning *', [row.flow_hash]);
  if (!used) throw new HttpError(400, 'This code has already been used.');
  return used;
}

async function sendSignupCode(res, email, signup) {
  const code = await startFlow(res, email, 'signup', signup);
  const taken = await one('select 1 from users where email = $1', [email]);
  const message = taken
    ? ['You already have an account', ['Someone, probably you, tried to sign up with this email. You already have an account, so log in instead. If you forgot the password, reset it here:', `${config.siteUrl}/forgot`]]
    : [`${code} is your code for Meera's Bistro`, [`Enter ${code} to finish signing up. It works for 10 minutes.`, 'If this was not you, ignore this email.']];
  await send(email, ...message).catch((err) => {
    console.error('Sign-up code was not sent:', err.message);
    throw new HttpError(503, 'The code could not be emailed. Try again later, or call the bistro.');
  });
}
async function sendResetCode(res, email) {
  const code = await startFlow(res, email, 'reset');
  if (await one('select 1 from users where email = $1', [email])) {
    sendLater(email, `${code} resets your Meera's Bistro password`, [`Enter ${code} to choose a new password. It works for 10 minutes.`, 'If this was not you, ignore this email. Your password has not changed.']);
  }
}

export function authRoutes(limits) {
  const r = Router();

  r.post('/signup', limits.otp, async (req, res) => {
    const v = parse(z.object({ name: fields.name, phone: fields.phone, email: fields.email, password: fields.password }), req.body);
    await sendSignupCode(res, v.email, { name: v.name, phone: v.phone, password_hash: await hashPassword(v.password) });
    res.json({ next: '/verify' });
  });

  r.post('/verify', limits.otp, async (req, res) => {
    const { code } = parse(z.object({ code: fields.code }), req.body);
    const { email, signup } = await checkCode(req, 'signup', code);
    const user = await one('insert into users (email, name, phone, password_hash) values ($1, $2, $3, $4) on conflict (email) do nothing returning id', [email, signup.name, signup.phone, signup.password_hash]);
    if (!user) throw new HttpError(409, 'This email already has an account. Log in instead.');
    res.clearCookie(FLOW, cookie());
    await startSession(res, 'user', user.id);
    await adoptCart(req, res, user.id);
    res.json({ ok: true });
  });

  r.post('/resend', limits.otp, async (req, res) => {
    const { purpose } = parse(z.object({ purpose: z.enum(['signup', 'reset']) }), req.body);
    const { row } = await currentFlow(req, purpose);
    if (purpose === 'signup') await sendSignupCode(res, row.email, row.signup);
    else await sendResetCode(res, row.email);
    res.json({ ok: true });
  });

  r.post('/login', limits.login, async (req, res) => {
    const v = parse(z.object({ email: fields.email, password: z.string({ error: 'Enter your password.' }).min(1, 'Enter your password.').max(200) }), req.body);
    const user = await checkLogin('user', v.email, v.password);
    await startSession(res, 'user', user.id);
    await adoptCart(req, res, user.id);
    res.json({ ok: true });
  });

  r.post('/logout', async (req, res) => {
    await endSession(req, res, 'user');
    res.json({ ok: true });
  });

  r.post('/forgot', limits.otp, async (req, res) => {
    const { email } = parse(z.object({ email: fields.email }), req.body);
    await sendResetCode(res, email);
    res.json({ next: '/reset' });
  });

  r.post('/reset', limits.otp, async (req, res) => {
    const v = parse(z.object({ code: fields.code, password: fields.password }), req.body);
    const { email } = await checkCode(req, 'reset', v.code);
    const hash = await hashPassword(v.password);
    const user = await transaction(async (db) => {
      const u = await db.one('update users set password_hash = $1 where email = $2 returning id', [hash, email]);
      if (u) await db.query('delete from sessions where user_id = $1', [u.id]);
      return u;
    });
    if (!user) throw new HttpError(400, 'That code is not right.', 'code');
    res.clearCookie(FLOW, cookie());
    await startSession(res, 'user', user.id);
    await adoptCart(req, res, user.id);
    res.json({ ok: true });
  });

  return r;
}
