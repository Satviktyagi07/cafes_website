// Vegetarian only: hides other dishes, then any group left empty
const veg = document.querySelector('[data-veg]');
veg.addEventListener('click', () => {
  const on = veg.getAttribute('aria-checked') !== 'true';
  veg.setAttribute('aria-checked', on);
  document.querySelectorAll('[data-diet]').forEach((li) => { li.hidden = on && li.dataset.diet !== 'veg'; });
  document.querySelectorAll('.group').forEach((g) => { g.hidden = !g.querySelector('li:not([hidden])'); });
});

// Mark the section being read
const links = [...document.querySelectorAll('.courses a')];
const seen = new IntersectionObserver((entries) => entries.forEach((e) => {
  if (!e.isIntersecting) return;
  links.forEach((a) => {
    const here = a.hash === '#' + e.target.id;
    a.toggleAttribute('aria-current', here);
    if (here) a.parentElement.scrollTo({ left: a.offsetLeft - 24, behavior: 'smooth' });
  });
}), { rootMargin: '-20% 0px -75% 0px' });
document.querySelectorAll('.course').forEach((s) => seen.observe(s));
