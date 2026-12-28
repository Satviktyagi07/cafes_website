import { config, production } from './config.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0 })}`;

/** Sends one email through Brevo. Paragraphs are plain text; a paragraph that is a URL becomes a link. */
export async function send(to, subject, paragraphs) {
  if (!config.mail) {
    if (production) throw new Error('Email is not set up: BREVO_API_KEY and MAIL_FROM are missing.');
    console.log(`\n[email not set up, printed instead]\nTo: ${to}\nSubject: ${subject}\n\n${paragraphs.join('\n\n')}\n`);
    return;
  }
  const html = paragraphs.map((p) => (/^https?:\/\/\S+$/.test(p) ? `<p><a href="${esc(p)}">${esc(p)}</a></p>` : `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)).join('');
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': config.mail.key, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: { name: "Meera's Bistro", email: config.mail.from }, to: [{ email: to }], subject, htmlContent: `<html><body>${html}</body></html>` }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Brevo refused the email (${res.status}): ${(await res.text()).slice(0, 300)}`);
}

/** For mail that must not hold up or fail the request that caused it. */
export const sendLater = (...args) => {
  send(...args).catch((err) => console.error(`Email "${args[1]}" was not sent:`, err.message));
};

const lines = (o) => o.items.map((i) => `${i.quantity} x ${i.name}: ${rupees(i.price * i.quantity)}`).join('\n');
const payment = (o) => (o.payment_method === 'cod' ? 'Cash on delivery' : 'Paid online');
const orderUrl = (o) => `${config.siteUrl}/orders/${o.number}`;

export function orderPlaced(o) {
  const a = o.delivery_address;
  const address = [a.line1, a.line2, `${a.city} ${a.pincode}`].filter(Boolean).join(', ');
  sendLater(o.customer_email, `Order ${o.number} received`, [
    `Hello ${o.customer_name}, the bistro has your order.`, lines(o), `Total: ${rupees(o.total)}\n${payment(o)}`, `Delivering to: ${address}`, 'Follow it here:', orderUrl(o),
  ]);
  if (config.alertEmail) {
    sendLater(config.alertEmail, `New order ${o.number}, ${rupees(o.total)}`, [
      `${o.customer_name}, ${o.customer_phone}`, lines(o), `Total: ${rupees(o.total)}\n${payment(o)}`, `Deliver to: ${address}`, ...(o.notes ? [`Note: ${o.notes}`] : []), `${config.siteUrl}/admin`,
    ]);
  }
}

export function orderChanged(o, label) {
  const refund = o.payment_status === 'refund_due' ? ['You paid online, so the bistro will refund the full amount.'] : [];
  sendLater(o.customer_email, `Order ${o.number}: ${label}`, [`Hello ${o.customer_name}, your order is now: ${label}.`, ...refund, orderUrl(o)]);
}

export function refundNeeded(o) {
  if (config.alertEmail) sendLater(config.alertEmail, `Refund needed for order ${o.number}`, [`Order ${o.number} was cancelled but ${rupees(o.total)} was paid online. Refund it in the Razorpay dashboard.`, 'https://dashboard.razorpay.com']);
}
