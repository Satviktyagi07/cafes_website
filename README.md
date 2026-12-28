# Meera's Bistro

The bistro's website with online ordering: menu, basket, accounts, checkout, order tracking and an orders desk for the staff. One Node server (Express) sends the pages and the API. Orders live in Postgres.

## Run it on a computer

You need Node 22 or newer and Postgres.

```sh
npm install
createdb meera && createdb meera_test
cp .env.example .env      # fill in APP_SECRET, ADMIN_EMAIL and ADMIN_PASSWORD
npm run dev               # http://localhost:3000, orders desk at /admin
npm test                  # wipes and uses meera_test
```

The tables and the 280 dishes are created on the first start. Without email keys, sign-up codes print in the terminal. Online ordering starts closed: open it in the orders desk under Settings.

## Put it online

Do these in order. Everything except the domain has a free plan. None of the keys go in the code: they go in Render's Environment page.

1. **Database, [Neon](https://neon.com).** Make a project in the Singapore region and copy its connection string. This is `DATABASE_URL`.
2. **Email, [Brevo](https://app.brevo.com).** Add and verify a sender address, then make an API key. These are `MAIL_FROM` and `BREVO_API_KEY`. Nobody can sign up until this works. The free plan sends 300 emails a day. A sender on your own domain reaches the inbox more reliably than a Gmail address.
3. **Payments, [Razorpay](https://dashboard.razorpay.com), in Test Mode.** Make an API key: `RAZORPAY_KEY_ID` (starts with `rzp_test_`) and `RAZORPAY_KEY_SECRET`. In the payment settings, turn on automatic capture. The webhook comes in step 5. Leave all three Razorpay values empty to start with cash on delivery only.
4. **Hosting, [Render](https://dashboard.render.com).** Choose New, Blueprint, then this repository. Render reads `render.yaml` and asks for the values above, and these:
   - `SITE_URL`: the site's address, for example `https://meeras-bistro.onrender.com`, with no slash at the end
   - `ADMIN_EMAIL` and `ADMIN_PASSWORD`: the first login for `/admin`. Use 12 characters or more.
   - `ORDER_ALERT_EMAIL`: where new orders are announced
   - `RAZORPAY_WEBHOOK_SECRET`: a long random text you make up
5. **Webhook.** In Razorpay, add a webhook to `https://YOUR-ADDRESS/api/webhooks/razorpay` with the same secret, for `payment.captured`, `order.paid`, `payment.failed` and `refund.processed`.
6. **First login.** Open `/admin`, log in, then delete `ADMIN_PASSWORD` in Render. Under Settings, check the tax, delivery charge, hours and PIN codes, then turn on "Take online orders".
7. **Business details.** Fill in `views/business.json`. Blanks show on the policy pages as yellow marks. Have someone who knows food and consumer law read the policies.
8. **Domain.** Add it in Render under Custom Domains and copy the DNS records it shows. Render makes the HTTPS certificate. Then change `SITE_URL` and the webhook address.
9. **Test, then go live.** Place an online order with a [Razorpay test card](https://razorpay.com/docs/payments/payments/test-card-details/), close the payment window once, cancel an order, and refund it in Razorpay. When all of it works, put in the live keys and a live webhook, and set `RAZORPAY_LIVE=true`. The server refuses live keys without it.

Before real orders, move Render off the free plan. A free service sleeps after 15 quiet minutes, takes about a minute to wake, and a sleeping server can miss the first try of a webhook.

**Updates.** New code goes live when it reaches the branch Render follows. A new file in `server/migrations/` (`002_…sql`) is applied once, at the next start.

**Backups.** Neon can go back 6 hours on the free plan and longer on a paid one. Keep your own copy as well, at least weekly:

```sh
pg_dump "$DATABASE_URL" -Fc -f meera-$(date +%F).dump
pg_restore --clean --if-exists -d "$NEW_DATABASE_URL" meera-2027-01-31.dump
```

**Another administrator, or a forgotten administrator password.** On a computer whose `.env` holds the live `DATABASE_URL`: `npm run admin -- person@example.com`.

## Where things are

| | |
|---|---|
| `views/` | Pages. `layout.html` and `nav.html` wrap all of them. `business.json` holds the legal details. |
| `public/css/tokens.css` | Colours, type, spacing, shadows |
| `public/js/` | One small file per page. `site.js` is shared. |
| `server/pricing.js` | Every rupee is worked out here |
| `server/orders.js` | Checkout, order statuses, payment proof, webhook |
| `server/auth.js` | Passwords, sessions, emailed codes |
| `server/admin.js` | Orders desk API. Everything after `requireAdmin` needs an administrator. |
| `server/menu-seed.json` | The menu for an empty database. After the first start, change dishes in the orders desk. |

Photographs are stand-ins from Pexels, credited on the front page. Replace a file in `public/images/` under the same name to use the bistro's own.

## Database

Money is stored in paise. The full definition is in `server/migrations/001_init.sql`.

| Table | Holds |
|---|---|
| `users`, `addresses` | Customers with a verified email, and where they live |
| `admin_users` | Administrators, separate from customers |
| `sessions`, `otps` | Logins and emailed codes, as hashes |
| `categories`, `products` | The menu, with prices and optional stock |
| `carts`, `cart_items` | One basket per customer or visitor |
| `orders`, `order_items`, `order_events` | Orders, a copy of each dish's name and price, and every status change |
| `payments`, `webhook_events` | One payment per order, and the Razorpay events already handled |
| `coupons`, `settings` | Discount codes, charges, hours and delivery area |

## API

All under `/api`, JSON in and out. Errors look like `{ "error": "…", "field": "…" }`.

| Who | Address |
|---|---|
| Anyone | `GET /products?search=&category=`, `GET /session` |
| | `GET /cart`, `POST /cart/items`, `PATCH` and `DELETE /cart/items/:id` |
| | `POST /auth/signup`, `verify`, `resend`, `login`, `logout`, `forgot`, `reset` |
| Customer | `GET` and `PATCH /account`, `POST /account/password`, `POST /account/addresses`, `DELETE /account/addresses/:id` |
| | `GET /checkout?coupon=`, `POST` and `GET /orders`, `GET /orders/:number`, `POST /orders/:number/pay`, `POST /orders/:number/cancel` |
| | `POST /payments/verify` |
| Administrator | `POST /admin/login`, `logout`, `password`, `GET /admin/overview` |
| | `GET /admin/orders?search=&status=&from=&to=&page=`, `GET` and `PATCH /admin/orders/:number` |
| | `GET` and `POST /admin/products`, `PUT` and `DELETE /admin/products/:id`, `GET /admin/customers?search=` |
| | `GET` and `POST /admin/coupons`, `PATCH /admin/coupons/:code`, `GET` and `PUT /admin/settings` |
| Razorpay | `POST /webhooks/razorpay`, checked by signature |

## Limits to know about

- Codes go by email, not SMS. SMS in India needs a paid provider and DLT registration.
- Refunds are sent by hand in the Razorpay dashboard. The orders desk lists which are due, and marks them when Razorpay confirms.
- Rate limits are counted inside one server. Running two or more needs a shared counter.
- Tax is one rate on the food after discount, and none on delivery. Ask an accountant if that suits the bistro.
- An account is removed by hand in the database when a customer asks.
