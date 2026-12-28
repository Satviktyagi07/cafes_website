import { $, api, el, refreshVisitor, rupees, sums, when } from '/js/site.js';
import { pay } from '/js/pay.js';

const box = $('[data-order]'), number = location.pathname.split('/')[2];
const TITLE = {
  awaiting_payment: 'Waiting for your payment', received: 'The bistro has your order', confirmed: 'The bistro said yes', processing: 'Your food is being made', shipped: 'Your food has left the kitchen',
  out_for_delivery: 'Your food is almost there', delivered: 'Delivered. Enjoy it', cancelled: 'This order was cancelled',
};
const MONEY = { pending: 'Not paid yet', paid: 'Paid', failed: 'Not paid', refund_due: 'Refund due', refunded: 'Refunded' };
const OPEN = ['awaiting_payment', 'received', 'confirmed', 'processing', 'shipped', 'out_for_delivery'];
let shown = '';

async function act(work) {
  const note = $('.note', box);
  note.classList.remove('is-error');
  note.textContent = 'One moment.';
  try {
    await work();
    shown = '';
    await refresh();
  } catch (err) {
    note.textContent = err.message;
    note.classList.add('is-error');
  }
}
const payNow = () => act(async () => {
  const result = await pay(await api('POST', `/orders/${number}/pay`));
  if (result === 'checking') location.hash = 'checking';
  if (result === 'paid') await refreshVisitor();
});
const cancel = () => act(() => api('POST', `/orders/${number}/cancel`));

function draw(o) {
  $('h1').textContent = TITLE[o.status];
  box.removeAttribute('aria-busy');
  const checking = o.status === 'awaiting_payment' && location.hash === '#checking', a = o.delivery_address;
  const confirmCancel = el('div', { className: 'links', hidden: true }, el('button', { className: 'link', type: 'button', onclick: cancel }, 'Yes, cancel it'), el('button', { className: 'link', type: 'button', onclick: () => { confirmCancel.hidden = true; } }, 'Keep it'));

  box.replaceChildren(el('div', { className: 'split' },
    el('div', { className: 'stack' },
      el('p', { className: 'lead' }, `Order ${o.number}, placed ${when(o.created_at)}`),
      o.status === 'awaiting_payment' && (checking
        ? el('p', {}, 'Your bank’s confirmation has not arrived yet. This page updates when it does. Do not pay again unless it stays like this for more than 10 minutes.')
        : el('p', {}, 'Nothing goes to the kitchen until this is paid. It is cancelled 30 minutes after you placed it.')),
      o.status === 'awaiting_payment' && !checking && el('p', {}, el('button', { className: 'btn', type: 'button', onclick: payNow }, `Pay ${rupees(o.total)}`)),
      !['awaiting_payment', 'cancelled'].includes(o.status) && el('ol', { className: 'steps' }, o.steps.map((s) => {
        const at = o.steps.findIndex((x) => x.status === o.status), i = o.steps.indexOf(s);
        return el('li', { className: i <= at ? 'is-done' : '', 'aria-current': i === at ? 'step' : undefined }, el('span', {}, s.label), s.at && el('time', { dateTime: s.at }, when(s.at)));
      })),
      o.payment_status === 'refund_due' && el('p', {}, 'You paid online, so the bistro owes you the full amount. See ', el('a', { href: '/refunds' }, 'how refunds work'), '.'),
      ['received', 'awaiting_payment'].includes(o.status) && el('button', { className: 'link', type: 'button', onclick: () => { confirmCancel.hidden = false; } }, 'Cancel this order'),
      confirmCancel,
      el('p', { className: 'note', role: 'status' })),
    el('aside', { className: 'booking bill', 'aria-label': 'What you ordered' },
      el('h2', { className: 'wide' }, 'What you ordered'),
      el('ul', { className: 'bill__items wide' }, o.items.map((i) => el('li', {}, el('span', {}, `${i.quantity} × ${i.name}`), el('span', {}, rupees(i.price * i.quantity))))),
      el('dl', { className: 'bill__sums wide' }, sums(o)),
      el('p', { className: 'wide' }, `${o.payment_method === 'cod' ? 'Cash on delivery' : 'Online payment'}: ${MONEY[o.payment_status]}`),
      el('p', { className: 'wide' }, `To ${o.customer_name}, ${o.customer_phone}`, el('br'), [a.line1, a.line2, a.city, a.pincode].filter(Boolean).join(', ')),
      o.notes && el('p', { className: 'wide' }, `Note: ${o.notes}`),
      el('p', { className: 'wide links' }, el('a', { className: 'link', href: 'tel:+918191999560' }, 'Call the bistro'), el('a', { className: 'link', href: '/account' }, 'All orders')))));
}

async function refresh() {
  const o = await api('GET', `/orders/${number}`);
  const state = o.status + o.payment_status + location.hash;
  if (state !== shown) draw(o); // redrawn only on change, so an open question is not wiped
  shown = state;
  return o;
}
async function follow() {
  let o;
  try {
    if (!document.hidden) o = await refresh();
  } catch (err) {
    if (!shown) return box.replaceChildren(el('p', { className: 'note is-error' }, err.message), el('p', {}, el('a', { className: 'link', href: '/account' }, 'All orders')));
  }
  if (!o || OPEN.includes(o.status)) setTimeout(follow, o?.status === 'awaiting_payment' ? 5000 : 20000);
}
follow();
