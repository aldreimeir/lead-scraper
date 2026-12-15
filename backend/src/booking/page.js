// The app's own booking page (/book): the same scheduler as the booking page on humanstudios.co, laid
// out like it, for trying the scheduler out and as a fallback. Not for search engines.
import { config } from '../config.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function bookingPage(settings) {
  const b = settings.booking;
  const email = config.sender.expectedEmail;
  const site = `https://www.${config.sender.domain}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Book a call | human studios</title>
<style>
  html, body { margin: 0; background: #fafafa; color: #000; font-family: Helvetica, Arial, sans-serif; }
  a { color: inherit; }
  .top { display: flex; justify-content: center; padding: 22px 24px; background: #fff; border-bottom: 1px solid rgba(0, 0, 0, 0.12); }
  .top a { font-size: 20px; letter-spacing: -0.03em; text-decoration: none; }
  .hs-booking { padding-block: 60px 80px; }
  .hs-booking__inner { width: 90%; max-width: 1800px; margin: 0 auto; padding-inline: max(40px, 6vw); box-sizing: border-box; }
  .hs-booking__intro { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 60px; align-items: end; margin-block-end: 64px; }
  .hs-booking__label { display: block; margin: 0 0 28px; font-size: 12px; line-height: 1.4; }
  .hs-booking__heading { margin: 0; font-size: 96px; font-weight: 300; letter-spacing: -0.065em; line-height: 0.88; }
  .hs-booking__copy { max-width: 420px; font-size: 16px; line-height: 1.55; }
  .hs-booking__copy p { margin: 0 0 16px; }
  .foot { padding: 40px 24px 20px; font-size: 10px; text-align: center; text-transform: lowercase; }
  @media (max-width: 749px) {
    .hs-booking { padding-block: 40px 56px; }
    .hs-booking__inner { width: 100%; padding-inline: 24px; }
    .hs-booking__intro { grid-template-columns: minmax(0, 1fr); gap: 30px; margin-block-end: 44px; }
    .hs-booking__heading { font-size: clamp(58px, 17vw, 96px); }
  }
</style>
</head>
<body>
<header class="top"><a href="${esc(site)}">human studios</a></header>
<main class="hs-booking">
  <div class="hs-booking__inner">
    <div class="hs-booking__intro">
      <div>
        <span class="hs-booking__label">[ ${esc(String(b.title).toLowerCase())} ]</span>
        <h1 class="hs-booking__heading">book a<br>call</h1>
      </div>
      <div class="hs-booking__copy">
        ${b.description ? `<p>${esc(b.description.toLowerCase())}</p>` : ''}
        <p>choose a time that suits you, or email <a href="mailto:${esc(email)}">${esc(email)}</a>.</p>
      </div>
    </div>
    <div data-hs-booking data-email="${esc(email)}"></div>
  </div>
</main>
<footer class="foot">human studios ©${new Date().getFullYear()}</footer>
<script src="/book/widget.js" defer></script>
</body>
</html>`;
}
