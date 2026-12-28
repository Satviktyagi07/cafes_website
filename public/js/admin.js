import { $, $$, api, el, onSubmit, rupees, sums, when } from '/js/site.js';

const login = $('#admin-login'), desk = $('[data-desk]'), view = $('[data-view]'), dialog = $('[data-dialog]');
const STATUSES = { awaiting_payment: 'Awaiting Payment', received: 'Order Received', confirmed: 'Order Confirmed', processing: 'Processing', shipped: 'Shipped', out_for_delivery: 'Out for Delivery', delivered: 'Delivered', cancelled: 'Cancelled' };
const MONEY = { pending: 'not paid', paid: 'paid', failed: 'not paid', refund_due: 'refund due', refunded: 'refunded' };
const get = (path) => api('GET', `/admin${path}`);
const field = (label, input, wide) => {
  input.id ||= `f-${input.name}`;
  return el('div', { className: `field${wide ? ' wide' : ''}` }, el('label', { htmlFor: input.id }, label), input);
};
const select = (name, options, value) => { const s = el('select', { name }, options.map(([v, l]) => el('option', { value: v }, l))); s.value = value ?? options[0]?.[0]; return s; };
const check = (name, label, checked) => el('label', { className: 'choice wide' }, el('input', { type: 'checkbox', name, checked }), el('span', {}, label));
const note = (text = '') => el('p', { className: 'note wide', 'aria-live': 'polite' }, text);
const numberOrNull = (v) => (v === '' ? null : Number(v));
const table = (heads, rows, empty) => (rows.length
  ? el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, heads.map((h) => el('th', { scope: 'col' }, h)))), el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c, i) => el('td', { 'data-label': heads[i] }, c)))))))
  : el('p', {}, empty));
const open = (...content) => { dialog.replaceChildren(...content); if (!dialog.open) dialog.showModal(); };
const close = () => el('button', { className: 'btn btn--quiet', type: 'button', onclick: () => dialog.close() }, 'Close');
dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

