/**
 * Peptide Tracker: the sheet side of the phone app.
 *
 * Paste this whole file into Extensions > Apps Script of the tracker
 * spreadsheet, then deploy it as a web app (README has the steps).
 * The sheet stays the only copy of the data: the app reads rows from it and
 * writes cells back into it, so edits made in either place show in both.
 *
 * A tab is picked up automatically when it has a header row that contains
 * "Date" and "Taken?". Columns are matched by header name, not position,
 * so tabs may order their columns differently.
 *
 * The next line limits the Google permission to this one spreadsheet instead
 * of every spreadsheet in the account.
 * @OnlyCurrentDoc
 */

/** Where the phone app is hosted. Used to build the connect link and QR code. */
var PT_APP_URL = 'https://peptide-tracker-dun.vercel.app/';

/**
 * Only needed when "Connect my phone" will not open: paste the Web app URL
 * (it ends in /exec) between the quotes, save, then run ptPrintLink.
 */
var PT_WEBAPP_URL = '';

var PT_KEY_PROP = 'PT_APP_KEY';
var PT_URL_PROP = 'PT_WEBAPP_URL';
var PT_PAST_DAYS = 120;
var PT_FUTURE_DAYS = 21;
var PT_MAX_EXTEND = 400;

/* ---------------------------------------------------------------- menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Peptide App')
    .addItem('Connect my phone', 'ptShowConnect')
    .addItem('Make a new app key (disconnects phones)', 'ptResetKey')
    .addToUi();
}

function ptGetKey_() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty(PT_KEY_PROP);
  if (!key) {
    key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    props.setProperty(PT_KEY_PROP, key);
  }
  return key;
}

function ptResetKey() {
  PropertiesService.getScriptProperties().deleteProperty(PT_KEY_PROP);
  ptGetKey_();
  SpreadsheetApp.getUi().alert(
    'New app key made. Use "Connect my phone" to link the app again.');
}

function ptSaveUrl(url) {
  url = String(url || '').trim();
  if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) {
    throw new Error('That is not a web app URL. It should end in /exec.');
  }
  PropertiesService.getScriptProperties().setProperty(PT_URL_PROP, url);
  return url;
}

/**
 * The connect link without the dialog. Run it from the Apps Script editor
 * (pick ptPrintLink in the toolbar, click Run) and read the Execution log.
 */
function ptPrintLink() {
  var url = String(PT_WEBAPP_URL ||
    PropertiesService.getScriptProperties().getProperty(PT_URL_PROP) || '').trim();
  if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) {
    Logger.log('Paste your Web app URL (it ends in /exec) between the quotes of ' +
      'PT_WEBAPP_URL near the top of this file, save, and run ptPrintLink again.');
    return '';
  }
  var code = Utilities.base64EncodeWebSafe(
    JSON.stringify({ u: url, k: ptGetKey_() }), Utilities.Charset.UTF_8).replace(/=+$/, '');
  var link = PT_APP_URL + '#c=' + code;
  Logger.log('Open this link on your iPhone. It holds your app key, so treat it like a password:');
  Logger.log(link);
  return link;
}

