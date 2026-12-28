# Meera's Bistro website

A static site: `index.html`, `css/`, `main.js`, `images/`, `fonts/`. No build step. Run it with `python3 -m http.server` and open http://localhost:8000.

- **Colours, type, spacing, shadows:** `css/tokens.css`
- **Menu:** one `<li>` per dish in `index.html`. To show a price, add `<span class="price">₹000</span>` inside the `<li>`.
- **Booking:** `main.js` opens WhatsApp with a prefilled message. The numbers are the `value`s of the outlet `<select>`.
- **Photographs:** stand-ins from Pexels, linked in the footer. Replace a file in `images/` under the same name to use the bistro's own.
