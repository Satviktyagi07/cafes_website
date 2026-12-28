import express from 'express';
import helmet from 'helmet';
import { production } from './config.js';
import { query } from './db.js';
import { HttpError, limits as makeLimits } from './http.js';
import { authRoutes } from './auth.js';
import { cartRoutes, visitor } from './cart.js';
import { orderRoutes, razorpayWebhook } from './orders.js';
import { accountRoutes } from './account.js';
import { adminRoutes } from './admin.js';
import { errorPage, inlineScriptHash, pageRoutes } from './pages.js';

const security = (payments) => helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", inlineScriptHash, ...(payments ? ['https://checkout.razorpay.com'] : [])],
      styleSrc: ["'self'", ...(payments ? ["'unsafe-inline'"] : [])], // Razorpay's window styles itself inline
      imgSrc: ["'self'", 'data:', ...(payments ? ['https://*.razorpay.com'] : [])],
      connectSrc: ["'self'", ...(payments ? ['https://*.razorpay.com'] : [])],
      frameSrc: payments ? ['https://api.razorpay.com', 'https://checkout.razorpay.com'] : ["'none'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: production ? [] : null,
    },
  },
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' }, // bank pages open in a pop-up and report back
});

export function createApp() {
  const app = express(), limits = makeLimits();
  const plain = security(false), withPayments = security(true);
  app.use((req, res, next) => (/^\/(checkout|orders\/)/.test(req.path) ? withPayments : plain)(req, res, next));

  // Does not touch the database, so health checks do not keep a sleeping one awake.
  app.get('/healthz', (req, res) => res.send('ok'));

  app.post('/api/webhooks/razorpay', express.raw({ type: '*/*', limit: '200kb' }), razorpayWebhook);

  app.use('/api', (req, res, next) => {
    res.set('cache-control', 'no-store');
    // Browsers send Origin with every change, so a request forged by another site stops here.
    if (!['GET', 'HEAD'].includes(req.method) && !sameSite(req)) throw new HttpError(403, 'This request did not come from the bistro’s site.');
    next();
  }, express.json({ limit: '20kb' }));
  app.get('/api/session', async (req, res) => res.json(await visitor(req, res)));
  app.get('/api/products', async (req, res) => {
    const search = String(req.query.search ?? '').trim().slice(0, 60).replace(/[\\%_]/g, '\\$&');
    res.json(await query(
      `select p.id, p.name, p.description, p.diet, p.price, p.group_name as "group", c.slug as category, (p.is_available and p.stock is distinct from 0) as available
       from products p join categories c on c.id = p.category_id
       where p.deleted_at is null and (p.name ilike $1 or p.description ilike $1) and ($2 = '' or c.slug = $2) order by c.position, p.id`,
      [`%${search}%`, String(req.query.category ?? '')]));
  });
  app.use('/api/auth', authRoutes(limits));
  app.use('/api/cart', cartRoutes());
  app.use('/api/account', accountRoutes(limits));
  app.use('/api/admin', adminRoutes(limits));
  app.use('/api', orderRoutes(limits));
  app.use('/api', () => { throw new HttpError(404, 'There is nothing at this address.'); });

  app.use(express.static(new URL('../public/', import.meta.url).pathname, {
    index: false,
    setHeaders: (res, path) => res.set('cache-control', /\.(woff2|webp)$/.test(path) ? 'public, max-age=2592000' : 'no-cache'),
  }));
  app.use(pageRoutes());
  app.use(() => { throw new HttpError(404, 'That page is not here. It may have moved.'); });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const known = err instanceof HttpError;
    const status = known ? err.status : err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error(`${req.method} ${req.path} failed:`, err);
    const message = known ? err.message : status === 500 ? 'Something went wrong here. Try again in a minute, or call the bistro.' : 'The request could not be read.';
    res.status(status);
    if (req.path.startsWith('/api/')) return res.json({ error: message, field: err.field });
    res.send(errorPage(status === 404 ? 'Page not found' : 'That did not work', message));
  });
  return app;
}

function sameSite(req) {
  try {
    return new URL(req.get('origin')).host === req.get('host');
  } catch {
    return false;
  }
}
