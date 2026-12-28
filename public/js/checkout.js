import { $, api, el, onSubmit, rupees, sums } from '/js/site.js';
import { pay } from '/js/pay.js';

const form = $('#checkout'), note = $('.note', form), field = (name) => form.elements.namedItem(name);
const key = crypto.randomUUID(); // the same for every press, so one checkout makes one order
let total, coupon = '';

const load = async () => {
  const c = await api('GET', `/checkout?coupon=${encodeURIComponent(coupon)}`);
  total = c.total;
  $('[data-items]').replaceChildren(...c.items.map((i) => el('li', {}, el('span', {}, `${i.quantity} × ${i.name}`), el('span', {}, rupees(i.price * i.quantity)))));
  $('[data-sums]').replaceChildren(...sums(c));
  return c;
};

const stop = (...content) => {
  form.hidden = true;
  const box = $('[data-problem]');
  box.hidden = false;
  box.replaceChildren(...content);
};

try {
  const c = await load();
  const problems = [...c.problems, ...(c.methods.length ? [] : ['No way to pay is open right now. Call the bistro to order.'])];
  if (problems.length) {
    stop(el('ul', { className: 'problems' }, problems.map((p) => el('li', {}, p))), el('p', {}, el('a', { className: 'btn', href: c.items.length ? '/cart' : '/menu' }, c.items.length ? 'Back to the basket' : 'Read the menu')));
  } else {
    for (const k of ['name', 'phone', 'email']) field(k).value = c.customer[k];
    const use = (a) => ['line1', 'line2', 'city', 'pincode'].forEach((k) => { field(`address.${k}`).value = a ? a[k] : k === 'city' ? 'Meerut' : ''; });
    if (c.addresses.length) {
      const saved = $('#saved');
      saved.append(...c.addresses.map((a, i) => el('option', { value: i }, [a.line1, a.line2, a.city, a.pincode].filter(Boolean).join(', '))), el('option', { value: '' }, 'A new address'));
      saved.addEventListener('change', () => use(c.addresses[saved.value]));
      $('[data-saved]').hidden = false;
      use(c.addresses[0]);
    }
    const label = { razorpay: ['Pay online', c.testMode ? 'UPI, card or net banking. Test mode: no real money is taken.' : 'UPI, card or net banking, through Razorpay.'], cod: ['Cash on delivery', 'Pay the rider.'] };
    $('[data-methods]').append(...c.methods.map((m, i) => el('label', { className: 'choice' }, el('input', { type: 'radio', name: 'payment', value: m, checked: i === 0 }), el('span', {}, el('b', {}, label[m][0]), el('span', {}, label[m][1])))));
    form.hidden = false;
  }
} catch (err) {
  stop(el('p', { className: 'note is-error' }, err.message));
}

async function applyCoupon() {
  coupon = field('coupon').value.trim();
  const c = await load();
  if (c.couponProblem) {
    coupon = '';
    throw Object.assign(new Error(c.couponProblem), { field: 'coupon' });
  }
  return c.coupon ? `${c.coupon} takes off ${rupees(c.discount)}.` : '';
}
$('[data-apply]').addEventListener('click', async () => {
  const { ok, message } = await applyCoupon().then((message) => ({ ok: true, message }), (err) => err);
  note.textContent = message;
  note.classList.toggle('is-error', !ok);
});

onSubmit(form, async (v) => {
  if (v.coupon.trim() !== coupon) await applyCoupon().then((m) => { throw new Error(`${m || 'The code was removed.'} Look at the new total, then place the order.`); });
  let order;
  try {
    order = await api('POST', '/orders', {
      name: v.name, phone: v.phone, email: v.email, notes: v.notes, payment: v.payment, coupon: coupon || null, total, key,
      address: { line1: v['address.line1'], line2: v['address.line2'], city: v['address.city'], pincode: v['address.pincode'] },
    });
  } catch (err) {
    if (err.status === 409) await load().catch(() => {}); // prices or stock moved: show the new total
    throw err;
  }
  // The order exists from here on, so every way out leads to its page.
  const result = order.razorpay ? await pay(order.razorpay).catch(() => 'checking') : 'placed';
  location.assign(`/orders/${order.number}${result === 'checking' ? '#checking' : ''}`);
  return 'Opening your order.';
});