/* Orders */
const filters = { search: '', status: '', from: '', to: '', page: 1 };
async function orders() {
  const form = el('form', { className: 'filters', role: 'search', onsubmit: (e) => e.preventDefault(), oninput: () => { Object.assign(filters, Object.fromEntries(new FormData(form)), { page: 1 }); clearTimeout(form.timer); form.timer = setTimeout(list, 250); } },
    field('Order number, name, phone or email', el('input', { type: 'search', name: 'search', value: filters.search })),
    field('Status', select('status', [['', 'Any'], ...Object.entries(STATUSES)], filters.status)),
    field('From', el('input', { type: 'date', name: 'from', value: filters.from })),
    field('To', el('input', { type: 'date', name: 'to', value: filters.to })));
  const top = el('div'), results = el('div', { 'aria-live': 'polite' });
  view.replaceChildren(top, form, results);

  async function list() {
    const [o, { matches, orders }] = await Promise.all([get('/overview'), get(`/orders?${new URLSearchParams(filters)}`)]);
    top.replaceChildren(
      o.todo.length ? el('ul', { className: 'problems' }, o.todo.map((t) => el('li', {}, t))) : '',
      el('dl', { className: 'totals' }, [['Orders', o.orders], ['Money received', rupees(o.revenue)], ['Still to finish', o.pending], ['Delivered', o.completed], ['Refunds to send', o.refunds]].map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, String(v))))));
    const pages = Math.ceil(matches / 50);
    const go = (step) => { filters.page += step; list().catch(fail); };
    results.replaceChildren(
      table(['Order', 'Customer', 'Total', 'Payment', 'Status', 'Placed'], orders.map((r) => [
        el('button', { className: 'link', type: 'button', onclick: () => order(r.number) }, r.number), `${r.customer_name}, ${r.customer_phone}`, rupees(r.total),
        `${r.payment_method === 'cod' ? 'Cash' : 'Online'}, ${MONEY[r.payment_status]}`, r.status_label, when(r.created_at)]), 'No orders match.'),
      pages > 1 ? el('p', { className: 'links' }, filters.page > 1 && el('button', { className: 'link', type: 'button', onclick: () => go(-1) }, 'Newer'), `Page ${filters.page} of ${pages}`, filters.page < pages && el('button', { className: 'link', type: 'button', onclick: () => go(1) }, 'Older')) : '');
  }
  reload = list;
  await list();
}
async function order(number) {
  const draw = (o) => {
    const a = o.delivery_address;
    const form = el('form', { className: 'booking' },
      el('h2', { className: 'wide' }, o.number),
      el('p', { className: 'wide' }, `${o.status_label}. ${o.payment_method === 'cod' ? 'Cash on delivery' : 'Online payment'}, ${MONEY[o.payment_status]}.`),
      el('p', { className: 'wide' }, o.customer_name, el('br'), el('a', { href: `tel:+91${o.customer_phone}` }, o.customer_phone), ', ', el('a', { href: `mailto:${o.customer_email}` }, o.customer_email), el('br'), [a.line1, a.line2, a.city, a.pincode].filter(Boolean).join(', ')),
      o.notes && el('p', { className: 'wide' }, `Note: ${o.notes}`),
      el('ul', { className: 'bill__items wide' }, o.items.map((i) => el('li', {}, el('span', {}, `${i.quantity} × ${i.name}`), el('span', {}, rupees(i.price * i.quantity))))),
      el('dl', { className: 'bill__sums wide' }, sums(o)),
      el('ul', { className: 'history wide' }, o.events.map((e) => el('li', {}, `${e.label}, ${when(e.created_at)}${e.by ? `, by ${e.by}` : ''}`))),
      ...o.payments.filter((p) => p.provider_order_id).map((p) => el('p', { className: 'wide history' }, `Razorpay order ${p.provider_order_id}${p.provider_payment_id ? `, payment ${p.provider_payment_id}` : ''}`)),
      o.payment_status === 'refund_due' && el('p', { className: 'wide' }, `Refund ${rupees(o.total)} in the `, el('a', { href: 'https://dashboard.razorpay.com' }, 'Razorpay dashboard'), '. This order changes to refunded by itself.'),
      o.next.length ? field('Move it to', select('status', o.next.map((n) => [n.status, n.label])), true) : null,
      o.next.length ? el('button', { className: 'btn', type: 'submit' }, 'Update and email the customer') : null,
      close(), note());
    onSubmit(form, async (v) => { draw(await api('PATCH', `/admin/orders/${number}`, v)); await reload(); });
    open(form);
  };
  try { draw(await get(`/orders/${number}`)); } catch (err) { fail(err); }
}

