'use strict';
/**
 * A small in-memory stand-in for the Apps Script services Code.gs uses, so the
 * real backend file can run under Node for tests and local development.
 * It imitates the behaviours that matter here: display formatting, checkbox
 * cells, cells driven by formulas, and setValue() parsing typed text.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const DAY = 86400000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const isDate = (v) => Object.prototype.toString.call(v) === '[object Date]';
const colLetter = (c) => { let s = ''; while (c > 0) { s = String.fromCharCode(65 + (c - 1) % 26) + s; c = Math.floor((c - 1) / 26); } return s; };
const colIndex = (s) => s.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);

function display(value, fmt) {
  if (value === '' || value == null) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (isDate(value)) return value.toISOString().slice(0, 10);
  if (typeof value === 'number') {
    fmt = fmt || '';
    if (/h:mm/.test(fmt)) {
      const mins = Math.round(value * 1440);
      const h = Math.floor(mins / 60) % 24, m = mins % 60;
      return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
    }
    const quoted = fmt.match(/^([#,0.]+)\s*"([^"]*)"$/);
    if (quoted) {
      const decimals = (quoted[1].split('.')[1] || '').length;
      return value.toFixed(decimals) + (/^\s/.test(quoted[2]) || / "/.test(fmt) ? ' ' : '') + quoted[2].trim();
    }
    return String(value);
  }
  return String(value);
}

class Sheet {
  constructor(name, maxRows = 400) {
    this.name = name;
    this.cells = new Map(); // "r,c" -> { v, f, calc, fmt, checkbox }
    this.maxRows = maxRows;
  }
  cell(r, c, create) {
    const k = r + ',' + c;
    let cell = this.cells.get(k);
    if (!cell && create) { cell = { v: '' }; this.cells.set(k, cell); }
    return cell;
  }
  value(r, c, depth = 0) {
    const cell = this.cell(r, c);
    if (!cell) return '';
    if (cell.calc) return cell.calc(this);
    if (cell.f) return this.evaluate(cell.f, depth);
    return cell.v;
  }
  evaluate(f, depth) {
    if (depth > 2000) throw new Error('formula recursion');
    let m;
    if ((m = f.match(/^=([A-Z]+)(\d+)\+1$/))) {
      const prev = this.value(+m[2], colIndex(m[1]), depth + 1);
      return isDate(prev) ? new Date(prev.getTime() + DAY) : '';
    }
    if ((m = f.match(/^=TEXT\(([A-Z]+)(\d+), ?"dddd"\)$/))) {
      const d = this.value(+m[2], colIndex(m[1]), depth + 1);
      return isDate(d) ? WEEKDAYS[d.getUTCDay()] : '';
    }
    if ((m = f.match(/^=IF\(([A-Z]+)(\d+)<>"","([^"]*)",""\)$/))) {
      return this.value(+m[2], colIndex(m[1]), depth + 1) !== '' ? m[3] : '';
    }
    if ((m = f.match(/^=IF\(([A-Z]+)(\d+)="","",IFERROR\(VALUE\(REGEXEXTRACT\(TO_TEXT\([A-Z]+\d+\),"\[0-9\.\]\+"\)\)(?:\*(\d+))?,""\)\)$/))) {
      const src = this.value(+m[2], colIndex(m[1]), depth + 1);
      if (src === '') return '';
      const num = String(src).match(/[0-9.]+/);
      return num ? parseFloat(num[0]) * (m[3] ? +m[3] : 1) : '';
    }
    throw new Error('mock cannot evaluate ' + f);
  }
  getName() { return this.name; }
  getMaxRows() { return this.maxRows; }
  insertRowsAfter(_row, n) { this.maxRows += n; }
  getLastRow() {
    let last = 0;
    for (const [k, cell] of this.cells) {
      if (cell.v !== '' || cell.f || cell.calc) last = Math.max(last, +k.split(',')[0]);
    }
    return last;
  }
  getLastColumn() {
    let last = 0;
    for (const [k, cell] of this.cells) {
      if (cell.v !== '' || cell.f || cell.calc) last = Math.max(last, +k.split(',')[1]);
    }
    return last;
  }
  getRange(r, c, nr = 1, nc = 1) {
    if (r < 1 || c < 1 || nr < 1 || nc < 1) throw new Error(`bad range ${r},${c},${nr},${nc}`);
    return new Range(this, r, c, nr, nc);
  }
}

class Range {
  constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); }
  grid(fn) {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) row.push(fn(this.r + i, this.c + j));
      out.push(row);
    }
    return out;
  }
  getValues() { return this.grid((r, c) => this.sheet.value(r, c)); }
  getDisplayValues() {
    return this.grid((r, c) => display(this.sheet.value(r, c), (this.sheet.cell(r, c) || {}).fmt));
  }
  getFormulas() { return this.grid((r, c) => { const cell = this.sheet.cell(r, c); return cell && (cell.f || (cell.calc ? '=CALC()' : '')) || ''; }); }
  getValue() { return this.getValues()[0][0]; }
  getDisplayValue() { return this.getDisplayValues()[0][0]; }
  getFormula() { return this.getFormulas()[0][0]; }
  getA1Notation() { return colLetter(this.c) + this.r; }
  getNumberFormat() { return (this.sheet.cell(this.r, this.c) || {}).fmt || '0.###############'; }
  setNumberFormat(fmt) { this.sheet.cell(this.r, this.c, true).fmt = fmt; return this; }
  setFormula(f) { const cell = this.sheet.cell(this.r, this.c, true); cell.f = f; cell.v = ''; delete cell.calc; return this; }
  setValue(v) {
    const cell = this.sheet.cell(this.r, this.c, true);
    delete cell.f; delete cell.calc;
    if (typeof v === 'string') {
      // Sheets parses typed text: apostrophe forces text, "=" starts a formula,
      // plain digits become numbers.
      if (v.startsWith("'")) v = v.slice(1);
      else if (/^[=+\-@]/.test(v)) throw new Error('unescaped formula-like text: ' + v);
      else if (/^-?\d+(\.\d+)?$/.test(v)) v = parseFloat(v);
    }
    if (cell.checkbox && typeof v !== 'boolean') throw new Error('non-boolean into checkbox');
    cell.v = v;
    return this;
  }
  clearContent() {
    for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) {
      const cell = this.sheet.cell(this.r + i, this.c + j);
      if (cell) { cell.v = ''; delete cell.f; delete cell.calc; }
    }
    return this;
  }
  insertCheckboxes() { const cell = this.sheet.cell(this.r, this.c, true); cell.checkbox = true; if (typeof cell.v !== 'boolean') cell.v = false; return this; }
  getDataValidation() {
    const cell = this.sheet.cell(this.r, this.c);
    return cell && cell.checkbox ? { getCriteriaType: () => 'CHECKBOX' } : null;
  }
}

class Spreadsheet {
  constructor(name, sheets) { this.name = name; this.sheets = sheets; }
  getName() { return this.name; }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/MOCK/edit'; }
  getSpreadsheetTimeZone() { return 'Etc/UTC'; }
  getSheets() { return this.sheets; }
  getSheetByName(name) { return this.sheets.find((s) => s.name === name) || null; }
}

/** Loads apps-script/Code.gs into a sandbox wired to the given spreadsheet. */
function loadBackend(spreadsheet, opts = {}) {
  const props = new Map(Object.entries(opts.props || {}));
  const sandbox = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => spreadsheet,
      flush() {},
      DataValidationCriteria: { CHECKBOX: 'CHECKBOX' },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty: (k, v) => { props.set(k, v); },
        deleteProperty: (k) => { props.delete(k); },
      }),
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      formatDate(d, _tz, fmt) {
        if (fmt !== 'yyyy-MM-dd') throw new Error('mock formatDate: ' + fmt);
        return d.toISOString().slice(0, 10);
      },
      getUuid: () => require('crypto').randomUUID(),
      Charset: { UTF_8: 'UTF_8' },
      base64EncodeWebSafe: (text) => Buffer.from(text, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput(text) { return { text, setMimeType() { return this; } }; },
    },
    Logger: { log() {} },
    console,
  };
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  vm.runInContext(code, sandbox, { filename: 'Code.gs' });
  return {
    sandbox,
    post(body) {
      const res = sandbox.doPost({ postData: { contents: JSON.stringify(body) } });
      return JSON.parse(res.text);
    },
  };
}

module.exports = { Sheet, Spreadsheet, loadBackend, display, colLetter, DAY };
