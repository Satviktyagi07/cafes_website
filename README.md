# Meera's Bistro website

A static site: `index.html`, `menu.html`, `css/`, `main.js`, `menu.js`, `images/`, `fonts/`. No build step. Run it with `python3 -m http.server` and open http://localhost:8000.

- **Colours, type, spacing, shadows:** `css/tokens.css`
- **Menu:** `menu.html` holds every dish, one `<li>` each with its price and a veg, non-veg or egg mark. `index.html` repeats a short selection, so change a price in both.
- **Booking:** `main.js` opens WhatsApp with a prefilled message. The numbers are the `value`s of the outlet `<select>`.
- **Photographs:** stand-ins from Pexels, linked in the footer. Replace a file in `images/` under the same name to use the bistro's own.
