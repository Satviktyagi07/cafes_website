import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Router } from 'express';
import { query } from './db.js';
import { sessionOwner } from './auth.js';
import { rupees } from './mail.js';

const file = (name) => readFileSync(new URL(`../views/${name}`, import.meta.url), 'utf8');
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/* Facts only the owner knows. A blank one shows in the page as a marked placeholder. */
const LABELS = {
  legal_name: 'registered business name', registered_address: 'registered address', fssai: 'FSSAI licence number', gstin: 'GSTIN',
  support_email: 'support email', grievance_name: 'grievance officer’s name', grievance_contact: 'grievance officer’s phone and email',
  delivery_area: 'delivery area', delivery_time: 'usual delivery time', refund_time: 'days to send a refund', complaint_window: 'how soon to report a problem',
  order_retention: 'how long orders are kept', policy_date: 'date these policies start',
};
const business = JSON.parse(file('business.json'));
export const missingBusinessDetails = Object.keys(LABELS).filter((k) => !business[k]).map((k) => LABELS[k]);
const fact = (k) => (business[k] ? esc(business[k]) : `<mark class="todo">[${LABELS[k]}]</mark>`);

const layout = file('layout.html'), nav = file('nav.html').trim();
const fill = (text, values) => text.replace(/\{\{([\w.]+)\}\}/g, (_, k) => (k.startsWith('biz.') ? fact(k.slice(4)) : values[k] ?? ''));

const FORM = 'form'; // narrow page with one form
const PAGES = {
  '/cart': { view: 'cart', title: 'Your cart', script: 'cart' },
  '/checkout': { view: 'checkout', title: 'Check out', script: 'checkout', account: true },
  '/orders/:number': { view: 'order', title: 'Your order', script: 'order', account: true },
  '/account': { view: 'account', title: 'Your account', script: 'account', account: true },
  '/login': { view: 'login', title: 'Log in', width: FORM },
  '/signup': { view: 'signup', title: 'Make an account', width: FORM },
  '/verify': { view: 'verify', title: 'Enter the code', width: FORM },
  '/forgot': { view: 'forgot', title: 'Forgot your password', width: FORM },
  '/reset': { view: 'reset', title: 'Choose a new password', width: FORM },
  '/about': { view: 'about', title: 'About the bistro', description: 'Meera’s Bistro in Meerut: a lawn, a tandoor and a wood-fired oven on NH-58, with a second kitchen on Rohta Road.' },
  '/contact': { view: 'contact', title: 'Contact the bistro', description: 'Phone, WhatsApp and directions for both Meera’s Bistro kitchens in Meerut.' },
  '/faq': { view: 'faq', title: 'Questions people ask', description: 'Ordering, paying, delivery, cancelling and refunds at Meera’s Bistro, Meerut.' },
  '/privacy': { view: 'privacy', title: 'Privacy policy', description: 'What Meera’s Bistro collects when you order, why, and who else sees it.' },
  '/terms': { view: 'terms', title: 'Terms and conditions', description: 'The terms for ordering from Meera’s Bistro online.' },
  '/refunds': { view: 'refunds', title: 'Refunds and cancellation', description: 'How to cancel an order from Meera’s Bistro and get your money back.' },
  '/shipping': { view: 'shipping', title: 'Delivery', description: 'Where and when Meera’s Bistro delivers, and what it costs.' },
  '/admin': { view: 'admin', title: 'Orders desk', script: 'admin' },
};
for (const page of Object.values(PAGES)) page.html = file(`${page.view}.html`);
const home = file('home.html').split('<!--credits-->'), menu = file('menu.html');

const scripts = (...names) => names.map((n) => `  <script type="module" src="/js/${n}.js"></script>\n`).join('');
function render({ title, body, description = '', bodyClass = '', script, head = '', credits = '', index = true }) {
  return fill(layout, {
    title: esc(title), description: esc(description), body, body_class: bodyClass, credits, scripts: scripts('site', ...(script ? [script] : [])),
    head: head + (index ? '' : '  <meta name="robots" content="noindex">\n'),
  });
}
const simple = (page) => render({
  title: `${page.title}, Meera’s Bistro`, description: page.description, script: page.script, index: Boolean(page.description),
  body: `  <header class="menu-head">
    <div class="container nav__row">${nav}</div>
    <div class="container menu-head__title"><h1>${esc(page.title)}</h1></div>
  </header>
  <main id="main" class="container page${page.width ? ' page--form' : ''}">
${page.script || page.width ? '    <noscript><p class="note is-error">Turn on JavaScript to use this page, or call +91 81919 99560 to order.</p></noscript>\n' : ''}${fill(page.html, {})}  </main>`,
});
export const errorPage = (title, text) => simple({ title, html: `    <p class="lead">${esc(text)}</p>\n    <p><a class="link" href="/">Go to the front page</a></p>\n` });