/* Dishes */
async function products() {
  const { categories, products } = await get('/products');
  const edit = (p) => {
    const remove = el('button', { className: 'btn btn--quiet', type: 'button', onclick: async () => {
      if (remove.textContent !== 'Press again to delete') { remove.textContent = 'Press again to delete'; return; }
      await api('DELETE', `/admin/products/${p.id}`).then(() => { dialog.close(); return show('products'); }).catch(fail);
    } }, 'Delete this dish');
    const form = el('form', { className: 'booking' },
      el('h2', { className: 'wide' }, p ? p.name : 'New dish'),
      field('Name', el('input', { name: 'name', value: p?.name ?? '', required: true }), true),
      field('Description', el('input', { name: 'description', value: p?.description ?? '' }), true),
      field('Section', select('category_id', categories.map((c) => [String(c.id), c.title]), p && String(p.category_id))),
      field('Group in that section', el('input', { name: 'group_name', value: p?.group_name ?? '', required: true })),
      field('Price in rupees', el('input', { name: 'price', type: 'number', step: '0.01', min: '1', value: p ? p.price / 100 : '', required: true })),
      field('Stock, empty if not counted', el('input', { name: 'stock', type: 'number', min: '0', step: '1', value: p?.stock ?? '' })),
      field('Mark', select('diet', [['veg', 'Vegetarian'], ['non-veg', 'Non-vegetarian'], ['egg', 'Contains egg']], p?.diet)),
      check('is_available', 'On sale now', p?.is_available ?? true),
      el('button', { className: 'btn wide', type: 'submit' }, 'Save'), p && remove, close(), note());
    onSubmit(form, async (v) => {
      const body = { ...v, category_id: Number(v.category_id), price: numberOrNull(v.price), stock: numberOrNull(v.stock), is_available: v.is_available === 'on' };
      await api(p ? 'PUT' : 'POST', `/admin/products${p ? `/${p.id}` : ''}`, body);
      dialog.close();
      await show('products');
    });
    open(form);
  };
  const results = el('div');
  const search = el('input', { type: 'search', name: 'dish-search', oninput: () => draw() });
  const draw = () => {
    const words = search.value.trim().toLowerCase();
    results.replaceChildren(table(['Dish', 'Section', 'Price', 'Stock', 'On sale'], products.filter((p) => p.name.toLowerCase().includes(words)).map((p) => [
      el('button', { className: 'link', type: 'button', onclick: () => edit(p) }, p.name), p.category, rupees(p.price), p.stock === null ? 'Not counted' : String(p.stock), p.is_available ? 'Yes' : 'No']), 'No dish has that name.'));
  };
  view.replaceChildren(el('div', { className: 'filters' }, field('Find a dish', search), el('button', { className: 'btn', type: 'button', onclick: () => edit() }, 'Add a dish')), results);
  draw();
}

async function customers() {
  const results = el('div');
  const search = el('input', { type: 'search', name: 'customer-search', oninput: () => { clearTimeout(search.timer); search.timer = setTimeout(() => list().catch(fail), 250); } });
  const list = async () => {
    const rows = await get(`/customers?search=${encodeURIComponent(search.value)}`);
    results.replaceChildren(table(['Name', 'Email', 'Phone', 'Joined', 'Orders', 'Paid'], rows.map((c) => [c.name, c.email, c.phone, when(c.created_at), String(c.orders), rupees(c.spent)]), 'No customers match.'));
  };
  view.replaceChildren(el('div', { className: 'filters' }, field('Name, email or phone', search)), results);
  await list();
}

async function coupons() {
  const list = await get('/coupons');
  const form = el('form', { className: 'booking' }, el('h2', { className: 'wide' }, 'New discount code'),
    field('Code', el('input', { name: 'code', required: true, autocapitalize: 'characters' })), field('Kind', select('kind', [['percent', 'Percent off'], ['amount', 'Rupees off']])),
    field('How much', el('input', { name: 'value', type: 'number', min: '1', required: true })), field('Smallest basket in rupees', el('input', { name: 'min_subtotal', type: 'number', min: '0', value: '0' })),
    el('button', { className: 'btn wide', type: 'submit' }, 'Add the code'), note());
  onSubmit(form, async (v) => { await api('POST', '/admin/coupons', { ...v, value: numberOrNull(v.value), min_subtotal: Number(v.min_subtotal) }); await show('coupons'); });
  view.replaceChildren(el('div', { className: 'split' }, table(['Code', 'Takes off', 'Smallest basket', 'Works now'], list.map((c) => [
    c.code, c.percent ? `${c.percent}%` : rupees(c.amount), rupees(c.min_subtotal),
    el('button', { className: 'link', type: 'button', 'aria-label': `Turn ${c.code} ${c.is_active ? 'off' : 'on'}`, onclick: () => api('PATCH', `/admin/coupons/${c.code}`, { is_active: !c.is_active }).then(() => show('coupons')).catch(fail) }, c.is_active ? 'Yes, turn off' : 'No, turn on')]), 'No codes yet.'), form));
}