function ptShowConnect() {
  var props = PropertiesService.getScriptProperties();
  var url = PT_WEBAPP_URL || props.getProperty(PT_URL_PROP) || '';
  var cfg = JSON.stringify({ url: url, key: ptGetKey_(), app: PT_APP_URL })
    .replace(/</g, '\\u003c');
  var html = '<!DOCTYPE html><html><head><base target="_blank"><style>' +
    'body{font:14px/1.45 -apple-system,Segoe UI,Roboto,sans-serif;color:#202124;margin:0;padding:4px 2px}' +
    'label{display:block;font-weight:600;margin:0 0 4px}' +
    'input,textarea{width:100%;box-sizing:border-box;font:13px ui-monospace,Menlo,monospace;' +
    'padding:8px;border:1px solid #c4c7c5;border-radius:8px}' +
    'textarea{height:64px;resize:none}' +
    '#qr{display:flex;justify-content:center;margin:14px 0 6px;min-height:200px}' +
    '.hint{color:#5f6368;font-size:12px;margin:4px 0 12px}' +
    '.err{color:#b3261e;font-size:12px;min-height:16px}' +
    'button{font:inherit;padding:7px 14px;border-radius:18px;border:1px solid #c4c7c5;background:#fff;cursor:pointer}' +
    '</style></head><body>' +
    '<label for="u">1. Web app URL</label>' +
    '<input id="u" placeholder="https://script.google.com/macros/s/.../exec">' +
    '<div class="hint">From Deploy &gt; Manage deployments. It ends in /exec.</div>' +
    '<div class="err" id="e"></div>' +
    '<label>2. Scan with your iPhone camera</label>' +
    '<div id="qr"></div>' +
    '<label for="l">Or copy this link and open it on the phone</label>' +
    '<textarea id="l" readonly></textarea>' +
    '<div class="hint">This link holds your app key. Treat it like a password.</div>' +
    '<button id="c">Copy link</button>' +
    '<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>' +
    '<script>var CFG=' + cfg + ';' +
    'var u=document.getElementById("u"),l=document.getElementById("l"),e=document.getElementById("e"),q=document.getElementById("qr");' +
    'function b64(s){return btoa(unescape(encodeURIComponent(s))).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"")}' +
    'function draw(){var url=u.value.trim();q.innerHTML="";l.value="";' +
    'if(!/^https:\\/\\/script\\.google\\.com\\/.+\\/exec$/.test(url)){e.textContent=url?"The URL should end in /exec.":"";return}' +
    'e.textContent="";var link=CFG.app+"#c="+b64(JSON.stringify({u:url,k:CFG.key}));l.value=link;' +
    'if(window.QRCode){new QRCode(q,{text:link,width:200,height:200,correctLevel:QRCode.CorrectLevel.L})}' +
    'google.script.run.ptSaveUrl(url)}' +
    'u.value=CFG.url;u.addEventListener("input",draw);draw();' +
    'document.getElementById("c").onclick=function(){l.select();document.execCommand("copy")};' +
    '</script></body></html>';
  SpreadsheetApp.getUi().showModalDialog(
    HtmlService.createHtmlOutput(html).setWidth(420).setHeight(560),
    'Connect my phone');
}

/* ------------------------------------------------------------- web app */

function doGet() {
  return ContentService.createTextOutput('Peptide Tracker is running.');
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    out = ptHandle_(req);
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out))
    .setMimeType(ContentService.MimeType.JSON);
}

function ptHandle_(req) {
  var key = PropertiesService.getScriptProperties().getProperty(PT_KEY_PROP);
  if (!key || !req || String(req.key || '') !== key) {
    return { ok: false, error: 'unauthorized' };
  }
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = ss.getSpreadsheetTimeZone();
  var action = req.action;

  if (action === 'ping') return { ok: true, name: ss.getName(), tz: tz };
  if (action === 'sync') return ptSync_(ss, tz, req);

  if (action === 'write' || action === 'batch' || action === 'weight') {
    var lock = LockService.getScriptLock();
    lock.waitLock(25000);
    try {
      if (action === 'weight') return ptWeight_(ss, tz, req);
      var writes = action === 'batch' ? (req.writes || []) : [req];
      var results = [];
      for (var i = 0; i < writes.length; i++) {
        try {
          results.push(ptWriteOne_(ss, tz, writes[i]));
        } catch (err) {
          results.push({ error: String((err && err.message) || err) });
        }
      }
      return { ok: true, results: results };
    } finally {
      SpreadsheetApp.flush();
      lock.releaseLock();
    }
  }
  return { ok: false, error: 'unknown action' };
}

/* -------------------------------------------------------------- reading */

var PT_ALIASES = {
  'date': 'date',
  'day': 'day', 'day of the week': 'day', 'day of week': 'day', 'weekday': 'day',
  'time': 'time',
  'peptide': 'peptide',
  'vial': 'vial', 'vial no': 'vial', 'vial number': 'vial',
  'dosage': 'dose', 'dose': 'dose',
  'units': 'units',
  'vial size': 'vialSize',
  'bac water': 'bacWater', 'bacwater': 'bacWater', 'bacteriostatic water': 'bacWater',
  'syringe': 'syringe', 'syringe size': 'syringe',
  'taken': 'taken',
  'injection site': 'site', 'site': 'site',
  'pair': 'pair',
  'side effects': 'sideEffects',
  'weight': 'weight',
  'poops per day': 'poops', 'poops': 'poops',
  'gym': 'gym',
  'notes': 'notes'
};

function ptKey_(label) {
  var slug = String(label).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!slug) return '';
  return PT_ALIASES[slug] || ('x_' + slug.replace(/ /g, '_'));
}

/** Finds the header row (the one holding "Date" and "Taken?") and maps its columns. */
function ptFindHeader_(sh) {
  var lastCol = sh.getLastColumn();
  var scan = Math.min(sh.getLastRow(), 20);
  if (lastCol < 2 || scan < 1) return null;
  var top = sh.getRange(1, 1, scan, lastCol).getDisplayValues();
  for (var r = 0; r < top.length; r++) {
    var byKey = {}, cols = [];
    for (var c = 0; c < lastCol; c++) {
      var label = String(top[r][c]).trim();
      var key = ptKey_(label);
      if (!key || byKey[key]) continue;
      byKey[key] = c + 1;
      cols.push({ key: key, label: label });
    }
    if (byKey.date && byKey.taken) {
      return { row: r + 1, cols: cols, byKey: byKey, lastCol: lastCol,
               stats: ptStats_(top, r) };
    }
  }
  return null;
}

