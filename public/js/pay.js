import { api, el } from '/js/site.js';

const loadRazorpay = () => new Promise((resolve, reject) => {
  if (window.Razorpay) return resolve();
  document.head.append(el('script', { src: 'https://checkout.razorpay.com/v1/checkout.js', onload: resolve, onerror: () => reject(new Error('The payment window could not be opened. Check your connection, then try again.')) }));
});

/** Opens Razorpay. Resolves 'paid', 'checking' (money may be on its way) or 'closed'. The server decides what is paid. */
export async function pay(details) {
  await loadRazorpay();
  return new Promise((resolve, reject) => {
    new window.Razorpay({
      ...details,
      handler: (response) => api('POST', '/payments/verify', response).then((r) => resolve(r.paid ? 'paid' : 'checking'), reject),
      modal: { ondismiss: () => resolve('closed') },
    }).open();
  });
}
