'use strict';
/**
 * Drives the app in a phone-sized browser against the made-up sheet and checks
 * that what is tapped lands in the right cells, and the other way round.
 * `node dev/e2e.js`   (SHOTS=/some/dir also saves screenshots there)
 */
const assert = require('node:assert/strict');
const path = require('path');
const { chromium, devices } = require('playwright');
const { start } = require('./server');

const NOON = new Date(2030, 5, 13, 12, 30); // a Thursday
const SHOTS = process.env.SHOTS;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const day = (offset) => { const d = new Date(NOON); d.setDate(d.getDate() + offset); return iso(d); };

(async () => {
  const srv = await start(4191, () => new Date(Date.UTC(NOON.getFullYear(), NOON.getMonth(), NOON.getDate())));
  const browser = await chromium.launch();
  const problems = [];
  let ctx, page;

  const cell = (tabName, date, label) => {
    const sh = srv.spreadsheet.getSheetByName(tabName);
    const head = sh.getRange(8, 1, 1, sh.getLastColumn()).getDisplayValues()[0];
    const dates = sh.getRange(9, 2, sh.getLastRow() - 8, 1).getDisplayValues().map((r) => r[0]);
    const r = dates.indexOf(date);
    assert.ok(r >= 0, `${tabName} has no row for ${date}`);
    return sh.getRange(9 + r, head.indexOf(label) + 1);
  };
  const shown = (tabName, date, label) => cell(tabName, date, label).getDisplayValue();
  const card = (name) => page.locator('.dose', { has: page.locator('.d-name b', { hasText: new RegExp(`^${name.replace('+', '\\+')}$`) }) });
  const settle = async () => { await page.waitForFunction(() => /Synced/.test(document.querySelector('.net').textContent)); };
  const shot = async (name) => { if (SHOTS) { await page.waitForTimeout(450); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
  const writes = () => srv.control.calls.filter((c) => c.action === 'batch');

  async function open(at = NOON, link = srv.link) {
    if (ctx) await ctx.close();
    ctx = await browser.newContext({ ...devices['iPhone 14'] });
    page = await ctx.newPage();
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) problems.push('console: ' + m.text()); });
    await page.clock.install({ time: at });
    await page.goto(link);
    await page.waitForSelector('.dose');
    await settle();
  }

  const steps = [];
  const step = (name, fn) => steps.push([name, fn]);

  step('connects from the link and shows every tracker tab', async () => {
    srv.reset(); await open();
    assert.equal(await page.locator('.dose').count(), 6);
    assert.equal(await page.locator('h1').textContent(), 'Today');
    assert.match(await page.locator('.top p').textContent(), /^Thu, Jun 13$/);
    await shot('01-today');
  });

  // A real finger drag on the week row, sent through the browser's own touch handling.
  // By default the finger rests before lifting. With flick it lifts while still moving,
  // and the browser then treats a tap in the next moments as "stop the fling", so wait that out.
  const swipe = async (dx, dy = 0, flick = false) => {
    const box = await page.locator('.strip .days').boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    const moves = flick ? 3 : 8;
    for (let i = 1; i <= moves; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / moves, y: y + (dy * i) / moves }] });
      if (!flick) await page.waitForTimeout(12);
    }
    if (!flick) await page.waitForTimeout(180);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await page.waitForTimeout(flick ? 1200 : 300);
  };
  const strip = () => page.evaluate(() => ({
    first: document.querySelector('.sday').dataset.date, on: document.querySelector('.sday.on').dataset.date,
    n: document.querySelectorAll('.sday').length, title: document.querySelector('h1').textContent,
    style: document.querySelector('.strip .days').getAttribute('style') || '' }));
  step('swiping the week row moves a week at a time and keeps the chosen weekday, in weeks that run Sunday to Saturday', async () => {
    assert.deepEqual(await strip(), { first: day(-4), on: day(0), n: 7, title: 'Today', style: '' });
    // every week reads S M T W T F S, wherever the chosen day falls
    const letters = () => page.evaluate(() => [...document.querySelectorAll('.sday .wd')].map((e) => e.textContent).join(''));
    assert.equal(await letters(), 'SMTWTFS');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.sday')].indexOf(document.querySelector('.sday.on'))), 4);
    const tops = () => page.evaluate(() => ['.strip', '.daily', '.doses'].map((q) => Math.round(document.querySelector(q).getBoundingClientRect().top + window.scrollY)));
    const home = await tops();
    await swipe(150); // finger moves right: the week before
    let s = await strip();
    assert.equal(s.first, day(-11)); assert.equal(s.on, day(-7)); assert.equal(s.title, 'Thu, Jun 6');
    assert.equal(await letters(), 'SMTWTFS');
    // "Back to today" shows without pushing anything down
    assert.equal(await page.locator('.back').count(), 1);
    assert.deepEqual((await tops()).slice(0, 2), home.slice(0, 2));
    await shot('01d-week-before');
    // tapping a day in that week keeps the same week on screen
    await page.locator(`.sday[data-date="${day(-10)}"]`).tap();
    s = await strip();
    assert.equal(s.first, day(-11)); assert.equal(s.on, day(-10));
    await swipe(-150); // finger moves left: the week after
    s = await strip();
    assert.equal(s.first, day(-4)); assert.equal(s.on, day(-3));
    // a short nudge or an up-and-down drag changes nothing and leaves the row where it was
    await swipe(40);
    await swipe(10, 140);
    s = await strip();
    assert.equal(s.first, day(-4)); assert.equal(s.on, day(-3));
    assert.ok(!/translateX\((?!0)/.test(s.style), 'row snapped back: ' + s.style);
    // but the same short distance done as a quick flick does count
    await swipe(48, 0, true);
    s = await strip();
    assert.equal(s.on, day(-10)); assert.equal(s.first, day(-11));
    await swipe(-48, 0, true);
    s = await strip();
    assert.equal(s.on, day(-3)); assert.equal(s.first, day(-4));
    // forward stops where the loaded sheet data stops (3 weeks ahead)
    for (let i = 0; i < 6; i++) await swipe(-150);
    s = await strip();
    assert.equal(s.on, day(18)); assert.equal(s.first, day(17));
    // days in that week the app has not loaded are greyed out and cannot be picked
    assert.equal(await page.locator(`.sday[data-date="${day(21)}"]`).isDisabled(), false);
    assert.equal(await page.locator(`.sday[data-date="${day(22)}"]`).isDisabled(), true);
    for (let i = 0; i < 3; i++) await swipe(150);
    assert.equal((await strip()).on, day(-3));
    // yesterday keeps its date in the line under the title, next to the button
    await page.locator(`.sday[data-date="${day(-1)}"]`).tap();
    await page.waitForFunction(() => document.querySelector('h1').textContent === 'Yesterday');
    assert.equal(await page.locator('.top p span').textContent(), 'Wed, Jun 12');
    assert.deepEqual((await tops()).slice(0, 2), home.slice(0, 2));
    await shot('01e-yesterday');
    await page.locator('.back').tap();
    await page.waitForFunction(() => document.querySelector('h1').textContent === 'Today');
    assert.equal(await page.locator('.back').count(), 0);
    assert.deepEqual(await tops(), home);
    s = await strip();
    assert.equal(s.on, day(0)); assert.equal(s.first, day(-4)); assert.equal(s.title, 'Today'); assert.equal(s.n, 7);
  });

  const lastOf = {};
  const flip = (x) => (/^Left/.test(x) ? x.replace('Left', 'Right') : x.replace('Right', 'Left'));
  const pickSite = async (v) => {
    await page.locator('[data-act="settings"]').click();
    await page.waitForSelector('.sheet');
    await page.locator(`[data-act="sitepick"][data-v="${v}"]`).click();
    await page.locator('button[data-act="close"]').click();
    await page.waitForFunction(() => !document.querySelector('.sheet'));
  };
  step('press, hold and drag puts the dose cards in a new order, on this phone only', async () => {
    const names = () => page.evaluate(() => [...document.querySelectorAll('.doses')[0].children].map((c) => c.dataset.tab));
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('pt.prefs')).order || []);
    // a finger on the nth card: rest (or not), move by dy, lift
    const touchDrag = async (n, dy, holdMs, shotName) => {
      await page.evaluate((i) => { const c = document.querySelectorAll('.doses')[0].children[i]; window.scrollTo(0, c.getBoundingClientRect().top + window.scrollY - 150); }, n);
      const box = await page.locator('.doses').first().locator('.dose').nth(n).boundingBox();
      const x = box.x + 90, y = box.y + box.height / 2;
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await page.waitForTimeout(holdMs);
      for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (dy * i) / 10 }] }); await page.waitForTimeout(16); }
      await page.waitForTimeout(120);
      if (shotName) await shot(shotName);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
      await page.waitForTimeout(450);
      return box;
    };
    const start = await names();
    assert.ok(start.length >= 3, 'needs three cards in the list: ' + start);
    const n = writes().length, calls = srv.control.calls.length;
    // a plain swipe over the cards scrolls the page and moves nothing
    const y0 = await page.evaluate(() => { window.scrollTo(0, 0); return window.scrollY; });
    await touchDrag(0, -160, 0);
    assert.deepEqual(await names(), start);
    assert.deepEqual(await saved(), []);
    assert.equal(y0, 0);
    // resting on a card and lifting without moving changes nothing and does not open it
    await touchDrag(0, 0, 600);
    assert.deepEqual(await names(), start);
    assert.deepEqual(await saved(), []);
    assert.equal(await page.locator('.sheet').count(), 0);
    // hold the first card, drag it below the second
    const box = await page.locator('.doses').first().locator('.dose').nth(0).boundingBox();
    const second = await page.locator('.doses').first().locator('.dose').nth(1).boundingBox();
    await touchDrag(0, second.height / 2 + box.height / 2 + 30, 600, '01f-dragging');
    const want = [start[1], start[0], ...start.slice(2)];
    assert.deepEqual(await names(), want);
    assert.equal(await page.locator('.sheet').count(), 0, 'setting a card down must not open it');
    assert.equal(await page.locator('.dose.lift, .dose.drop, .doses.sorting').count(), 0);
    assert.deepEqual((await saved()).filter((x) => start.includes(x)), want);
    // drag the last card to the top
    const lastBox = await page.locator('.doses').first().locator('.dose').nth(start.length - 1).boundingBox();
    await touchDrag(start.length - 1, -(lastBox.height * start.length + 400), 600);
    const want2 = [want[want.length - 1], ...want.slice(0, -1)];
    assert.deepEqual(await names(), want2);
    await shot('01g-reordered');
    // nothing was sent to the sheet, and a tap still opens the card
    assert.equal(writes().length, n);
    assert.equal(srv.control.calls.length, calls);
    await page.locator('.doses').first().locator('.dose .d-name').first().tap();
    await page.waitForSelector('.sheet');
    await page.locator('button[data-act="close"]').click();
    // the order survives a restart and another day
    await page.reload();
    await page.waitForSelector('.dose'); await settle();
    assert.deepEqual(await names(), want2);
    // Settings puts the sheet's order back
    await page.locator('[data-act="settings"]').click();
    await page.locator('[data-act="order-reset"]').click();
    assert.equal(await page.locator('[data-act="order-reset"]').count(), 0);
    await page.locator('button[data-act="close"]').click();
    assert.deepEqual(await names(), start);
    assert.deepEqual(await saved(), []);
    await page.evaluate(() => window.scrollTo(0, 0));
  });

  step('the app suggests the opposite side from last time and shows the last site on the card', async () => {
    let checked = 0;
    for (const name of ['GLP', 'NAD+', 'DSIP', 'GHK-Cu', 'Tesamorelin', 'AHK-Cu']) {
      if (shown(name, day(0), 'Taken?') === 'TRUE') continue;
      const planned = shown(name, day(0), 'Injection Site');
      let last = '';
      for (let back = 1; back < 60 && !last; back++) {
        let taken = '';
        try { taken = shown(name, day(-back), 'Taken?'); } catch (e) { break; }
        if (taken === 'TRUE') last = shown(name, day(-back), 'Injection Site');
      }
      if (planned || !last) continue; // a site typed into today's row is covered by the typo test below
      const c = page.locator(`.dose[data-tab="${name}"]`);
      assert.equal(await c.locator('.d-last b').textContent(), last, name + ' card shows its last site');
      assert.ok((await c.locator('.d-line').textContent()).endsWith(flip(last)), `${name}: ${await c.locator('.d-line').textContent()}`);
      await c.click();
      await page.waitForSelector('.sheet');
      const sel = page.locator('.site-grid .opt.on, .s-body .chips .opt.on');
      assert.equal(await sel.count(), 1, name + ' has one site selected');
      assert.equal(await sel.getAttribute('data-v'), flip(last), name + ' suggests the other side');
      assert.equal(await page.locator('.opt:has(small)').getAttribute('data-v'), last, name + ' tags its last site');
      if (!checked) { await page.locator('.site-grid').scrollIntoViewIfNeeded(); await shot('01a-site-picker'); }
      checked++;
      await page.locator('button[data-act="close"]').click();
      await page.waitForFunction(() => !document.querySelector('.sheet'));
      lastOf[name] = last;
    }
    assert.ok(checked >= 2, 'checked ' + checked + ' peptides');
    await shot('01b-last-site');
  });

  step('with "Same as last" chosen the app repeats the last site, and the choice survives a restart', async () => {
    await pickSite('same');
    for (const [name, last] of Object.entries(lastOf)) {
      const c = page.locator(`.dose[data-tab="${name}"]`);
      assert.equal(await c.locator('.d-last b').textContent(), last);
      assert.ok((await c.locator('.d-line').textContent()).endsWith(last), `${name}: ${await c.locator('.d-line').textContent()}`);
    }
    await page.reload();
    await page.waitForSelector('.dose');
    const [name, last] = Object.entries(lastOf)[0];
    assert.ok((await page.locator(`.dose[data-tab="${name}"] .d-line`).textContent()).endsWith(last));
    await pickSite('flip');
    assert.ok((await page.locator(`.dose[data-tab="${name}"] .d-line`).textContent()).endsWith(flip(last)));
  });

  step('one tap logs a due dose with the right values; undo puts the row back', async () => {
    const before = ['Time', 'Dosage', 'Units', 'Taken?', 'Injection Site', 'Vial #'].map((l) => shown('Tesamorelin', day(0), l));
    assert.equal(before[3], 'FALSE');
    assert.equal(before[4], 'Left Glute'); // planned in the sheet
    await card('Tesamorelin').locator('.d-check').click();
    await page.waitForSelector('.toast');
    assert.match(await page.locator('.toast span').textContent(), /Tesamorelin logged · 12:30 PM/);
    await page.waitForFunction(() => document.querySelectorAll('.dose.taken').length === 1);
    await settle();
    assert.equal(shown('Tesamorelin', day(0), 'Taken?'), 'TRUE');
    assert.equal(shown('Tesamorelin', day(0), 'Time'), '12:30 PM');
    assert.equal(shown('Tesamorelin', day(0), 'Dosage'), '2 mg');
    assert.equal(shown('Tesamorelin', day(0), 'Units'), '20');
    assert.equal(shown('Tesamorelin', day(0), 'Injection Site'), 'Left Glute');
    assert.equal(shown('Tesamorelin', day(0), 'Syringe'), '0.3 mL');
    await shot('02-logged');
    await page.locator('.toast button').click();
    await page.waitForFunction(() => document.querySelectorAll('.dose.taken').length === 0);
    await settle();
    assert.deepEqual(['Time', 'Dosage', 'Units', 'Taken?', 'Injection Site', 'Vial #'].map((l) => shown('Tesamorelin', day(0), l)), before);
  });

  step('a sheet typo in the planned site is written back corrected', async () => {
    cell('Tesamorelin', day(0), 'Injection Site').setValue('Rigtht Glute');
    await page.locator('.net').click(); await settle();
    assert.match(await card('Tesamorelin').locator('.d-line').textContent(), /Right Glute/);
    await card('Tesamorelin').locator('.d-check').click();
    await page.waitForSelector('.dose.taken'); await settle();
    assert.equal(shown('Tesamorelin', day(0), 'Injection Site'), 'Right Glute');
  });

  step('a formula-driven Units cell keeps its formula when the app agrees with it', async () => {
    await card('AHK-Cu').locator('.d-check').click();
    await page.waitForFunction(() => document.querySelectorAll('.dose.taken').length === 2); await settle();
    assert.equal(shown('AHK-Cu', day(0), 'Units'), '10');
    assert.ok(cell('AHK-Cu', day(0), 'Units').getFormula(), 'units formula was overwritten');
    assert.equal(shown('AHK-Cu', day(0), 'Taken?'), 'TRUE');
  });

  step('a new vial planned in the sheet opens the details instead of logging blind', async () => {
    assert.ok(await card('Retatrutide').evaluate((el) => el.classList.contains('review')));
    await card('Retatrutide').locator('.d-check').click();
    await page.waitForSelector('.sheet');
    assert.equal(shown('GLP', day(0), 'Taken?'), 'FALSE');
    assert.match(await page.locator('.sheet .banner.warn').first().textContent(), /new vial/i);
    await shot('03-editor-new-vial');
    const vial = await page.locator('input[data-f="vial"]').inputValue();
    assert.match(vial, /^#\d+$/);
    const units = () => page.locator('[data-act="pad"][data-k="units"] span').textContent();
    // Water is blank in the sheet: assume this peptide's usual 10 units per mg, so 15 mg gets 1.5 mL.
    assert.match(await page.locator('.sheet .banner.warn').first().textContent(), /Assumed 1\.5 mL of water/);
    assert.match(await units(), /^25 units$/);
    // Units follow the dose, and a typed value is replaced when the dose changes again.
    // The sheet must stay the same element with the same scroll, or it visibly jumps on every tap.
    const scrolled = await page.evaluate(() => { document.querySelector('#sheet-root .sheet').dataset.mark = '1'; const b = document.querySelector('.s-body'); b.scrollTop = 60; return b.scrollTop; });
    assert.ok(scrolled > 0, 'the editor scrolls');
    // Clicked from inside the page: Playwright's own click would scroll the button into view first.
    await page.evaluate(() => document.querySelector('[data-act="step"][data-k="dose"][data-d="-1"]').click());
    assert.deepEqual(await page.evaluate(() => [document.querySelector('#sheet-root .sheet').dataset.mark, document.querySelector('.s-body').scrollTop]), ['1', scrolled]);
    assert.match(await units(), /^22\.5 units$/);
    await page.locator('[data-act="step"][data-k="units"][data-d="1"]').click();
    assert.match(await units(), /^23\.5 units$/);
    await page.locator('[data-act="step"][data-k="dose"][data-d="1"]').click();
    assert.match(await units(), /^25 units$/);
    // A different amount of water switches to the vial maths: 15 mg in 3 mL is 5 mg/mL.
    await page.locator('[data-act="pad"][data-k="bacWater"]').click();
    await page.evaluate(() => { document.querySelector('#pad-root .sheet').dataset.mark = '1'; });
    await page.locator('.keys [data-k="3"]').click();
    assert.equal(await page.evaluate(() => document.querySelector('#pad-root .sheet').dataset.mark), '1');
    await shot('04-numpad');
    await page.locator('[data-act="pad-ok"]').click();
    assert.match(await units(), /^50 units$/);
    await page.locator('[data-act="pad"][data-k="bacWater"]').click();
    for (const k of ['1', '.', '5']) await page.locator(`.keys [data-k="${k}"]`).click();
    await page.locator('[data-act="pad-ok"]').click();
    assert.match(await units(), /^25 units$/);
    await page.locator('.site-grid .opt', { hasText: 'Thigh' }).first().click();
    await page.locator('[data-act="save-dose"]').click();
    await page.waitForFunction(() => !document.querySelector('.sheet')); await settle();
    const got = Object.fromEntries(['Dosage', 'Units', 'Vial #', 'Vial Size', 'Bac.water', 'Syringe', 'Taken?', 'Injection Site', 'Time', 'Peptide', 'Pair'].map((l) => [l, shown('GLP', day(0), l)]));
    assert.deepEqual(got, { 'Dosage': '2.5 mg', 'Units': '25', 'Vial #': vial, 'Vial Size': '15 mg', 'Bac.water': '1.5 mL', 'Syringe': '1 mL',
      'Taken?': 'TRUE', 'Injection Site': 'Left Thigh', 'Time': '12:30 PM', 'Peptide': 'Retatrutide', 'Pair': got.Pair });
    assert.match(got.Pair, /^\d+$/);
    assert.ok(cell('GLP', day(0), 'Syringe').getFormula(), 'syringe formula should be untouched');
  });

  step('weight, poops, gym and notes go to the daily columns', async () => {
    const n = writes().length;
    await page.locator('.tile.weight').click();
    for (const k of ['1', '8', '3', '.', '2']) await page.locator(`.keys [data-k="${k}"]`).click();
    await page.locator('[data-act="pad-ok"]').click();
    await page.locator('[data-act="poop"][data-d="1"]').click();
    await page.locator('[data-act="poop"][data-d="1"]').click();
    await page.locator('[data-act="poop"][data-d="1"]').click();
    await page.locator('[data-act="poop"][data-d="-1"]').click();
    await page.locator('[data-act="gym"]').click();
    await page.clock.runFor(1500);
    await settle();
    assert.equal(cell('GLP', day(0), 'Weight').getValue(), 183.2);
    assert.equal(shown('GLP', day(0), 'Weight'), '183.2 lbs');
    assert.equal(cell('GLP', day(0), 'Poops per day').getValue(), 2);
    assert.equal(shown('GLP', day(0), 'Gym'), 'Yes');
    assert.ok(writes().length - n <= 3, `expected the taps to be batched, saw ${writes().length - n} requests`);
    await page.locator('[data-act="daynotes"]').click();
    await page.locator('.sheet .chip', { hasText: /^Nausea$/ }).click();
    await page.locator('.sheet .chip', { hasText: /^Fatigue$/ }).click();
    await page.locator('textarea[data-f="notes"]').fill('=not a formula, just a note');
    await shot('05-notes');
    await page.locator('[data-act="save-notes"]').click();
    await settle();
    assert.equal(shown('GLP', day(0), 'Side Effects'), 'Nausea, Fatigue');
    assert.equal(shown('GLP', day(0), 'Notes'), '=not a formula, just a note');
    await page.locator('[data-act="gym"]').click();
    await page.clock.runFor(1000); await settle();
    assert.equal(shown('GLP', day(0), 'Gym'), '');
    await shot('06-today-filled');
  });

  step('an edit made in the sheet shows up in the app', async () => {
    cell('GLP', day(0), 'Weight').setValue(181.4);
    cell('NAD+', day(-2), 'Notes').setValue('typed in Sheets');
    cell('DSIP', day(0), 'Taken?').setValue(true);
    cell('DSIP', day(0), 'Time').setValue(0.5);
    await page.locator('.net').click(); await settle();
    assert.match(await page.locator('.tile.weight .t-value').textContent(), /^181\.4/);
    assert.ok(await card('DSIP').evaluate((el) => el.classList.contains('taken')));
    await page.locator('.tabbar [data-view="history"]').click();
    await page.locator('.chips .chip', { hasText: 'NAD+' }).click();
    assert.ok(await page.locator('.h-row em', { hasText: 'note' }).count() >= 1);
    // and a value removed in the sheet disappears
    cell('GLP', day(0), 'Weight').clearContent();
    await page.locator('.tabbar [data-view="today"]').click();
    await page.locator('.net').click(); await settle();
    assert.match(await page.locator('.tile.weight .t-value').textContent(), /Log/);
  });

  step('history: fixing an old dose changes that day’s row only', async () => {
    await page.locator('.tabbar [data-view="history"]').click();
    // the filter row stays where it was scrolled to when a peptide is picked
    const rowX = () => page.evaluate(() => Math.round(document.querySelector('.chips.scroll').scrollLeft));
    await page.evaluate(() => { const el = document.querySelector('.chips.scroll'); el.scrollLeft = el.scrollWidth; });
    const far = await rowX();
    assert.ok(far > 40, 'the filter row scrolls sideways: ' + far);
    await page.evaluate(() => [...document.querySelectorAll('.chips.scroll .chip')].pop().click());
    assert.equal(await page.locator('.chips.scroll .chip.on').textContent(), 'AHK-Cu');
    assert.equal(await rowX(), far);
    await page.evaluate(() => document.querySelector('.chips.scroll .chip.on').click());
    assert.equal(await rowX(), far);
    await shot('07a-history-scrolled');
    await page.locator('.chips .chip', { hasText: 'GHK-Cu' }).click();
    await shot('07-history');
    const row = page.locator('.h-row').nth(1);
    const date = await row.getAttribute('data-date');
    const oldSite = shown('GHK-Cu', date, 'Injection Site');
    const neighbour = shown('GHK-Cu', day(0), 'Injection Site');
    await row.click();
    await page.waitForSelector('.sheet');
    assert.match(await page.locator('[data-act="save-dose"]').textContent(), /^Save$/);
    const target = oldSite === 'Left Stomach' ? 'Right Stomach' : 'Left Stomach';
    const [side, area] = target.split(' ');
    await page.locator('.site-grid .opt', { hasText: area }).nth(side === 'Left' ? 0 : 1).click();
    await page.locator('[data-act="save-dose"]').click();
    await settle();
    assert.equal(shown('GHK-Cu', date, 'Injection Site'), target);
    assert.equal(shown('GHK-Cu', day(0), 'Injection Site'), neighbour);
    assert.equal(shown('GHK-Cu', date, 'Taken?'), 'TRUE');
  });

  step('trends: chart draws and scrubbing shows a reading', async () => {
    await page.locator('.tabbar [data-view="trends"]').click();
    await page.waitForSelector('#chart svg .line');
    assert.equal(await page.locator('.stat').count(), 3);
    const box = await page.locator('#chart svg').boundingBox();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    assert.match(await page.locator('#tip b').textContent(), /^\d+\.\d lbs$/);
    await shot('08-trends');
    await page.locator('.chip', { hasText: 'All' }).click();
    assert.ok(await page.locator('.table tr').count() > 90);
  });

  step('with no signal a log waits on the phone, survives a restart, then sends', async () => {
    await page.locator('.tabbar [data-view="today"]').click();
    srv.control.offline = true;
    await card('GHK-Cu').locator('.d-check').click();
    await page.waitForFunction(() => /Offline · 1 waiting/.test(document.querySelector('.net').textContent));
    assert.ok(await card('GHK-Cu').evaluate((el) => el.classList.contains('taken')));
    assert.equal(shown('GHK-Cu', day(0), 'Taken?'), 'FALSE');
    await shot('09-offline');
    await page.reload();
    await page.waitForSelector('.dose');
    assert.ok(await card('GHK-Cu').evaluate((el) => el.classList.contains('taken')), 'queued log lost on reload');
    srv.control.offline = false;
    await page.locator('.net').click();
    await settle();
    assert.equal(shown('GHK-Cu', day(0), 'Taken?'), 'TRUE');
    assert.equal(shown('GHK-Cu', day(0), 'Time'), '12:30 PM');
  });

  step('after midnight a dose goes on the night before, with the real clock time', async () => {
    srv.reset();
    const late = new Date(NOON); late.setDate(late.getDate() + 1); late.setHours(1, 15, 0, 0); // Fri 1:15 AM
    await open(late);
    assert.match(await page.locator('.top p').textContent(), /^Thu, Jun 13 · late night$/);
    await card('Tesamorelin').locator('.d-check').click();
    await page.waitForSelector('.dose.taken'); await settle();
    assert.equal(shown('Tesamorelin', day(0), 'Time'), '1:15 AM');
    assert.equal(shown('Tesamorelin', day(0), 'Taken?'), 'TRUE');
    assert.equal(shown('Tesamorelin', day(1), 'Taken?'), 'FALSE');
    await shot('10-late-night');
  });

  step('marking a logged dose not taken unticks it and clears the time', async () => {
    await card('Tesamorelin').click();
    await page.waitForSelector('.sheet');
    await page.locator('[data-act="untake"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.dose.taken').length === 0); await settle();
    assert.equal(shown('Tesamorelin', day(0), 'Taken?'), 'FALSE');
    assert.equal(shown('Tesamorelin', day(0), 'Time'), '');
    assert.equal(shown('Tesamorelin', day(0), 'Dosage'), '2 mg');
  });

  step('picking another day logs to that day', async () => {
    await page.locator(`.sday[data-date="${day(-2)}"]`).click(); // two days back
    assert.match(await page.locator('h1').textContent(), /Tue, Jun 11/);
    const had = shown('NAD+', day(-2), 'Taken?');
    await card('NAD+').click();
    await page.waitForSelector('.sheet');
    await page.locator('input[data-f="time"]').fill('09:05');
    await page.locator('[data-act="save-dose"]').click();
    await settle();
    assert.equal(shown('NAD+', day(-2), 'Time'), '9:05 AM');
    assert.equal(shown('NAD+', day(-2), 'Taken?'), 'TRUE');
    assert.ok(had === 'TRUE' || had === '' || had === 'FALSE');
    await page.locator('.back').click();
    assert.equal(await page.locator('h1').textContent(), 'Today');
  });

  step('units follow the dose at each peptide\'s own ratio', async () => {
    for (const name of ['DSIP', 'NAD+', 'Tesamorelin']) {
      await card(name).click();
      await page.waitForSelector('.sheet');
      const read = async (k) => parseFloat(await page.locator(`[data-act="pad"][data-k="${k}"] span`).textContent());
      const ratio = (await read('units')) / (await read('dose'));
      assert.ok(ratio > 0, name + ' has a ratio');
      await page.locator('[data-act="step"][data-k="dose"][data-d="1"]').click();
      assert.ok(Math.abs((await read('units')) - (await read('dose')) * ratio) < 0.051, `${name}: ${await read('units')} units for ${await read('dose')} at ${ratio}/1`);
      await page.locator('button[data-act="close"]').click();
      await page.waitForFunction(() => !document.querySelector('.sheet'));
    }
  });

  step('settings hand over the key and URL for the scale shortcut', async () => {
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.locator('[data-act="settings"]').click();
    await page.waitForSelector('.sheet');
    await page.locator('[data-act="copy"][data-what="k"]').click();
    await page.waitForFunction(() => document.querySelector('[data-act="copy"][data-what="k"] span').textContent === 'Copied');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'local-dev-key');
    await page.locator('[data-act="copy"][data-what="k"]').scrollIntoViewIfNeeded();
    await shot('12-settings');
    await page.locator('button[data-act="close"]').click();
  });

  step('a peptide\'s dot colour can be changed, from the swatches or a custom colour, and it sticks', async () => {
    const dot = () => page.evaluate(() => getComputedStyle(document.querySelector('.dose[data-tab="GLP"] .d-name i')).backgroundColor);
    const before = await dot();
    await page.locator('[data-act="settings"]').click();
    await page.waitForSelector('.sheet');
    await page.locator('[data-act="color-open"][data-tab="GLP"]').click();
    await page.locator('.sw[aria-label="Red"]').click();
    assert.equal(await dot(), 'rgb(239, 68, 68)');
    assert.notEqual(before, 'rgb(239, 68, 68)');
    assert.equal(await page.locator('.sw.on').getAttribute('aria-label'), 'Red');
    // the other peptides keep their own colours
    const others = await page.evaluate(() => [...document.querySelectorAll('.dose:not([data-tab="GLP"]) .d-name i')].map((i) => getComputedStyle(i).backgroundColor));
    assert.ok(others.length > 0 && !others.includes('rgb(239, 68, 68)'));
    await page.locator('.c-custom').scrollIntoViewIfNeeded();
    await shot('13-colors');
    // custom colour: the settings panel must survive while the native picker is open
    await page.evaluate(() => { document.querySelector('.sheet').dataset.mark = 'same'; });
    await page.locator('input[type="color"]').fill('#12a4f6');
    assert.equal(await dot(), 'rgb(18, 164, 246)');
    assert.equal(await page.locator('.c-custom em').textContent(), '#12A4F6');
    assert.equal(await page.locator('.sheet').getAttribute('data-mark'), 'same');
    assert.equal(await page.locator('.sw.on').count(), 0);
    // a light colour gets dark ink for the tick, a near-black one gets an outline
    await page.locator('.sw[aria-label="Yellow"]').click();
    assert.match(await page.locator('.dose[data-tab="GLP"]').getAttribute('style'), /--oc:#111114/);
    await page.locator('input[type="color"]').fill('#050505');
    assert.match(await page.locator('.dose[data-tab="GLP"]').getAttribute('style'), /--ring:/);
    await page.locator('.sw[aria-label="Red"]').click();
    await page.locator('button[data-act="close"]').click();
    await page.reload();
    await page.waitForSelector('.dose');
    assert.equal(await dot(), 'rgb(239, 68, 68)');
    await shot('14-colors-today');
  });

  step('a dose ticked with its details left blank does not wipe the next suggestion', async () => {
    srv.reset(); await open();
    const before = await card('DSIP').locator('.d-line').textContent();
    assert.match(before, /mg · [\d.]+ units/);
    let d = '';
    for (let back = 1; back < 30 && !d; back++) if (shown('DSIP', day(-back), 'Taken?') === 'TRUE') d = day(-back);
    const site = shown('DSIP', d, 'Injection Site');
    for (const label of ['Dosage', 'Units', 'Vial #', 'Vial Size', 'BAC Water']) cell('DSIP', d, label).clearContent();
    await page.locator('.net').click(); await settle();
    assert.equal(await card('DSIP').locator('.d-line').textContent(), before);
    assert.ok(!(await card('DSIP').evaluate((el) => el.classList.contains('review'))), 'no "Missing" warning');
    assert.equal(await card('DSIP').locator('.d-last b').textContent(), site); // the blank row is still the last injection
  });

  step('a wrong key is refused and says so', async () => {
    const bad = `http://localhost:4191/#c=${Buffer.from(JSON.stringify({ u: '/api', k: 'wrong' })).toString('base64url')}`;
    if (ctx) await ctx.close();
    ctx = await browser.newContext({ ...devices['iPhone 14'] });
    page = await ctx.newPage();
    await page.goto(bad);
    await page.waitForSelector('.setup');
    await page.waitForFunction(() => /did not work/.test(document.querySelector('#conn-err').textContent));
    await page.locator('#conn-code').fill('garbage');
    await page.locator('[data-act="connect"]').click();
    assert.match(await page.locator('#conn-err').textContent(), /does not look like a connect link/);
    await page.locator('#conn-code').fill(srv.link);
    await page.locator('[data-act="connect"]').click();
    await page.waitForSelector('.dose');
    // A pasted link ends up in the address bar, so Add to Home Screen carries it.
    assert.equal(await page.evaluate(() => location.href), srv.link);
    await shot('11-setup-done');
  });

  let failed = 0;
  for (const [name, fn] of steps) {
    try { await fn(); console.log('  ok  ' + name); } catch (err) {
      failed++;
      console.log('FAIL  ' + name + '\n      ' + String(err.stack || err).split('\n').slice(0, process.env.BAIL ? 30 : 5).join('\n      '));
      if (SHOTS && page) await page.screenshot({ path: path.join(SHOTS, 'fail-' + steps.findIndex((s) => s[0] === name) + '.png') }).catch(() => {});
      if (process.env.BAIL) break;
    }
  }
  if (problems.length) { failed++; console.log('Browser errors:\n  ' + [...new Set(problems)].join('\n  ')); }
  console.log(`\n${steps.length - failed}/${steps.length} passed`);
  await browser.close();
  srv.server.close();
  process.exit(failed ? 1 : 0);
})();
