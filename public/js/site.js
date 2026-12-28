/* Shared by every page: the API, forms, the navigation and the basket. */
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0 })}`;
export const when = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

/** Builds an element. Text always goes in as text, never as HTML. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node && !['list', 'form'].includes(k)) node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers: body && { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  } catch {
    throw new Error('The bistro’s site cannot be reached. Check your connection, then try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong. Try again in a minute.'), { status: res.status, field: data.field });
  return data;
}

/** Sends a form through `submit`, one press at a time, and shows what went wrong next to the button. */
export function onSubmit(form, submit) {
  const note = $('.note', form);
  let busy = false;
  form.addEventListener('input', (e) => e.target.removeAttribute('aria-invalid'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    form.setAttribute('aria-busy', 'true');
    note.classList.remove('is-error');
    $$('[aria-invalid]', form).forEach((i) => i.removeAttribute('aria-invalid'));
    try {
      note.textContent = 'One moment.';
      note.textContent = (await submit(Object.fromEntries(new FormData(form)), e.submitter)) ?? '';
    } catch (err) {
      note.textContent = err.message;
      note.classList.add('is-error');
      const input = err.field && form.elements.namedItem(err.field);
      if (input?.focus) { input.setAttribute('aria-invalid', 'true'); input.focus(); }
    } finally {
      busy = false;
      form.removeAttribute('aria-busy');
    }
  });
}

/** Where to go after logging in. Only a page of this site is accepted. */
const next = () => {
  const url = new URL(new URLSearchParams(location.search).get('next') ?? '/account', location.origin);
  return url.origin === location.origin ? url.pathname + url.search + url.hash : '/account';
};

/* Log in, sign up, code and password pages */
const plainForm = $('form[data-api]');
if (plainForm) {
  onSubmit(plainForm, async (values) => {
    const result = await api('POST', plainForm.dataset.api.replace('/api', ''), values);
    location.assign(result.next ? result.next + location.search : next());
    return 'Done.';
  });
  $$('[data-keep-next]').forEach((a) => { a.search = location.search; });
  const resend = $('[data-resend]');
  resend?.addEventListener('click', async () => {
    const note = $('.note', plainForm);
    const { ok, message } = await api('POST', '/auth/resend', { purpose: resend.dataset.resend }).then(() => ({ ok: true, message: 'A new code is on its way.' }), (err) => err);
    note.textContent = message;
    note.classList.toggle('is-error', !ok);
  });
}

/* Basket count in the navigation, and the bar that follows a filled basket on the menu pages */
let bar;
export function showBasket({ count, subtotal }, message) {
  const badge = $('[data-count]');
  badge.textContent = count;
  badge.hidden = !count;
  if (!$('[data-add]')) return;
  if (!bar) {
    bar = el('div', { className: 'basket-bar' }, el('p', { role: 'status' }), el('a', { className: 'link', href: '/cart' }, 'See basket'), el('a', { className: 'btn', href: '/checkout' }, 'Check out'));
    document.body.append(bar);
  }
  bar.hidden = !count && !message;
  bar.classList.toggle('is-error', Boolean(message?.error));
  $('p', bar).textContent = message?.error ?? `${message ? `${message.added} added. ` : ''}${count} ${count === 1 ? 'dish' : 'dishes'}, ${rupees(subtotal)}`;
}
let latest = { count: 0, subtotal: 0 };
export async function addToBasket(productId, quantity = 1) {
  const cart = await api('POST', '/cart/items', { productId, quantity });
  latest = cart;
  showBasket(cart, { added: cart.added });
}
document.addEventListener('click', async (e) => {
  const button = e.target.closest('[data-add]');
  if (!button || button.ariaBusy === 'true') return;
  button.ariaBusy = 'true';
  await addToBasket(Number(button.dataset.add)).catch((err) => showBasket(latest, { error: err.message }));
  button.ariaBusy = null;
});

export const refreshVisitor = async () => {
  latest = await api('GET', '/session');
  showBasket(latest);
  $('[data-account]').textContent = latest.name ? 'Account' : 'Log in';
};
refreshVisitor().catch(() => {}); // the page still works without the count

/* The total, line by line, for the basket, checkout and order pages */
export const sums = (o) => [
  ['Dishes', rupees(o.subtotal)],
  ...(o.discount ? [[`Discount${o.coupon ?? o.coupon_code ? `, ${o.coupon ?? o.coupon_code}` : ''}`, `−${rupees(o.discount)}`]] : []),
  [`Tax, ${o.taxPercent ?? o.tax_percent}%`, rupees(o.tax)],
  ['Delivery', (o.delivery ?? o.delivery_fee) ? rupees(o.delivery ?? o.delivery_fee) : 'Free'],
  ['Total', rupees(o.total)],
].map(([label, value]) => el('div', {}, el('dt', {}, label), el('dd', {}, value)));