const onSale = (p) => p.is_available && p.stock !== 0;
const addButton = (p) => (onSale(p) ? `<button class="add" type="button" data-add="${p.id}" aria-label="Add ${esc(p.name)} to the cart">Add to cart</button>` : '<span class="add add--out">Sold out</span>');
const products = () => query('select p.*, c.slug as category from products p join categories c on c.id = p.category_id where p.deleted_at is null order by c.position, p.id');

async function homePage(req, res) {
  const all = await products(), bySlug = new Map(all.map((p) => [p.slug, p]));
  const named = ['margherita', 'farmhouse-special', 'paneer-tikka-pizza'].flatMap((slug) => bySlug.get(slug)?.price ?? []); // the pizzas the page names
  const body = fill(home[0].replace(/<li data-slug="([\w-]+)">.*?<\/li>/g, (li, slug) => {
    const p = bySlug.get(slug);
    return p ? fill(li, { name: esc(p.name), price: rupees(p.price), add: addButton(p) }) : '';
  }), { nav, count: all.length, lowest_pizza: named.length ? rupees(Math.min(...named)) : 'the oven' });
  res.send(render({
    title: 'Meera’s Bistro, Meerut: dinner on the lawn at NH-58', script: 'home', head: home[2], credits: home[1], body,
    description: 'Meera’s Bistro in Kanker Khera, Meerut: tandoor, wood-fired pizza, Chinese and coffee on NH-58. Order online or book a table on WhatsApp.',
  }));
}

const dishRow = (p) => `            <li data-diet="${p.diet}" data-id="${p.id}"><span><span class="mark mark--${p.diet}" role="img" aria-label="${p.diet}"></span><button class="name" type="button" data-open>${esc(p.name)}</button></span><span class="price">${rupees(p.price)}</span>${addButton(p)}${p.description ? `<p>${esc(p.description)}</p>` : ''}</li>`;

async function menuPage(req, res) {
  const categories = await query('select slug, title from categories order by position');
  const all = Map.groupBy(await products(), (p) => p.category);
  const shown = categories.filter((c) => all.has(c.slug));
  const body = fill(menu, {
    nav, q: esc(String(req.query.q ?? '').slice(0, 60)),
    courses: shown.map((c) => `      <a href="#${c.slug}">${esc(c.title)}</a>`).join('\n'),
    menu: shown.map((c) => `    <section class="course" id="${c.slug}">
      <h2>${esc(c.title)}</h2>
      <div class="course__groups">
${[...Map.groupBy(all.get(c.slug), (p) => p.group_name)].map(([group, dishes]) => `        <section class="group">
          <h3>${esc(group)}</h3>
          <ul>
${dishes.map(dishRow).join('\n')}
          </ul>
        </section>`).join('\n')}
      </div>
    </section>`).join('\n'),
  });
  res.send(render({ title: 'Menu and prices, Meera’s Bistro, Meerut', bodyClass: 'menu-page', script: 'menu', body, description: 'Every dish and price at Meera’s Bistro, Kanker Khera, Meerut: tandoor, curries, pizza, Chinese, café plates, desserts and drinks.' }));
}

export function pageRoutes() {
  const r = Router();
  r.get('/', homePage);
  r.get('/menu', menuPage);
  r.get(['/index.html', '/menu.html'], (req, res) => res.redirect(301, req.path === '/menu.html' ? '/menu' : '/'));
  for (const [path, page] of Object.entries(PAGES)) {
    const html = simple(page);
    r.get(path, async (req, res) => {
      if (page.account && !(await sessionOwner(req, 'user'))) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
      res.send(html);
    });
  }
  return r;
}

/** The one inline script in the layout, allowed by its hash. */
export const inlineScriptHash = `'sha256-${crypto.createHash('sha256').update(layout.match(/<script>(.*?)<\/script>/)[1]).digest('base64')}'`;
