import { $, $$, addToBasket, onSubmit } from '/js/site.js';

// Search and Vegetarian only: hide the other dishes, then any group and section left empty
const veg = $('[data-veg]'), search = $('#q'), rows = $$('.group li');
const plain = (s) => s.normalize('NFKD').replace(/[\u0300-\u036f’']/g, '').toLowerCase();
const text = new Map(rows.map((li) => [li, plain(`${$('.name', li).textContent} ${$('p', li)?.textContent ?? ''} ${$('h3', li.closest('.group')).textContent}`)]));
function filter() {
  const words = plain(search.value).split(/\s+/).filter(Boolean), vegOnly = veg.getAttribute('aria-checked') === 'true';
  rows.forEach((li) => { li.hidden = (vegOnly && li.dataset.diet !== 'veg') || !words.every((w) => text.get(li).includes(w)); });
  $$('.group').forEach((g) => { g.hidden = !$('li:not([hidden])', g); });
  $$('.course').forEach((c) => { c.hidden = !$('.group:not([hidden])', c); });
  $('.menu-empty').hidden = rows.some((li) => !li.hidden);
}
veg.addEventListener('click', () => { veg.setAttribute('aria-checked', veg.getAttribute('aria-checked') !== 'true'); filter(); });
search.addEventListener('input', filter);
$('.search').addEventListener('submit', (e) => { e.preventDefault(); $('#main').scrollIntoView(); });
if (search.value) filter();

// A dish on its own: quantity, add, buy now
const dialog = $('.dialog'), form = $('form', dialog);
let dish;
document.addEventListener('click', (e) => {
  const li = e.target.closest('[data-open]')?.closest('li');
  if (!li) return;
  dish = Number(li.dataset.id);
  $('#dish-name').textContent = $('.name', li).textContent;
  $('[data-dish-text]').textContent = $('p', li)?.textContent ?? '';
  $('[data-dish-price]').textContent = $('.price', li).textContent;
  $('.note', form).textContent = '';
  form.reset();
  dialog.showModal();
});
$('[data-close]').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
onSubmit(form, async ({ quantity }, button) => {
  if (!form.elements.quantity.checkValidity()) throw Object.assign(new Error('Choose between 1 and 50.'), { field: 'quantity' });
  await addToBasket(dish, Number(quantity));
  if (button?.value === 'buy') location.assign('/checkout');
  else dialog.close();
});

// Mark the section being read
const links = $$('.courses a');
const seen = new IntersectionObserver((entries) => entries.forEach((e) => {
  if (!e.isIntersecting) return;
  links.forEach((a) => {
    const here = a.hash === '#' + e.target.id;
    a.toggleAttribute('aria-current', here);
    if (here) a.parentElement.scrollTo({ left: a.offsetLeft - 24, behavior: 'smooth' });
  });
}), { rootMargin: '-20% 0px -75% 0px' });
$$('.course').forEach((s) => seen.observe(s));
