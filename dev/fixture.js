'use strict';
/**
 * Builds a made-up spreadsheet shaped like the real tracker: one tab per
 * peptide, a summary row, a header row, one row per calendar day, date cells
 * driven by formulas, and a different column order on the first tab.
 * Every number and note in here is invented.
 */
const { Sheet, Spreadsheet, colLetter, DAY } = require('./mock-sheets');

const HEADER_ROW = 8;
const FIRST = HEADER_ROW + 1;

const GLP_COLS = ['Date', 'Day of the Week', 'Time', 'Peptide', 'Vial #', 'Dosage', 'Units', 'Vial Size',
  'Bac.water', 'Syringe', 'Taken?', 'Injection Site', 'Pair', 'Side Effects', 'Weight', 'Poops per day', 'Gym', 'Notes'];
const STD_COLS = ['Date', 'Day of the Week', 'Time', 'Peptide', 'Vial #', 'Dosage', 'Vial Size', 'Units',
  'Syringe', 'Bac.water', 'Taken?', 'Injection Site', 'Orders', 'Energy', 'Notes'];
const DSIP_COLS = ['Date', 'Day of the Week', 'Time', 'Peptide', 'Vial #', 'Dosage', 'Vial Size', 'Units',
  'Syringe', 'BAC Water', 'Taken?', 'Injection Site', 'Side Effects', 'Notes'];

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const utcDay = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

function makeTab(name, cols, today, startOffset, fill) {
  const sh = new Sheet(name, 400);
  const col = {};
  cols.forEach((label, i) => {
    col[label] = i + 2;
    sh.cell(HEADER_ROW, i + 2, true).v = label;
  });
  sh.cell(2, 2, true).v = name + ' Journey Tracker';
  const takenCol = col['Taken?'], vialCol = col['Vial #'];
  sh.cell(5, 2, true).v = 'Total Doses Taken:';
  sh.cell(5, 3, true).calc = (s) => {
    let n = 0;
    for (let r = FIRST; r <= s.getLastRow(); r++) if (s.value(r, takenCol) === true) n++;
    return n;
  };
  sh.cell(5, 5, true).v = 'Total Vial Usage:';
  const currentVial = (s) => {
    let v = '';
    for (let r = FIRST; r <= s.getLastRow(); r++) { const x = String(s.value(r, vialCol)).trim(); if (x) v = x; }
    return v;
  };
  sh.cell(5, 6, true).calc = currentVial;
  const left = sh.cell(5, 7, true);
  left.fmt = '0.0 "mg"';
  left.calc = (s) => {
    const vial = currentVial(s);
    if (!vial) return '';
    let size = 0, used = 0;
    for (let r = FIRST; r <= s.getLastRow(); r++) {
      if (String(s.value(r, vialCol)).trim() !== vial) continue;
      const sz = String(s.value(r, col['Vial Size'])).match(/[0-9.]+/);
      if (sz) size = parseFloat(sz[0]);
      const dose = String(s.value(r, col['Dosage'])).match(/[0-9.]+/);
      if (dose) used += parseFloat(dose[0]);
    }
    return size - used;
  };

  const start = new Date(utcDay(today).getTime() + startOffset * DAY);
  const total = -startOffset + 40;
  for (let i = 0; i < total; i++) {
    const r = FIRST + i;
    const dateCell = sh.cell(r, col['Date'], true);
    dateCell.fmt = 'yyyy-mm-dd';
    if (i === 0) dateCell.v = start; else dateCell.f = `=${colLetter(col['Date'])}${r - 1}+1`;
    sh.cell(r, col['Day of the Week'], true).f = `=TEXT(${colLetter(col['Date'])}${r}, "dddd")`;
    sh.cell(r, col['Time'], true).fmt = 'h:mm am/pm';
    const set = (label, value, extra) => {
      if (!col[label]) throw new Error(name + ' has no column ' + label);
      Object.assign(sh.cell(r, col[label], true), { v: value }, extra || {});
    };
    const formula = (label, f) => { sh.cell(r, col[label], true).f = f; };
    fill({ i, offset: startOffset + i, r, set, formula, col, letter: (label) => colLetter(col[label]) });
  }
  return sh;
}