/** Reads the "Label: value" summary cells that sit above the header row. */
function ptStats_(top, headerIdx) {
  var stats = [];
  for (var r = 0; r < headerIdx; r++) {
    var row = top[r], cur = null;
    for (var c = 0; c < row.length; c++) {
      var cell = String(row[c]).trim();
      if (!cell) continue;
      if (/:$/.test(cell)) {
        cur = { label: cell.replace(/:$/, ''), value: '' };
        stats.push(cur);
      } else if (cur) {
        cur.value = cur.value ? cur.value + ' ' + cell : cell;
      }
    }
  }
  return stats;
}

function ptIsDate_(v) {
  return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime());
}

function ptDateStr_(v, tz) {
  if (ptIsDate_(v)) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  var s = String(v == null ? '' : v).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function ptShiftDate_(dateStr, days) {
  var p = dateStr.split('-');
  var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + days));
  return d.toISOString().slice(0, 10);
}

function ptDayDiff_(a, b) {
  var pa = a.split('-'), pb = b.split('-');
  return Math.round((Date.UTC(+pb[0], +pb[1] - 1, +pb[2]) -
                     Date.UTC(+pa[0], +pa[1] - 1, +pa[2])) / 86400000);
}

function ptNum_(v) {
  if (typeof v === 'number') return v;
  var m = String(v == null ? '' : v).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : NaN;
}

/** Turns one row of display values into { key: text }, leaving out blanks. */
function ptRowObj_(head, disp) {
  var v = {};
  for (var i = 0; i < head.cols.length; i++) {
    var key = head.cols[i].key;
    if (key === 'date' || key === 'day') continue;
    var text = String(disp[head.byKey[key] - 1]).trim();
    if (key === 'taken') {
      if (text.toUpperCase() === 'TRUE') v.taken = true;
    } else if (text) {
      v[key] = text;
    }
  }
  return v;
}

function ptHasContent_(v) {
  for (var k in v) return true;
  return false;
}

function ptReadTab_(sh, tz, from, to) {
  var head = ptFindHeader_(sh);
  if (!head) return null;
  var first = head.row + 1;
  var n = sh.getLastRow() - head.row;
  var tab = { name: sh.getName(), cols: head.cols, stats: head.stats,
              rows: [], last: null, series: {} };
  if (n < 1) return tab;

  var raw = sh.getRange(first, 1, n, head.lastCol).getValues();
  var dateIdx = head.byKey.date - 1;
  var takenIdx = head.byKey.taken - 1;
  var dates = [], i0 = -1, i1 = -1, lastTaken = -1;
  for (var i = 0; i < n; i++) {
    var d = ptDateStr_(raw[i][dateIdx], tz);
    dates.push(d);
    if (!d) continue;
    if (!tab.firstDate) tab.firstDate = d;
    tab.lastDate = d;
    if (d >= from && d <= to) { if (i0 < 0) i0 = i; i1 = i; }
    if (raw[i][takenIdx] === true) lastTaken = i;
  }

  if (i0 >= 0) {
    var disp = sh.getRange(first + i0, 1, i1 - i0 + 1, head.lastCol).getDisplayValues();
    for (var j = 0; j < disp.length; j++) {
      if (!dates[i0 + j]) continue;
      var v = ptRowObj_(head, disp[j]);
      if (ptHasContent_(v)) tab.rows.push({ d: dates[i0 + j], v: v });
      if (i0 + j === lastTaken) tab.last = { d: dates[i0 + j], v: v };
    }
  }
  if (lastTaken >= 0 && !tab.last) {
    var one = sh.getRange(first + lastTaken, 1, 1, head.lastCol).getDisplayValues()[0];
    tab.last = { d: dates[lastTaken], v: ptRowObj_(head, one) };
  }

  if (head.byKey.weight) {
    var wIdx = head.byKey.weight - 1, series = [];
    for (var k = 0; k < n; k++) {
      if (!dates[k] || raw[k][wIdx] === '' || raw[k][wIdx] == null) continue;
      var w = ptNum_(raw[k][wIdx]);
      if (!isNaN(w)) series.push([dates[k], Math.round(w * 100) / 100]);
    }
    tab.series.weight = series;
  }
  return tab;
}

