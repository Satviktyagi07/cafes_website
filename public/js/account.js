import { $, api, el, onSubmit, rupees, when } from '/js/site.js';

const orders = $('[data-orders]'), addresses = $('[data-addresses]'), details = $('#details');

api('GET', '/orders').then((list) => orders.replaceChildren(...(list.length
  ? list.map((o) => el('li', {}, el('div', {}, el('a', { className: 'dish', href: `/orders/${o.number}` }, o.number), el('p', {}, `${o.status_label}, ${when(o.created_at)}`)), el('span', { className: 'price' }, rupees(o.total))))
  : [el('li', {}, el('span', {}, 'No orders yet. ', el('a', { href: '/menu' }, 'Read the menu')))])), (err) => orders.replaceChildren(el('li', {}, err.message)));

async function load() {
  const me = await api('GET', '/account');
  details.elements.name.value = me.name;
  details.elements.phone.value = me.phone;
  $('[data-email]').textContent = `Email: ${me.email}`;
  addresses.replaceChildren(...me.addresses.map((a) => {
    const text = [a.line1, a.line2, a.city, a.pincode].filter(Boolean).join(', ');
    return el('li', {}, el('span', {}, text), el('button', { className: 'link', type: 'button', 'aria-label': `Remove ${text}`, onclick: () => api('DELETE', `/account/addresses/${a.id}`).then(load).catch(show) }, 'Remove'));
  }));
}
const show = (err) => { $('.note', details).textContent = err.message; };
load().catch(show);

onSubmit(details, async (v) => { await api('PATCH', '/account', v); return 'Saved.'; });
onSubmit($('#address'), async (v) => { await api('POST', '/account/addresses', v); $('#address').reset(); await load(); return 'Saved.'; });
onSubmit($('#password-form'), async (v) => { await api('POST', '/account/password', v); $('#password-form').reset(); return 'Password changed.'; });
$('[data-logout]').addEventListener('click', () => api('POST', '/auth/logout').then(() => location.assign('/')).catch(show));