function buildSpreadsheet(today = new Date()) {
  const rand = rng(42);
  const time = (h, m) => (h * 60 + m) / 1440;
  const side = (i) => (i % 2 ? 'Left' : 'Right');

  let weight = 201.4, shots = 0;
  const glp = makeTab('GLP', GLP_COLS, today, -110, ({ offset, r, set, formula, letter }) => {
    formula('Syringe', `=IF(${letter('Peptide')}${r}<>"","1 mL","")`);
    const dow = new Date(utcDay(today).getTime() + offset * DAY).getUTCDay();
    const doseDay = dow === 0 || dow === 4;
    if (offset < 0) {
      weight += (rand() - 0.56) * 1.6;
      set('Weight', Math.round(weight * 5) / 5, { fmt: '0.0 "lbs"' });
      set('Poops per day', Math.floor(rand() * 4));
      if (rand() < 0.12) set('Gym', 'Yes');
      if (rand() < 0.1) set('Notes', 'Sample note for this day.');
    }
    if (!doseDay) return;
    const pair = Math.floor(shots / 2) + 1;
    set('Peptide', 'Retatrutide');
    set('Pair', pair);
    if (offset < 0) {
      set('Time', time(13, Math.floor(rand() * 50)));
      set('Vial #', '#' + (1 + Math.floor(shots / 10))); set('Dosage', '2 mg'); set('Units', 20);
      set('Vial Size', '20 mg'); set('Bac.water', '2mL');
      set('Taken?', true, { checkbox: true });
      set('Injection Site', side(shots) + ' Stomach');
      shots++;
    } else {
      // Planned ahead with a new, larger vial that has not been mixed yet.
      set('Dosage', '2.5 mg'); set('Vial Size', '15 mg');
      set('Taken?', false, { checkbox: true });
    }
  });

  const standard = (name, start, cfg) => {
    let n = 0;
    const vialOf = (count) => '#' + (1 + Math.floor(count / cfg.perVial));
    return makeTab(name, STD_COLS, today, start, ({ offset, r, set, formula, letter }) => {
      const active = cfg.every === 1 ? rand() < 0.8 : offset % cfg.every === 0;
      if (cfg.unitsFormula) {
        formula('Units', `=IF(${letter('Dosage')}${r}="","",IFERROR(VALUE(REGEXEXTRACT(TO_TEXT(${letter('Dosage')}${r}),"[0-9.]+"))*${cfg.unitsFormula},""))`);
      }
      if (offset < 0 && !active) return;
      if (offset >= 0 && cfg.every !== 1 && offset % cfg.every !== 0) return;
      set('Peptide', name);
      set('Syringe', cfg.syringe); set('Bac.water', cfg.water);
      if (offset < 0) {
        set('Time', time(cfg.hour, Math.floor(rand() * 59)));
        set('Vial #', vialOf(n)); set('Dosage', cfg.dose); set('Vial Size', cfg.size);
        if (!cfg.unitsFormula) set('Units', cfg.units);
        set('Taken?', true, { checkbox: true });
        set('Injection Site', side(n) + ' ' + cfg.area);
        n++;
      } else {
        set('Taken?', false, { checkbox: true });
        if (cfg.planVial) { set('Vial #', vialOf(Math.max(n - 1, 0))); set('Vial Size', cfg.size); }
        if (cfg.planSite) set('Injection Site', (side(n + offset) === 'Right' ? 'Rigtht' : 'Left') + ' ' + cfg.area);
      }
    });
  };

  const nad = standard('NAD+', -80, { every: 2, hour: 12, dose: '100 mg', size: '1000 mg', units: 100, perVial: 10, syringe: '1 mL', water: '10 mL', area: 'Stomach', planSite: true });
  const ghk = standard('GHK-Cu', -80, { every: 1, hour: 23, dose: '3 mg', size: '50 mg', units: 30, perVial: 16, syringe: '1 mL', water: '5 mL', area: 'Glute', planVial: true });
  const tesa = standard('Tesamorelin', -40, { every: 1, hour: 10, dose: '2 mg', size: '10 mg', units: 20, perVial: 5, syringe: '0.3 mL', water: '1 mL', area: 'Glute', planVial: true, planSite: true });
  const ahk = standard('AHK-Cu', -20, { every: 1, hour: 23, dose: '1 mg', size: '100 mg', unitsFormula: 10, perVial: 100, syringe: '0.3 mL', water: '10 mL', area: 'Glute', planVial: true });

  let d = 0;
  const dsip = makeTab('DSIP', DSIP_COLS, today, -110, ({ offset, r, set, formula, letter }) => {
    formula('Units', `=IF(${letter('Dosage')}${r}="","",IFERROR(VALUE(REGEXEXTRACT(TO_TEXT(${letter('Dosage')}${r}),"[0-9.]+"))*20,""))`);
    if (offset < 0 && rand() < 0.3) return;
    set('Peptide', 'DSIP'); set('Syringe', '0.3 mL');
    if (offset < 0) {
      set('Time', time(22, Math.floor(rand() * 59)));
      set('Vial #', '#' + (1 + Math.floor(d / 10))); set('Dosage', 0.5); set('Vial Size', '5 mg'); set('BAC Water', '1 mL');
      set('Taken?', true, { checkbox: true });
      set('Injection Site', side(d) + ' Stomach');
      d++;
    } else {
      set('Taken?', false, { checkbox: true });
    }
  });

  const scratch = new Sheet('Scratch');
  scratch.cell(1, 1, true).v = 'not a tracker tab';

  return new Spreadsheet('Mock Peptide Tracker', [glp, nad, dsip, ghk, tesa, ahk, scratch]);
}

module.exports = { buildSpreadsheet, HEADER_ROW, FIRST };
