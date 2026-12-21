'use strict';
/** Renders the app icon PNGs into public/. `node dev/make-icons.js` */
const path = require('path');
const { chromium } = require('playwright');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1c1c22"/><stop offset="1" stop-color="#0a0a0c"/></linearGradient></defs>
  <rect width="512" height="512" fill="url(#g)"/>
  <circle cx="256" cy="226" r="118" fill="#f3f3f5"/>
  <path d="M200 230l40 40 76-86" fill="none" stroke="#0a0a0c" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="178" cy="410" r="20" fill="#338ced"/><circle cx="230" cy="410" r="20" fill="#e76624"/>
  <circle cx="282" cy="410" r="20" fill="#00a888"/><circle cx="334" cy="410" r="20" fill="#e24d8b"/>
</svg>`;

(async () => {
  const browser = await chromium.launch();
  for (const size of [180, 512]) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(`<body style="margin:0">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`);
    await page.screenshot({ path: path.join(__dirname, '..', 'public', `icon-${size}.png`) });
    await page.close();
  }
  await browser.close();
})();