async function settings() {
  const s = await get('/settings'), money = (n) => (n === null ? '' : n / 100);
  const form = el('form', { className: 'booking' }, el('h2', { className: 'wide' }, 'Online ordering'),
    check('accepting_orders', 'Take online orders', s.accepting_orders), check('cod_enabled', 'Allow cash on delivery', s.cod_enabled),
    field('Opens', el('input', { name: 'opens_at', type: 'time', value: s.opens_at, required: true })), field('Closes', el('input', { name: 'closes_at', type: 'time', value: s.closes_at, required: true })),
    field('Tax, percent', el('input', { name: 'tax_percent', type: 'number', min: '0', max: '100', step: '0.01', value: s.tax_percent, required: true })), field('Delivery charge in rupees', el('input', { name: 'delivery_fee', type: 'number', min: '0', step: '0.01', value: money(s.delivery_fee), required: true })),
    field('Free delivery from, empty for never', el('input', { name: 'free_delivery_over', type: 'number', min: '0', step: '0.01', value: money(s.free_delivery_over) })), field('Smallest order in rupees', el('input', { name: 'min_order', type: 'number', min: '0', step: '0.01', value: money(s.min_order), required: true })),
    field('PIN codes you deliver to, with commas. Empty for any', el('input', { name: 'pincodes', value: s.pincodes.join(', ') }), true),
    el('button', { className: 'btn wide', type: 'submit' }, 'Save'), note());
  onSubmit(form, async (v) => {
    await api('PUT', '/admin/settings', { ...v, accepting_orders: v.accepting_orders === 'on', cod_enabled: v.cod_enabled === 'on', pincodes: v.pincodes.split(/[\s,]+/).filter(Boolean),
      ...Object.fromEntries(['tax_percent', 'delivery_fee', 'free_delivery_over', 'min_order'].map((k) => [k, numberOrNull(v[k])])) });
    return 'Saved.';
  });
  const password = el('form', { className: 'booking' }, el('h2', { className: 'wide' }, 'Your password'),
    field('Current password', el('input', { name: 'current', type: 'password', autocomplete: 'current-password', required: true }), true), field('New password, 12 characters or more', el('input', { name: 'password', id: 'new-password', type: 'password', autocomplete: 'new-password', required: true }), true),
    el('button', { className: 'btn wide', type: 'submit' }, 'Change password'), note());
  onSubmit(password, async (v) => { await api('POST', '/admin/password', v); password.reset(); return 'Password changed.'; });
  view.replaceChildren(el('div', { className: 'split split--even' }, form, el('div', { className: 'stack' }, password, el('button', { className: 'btn btn--quiet', type: 'button', onclick: () => api('POST', '/admin/logout').then(() => location.reload()).catch(fail) }, 'Log out'))));
}

const VIEWS = { orders, products, customers, coupons, settings }, tabs = $$('[data-tab]');
let reload = async () => {}, current;
const fail = (err) => {
  if (err.status === 401) { dialog.close(); desk.hidden = true; login.hidden = false; return; }
  view.prepend(el('p', { className: 'note is-error', role: 'alert' }, err.message));
};
async function show(name) {
  current = name;
  tabs.forEach((t) => { t.setAttribute('aria-selected', t.dataset.tab === name); t.tabIndex = t.dataset.tab === name ? 0 : -1; });
  await VIEWS[name]().catch(fail);
}
tabs.forEach((t, i) => {
  t.addEventListener('click', () => show(t.dataset.tab));
  t.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step) { const to = tabs[(i + step + tabs.length) % tabs.length]; to.focus(); show(to.dataset.tab); }
  });
});
const start = async () => { login.hidden = true; desk.hidden = false; await show('orders'); };

onSubmit(login, async (v) => { await api('POST', '/admin/login', v); login.reset(); await start(); });
get('/overview').then(start, (err) => { login.hidden = false; if (err.status !== 401) $('.note', login).textContent = err.message; });
// New orders appear by themselves while the desk is open and in view
setInterval(() => { if (current === 'orders' && !desk.hidden && !document.hidden) reload().catch(fail); }, 30_000);
