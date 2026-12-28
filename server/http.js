import { z } from 'zod';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { config } from './config.js';

/** An error whose message is safe to show to the visitor. */
export class HttpError extends Error {
  constructor(status, message, field) {
    super(message);
    this.status = status;
    this.field = field;
  }
}

export const parse = (schema, data) => {
  const result = schema.safeParse(data ?? {});
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new HttpError(400, issue.message, issue.path.join('.'));
};

export const fields = {
  email: z.string({ error: 'Enter an email address.' }).trim().toLowerCase().max(254).pipe(z.email('Write the email as name@example.com.')),
  name: z.string({ error: 'Enter a name.' }).trim().min(2, 'Enter a name.').max(80, 'Use a shorter name.'),
  phone: z.string({ error: 'Enter a mobile number.' }).transform((s) => s.replace(/[\s-]/g, '').replace(/^(\+?91|0)(?=\d{10}$)/, ''))
    .pipe(z.string().regex(/^[6-9]\d{9}$/, 'Enter a 10 digit Indian mobile number.')),
  password: z.string({ error: 'Enter a password.' }).min(10, 'Use at least 10 characters.').max(200, 'Use at most 200 characters.'),
  code: z.string({ error: 'Enter the 6 digit code.' }).trim().regex(/^\d{6}$/, 'Enter the 6 digit code.'),
  address: z.object({
    line1: z.string({ error: 'Enter the house and street.' }).trim().min(3, 'Enter the house and street.').max(160),
    line2: z.string().trim().max(160).default(''),
    city: z.string({ error: 'Enter the city.' }).trim().min(2, 'Enter the city.').max(80),
    pincode: z.string({ error: 'Enter the PIN code.' }).trim().regex(/^[1-9]\d{5}$/, 'Enter a 6 digit PIN code.'),
  }),
};

const tooMany = { error: 'Too many attempts. Wait a few minutes, then try again.' };
const limiter = (limit, minutes, keyGenerator) =>
  rateLimit({ windowMs: minutes * 60_000, limit, standardHeaders: true, legacyHeaders: false, message: tooMany, keyGenerator });

// shortcut: counted in this process. Running more than one instance needs a shared store.
const byIp = (req) => ipKeyGenerator((config.clientIpHeader && req.get(config.clientIpHeader)) || req.ip);
const byEmail = (req) => String(req.body?.email ?? '').trim().toLowerCase().slice(0, 254) || byIp(req);
export const limits = () => ({
  login: [limiter(30, 15, byIp), limiter(10, 15, byEmail)],
  otp: [limiter(20, 15, byIp)],
  order: [limiter(20, 15, byIp)],
});
