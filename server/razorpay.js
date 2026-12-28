import crypto from 'node:crypto';
import { config } from './config.js';

async function call(path, body) {
  const { keyId, keySecret } = config.razorpay;
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Razorpay answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

export const createRazorpayOrder = (amount, receipt) => call('/orders', { amount, currency: 'INR', receipt });
export const fetchPayment = (id) => call(`/payments/${encodeURIComponent(id)}`);

const signed = (text, secret, signature) => {
  const expected = Buffer.from(crypto.createHmac('sha256', secret).update(text).digest('hex'));
  const given = Buffer.from(String(signature ?? ''));
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
};
export const checkoutSignatureIsValid = (orderId, paymentId, signature) => signed(`${orderId}|${paymentId}`, config.razorpay.keySecret, signature);
export const webhookSignatureIsValid = (rawBody, signature) => signed(rawBody, config.razorpay.webhookSecret, signature);
