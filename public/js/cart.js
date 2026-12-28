import { $, api, el, rupees, showBasket, sums } from '/js/site.js';

const box = $('[data-cart]');

function draw(cart, message) {
  showBasket(cart);
  box.removeAttribute('aria-busy');
  if (!cart.items.length) {
    box.replaceChildren(el('div', { className: 'stack' }, el('p', { className: 'lead' }, 'Nothing in the basket yet.'), el('p', {}, el('a', { className: 'btn', href: '/menu' }, 'Read the menu'))));
    return;
  }
  const row = (i) => el('li', {},
    el('div', {}, el('span', { className: 'dish' }, i.name), ' ', el('span', { className: `mark mark--${i.diet}`, role: 'img', 'aria-label': i.diet }), el('p', {}, i.can_order ? `${rupees(i.price)} each` : 'Not available in this quantity')),
    el('div', { className: 'stepper' },
      el('button', { type: 'button', 'aria-label': `One less ${i.name}`, onclick: () => set(i, i.quantity - 1) }, '−'),
      el('span', { 'aria-label': 'Quantity' }, String(i.quantity)),
      el('button', { type: 'button', 'aria-label': `One more ${i.name}`, onclick: () => set(i, i.quantity + 1) }, '+')),
    el('span', { className: 'price' }, rupees(i.price * i.quantity)),
    el('button', { className: 'link', type: 'button', 'aria-label': `Remove ${i.name}`, onclick: () => set(i, 0) }, 'Remove'));

  box.replaceChildren(
    el('ul', { className: 'rows rows--cart' }, cart.items.map(row)),
    el('aside', { className: 'booking bill', 'aria-label': 'Basket total' },
      el('h2', { className: 'wide' }, 'To pay'),
      el('dl', { className: 'bill__sums wide' }, sums(cart)),
      cart.problems.length ? el('ul', { className: 'problems wide' }, cart.problems.map((p) => el('li', {}, p))) : el('a', { className: 'btn wide', href: '/checkout' }, 'Check out'),
      el('p', { className: `note wide${message ? ' is-error' : ''}`, role: 'status' }, message ?? ''),
      el('a', { className: 'link wide', href: '/menu' }, 'Add more dishes')));
}

let cart, busy = false;
async function set(item, quantity) {
  if (busy) return;
  busy = true;
  try {
    cart = quantity ? await api('PATCH', `/cart/items/${item.id}`, { quantity }) : await api('DELETE', `/cart/items/${item.id}`);
    draw(cart);
  } catch (err) {
    draw(cart, err.message);
  }
  busy = false;
}

api('GET', '/cart').then((c) => draw(cart = c), (err) => box.replaceChildren(el('p', { className: 'note is-error' }, err.message)));
