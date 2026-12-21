'use strict';
/** Runs apps-script/Code.gs against the in-memory sheet. `node dev/test-backend.js` */
const assert = require('node:assert/strict');
const { loadBackend } = require('./mock-sheets');
const { buildSpreadsheet } = require('./fixture');

const KEY = 'test-key';
const today = new Date(Date.UTC(2030, 5, 12)); // a Wednesday
const iso = (offset) => new Date(today.getTime() + offset * 86400000).toISOString().slice(0, 10);

function fresh() {
  const ss = buildSpreadsheet(today);
  const be = loadBackend(ss, { props: { PT_APP_KEY: KEY } });
  const call = (body) => be.post(Object.assign({ key: KEY }, body));
  const sync = () => call({ action: 'sync', from: iso(-120), to: iso(21) });
  const row = (tabName, date) => {
    const tab = sync().tabs.find((t) => t.name === tabName);
    return (tab.rows.find((r) => r.d === date) || { v: {} }).v;
  };
  return { ss, be, call, sync, row };
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('rejects a missing or wrong key', () => {
  const { be } = fresh();
  assert.equal(be.post({ action: 'sync' }).error, 'unauthorized');
  assert.equal(be.post({ action: 'sync', key: 'nope' }).error, 'unauthorized');
  const noKey = loadBackend(buildSpreadsheet(today));
  assert.equal(noKey.post({ action: 'sync', key: '' }).error, 'unauthorized');
  assert.equal(noKey.post({ action: 'sync', key: null }).error, 'unauthorized');
});

test('sync finds tracker tabs and maps columns by header name', () => {
  const { sync } = fresh();
  const out = sync();
  assert.equal(out.ok, true);
  assert.deepEqual(out.tabs.map((t) => t.name), ['GLP', 'NAD+', 'DSIP', 'GHK-Cu', 'Tesamorelin', 'AHK-Cu']);
  const glp = out.tabs[0];
  const keys = glp.cols.map((c) => c.key);
  for (const k of ['date', 'time', 'peptide', 'vial', 'dose', 'units', 'vialSize', 'bacWater', 'syringe',
    'taken', 'site', 'pair', 'sideEffects', 'weight', 'poops', 'gym', 'notes']) assert.ok(keys.includes(k), k);
  const dsip = out.tabs[2];
  assert.ok(dsip.cols.some((c) => c.key === 'bacWater' && c.label === 'BAC Water'));
  assert.ok(out.tabs[1].cols.some((c) => c.key === 'x_energy'));
});

test('sync returns display text, last dose, stats and the weight series', () => {
  const { sync } = fresh();
  const glp = sync().tabs[0];
  const taken = glp.rows.filter((r) => r.v.taken);
  assert.ok(taken.length > 10);
  const lastRow = taken[taken.length - 1];
  assert.deepEqual(glp.last, lastRow);
  assert.match(lastRow.v.time, /^\d{1,2}:\d{2} (AM|PM)$/);
  assert.equal(lastRow.v.dose, '2 mg');
  assert.equal(lastRow.v.syringe, '1 mL'); // from the sheet's own formula
  assert.match(glp.rows.find((r) => r.v.weight).v.weight, /^\d+\.\d lbs$/);
  assert.ok(glp.series.weight.length >= 100);
  assert.equal(typeof glp.series.weight[0][1], 'number');
  assert.equal(glp.stats.find((s) => s.label === 'Total Doses Taken').value, String(taken.length));
  assert.match(glp.stats.find((s) => s.label === 'Total Vial Usage').value, /^#\d+ \d+\.\d mg$/);
  const planned = glp.rows.find((r) => r.d >= iso(0) && r.v.peptide);
  assert.equal(planned.v.taken, undefined);
  assert.equal(planned.v.vialSize, '15 mg');
});

test('logging a dose fills the row and the totals follow', () => {
  const { call, sync, ss } = fresh();
  const before = sync().tabs.find((t) => t.name === 'Tesamorelin');
  const doses = +before.stats[0].value;
  const res = call({ action: 'write', tab: 'Tesamorelin', date: iso(0), values: {
    time: '1:15 AM', peptide: 'Tesamorelin', vial: '#9', dose: '2 mg', units: '20', vialSize: '10 mg',
    bacWater: '1 mL', syringe: '0.3 mL', taken: true, site: 'Right Glute' } });
  assert.equal(res.ok, true);
  const r = res.results[0];
  assert.deepEqual(r.row.v, { time: '1:15 AM', peptide: 'Tesamorelin', vial: '#9', dose: '2 mg', vialSize: '10 mg',
    units: '20', syringe: '0.3 mL', bacWater: '1 mL', taken: true, site: 'Right Glute' });
  assert.equal(+r.stats[0].value, doses + 1);
  const sh = ss.getSheetByName('Tesamorelin');
  const rowNum = sh.getLastRow() - 39; // today's row: 40 future rows follow
  const head = sh.getRange(8, 1, 1, sh.getLastColumn()).getValues()[0];
  const col = (label) => head.indexOf(label) + 1;
  assert.equal(typeof sh.cell(rowNum, col('Time')).v, 'number');
  assert.ok(Math.abs(sh.cell(rowNum, col('Time')).v - 75 / 1440) < 1e-9);
  assert.equal(sh.cell(rowNum, col('Units')).v, 20);
  assert.equal(sh.cell(rowNum, col('Taken?')).v, true);
  assert.equal(sync().tabs.find((t) => t.name === 'Tesamorelin').last.d, iso(0));
});

test('accepts 24-hour times and rejects nonsense', () => {
  const { call, row } = fresh();
  call({ action: 'write', tab: 'NAD+', date: iso(0), values: { time: '23:05' } });
  assert.equal(row('NAD+', iso(0)).time, '11:05 PM');
  call({ action: 'write', tab: 'NAD+', date: iso(0), values: { time: '00:07' } });
  assert.equal(row('NAD+', iso(0)).time, '12:07 AM');
  call({ action: 'write', tab: 'NAD+', date: iso(0), values: { time: '12:30 PM' } });
  assert.equal(row('NAD+', iso(0)).time, '12:30 PM');
  const bad = call({ action: 'write', tab: 'NAD+', date: iso(0), values: { time: '25:99' } });
  assert.match(bad.results[0].error, /Bad time/);
});

test('a formula cell is kept when it already shows the value, replaced when it differs', () => {
  const { call, ss } = fresh();
  const sh = ss.getSheetByName('DSIP');
  const head = sh.getRange(8, 1, 1, sh.getLastColumn()).getValues()[0];
  const units = head.indexOf('Units') + 1;
  const rowNum = sh.getLastRow() - 39;
  let res = call({ action: 'write', tab: 'DSIP', date: iso(0), values: { dose: '0.5 mg', units: '10', taken: true } });
  assert.equal(res.results[0].row.v.units, '10');
  assert.ok(sh.cell(rowNum, units).f, 'formula should survive');
  res = call({ action: 'write', tab: 'DSIP', date: iso(0), values: { units: '12' } });
  assert.equal(res.results[0].row.v.units, '12');
  assert.equal(sh.cell(rowNum, units).f, undefined);
  assert.equal(sh.cell(rowNum, units).v, 12);
  // Blank never wipes a formula.
  const glp = ss.getSheetByName('GLP');
  const gHead = glp.getRange(8, 1, 1, glp.getLastColumn()).getValues()[0];
  const gRow = glp.getLastRow() - 39;
  call({ action: 'write', tab: 'GLP', date: iso(0), values: { syringe: '' } });
  assert.ok(glp.cell(gRow, gHead.indexOf('Syringe') + 1).f);
  call({ action: 'write', tab: 'GLP', date: iso(0), values: { peptide: 'Retatrutide', syringe: '0.3 mL' } });
  assert.equal(glp.cell(gRow, gHead.indexOf('Syringe') + 1).v, '0.3 mL');
});

test('daily numbers land as numbers, and blank clears', () => {
  const { call, row, ss } = fresh();
  call({ action: 'write', tab: 'GLP', date: iso(0), values: { weight: '183.2', poops: 2, gym: 'Yes' } });
  let v = row('GLP', iso(0));
  assert.equal(v.weight, '183.2 lbs');
  assert.equal(v.poops, '2');
  assert.equal(v.gym, 'Yes');
  const glp = ss.getSheetByName('GLP');
  const head = glp.getRange(8, 1, 1, glp.getLastColumn()).getValues()[0];
  assert.equal(glp.cell(glp.getLastRow() - 39, head.indexOf('Weight') + 1).v, 183.2);
  call({ action: 'write', tab: 'GLP', date: iso(0), values: { gym: '', poops: 0 } });
  v = row('GLP', iso(0));
  assert.equal(v.gym, undefined);
  assert.equal(v.poops, '0');
});

test('notes that look like formulas are stored as plain text', () => {
  const { call, row } = fresh();
  for (const note of ['=1+1', '+ felt fine', '- bit tired', '@home', 'plain note']) {
    const res = call({ action: 'write', tab: 'GLP', date: iso(0), values: { notes: note } });
    assert.equal(res.results[0].error, undefined, note);
    assert.equal(row('GLP', iso(0)).notes, note);
  }
});

test('taken:true adds a checkbox where there is none; taken:false unticks or clears', () => {
  const { call, row, ss } = fresh();
  const glp = ss.getSheetByName('GLP');
  const head = glp.getRange(8, 1, 1, glp.getLastColumn()).getValues()[0];
  const takenCol = head.indexOf('Taken?') + 1;
  const date = iso(2); // a Friday: no planned dose
  const rowNum = glp.getLastRow() - 39 + 2;
  assert.equal(glp.cell(rowNum, takenCol), undefined);
  call({ action: 'write', tab: 'GLP', date, values: { taken: true, dose: '1 mg' } });
  assert.equal(glp.cell(rowNum, takenCol).checkbox, true);
  assert.equal(row('GLP', date).taken, true);
  call({ action: 'write', tab: 'GLP', date, values: { taken: false, time: '' } });
  assert.equal(glp.cell(rowNum, takenCol).v, false);
  assert.equal(row('GLP', date).taken, undefined);
});

test('batch applies every write and reports per-write errors', () => {
  const { call, row } = fresh();
  const res = call({ action: 'batch', writes: [
    { tab: 'GLP', date: iso(0), values: { poops: 1 } },
    { tab: 'Nope', date: iso(0), values: { poops: 1 } },
    { tab: 'NAD+', date: iso(0), values: { notes: 'ok', nothing_here: 'x' } },
  ] });
  assert.equal(res.ok, true);
  assert.equal(res.results[0].row.v.poops, '1');
  assert.match(res.results[1].error, /No tab named/);
  assert.deepEqual(res.results[2].skipped, ['nothing_here']);
  assert.equal(row('NAD+', iso(0)).notes, 'ok');
});

test('a date past the last row extends the tab with date formulas', () => {
  const { call, ss, sync } = fresh();
  const sh = ss.getSheetByName('AHK-Cu');
  const lastBefore = sh.getLastRow();
  const res = call({ action: 'write', tab: 'AHK-Cu', date: iso(45), values: { notes: 'future' } });
  assert.equal(res.results[0].row.v.notes, 'future');
  assert.equal(sh.getLastRow(), lastBefore + 6);
  assert.ok(sh.cell(lastBefore + 6, 2).f);
  assert.equal(sh.getRange(lastBefore + 6, 2).getDisplayValue(), iso(45));
  assert.equal(sh.getRange(lastBefore + 6, 3).getDisplayValue(), 'Saturday');
  const far = call({ action: 'write', tab: 'AHK-Cu', date: iso(900), values: { notes: 'x' } });
  assert.match(far.results[0].error, /too far/);
  const early = call({ action: 'write', tab: 'AHK-Cu', date: iso(-300), values: { notes: 'x' } });
  assert.match(early.results[0].error, /not in the/);
  assert.equal(sync().ok, true);
});

test('date and day columns can never be written', () => {
  const { call, ss } = fresh();
  const sh = ss.getSheetByName('GLP');
  const rowNum = sh.getLastRow() - 39;
  call({ action: 'write', tab: 'GLP', date: iso(0), values: { date: '1999-01-01', day: 'Noday' } });
  assert.equal(sh.getRange(rowNum, 2).getDisplayValue(), iso(0));
});

test('scale weight: fills an empty day, keeps an existing one unless told to overwrite', () => {
  const { call, row } = fresh();
  let res = call({ action: 'weight', lbs: 183.24, date: iso(0) });
  assert.deepEqual([res.ok, res.wrote, res.lbs, res.tab], [true, true, 183.2, 'GLP']);
  assert.equal(row('GLP', iso(0)).weight, '183.2 lbs');
  res = call({ action: 'weight', lbs: 190, date: iso(0) });
  assert.equal(res.wrote, false);
  assert.equal(res.kept, '183.2 lbs');
  res = call({ action: 'weight', kg: 80, date: iso(0), mode: 'overwrite' });
  assert.equal(res.lbs, 176.4);
  assert.equal(row('GLP', iso(0)).weight, '176.4 lbs');
  assert.match(call({ action: 'weight', lbs: 5 }).error, /Bad weight/);
});

test('scale weight with no date goes on today in the sheet time zone', () => {
  const be = loadBackend(buildSpreadsheet(new Date()), { props: { PT_APP_KEY: KEY } });
  const res = be.post({ key: KEY, action: 'weight', lbs: '181.0 lb' });
  assert.deepEqual([res.ok, res.wrote, res.date], [true, true, new Date().toISOString().slice(0, 10)]);
});

test('the editor fallback prints a connect link the app accepts', () => {
  const be = loadBackend(buildSpreadsheet(new Date()), { props: { PT_APP_KEY: KEY } });
  assert.equal(be.sandbox.ptPrintLink(), '');
  be.sandbox.ptSaveUrl('https://script.google.com/macros/s/abc/exec');
  const link = be.sandbox.ptPrintLink();
  assert.match(link, /^https:\/\/[^#]+#c=[A-Za-z0-9_-]+$/);
  const got = JSON.parse(Buffer.from(link.split('#c=')[1], 'base64url').toString('utf8'));
  assert.deepEqual(got, { u: 'https://script.google.com/macros/s/abc/exec', k: KEY });
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('  ok  ' + name); } catch (err) { failed++; console.log('FAIL  ' + name + '\n      ' + String(err.stack || err).split('\n').slice(0, 6).join('\n      ')); }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