function ptSync_(ss, tz, req) {
  var today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  var from = req.from || ptShiftDate_(today, -PT_PAST_DAYS);
  var to = req.to || ptShiftDate_(today, PT_FUTURE_DAYS);
  var sheets = ss.getSheets(), tabs = [];
  for (var i = 0; i < sheets.length; i++) {
    var tab = ptReadTab_(sheets[i], tz, from, to);
    if (tab) tabs.push(tab);
  }
  return { ok: true, name: ss.getName(), url: ss.getUrl(), tz: tz,
           today: today, from: from, to: to, tabs: tabs };
}

/* -------------------------------------------------------------- writing */

/** Row number for a date. Adds date rows to the bottom of the tab when needed. */
function ptRowForDate_(sh, head, date, tz) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error('Bad date: ' + date);
  var first = head.row + 1;
  var n = sh.getLastRow() - head.row;
  var dateCol = head.byKey.date;
  var vals = n > 0 ? sh.getRange(first, dateCol, n, 1).getValues() : [];
  var lastIdx = -1, lastStr = '';
  for (var i = 0; i < vals.length; i++) {
    var s = ptDateStr_(vals[i][0], tz);
    if (s === date) return first + i;
    if (s) { lastIdx = i; lastStr = s; }
  }
  if (lastIdx < 0) throw new Error('The "' + sh.getName() + '" tab has no dates yet.');
  var gap = ptDayDiff_(lastStr, date);
  if (gap <= 0) throw new Error(date + ' is not in the "' + sh.getName() + '" tab.');
  if (gap > PT_MAX_EXTEND) throw new Error(date + ' is too far past the last row.');

  var lastRow = first + lastIdx;
  var dayCol = head.byKey.day;
  for (var k = 1; k <= gap; k++) {
    var row = lastRow + k;
    if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 50);
    var prev = sh.getRange(row - 1, dateCol);
    var cell = sh.getRange(row, dateCol);
    cell.setNumberFormat(prev.getNumberFormat());
    cell.setFormula('=' + prev.getA1Notation() + '+1');
    if (dayCol) {
      sh.getRange(row, dayCol).setFormula('=TEXT(' + cell.getA1Notation() + ', "dddd")');
    }
  }
  SpreadsheetApp.flush();
  return lastRow + gap;
}

function ptTimeFraction_(text) {
  var m = String(text).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp])?\.?[Mm]?\.?$/);
  if (!m) throw new Error('Bad time: ' + text);
  var h = +m[1], min = +m[2];
  if (m[3]) {
    var pm = m[3].toLowerCase() === 'p';
    if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12;
  }
  if (h > 23 || min > 59) throw new Error('Bad time: ' + text);
  return (h * 60 + min) / 1440;
}

function ptIsCheckbox_(cell) {
  var rule = cell.getDataValidation();
  return !!rule && rule.getCriteriaType() === SpreadsheetApp.DataValidationCriteria.CHECKBOX;
}

function ptSame_(a, b) {
  var sa = String(a == null ? '' : a).trim(), sb = String(b == null ? '' : b).trim();
  if (sa === sb) return true;
  var numeric = /^-?\d+(\.\d+)?$/;
  if (numeric.test(sa) && numeric.test(sb)) return parseFloat(sa) === parseFloat(sb);
  return sa.toLowerCase().replace(/\s+/g, '') === sb.toLowerCase().replace(/\s+/g, '');
}

var PT_NUMERIC = { units: 1, pair: 1, poops: 1 };

function ptSetCell_(cell, key, val) {
  var empty = val === null || val === undefined || val === '' || val === false;
  if (key === 'taken') {
    var on = val === true || String(val).toUpperCase() === 'TRUE';
    if (on) {
      if (!ptIsCheckbox_(cell)) cell.insertCheckboxes();
      cell.setValue(true);
    } else if (ptIsCheckbox_(cell)) {
      cell.setValue(false);
    } else {
      cell.clearContent();
    }
    return;
  }
  if (empty) { cell.clearContent(); return; }
  if (key === 'time') {
    cell.setValue(ptTimeFraction_(val));
    cell.setNumberFormat('h:mm am/pm');
    return;
  }
  if (key === 'weight') {
    var w = ptNum_(val);
    if (isNaN(w)) throw new Error('Bad weight: ' + val);
    cell.setValue(w);
    if (!/[a-z]/i.test(cell.getNumberFormat().replace(/general/i, ''))) {
      cell.setNumberFormat('0.0 "lbs"');
    }
    return;
  }
  var text = String(val).trim();
  if (PT_NUMERIC[key] && /^-?\d+(\.\d+)?$/.test(text)) {
    cell.setValue(parseFloat(text));
    return;
  }
  // A leading apostrophe makes Sheets keep typed text as text, not a formula.
  if (/^[=+\-@]/.test(text)) text = "'" + text;
  cell.setValue(text);
}

