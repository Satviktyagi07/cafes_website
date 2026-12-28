const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// Garden lights
const lights = document.querySelector('.switch');
lights.addEventListener('click', () => {
  const on = lights.getAttribute('aria-checked') !== 'true';
  lights.setAttribute('aria-checked', on);
  document.querySelector('.hero').classList.toggle('lights-off', !on);
});

// Each word lights as it scrolls up the screen (the animation itself is in CSS)
$$('[data-words]').forEach((el) => {
  el.innerHTML = el.textContent.split(' ').map((w) => `<span class="word">${w}</span>`).join(' ');
});

// Menu: tabs, and a photograph that follows the dish
const tabs = $$('[role="tab"]'), panels = $$('[role="tabpanel"]');
const show = (dish) => {
  $$('.menu__stage img').forEach((i) => i.classList.toggle('is-on', i.dataset.dish === dish.dataset.photo));
  $$('button.dish').forEach((b) => b.setAttribute('aria-pressed', b === dish));
};
const select = (tab) => {
  tabs.forEach((t) => { t.setAttribute('aria-selected', t === tab); t.tabIndex = t === tab ? 0 : -1; });
  panels.forEach((p) => { p.hidden = p.id !== tab.getAttribute('aria-controls'); });
  const first = document.querySelector('.panel:not([hidden]) button.dish');
  if (first) show(first);
};
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => select(tab));
  tab.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    select(next); next.focus();
  });
});
$$('button.dish').forEach((b) => ['pointerenter', 'focus', 'click'].forEach((t) => b.addEventListener(t, () => show(b))));
select(tabs[0]);

// Booking: builds a WhatsApp message to the chosen outlet, sends nothing itself
const form = document.querySelector('.booking'), note = document.getElementById('note'), date = form.elements.date;
const local = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
date.min = date.value = local;
form.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = form.elements, bad = [...f].find((x) => x.willValidate && !x.checkValidity());
  [...f].forEach((x) => x.removeAttribute('aria-invalid'));
  note.classList.toggle('is-error', !!bad);
  if (bad) {
    note.textContent = { date: 'Pick a date from today onwards.', guests: 'Enter between 1 and 200 guests.', name: 'Add a name so the bistro knows who is coming.' }[bad.name];
    bad.setAttribute('aria-invalid', 'true'); bad.focus();
    return;
  }
  const day = new Date(date.value + 'T00:00').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
  const guests = `${f.guests.value} ${f.guests.value === '1' ? 'guest' : 'guests'}`;
  const text = `Hello, I would like a table at Meera's Bistro (${f.place.selectedOptions[0].text}) for ${guests} on ${day} at ${f.time.value}. Name: ${f.name.value.trim()}`;
  note.textContent = 'WhatsApp should be open now. Press send there to ask for the table.';
  window.open(`https://wa.me/${f.place.value}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
});