/**
 * Writes { key: value } into the row for one date of one tab.
 * A cell that holds a formula is left alone when the formula already shows
 * the value the app sent, and replaced only when the app sent something else.
 */
function ptWriteOne_(ss, tz, w) {
  var sh = ss.getSheetByName(String(w.tab));
  if (!sh) throw new Error('No tab named "' + w.tab + '".');
  var head = ptFindHeader_(sh);
  if (!head) throw new Error('The "' + w.tab + '" tab has no Date / Taken? header row.');
  var rowNum = ptRowForDate_(sh, head, w.date, tz);
  var rowRange = sh.getRange(rowNum, 1, 1, head.lastCol);
  var formulas = rowRange.getFormulas()[0];
  var values = w.values || {}, deferred = [], skipped = [];

  for (var key in values) {
    if (key === 'date' || key === 'day') continue;
    var col = head.byKey[key];
    if (!col) { skipped.push(key); continue; }
    if (formulas[col - 1]) { deferred.push(key); continue; }
    ptSetCell_(sh.getRange(rowNum, col), key, values[key]);
  }
  if (deferred.length) {
    SpreadsheetApp.flush();
    var shown = rowRange.getDisplayValues()[0];
    for (var i = 0; i < deferred.length; i++) {
      var dk = deferred[i], dcol = head.byKey[dk], dval = values[dk];
      if (dval === null || dval === undefined || dval === '') continue;
      if (!ptSame_(shown[dcol - 1], dval)) ptSetCell_(sh.getRange(rowNum, dcol), dk, dval);
    }
  }
  SpreadsheetApp.flush();

  var fresh = ptFindHeader_(sh);
  var out = { tab: sh.getName(), stats: fresh.stats, skipped: skipped,
              row: { d: w.date, v: ptRowObj_(head, rowRange.getDisplayValues()[0]) } };
  return out;
}

/**
 * Weight from a scale (iOS Shortcut reading Apple Health, etc).
 * { action:'weight', lbs:183.2 } or { kg:83.1 }, optional date (yyyy-mm-dd),
 * optional mode:'overwrite' (default keeps a weight already logged that day),
 * optional metrics:{ 'Body Fat': 21.4 } for columns with matching headers.
 */
function ptWeight_(ss, tz, req) {
  var date = req.date || Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  var lbs = req.lbs != null && req.lbs !== '' ? ptNum_(req.lbs)
          : (req.kg != null && req.kg !== '' ? ptNum_(req.kg) * 2.2046226218 : NaN);
  if (isNaN(lbs) || lbs < 50 || lbs > 700) throw new Error('Bad weight.');
  lbs = Math.round(lbs * 10) / 10;

  var sheets = req.tab ? [ss.getSheetByName(String(req.tab))] : ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    var sh = sheets[i];
    var head = sh && ptFindHeader_(sh);
    if (!head || !head.byKey.weight) continue;
    var rowNum = ptRowForDate_(sh, head, date, tz);
    var cell = sh.getRange(rowNum, head.byKey.weight);
    var existing = cell.getDisplayValue();
    var wrote = false;
    if (!existing || req.mode === 'overwrite') {
      ptSetCell_(cell, 'weight', lbs);
      wrote = true;
    }
    var metrics = req.metrics || {};
    for (var label in metrics) {
      var col = head.byKey[ptKey_(label)];
      var num = ptNum_(metrics[label]);
      if (!col || isNaN(num)) continue;
      var mcell = sh.getRange(rowNum, col);
      if (!mcell.getDisplayValue() || req.mode === 'overwrite') mcell.setValue(num);
    }
    return { ok: true, tab: sh.getName(), date: date, lbs: lbs, wrote: wrote,
             kept: wrote ? '' : existing };
  }
  throw new Error('No tab has a Weight column.');
}

/* ----------------------------------------------------------- self check */

/** Run this from the editor (Run > ptSelfTest) to see what the app will see. */
function ptSelfTest() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var out = ptSync_(ss, ss.getSpreadsheetTimeZone(), {});
  out.tabs.forEach(function (t) {
    Logger.log('%s: %s rows in window, columns: %s, last dose %s',
      t.name, t.rows.length,
      t.cols.map(function (c) { return c.key; }).join(', '),
      t.last ? t.last.d : 'none');
  });
  Logger.log('App key is set: %s', !!ptGetKey_());
}
