'use strict';
/*
 * Peptide tracker: phone front end.
 * The Google Sheet is the only copy of the data. This page reads rows from it
 * through the sheet's Apps Script web app and writes cells back the same way.
 * What is kept on the phone: the connection, a copy of the last sync so the
 * app opens instantly, and any writes still waiting for a signal.
 */
(() => {
  const LS = { conn: 'pt.conn', cache: 'pt.cache', outbox: 'pt.outbox', prefs: 'pt.prefs' };
  const PALETTE = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
  // What the colour picker offers: the automatic colours plus a few more. Anything else comes from "Custom".
  const SWATCHES = [['#ef4444', 'Red'], ['#e76624', 'Orange'], ['#d28e05', 'Amber'], ['#facc15', 'Yellow'], ['#0aac23', 'Green'], ['#00a888', 'Teal'],
    ['#22d3ee', 'Cyan'], ['#338ced', 'Blue'], ['#9887ef', 'Purple'], ['#e24d8b', 'Pink'], ['#eb6263', 'Coral'], ['#e5e7eb', 'White']];
  const DOSE_KEYS = ['time', 'peptide', 'vial', 'dose', 'units', 'vialSize', 'bacWater', 'syringe', 'site', 'pair'];
  const CORE = new Set(['date', 'day', 'taken', 'weight', 'poops', 'gym', 'sideEffects', 'notes', ...DOSE_KEYS]);
  const BASE_SITES = ['Left Stomach', 'Right Stomach', 'Left Glute', 'Right Glute', 'Left Thigh', 'Right Thigh'];
  const BASE_EFFECTS = ['Nothing', 'Nausea', 'Light Nausea', 'Fatigue', 'Heartburn', 'Diarrhea', 'Constipation', 'Headache'];
  const SYRINGES = ['0.3 mL', '0.5 mL', '1 mL'];
  const PAST_DAYS = 120, FUTURE_DAYS = 21;

  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const load = (k, fallback) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? fallback : v; } catch (e) { return fallback; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } };

  const state = {
    conn: load(LS.conn, null),
    data: null,
    outbox: load(LS.outbox, []).map((w) => Object.assign(w, { sending: false })),
    prefs: Object.assign({ rollover: 5, oneTap: true, colors: {}, range: 90, hint: true, siteSame: false, order: [] }, load(LS.prefs, {})),
    view: 'today',
    date: null,
    hist: 'all',
    histLimit: 40,
    net: 'idle', // idle | syncing | ok | offline | error
    netMsg: '',
    syncedAt: 0,
    sheet: null,
    pad: null,
  };

  /* ------------------------------------------------------------ dates */
  const pad2 = (n) => String(n).padStart(2, '0');
  const isoLocal = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const parseISO = (s) => { const p = s.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); };
  const shift = (s, n) => { const d = parseISO(s); d.setDate(d.getDate() + n); return isoLocal(d); };
  const dayDiff = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 86400000);
  // After midnight still counts as the night before, until the rollover hour.
  const logicalToday = () => isoLocal(new Date(Date.now() - state.prefs.rollover * 3600000));
  const inLateNight = () => new Date().getHours() < state.prefs.rollover;
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmtDay = (s) => { const d = parseISO(s); return `${WD[d.getDay()]}, ${MO[d.getMonth()]} ${d.getDate()}`; };
  const fmtShort = (s) => { const d = parseISO(s); return `${MO[d.getMonth()]} ${d.getDate()}`; };
  const relDay = (s) => {
    const n = dayDiff(logicalToday(), s);
    return n === 0 ? 'Today' : n === -1 ? 'Yesterday' : n === 1 ? 'Tomorrow' : fmtDay(s);
  };
  const to12 = (h, m) => `${h % 12 === 0 ? 12 : h % 12}:${pad2(m)} ${h < 12 ? 'AM' : 'PM'}`;
  const nowTime = () => { const d = new Date(); return to12(d.getHours(), d.getMinutes()); };
  const to24 = (t) => {
    const m = String(t || '').match(/^(\d{1,2}):(\d{2})\s*([AaPp])?/);
    if (!m) return '';
    let h = +m[1];
    if (m[3]) { const pm = m[3].toLowerCase() === 'p'; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
    return `${pad2(h)}:${m[2]}`;
  };
  const from24 = (t) => { const m = String(t).match(/^(\d{2}):(\d{2})/); return m ? to12(+m[1], +m[2]) : ''; };

  /* ---------------------------------------------------------- values */
  const num = (s) => { const m = String(s == null ? '' : s).replace(/,/g, '').match(/-?\d+(\.\d+)?/); return m ? parseFloat(m[0]) : NaN; };
  const fmtNum = (n, dp = 3) => String(parseFloat(Number(n).toFixed(dp)));
  const unitOf = (s, fallback) => { const m = String(s || '').match(/[a-zA-Zµ%]+/); return m ? m[0] : fallback; };
  const withUnit = (n, unit) => `${fmtNum(n)} ${unit}`;
  const same = (a, b) => {
    const sa = String(a == null ? '' : a).trim(), sb = String(b == null ? '' : b).trim();
    if (sa === sb) return true;
    if (/^-?\d+(\.\d+)?$/.test(sa) && /^-?\d+(\.\d+)?$/.test(sb)) return parseFloat(sa) === parseFloat(sb);
    return sa.toLowerCase().replace(/\s+/g, '') === sb.toLowerCase().replace(/\s+/g, '');
  };
  const normSite = (s) => String(s || '').trim().replace(/\s+/g, ' ')
    .replace(/\bri?g[th]+t\b/i, 'Right').replace(/\ble?ft\b/i, 'Left')
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const flipSite = (s) => {
    const n = normSite(s);
    return /^Left\b/.test(n) ? n.replace(/^Left/, 'Right') : /^Right\b/.test(n) ? n.replace(/^Right/, 'Left') : n;
  };
  const normDose = (s) => {
    const n = num(s);
    return isNaN(n) ? String(s || '').trim() : withUnit(n, unitOf(s, 'mg'));
  };
  const normAmount = (s, unit) => { const n = num(s); return isNaN(n) ? '' : withUnit(n, unit); };
  const bumpVial = (s) => {
    const m = String(s || '').match(/^(.*?)(\d+)\s*$/);
    return m ? m[1] + (parseInt(m[2], 10) + 1) : '#1';
  };
  // Units on a U-100 insulin syringe: 100 units = 1 mL.
  const calcUnits = (f) => {
    const d = num(f.dose), vs = num(f.vialSize), bw = num(f.bacWater);
    if (!(d > 0 && vs > 0 && bw > 0)) return '';
    return fmtNum(Math.round((d / (vs / bw)) * 1000) / 10, 1);
  };
  const doseStep = (n) => (n < 1 ? 0.05 : n < 10 ? 0.25 : n < 100 ? 5 : 25);

  /* ------------------------------------------------------------ data */
  function prep(data) {
    for (const tab of data.tabs) {
      tab.idx = {};
      for (const r of tab.rows) tab.idx[r.d] = r.v;
      tab.keys = new Set(tab.cols.map((c) => c.key));
      tab.labels = {};
      for (const c of tab.cols) tab.labels[c.key] = c.label;
      tab.extras = tab.cols.filter((c) => !CORE.has(c.key));
      if (state.prefs.colors[tab.name] == null) {
        const used = new Set(Object.values(state.prefs.colors).map(hexOf));
        let i = 0;
        while (used.has(PALETTE[i]) && i < PALETTE.length - 1) i++;
        state.prefs.colors[tab.name] = i;
        save(LS.prefs, state.prefs);
      }
    }
    return data;
  }
  const tabs = () => (state.data ? state.data.tabs : []);
  // The dose cards in the order chosen on this phone (press, hold and drag a card).
  // Peptides that were never placed keep the sheet's order, after the placed ones.
  const orderedTabs = () => {
    const order = Array.isArray(state.prefs.order) ? state.prefs.order : [];
    const at = (t) => { const i = order.indexOf(t.name); return i < 0 ? Infinity : i; };
    return tabs().map((t, i) => [t, i]).sort((a, b) => (at(a[0]) === at(b[0]) ? a[1] - b[1] : at(a[0]) - at(b[0]))).map((x) => x[0]);
  };
  const tabBy = (name) => tabs().find((t) => t.name === name);
  // A colour is either a slot in PALETTE (given automatically) or a hex the user picked.
  const isHex = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
  const hexOf = (c) => (isHex(c) ? c.toLowerCase() : PALETTE[(Math.abs(parseInt(c, 10)) || 0) % PALETTE.length]);
  const colorOf = (tab) => hexOf(state.prefs.colors[tab.name]);
  const luminance = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  // Inline style for anything tinted with a peptide's colour: the colour, the ink that
  // reads on top of it, and an outline for colours too dark to see on the dark cards.
  const tint = (hex) => {
    const l = luminance(hex);
    return `--c:${hex};--oc:${l > 0.45 ? '#111114' : '#fff'}${l < 0.03 ? ';--ring:rgba(255,255,255,0.4)' : ''}`;
  };
  const has = (tab, key) => tab.keys.has(key);

  function overlay(base, values) {
    const v = Object.assign({}, base);
    for (const k in values) {
      const x = values[k];
      if (x === '' || x === false || x == null) delete v[k];
      else if (k === 'taken') v.taken = true;
      else if (k === 'weight') v.weight = `${Number(num(x)).toFixed(1)} lbs`;
      else v[k] = String(x);
    }
    return v;
  }
  /** One day's values for a tab, with writes still waiting laid on top. */
  function rowV(tab, date) {
    let v = tab.idx[date] || {};
    for (const w of state.outbox) if (w.tab === tab.name && w.date === date) v = overlay(v, w.values);
    return v;
  }
  function tabRows(tab) {
    const dates = new Set(Object.keys(tab.idx));
    for (const w of state.outbox) if (w.tab === tab.name) dates.add(w.date);
    return [...dates].sort().map((d) => ({ d, v: rowV(tab, d) })).filter((r) => Object.keys(r.v).length);
  }
  function titleOf(tab) {
    if (tab.last && tab.last.v.peptide) return tab.last.v.peptide;
    const r = tab.rows.find((x) => x.v.peptide);
    return r ? r.v.peptide : tab.name;
  }
  function lastTaken(tab, date) {
    const rows = tabRows(tab).filter((r) => r.v.taken && r.d < date);
    if (rows.length) return rows[rows.length - 1];
    return tab.last && tab.last.d < date ? tab.last : null;
  }
  // The last logged dose that recorded an amount. A row that was ticked with its
  // details left blank still counts as the last injection (for the site and time),
  // but the dose, units and vial are suggested from the last row that has them.
  function lastDosed(tab, date) {
    const rows = tabRows(tab).filter((r) => r.v.taken && r.d < date && String(r.v.dose || '').trim());
    return rows.length ? rows[rows.length - 1] : lastTaken(tab, date);
  }
  // How many syringe units go with 1 of dose, taken from the last logged dose of
  // this peptide. With no history: 10 units per mg, which is 10 mg per 1 mL.
  const DEFAULT_RATIO = 10;
  function habitRatio(tab, date, peptide) {
    const rows = tabRows(tab).filter((r) => r.v.taken && r.d < date).reverse();
    if (tab.last && tab.last.d < date) rows.push(tab.last);
    const name = String(peptide || '').trim().toLowerCase();
    for (const r of rows) {
      if (name && r.v.peptide && String(r.v.peptide).trim().toLowerCase() !== name) continue;
      const d = num(r.v.dose), u = num(r.v.units);
      if (d > 0 && u > 0) return { ratio: u / d, known: true };
    }
    return { ratio: DEFAULT_RATIO, known: false };
  }
  // Units for the dose in the form. Same vial mix as the last dose: keep the ratio
  // that was logged then. A different mix: the vial maths. Water unknown: the
  // peptide's usual ratio.
  function autoUnits(tab, date, f) {
    const d = num(f.dose);
    if (!(d > 0)) return '';
    const round = (n) => fmtNum(Math.round(n * 10) / 10, 1);
    const last = lastDosed(tab, date), lv = last ? last.v : {};
    const sameName = !f.peptide || !lv.peptide || String(f.peptide).trim().toLowerCase() === String(lv.peptide).trim().toLowerCase();
    const sameMix = sameName && num(f.vialSize) === num(lv.vialSize) && num(f.bacWater) === num(lv.bacWater);
    if (sameMix && num(lv.dose) > 0 && num(lv.units) > 0) return round(d * num(lv.units) / num(lv.dose));
    return calcUnits(f) || round(d * habitRatio(tab, date, f.peptide).ratio);
  }
  const dailyTab = (key) => tabs().find((t) => has(t, key));
  function weightSeries() {
    const tab = dailyTab('weight');
    if (!tab) return [];
    const map = new Map((tab.series.weight || []).map(([d, v]) => [d, v]));
    const today = logicalToday();
    for (const r of tabRows(tab)) {
      if (r.d > shift(today, FUTURE_DAYS)) continue;
      const w = num(r.v.weight);
      if (isNaN(w)) { if (tab.idx[r.d] || state.outbox.some((o) => o.tab === tab.name && o.date === r.d && 'weight' in o.values)) map.delete(r.d); } else map.set(r.d, w);
    }
    return [...map].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, v]) => ({ d, v }));
  }
  function vialLeft(tab) {
    const s = (tab.stats || []).find((x) => /vial/i.test(x.label));
    const m = s && String(s.value).match(/^(.*?)\s*(-?\d+(?:\.\d+)?)\s*([a-zA-Z]+)$/);
    return m ? { vial: m[1].trim(), left: parseFloat(m[2]), unit: m[3] } : null;
  }

  /** What a one-tap log would write for this tab and day, plus why it might need a look first. */
  function defaultsFor(tab, date) {
    const row = rowV(tab, date);
    const last = lastTaken(tab, date), dosed = lastDosed(tab, date);
    const lv = dosed ? dosed.v : {};
    const lastSite = last ? last.v.site : '';
    const f = {}, reasons = [];
    let vialIssue = false;
    f.peptide = row.peptide || lv.peptide || tab.name;
    f.dose = normDose(row.dose || lv.dose || '');
    f.vialSize = normAmount(row.vialSize || lv.vialSize, 'mg');
    f.syringe = normAmount(row.syringe || lv.syringe, 'mL');
    const newVial = !row.vial && row.vialSize && lv.vialSize && num(row.vialSize) !== num(lv.vialSize);
    if (newVial) {
      f.vial = bumpVial(lv.vial);
      f.bacWater = normAmount(row.bacWater, 'mL');
      reasons.push(`Looks like a new vial (${f.vialSize}). Check the vial number and water.`);
      vialIssue = true;
    } else {
      f.vial = row.vial || lv.vial || '';
      f.bacWater = normAmount(row.bacWater || lv.bacWater, 'mL');
      const left = vialLeft(tab);
      if (left && f.vial && same(left.vial, f.vial) && !isNaN(num(f.dose)) && left.left + 1e-9 < num(f.dose)) {
        reasons.push(left.left > 0 ? `Only ${fmtNum(left.left)} ${left.unit} left in vial ${f.vial}. New vial?` : `Vial ${f.vial} looks used up. New vial?`);
        vialIssue = true;
      }
    }
    if (!f.bacWater && has(tab, 'bacWater') && num(f.vialSize) > 0 && /^mg$/i.test(unitOf(f.dose, 'mg'))) {
      // Same strength as this peptide's last doses, so a 10 mg vial at 10 units per mg gets 1 mL.
      const habit = habitRatio(tab, date, f.peptide);
      f.bacWater = withUnit(Math.round(num(f.vialSize) * habit.ratio) / 100, 'mL');
      reasons.push(`Assumed ${f.bacWater} of water (${fmtNum(habit.ratio, 2)} units per mg${habit.known ? ', like your last doses' : ''}). Change it if this vial is different.`);
    }
    // A site already written on this day's row in the sheet wins. Otherwise the other
    // side from last time, or the same site again when the setting asks for that.
    f.site = row.site ? normSite(row.site) : state.prefs.siteSame ? normSite(lastSite) : flipSite(lastSite);
    const sameMix = same(f.dose, normDose(lv.dose || '')) && same(f.vialSize, normAmount(lv.vialSize, 'mg')) &&
      same(f.bacWater, normAmount(lv.bacWater, 'mL'));
    f.units = row.units || (sameMix && lv.units ? lv.units : autoUnits(tab, date, f));
    if (has(tab, 'pair')) {
      if (row.pair) f.pair = row.pair;
      else {
        const paired = tabRows(tab).filter((r) => r.v.taken && r.d < date && /^\d+$/.test(r.v.pair || ''));
        if (paired.length) {
          const p = +paired[paired.length - 1].v.pair;
          f.pair = String(paired.filter((r) => +r.v.pair === p).length >= 2 ? p + 1 : p);
        } else f.pair = '';
      }
    }
    f.time = nowTime();
    const need = ['dose', 'site', 'units', 'vial', 'vialSize', 'bacWater', 'syringe'].filter((k) => has(tab, k) && !f[k]);
    if (need.length) reasons.push('Missing: ' + need.map((k) => tab.labels[k]).join(', ') + '.');
    if (need.some((k) => k !== 'dose' && k !== 'site')) vialIssue = true;
    return { f, reasons, vialIssue, planned: !row.taken && !!(row.peptide || row.dose), row };
  }

  /* ------------------------------------------------------- networking */
  async function api(body) {
    const fail = (kind, detail) => Object.assign(new Error(kind + (detail ? ': ' + detail : '')), { kind, detail });
    let res;
    try {
      res = await fetch(state.conn.u, {
        method: 'POST',
        // text/plain keeps this a "simple" request, which Apps Script web apps need.
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ key: state.conn.k }, body)),
        redirect: 'follow',
      });
    } catch (e) { throw fail('network', String((e && e.message) || e)); }
    if (!res.ok) throw fail('http', String(res.status));
    const text = await res.text();
    let json;
    // An Apps Script error or sign-in page comes back as HTML with status 200.
    try { json = JSON.parse(text); } catch (e) { throw fail('page', text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)); }
    if (!json.ok) { const err = new Error(json.error || 'Request failed'); err.api = true; throw err; }
    return json;
  }

  let flushTimer = null, flushing = false, syncing = false;
  function scheduleFlush(delay) {
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, delay);
  }
  function queueWrite(tabName, date, values, delay = 0) {
    let w = state.outbox.find((x) => !x.sending && x.tab === tabName && x.date === date);
    if (w) Object.assign(w.values, values);
    else state.outbox.push({ tab: tabName, date, values: Object.assign({}, values), sending: false });
    save(LS.outbox, state.outbox);
    render();
    scheduleFlush(delay);
  }
  function applyResult(r) {
    const tab = tabBy(r.tab);
    if (!tab) return;
    const d = r.row.d, v = r.row.v;
    const had = tab.rows.find((x) => x.d === d);
    if (Object.keys(v).length) {
      tab.idx[d] = v;
      if (had) had.v = v; else { tab.rows.push({ d, v }); tab.rows.sort((a, b) => (a.d < b.d ? -1 : 1)); }
    } else {
      delete tab.idx[d];
      tab.rows = tab.rows.filter((x) => x.d !== d);
    }
    tab.stats = r.stats || tab.stats;
    if (v.taken && (!tab.last || d >= tab.last.d)) tab.last = { d, v };
    else if (!v.taken && tab.last && tab.last.d === d) {
      const taken = tab.rows.filter((x) => x.v.taken);
      tab.last = taken.length ? taken[taken.length - 1] : null;
    }
    if (tab.series && tab.series.weight) {
      const s = tab.series.weight.filter((p) => p[0] !== d);
      if (!isNaN(num(v.weight))) { s.push([d, num(v.weight)]); s.sort((a, b) => (a[0] < b[0] ? -1 : 1)); }
      tab.series.weight = s;
    }
  }
  async function flush() {
    if (flushing || !state.conn || !state.data) return;
    const batch = state.outbox.filter((w) => !w.sending);
    if (!batch.length) return;
    flushing = true;
    batch.forEach((w) => { w.sending = true; });
    let retry = false;
    try {
      const res = await api({ action: 'batch', writes: batch.map((w) => ({ tab: w.tab, date: w.date, values: w.values })) });
      state.outbox = state.outbox.filter((w) => !batch.includes(w));
      res.results.forEach((r, i) => {
        if (r.error) toast(`${batch[i].tab}: ${r.error}`);
        else applyResult(r);
      });
      state.net = 'ok'; state.netMsg = '';
      save(LS.cache, { at: state.syncedAt, data: stripped() });
    } catch (err) {
      batch.forEach((w) => { w.sending = false; });
      if (err.api) { state.net = 'error'; state.netMsg = err.message; }
      else { state.net = 'offline'; retry = true; }
    }
    flushing = false;
    save(LS.outbox, state.outbox);
    render();
    if (state.outbox.some((w) => !w.sending) && (retry || state.net === 'ok')) scheduleFlush(retry ? 15000 : 0);
  }
  const stripped = () => Object.assign({}, state.data, {
    tabs: state.data.tabs.map((t) => ({ name: t.name, cols: t.cols, stats: t.stats, rows: t.rows, last: t.last, series: t.series })),
  });
  async function sync(quiet) {
    if (syncing || !state.conn) return;
    syncing = true;
    if (!quiet) { state.net = 'syncing'; render(); }
    try {
      if (state.data) await flush();
      const today = logicalToday();
      const data = await api({ action: 'sync', from: shift(today, -PAST_DAYS), to: shift(today, FUTURE_DAYS) });
      state.data = prep(data);
      state.syncedAt = Date.now();
      state.net = 'ok'; state.netMsg = '';
      save(LS.cache, { at: state.syncedAt, data: stripped() });
      if (state.outbox.length) scheduleFlush(0);
    } catch (err) {
      if (err.api) { state.net = 'error'; state.netMsg = err.message; }
      else state.net = 'offline';
    }
    syncing = false;
    render();
  }

  /* ----------------------------------------------------------- toasts */
  let toastTimer = null;
  function toast(text, action) {
    const root = $('#toast-root');
    root.innerHTML = `<div class="toast"><span></span>${action ? '<button type="button"></button>' : ''}</div>`;
    $('span', root).textContent = text;
    if (action) {
      const b = $('button', root);
      b.textContent = action.label;
      b.onclick = () => { root.innerHTML = ''; action.run(); };
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { root.innerHTML = ''; }, action ? 6000 : 3500);
  }

  /* ------------------------------------------------------------ icons */
  const I = {
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    left: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 5.5L8 12l6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    right: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 5.5L16 12l-6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    pencil: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 19.5l1-4.2L16.2 4.6a1.6 1.6 0 012.3 0l.9.9a1.6 1.6 0 010 2.3L8.7 18.5z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    today: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.2" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M8.3 12.4l2.6 2.6 4.8-5.4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    list: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 6.5h11M8.5 12h11M8.5 17.5h11" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><circle cx="4.6" cy="6.5" r="1.2" fill="currentColor"/><circle cx="4.6" cy="12" r="1.2" fill="currentColor"/><circle cx="4.6" cy="17.5" r="1.2" fill="currentColor"/></svg>',
    trend: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5l5.5 5 4-3.5 7.5 7" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M15.5 16h5v-5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5H5v14h14v-4M10 14l9-9M13 5h6v6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    del: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6.5h10.5v11H9L3.5 12z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M12 9.8l4 4.4M16 9.8l-4 4.4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
  };

  /* ---------------------------------------------------------- render */
  let lift = null; // the dose card being dragged to a new place, if any
  function render() {
    const app = $('#app');
    // A card is being dragged: rebuilding the page now would drop it. Catch up after.
    if (lift) { lift.stale = true; return; }
    if (!state.conn) { app.innerHTML = setupHTML(); return; }
    if (!state.data) {
      app.innerHTML = `<div class="boot"><div class="spinner"></div><p>${state.net === 'offline' ? 'No connection. Trying again…'
        : state.net === 'error' ? esc(errorText()) : 'Loading your sheet…'}</p>
        ${state.net === 'error' || state.net === 'offline' ? '<button class="btn ghost" data-act="sync">Try again</button><button class="btn ghost" data-act="disconnect">Disconnect</button>' : ''}</div>`;
      return;
    }
    if (!state.date) state.date = logicalToday();
    const scroll = window.scrollY;
    // The page is rebuilt on every change, so a row scrolled sideways (the peptide
    // filter in History) has to be put back where the thumb left it.
    const side = $('.view-' + state.view + ' .chips.scroll', app);
    const sideX = side ? side.scrollLeft : 0;
    const body = state.view === 'history' ? historyHTML() : state.view === 'trends' ? trendsHTML() : todayHTML();
    app.innerHTML = `<main class="view view-${state.view}">${body}</main>${navHTML()}`;
    if (state.view === 'trends') wireChart();
    if (sideX && $('.chips.scroll', app)) $('.chips.scroll', app).scrollLeft = sideX;
    window.scrollTo(0, scroll);
  }
  const errorText = () => (state.netMsg === 'unauthorized'
    ? 'The sheet did not accept this phone’s key. Connect again from the sheet’s Peptide App menu.' : state.netMsg || 'Something went wrong.');

  function netHTML() {
    const waiting = state.outbox.length;
    let cls = 'ok', text = '';
    if (state.net === 'syncing') { cls = 'busy'; text = 'Syncing'; }
    else if (state.net === 'offline') { cls = 'warn'; text = waiting ? `Offline · ${waiting} waiting` : 'Offline'; }
    else if (state.net === 'error') { cls = 'bad'; text = 'Sync problem'; }
    else if (waiting) { cls = 'busy'; text = 'Saving'; }
    else text = 'Synced';
    return `<button class="net ${cls}" data-act="sync" aria-label="Sync now"><i></i>${text}</button>`;
  }

  function navHTML() {
    const item = (id, label, icon) => `<button class="${state.view === id ? 'on' : ''}" data-act="view" data-view="${id}">${icon}<span>${label}</span></button>`;
    return `<nav class="tabbar">${item('today', 'Today', I.today)}${item('history', 'History', I.list)}${item('trends', 'Trends', I.trend)}</nav>`;
  }

  /* ----------------------------------------------------------- today */
  // The week strip is always a calendar week, Sunday to Saturday, holding the chosen day.
  const weekStart = (d) => shift(d, -parseISO(d).getDay());
  // Days the app has loaded from the sheet; the strip greys out anything outside.
  const inRange = (d) => { const today = logicalToday(); return d >= shift(today, -PAST_DAYS) && d <= shift(today, FUTURE_DAYS); };
  // Choose a day. When that lands in another week the row slides in from that side.
  function setDate(d) {
    const from = weekStart(state.date), to = weekStart(d);
    state.date = d;
    state.stripAnim = to > from ? 1 : to < from ? -1 : 0;
    render();
    state.stripAnim = 0;
  }
  // dir -1 is the week before, 1 the week after. The chosen day moves with it, so it
  // keeps its place in the row. Stops at the edge of what was loaded from the sheet.
  const canWeek = (dir) => inRange(shift(state.date, 7 * dir));
  function goWeek(dir) {
    if (!canWeek(dir)) return false;
    setDate(shift(state.date, 7 * dir));
    return true;
  }
  function stripHTML() {
    const today = logicalToday(), sel = state.date;
    const start = weekStart(sel);
    let out = '';
    for (let i = 0; i < 7; i++) {
      const d = shift(start, i), dt = parseISO(d);
      const dots = tabs().filter((t) => rowV(t, d).taken).slice(0, 6)
        .map((t) => `<i style="background:${colorOf(t)}"></i>`).join('');
      out += `<button class="sday${d === sel ? ' on' : ''}${d === today ? ' now' : ''}" data-act="date" data-date="${d}"${inRange(d) ? '' : ' disabled'} aria-label="${esc(fmtDay(d))}">
        <span class="wd">${WD[dt.getDay()][0]}</span><span class="dn">${dt.getDate()}</span><span class="dots">${dots}</span></button>`;
    }
    return `<div class="strip"><button class="chev" data-act="date" data-date="${shift(sel, -1)}"${inRange(shift(sel, -1)) ? '' : ' disabled'} aria-label="Previous day">${I.left}</button>
      <div class="days${state.stripAnim ? (state.stripAnim > 0 ? ' in-next' : ' in-prev') : ''}">${out}</div>
      <button class="chev" data-act="date" data-date="${shift(sel, 1)}"${inRange(shift(sel, 1)) ? '' : ' disabled'} aria-label="Next day">${I.right}</button></div>`;
  }

  function dailyHTML() {
    const date = state.date;
    const wTab = dailyTab('weight'), pTab = dailyTab('poops'), gTab = dailyTab('gym');
    const nTab = wTab || pTab;
    if (!wTab && !pTab && !gTab) return '';
    let tiles = '';
    if (wTab) {
      const cur = num(rowV(wTab, date).weight);
      const series = weightSeries().filter((p) => p.d < date);
      const prev = series.length ? series[series.length - 1] : null;
      let sub = prev ? `Last ${prev.v.toFixed(1)} · ${fmtShort(prev.d)}` : 'Tap to log';
      if (!isNaN(cur) && prev) {
        const delta = cur - prev.v;
        sub = Math.abs(delta) < 0.05 ? `Same as ${fmtShort(prev.d)}` : `${delta < 0 ? '↓' : '↑'} ${Math.abs(delta).toFixed(1)} since ${fmtShort(prev.d)}`;
      }
      tiles += `<button class="tile weight${isNaN(cur) ? ' unset' : ''}" data-act="weight">
        <span class="t-label">Weight</span>
        <span class="t-value">${isNaN(cur) ? '<em>Log</em>' : `${cur.toFixed(1)}<small>lbs</small>`}</span>
        <span class="t-sub">${esc(sub)}</span></button>`;
    }
    if (pTab) {
      const raw = rowV(pTab, date).poops;
      const n = num(raw);
      tiles += `<div class="tile poops${isNaN(n) ? ' unset' : ''}">
        <span class="t-label">Poops</span>
        <div class="stepper"><button data-act="poop" data-d="-1" aria-label="One fewer">−</button>
        <span class="t-value">${isNaN(n) ? '–' : n}</span>
        <button data-act="poop" data-d="1" aria-label="One more">+</button></div></div>`;
    }
    let foot = '';
    if (gTab) {
      const on = !!rowV(gTab, date).gym;
      foot += `<button class="pill${on ? ' on' : ''}" data-act="gym" aria-pressed="${on}">${on ? I.check : ''}Gym</button>`;
    }
    if (nTab && (has(nTab, 'sideEffects') || has(nTab, 'notes'))) {
      const v = rowV(nTab, date);
      const text = [v.sideEffects, v.notes].filter(Boolean).join(' · ');
      foot += `<button class="pill grow${text ? ' on' : ''}" data-act="daynotes"><span class="clip">${text ? esc(text) : 'How do you feel? Notes'}</span>${I.pencil}</button>`;
    }
    return `<section class="card daily"><div class="tiles">${tiles}</div>${foot ? `<div class="foot">${foot}</div>` : ''}</section>`;
  }

  function doseCardHTML(tab) {
    const date = state.date, color = colorOf(tab), v = rowV(tab, date);
    const title = titleOf(tab);
    let line, meta = [], tag = '', cls = '', checkInner = '', checkLabel, lastHTML = '';
    if (v.taken) {
      cls = 'taken';
      line = [v.dose && normDose(v.dose), v.units && `${v.units} units`, v.site && normSite(v.site)].filter(Boolean).join(' · ');
      checkInner = I.check;
      checkLabel = `${title} logged. Edit`;
      tag = `<span class="tag done">${esc(v.time || 'Done')}</span>`;
    } else {
      const def = defaultsFor(tab, date);
      const f = def.f;
      line = [f.dose, f.units && `${f.units} units`, f.site].filter(Boolean).join(' · ') || 'Tap to set up';
      if (def.planned) { cls = 'due'; tag = '<span class="tag">Due</span>'; }
      const review = def.reasons.length > 0 || !state.prefs.oneTap;
      if (def.reasons.length) cls += ' review';
      checkInner = review ? I.pencil : '';
      checkLabel = review ? `Review and log ${title}` : `Log ${title} now`;
      const last = lastTaken(tab, date);
      if (def.reasons.length) meta.push(def.reasons[0]);
      if (last) {
        const when = `${relDay(last.d).replace(/^(Today|Yesterday|Tomorrow)$/, (m) => m.toLowerCase())}${last.v.time ? ' ' + last.v.time : ''}`;
        const site = has(tab, 'site') && last.v.site ? normSite(last.v.site) : '';
        lastHTML = `<div class="d-last"><span>Last${site ? ` <b>${esc(site)}</b>` : ''}</span><span>${esc(when)}</span></div>`;
      }
    }
    if ((!meta.length && !lastHTML) || v.taken) {
      const left = vialLeft(tab);
      const vial = v.vial || (left && left.vial);
      if (vial) meta.push(`Vial ${vial}${left && same(left.vial, vial) && left.left >= 0 ? ` · ${fmtNum(left.left)} ${left.unit} left` : ''}`);
    }
    if (v.pair && has(tab, 'pair')) meta.push(`Pair ${v.pair}`);
    return `<div class="dose ${cls}" style="${tint(color)}" data-act="open" data-tab="${esc(tab.name)}" role="button" tabindex="0">
      <div class="d-main">
        <div class="d-name"><i></i><b>${esc(title)}</b>${tag}</div>
        <div class="d-line">${esc(line)}</div>${lastHTML}
        ${meta.length || !lastHTML ? `<div class="d-meta">${esc(meta.join(' · '))}</div>` : ''}
      </div>
      <button class="d-check" data-act="quick" data-tab="${esc(tab.name)}" aria-label="${esc(checkLabel)}">${checkInner}</button>
    </div>`;
  }

  function todayHTML() {
    const date = state.date, today = logicalToday();
    const all = orderedTabs();
    const isDue = (t) => { const v = rowV(t, date); return v.taken || v.peptide || v.dose; };
    const anyPlan = all.some(isDue);
    const main = anyPlan ? all.filter(isDue) : all;
    const rest = anyPlan ? all.filter((t) => !isDue(t)) : [];
    const sub = date === today && inLateNight() ? `${fmtDay(date)} · late night` : fmtDay(date);
    const title = relDay(date) === fmtDay(date) ? fmtDay(date) : relDay(date);
    // "Back to today" lives in the line under the title, which is always there, so
    // moving between days and weeks never pushes the rest of the page down.
    const back = date === today ? '' : `<button class="back${date > today ? ' fwd' : ''}" data-act="date" data-date="${today}">${date > today ? I.left : ''}Back to today${date < today ? I.right : ''}</button>`;
    return `<header class="top">
        <div class="h-text"><h1>${esc(title)}</h1><p>${title === fmtDay(date) ? '' : `<span>${esc(sub)}</span>`}${back}</p></div>
        <div class="h-tools">${netHTML()}<button class="icon-btn" data-act="settings" aria-label="Settings">${I.gear}</button></div>
      </header>
      ${stripHTML()}
      ${state.net === 'error' ? `<div class="banner bad">${esc(errorText())}</div>` : ''}
      ${dailyHTML()}
      ${main.length ? `<h2>${date === today ? 'Doses' : 'Doses that day'}</h2>` : ''}
      <div class="doses">${main.map(doseCardHTML).join('')}</div>
      ${rest.length ? `<h2>Not planned</h2><div class="doses dim">${rest.map(doseCardHTML).join('')}</div>` : ''}
      ${installHintHTML()}`;
  }

  function installHintHTML() {
    const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
    if (standalone || !state.prefs.hint) return '';
    return `<div class="banner hint"><div><b>Put this on your Home Screen</b><br>Tap Share, then “Add to Home Screen”. It opens full screen like an app.</div>
      <button class="icon-btn" data-act="hidehint" aria-label="Hide">${I.close}</button></div>`;
  }

  /* --------------------------------------------------------- history */
  function historyHTML() {
    const all = tabs();
    const chips = [`<button class="chip${state.hist === 'all' ? ' on' : ''}" data-act="hist" data-tab="all">All</button>`]
      .concat(all.map((t) => `<button class="chip${state.hist === t.name ? ' on' : ''}" data-act="hist" data-tab="${esc(t.name)}" style="${tint(colorOf(t))}"><i></i>${esc(titleOf(t))}</button>`));
    const today = logicalToday();
    const byDate = new Map();
    const dTab = dailyTab('weight') || dailyTab('poops');
    for (const t of all) {
      if (state.hist !== 'all' && state.hist !== t.name) continue;
      for (const r of tabRows(t)) {
        if (r.d > today) continue;
        const day = byDate.get(r.d) || { doses: [], daily: null };
        if (r.v.taken) day.doses.push({ tab: t, v: r.v });
        if (t === dTab && (r.v.weight || r.v.poops || r.v.sideEffects || r.v.notes || r.v.gym)) day.daily = r.v;
        else if (!r.v.taken && state.hist === t.name && (r.v.notes || r.v.sideEffects)) day.doses.push({ tab: t, v: r.v, noteOnly: true });
        if (day.doses.length || day.daily) byDate.set(r.d, day);
      }
    }
    const dates = [...byDate.keys()].sort().reverse();
    const shown = dates.slice(0, state.histLimit);
    const groups = shown.map((d) => {
      const day = byDate.get(d);
      let head = '';
      if (day.daily) {
        const bits = [day.daily.weight, day.daily.poops != null && `${day.daily.poops} poop${day.daily.poops === '1' ? '' : 's'}`, day.daily.gym && 'Gym'].filter(Boolean);
        head = `<button class="h-daily" data-act="date-go" data-date="${d}"><span>${esc(bits.join(' · '))}</span>
          ${day.daily.sideEffects ? `<span class="muted">${esc(day.daily.sideEffects)}</span>` : ''}
          ${day.daily.notes ? `<span class="note">${esc(day.daily.notes)}</span>` : ''}</button>`;
      }
      const rows = day.doses.map(({ tab, v, noteOnly }) => `<button class="h-row" style="${tint(colorOf(tab))}" data-act="open" data-tab="${esc(tab.name)}" data-date="${d}">
          <i></i><span class="h-name">${esc(v.peptide || titleOf(tab))}${v.notes && !noteOnly ? '<em>note</em>' : ''}</span>
          <span class="h-what">${noteOnly ? esc(v.notes || v.sideEffects) : esc([v.dose && normDose(v.dose), v.site && normSite(v.site)].filter(Boolean).join(' · '))}</span>
          <span class="h-time">${esc(v.time || '')}</span></button>`).join('');
      return `<section class="h-day"><h3>${esc(relDay(d))}${relDay(d) !== fmtDay(d) ? `<span>${esc(fmtDay(d))}</span>` : ''}</h3><div class="card flush">${head}${rows}</div></section>`;
    }).join('');
    return `<header class="top"><div class="h-text"><h1>History</h1><p>Tap anything to fix it</p></div><div class="h-tools">${netHTML()}</div></header>
      <div class="chips scroll">${chips.join('')}</div>
      ${groups || '<p class="empty">Nothing logged here yet.</p>'}
      ${dates.length > shown.length ? '<button class="btn ghost wide" data-act="more">Show more</button>' : ''}
      <p class="fine">Shows the last ${PAST_DAYS} days. Older rows are still in the sheet.</p>`;
  }

  /* ---------------------------------------------------------- trends */
  function niceStep(span, target) {
    const raw = span / target, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
  }
  let chart = null;
  function chartHTML(points) {
    const W = Math.min(document.documentElement.clientWidth, 480) - 64, H = 210;
    const m = { l: 6, r: 46, t: 14, b: 26 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const t0 = parseISO(points[0].d).getTime(), t1 = parseISO(points[points.length - 1].d).getTime();
    let lo = Math.min(...points.map((p) => p.v)), hi = Math.max(...points.map((p) => p.v));
    if (hi - lo < 2) { lo -= 1; hi += 1; }
    const step = niceStep(hi - lo, 4);
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const x = (d) => m.l + (t1 === t0 ? iw / 2 : ((parseISO(d).getTime() - t0) / (t1 - t0)) * iw);
    const y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * ih;
    const pts = points.map((p) => ({ d: p.d, v: p.v, x: x(p.d), y: y(p.v) }));
    let grid = '';
    for (let v = lo; v <= hi + 1e-9; v += step) {
      grid += `<line class="grid" x1="${m.l}" x2="${m.l + iw}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/>
        <text class="tick" x="${W}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${fmtNum(v, 1)}</text>`;
    }
    const path = pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('');
    const area = `${path}L${pts[pts.length - 1].x.toFixed(1)},${m.t + ih}L${pts[0].x.toFixed(1)},${m.t + ih}Z`;
    const end = pts[pts.length - 1];
    const xl = pts.length > 1 ? `<text class="tick" x="${m.l}" y="${H - 6}">${esc(fmtShort(pts[0].d))}</text>
      <text class="tick" x="${m.l + iw}" y="${H - 6}" text-anchor="end">${esc(fmtShort(end.d))}</text>` : '';
    chart = { pts, m, ih, W };
    return `<div class="chart" id="chart"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Weight over time, ${fmtNum(points[0].v, 1)} to ${fmtNum(end.v, 1)} pounds">
        ${grid}<path class="area" d="${area}"/><path class="line" d="${path}"/>
        <line class="cross" id="cross" x1="0" x2="0" y1="${m.t}" y2="${m.t + ih}" visibility="hidden"/>
        <circle class="dot" cx="${end.x.toFixed(1)}" cy="${end.y.toFixed(1)}" r="4.5"/>
        <circle class="dot" id="cdot" r="4.5" visibility="hidden"/>${xl}</svg>
      <div class="tip" id="tip" hidden><b></b><span></span></div></div>`;
  }
  function wireChart() {
    const el = $('#chart');
    if (!el || !chart) return;
    const svg = $('svg', el), cross = $('#cross'), dot = $('#cdot'), tip = $('#tip');
    const move = (ev) => {
      const box = svg.getBoundingClientRect();
      const px = ev.clientX - box.left;
      let best = chart.pts[0];
      for (const p of chart.pts) if (Math.abs(p.x - px) < Math.abs(best.x - px)) best = p;
      cross.setAttribute('x1', best.x); cross.setAttribute('x2', best.x); cross.setAttribute('visibility', 'visible');
      dot.setAttribute('cx', best.x); dot.setAttribute('cy', best.y); dot.setAttribute('visibility', 'visible');
      tip.hidden = false;
      $('b', tip).textContent = `${best.v.toFixed(1)} lbs`;
      $('span', tip).textContent = fmtDay(best.d);
      tip.style.left = `${Math.min(Math.max(best.x, 52), chart.W - 52)}px`;
    };
    const hide = () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true; };
    svg.addEventListener('pointerdown', move);
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('pointercancel', hide);
  }

  function trendsHTML() {
    const all = weightSeries(), today = logicalToday();
    const range = state.prefs.range;
    const pts = range ? all.filter((p) => p.d >= shift(today, -range)) : all;
    const wTab = dailyTab('weight');
    let body;
    if (!wTab) body = '';
    else if (pts.length < 2) body = '<section class="card"><p class="empty">Log a couple of weigh-ins to see a trend.</p></section>';
    else {
      const first = pts[0], last = pts[pts.length - 1];
      const change = last.v - first.v;
      const weeks = Math.max(dayDiff(first.d, last.d) / 7, 1 / 7);
      const total = all.length ? last.v - all[0].v : 0;
      const signed = (n) => `${n > 0.049 ? '+' : n < -0.049 ? '−' : ''}${Math.abs(n).toFixed(1)}`;
      const tile = (label, value, unit, sub) => `<div class="stat"><span class="t-label">${label}</span><span class="t-value">${value}<small>${unit}</small></span><span class="t-sub">${sub}</span></div>`;
      const ranges = [[30, '30 days'], [90, '90 days'], [0, 'All']].map(([n, label]) => `<button class="chip${range === n ? ' on' : ''}" data-act="range" data-n="${n}">${label}</button>`).join('');
      const rowsHTML = pts.slice().reverse().map((p) => `<tr><td>${esc(fmtDay(p.d))}</td><td>${p.v.toFixed(1)} lbs</td></tr>`).join('');
      body = `<div class="chips">${ranges}</div>
        <section class="stats">
          ${tile('Now', last.v.toFixed(1), 'lbs', esc(fmtShort(last.d)))}
          ${tile(range ? `Last ${range} days` : 'All time', signed(change), 'lbs', `${signed(change / weeks)} per week`)}
          ${tile('Since start', signed(total), 'lbs', all.length ? `from ${all[0].v.toFixed(1)}` : '')}
        </section>
        <section class="card"><div class="c-head"><b>Weight</b><span>lbs, one point per weigh-in</span></div>${chartHTML(pts)}
          <details class="table"><summary>Show the numbers</summary><table>${rowsHTML}</table></details></section>`;
    }
    const peps = tabs().map((t) => {
      const stats = (t.stats || []).filter((s) => s.value);
      const doses = stats.find((s) => /doses/i.test(s.label));
      const left = vialLeft(t);
      const last = t.last;
      return `<div class="p-row" style="${tint(colorOf(t))}"><i></i><div><b>${esc(titleOf(t))}</b>
        <span>${esc([doses && `${doses.value} doses`, left && `vial ${left.vial} · ${fmtNum(Math.max(left.left, 0))} ${left.unit} left`].filter(Boolean).join(' · ') || 'No doses yet')}</span></div>
        <em>${last ? esc(relDay(last.d) === fmtDay(last.d) ? fmtShort(last.d) : relDay(last.d)) : ''}</em></div>`;
    }).join('');
    return `<header class="top"><div class="h-text"><h1>Trends</h1><p>From your sheet</p></div><div class="h-tools">${netHTML()}</div></header>
      ${body}<h2>Peptides</h2><section class="card flush">${peps}</section>`;
  }

  /* ----------------------------------------------------------- setup */
  function setupHTML() {
    return `<div class="setup"><div class="logo"><img src="icon-180.png" alt="" width="72" height="72"></div>
      <h1>Peptides</h1><p>Connect this phone to your Google Sheet.</p>
      <ol><li>Open the sheet on a computer.</li><li>Menu: <b>Peptide App → Connect my phone</b>.</li><li>Scan the code, or paste the link below.</li></ol>
      <textarea id="conn-code" placeholder="Paste the connect link here" autocapitalize="off" autocomplete="off" spellcheck="false"></textarea>
      <p class="err" id="conn-err"></p>
      <button class="btn primary wide" data-act="connect">Connect</button></div>`;
  }
  function parseConn(text) {
    text = String(text || '').trim();
    if (!text) return null;
    const m = text.match(/[#&?]c=([A-Za-z0-9_-]+)/);
    const code = (m ? m[1] : text).replace(/-/g, '+').replace(/_/g, '/');
    try {
      const json = JSON.parse(decodeURIComponent(escape(atob(code))));
      const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /^\/[a-z]/.test(json.u);
      if (json.k && (local || /^https:\/\/script\.google\.com\/[^?#]+\/exec$/.test(json.u))) return { u: json.u, k: String(json.k) };
    } catch (e) { /* not a connect code */ }
    return null;
  }
  // Also covers a link that was pasted instead of scanned: without it the home
  // screen app, which has its own storage, would start unconnected.
  function keepLinkInAddress() {
    const shown = parseConn(location.hash);
    if (!state.conn || (shown && shown.u === state.conn.u && shown.k === state.conn.k)) return;
    const code = btoa(JSON.stringify({ u: state.conn.u, k: state.conn.k })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    history.replaceState(null, '', location.pathname + '#c=' + code);
  }
  async function connect(conn, fromLink) {
    const prev = state.conn;
    state.conn = conn;
    try {
      const res = await api({ action: 'ping' });
      if (fromLink && prev && prev.u !== conn.u && !confirm(`Switch this phone to the sheet “${res.name}”?`)) { state.conn = prev; return false; }
      save(LS.conn, conn);
      if (!(navigator.standalone || matchMedia('(display-mode: standalone)').matches)) keepLinkInAddress();
      state.data = null; state.outbox = []; save(LS.outbox, []); localStorage.removeItem(LS.cache);
      state.net = 'syncing';
      render();
      sync();
      return true;
    } catch (err) {
      state.conn = prev;
      throw err;
    }
  }

  /* ----------------------------------------------------- bottom sheet */
  function closeSheet() { state.sheet = null; state.pad = null; renderSheet(); renderPad(); }
  function renderSheet() {
    const root = $('#sheet-root');
    const s = state.sheet;
    document.body.classList.toggle('lock', !!s);
    if (!s) { root.innerHTML = ''; return; }
    if (!$('.sheet', root)) $('#toast-root').innerHTML = ''; // a toast would sit on top of the sheet's buttons
    const keep = $('.s-body', root) ? $('.s-body', root).scrollTop : 0;
    const html = s.type === 'dose' ? doseSheetHTML(s) : s.type === 'notes' ? notesSheetHTML(s) : settingsHTML();
    // Refill the open sheet in place. Replacing the element would replay its slide-in on every tap.
    const open = $('.sheet', root);
    if (open) open.innerHTML = html;
    else root.innerHTML = `<div class="scrim" data-act="close"></div><div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
    if ($('.s-body', root)) $('.s-body', root).scrollTop = keep;
  }
  const field = (label, inner, cls = '') => `<div class="field ${cls}"><label>${esc(label)}</label>${inner}</div>`;

  function openDose(tabName, date) {
    const tab = tabBy(tabName);
    if (!tab) return;
    const v = rowV(tab, date);
    const def = defaultsFor(tab, date);
    const f = {};
    if (v.taken) {
      for (const k of DOSE_KEYS) f[k] = v[k] || '';
      f.dose = normDose(f.dose); f.site = normSite(f.site);
    } else Object.assign(f, def.f);
    for (const k of ['sideEffects', 'notes'].concat(tab.extras.map((c) => c.key))) f[k] = v[k] || '';
    state.sheet = { type: 'dose', tab: tabName, date, f, taken: !!v.taken, reasons: v.taken ? [] : def.reasons,
      showVial: !v.taken && def.vialIssue, unitsManual: !!v.taken || !!def.row.units };
    renderSheet();
  }

  function siteGridHTML(tab, current, lastSite) {
    const seen = new Set(BASE_SITES);
    for (const r of tab.rows) if (r.v.site) seen.add(normSite(r.v.site));
    if (current) seen.add(current);
    if (lastSite) seen.add(lastSite);
    const areas = [], other = [];
    for (const s of seen) {
      const m = s.match(/^(Left|Right) (.+)$/);
      if (!m) { other.push(s); continue; }
      if (!areas.includes(m[2])) areas.push(m[2]);
    }
    const btn = (s, label) => `<button class="opt${same(s, current) ? ' on' : ''}" data-act="set" data-k="site" data-v="${esc(s)}">${esc(label)}${lastSite && same(s, lastSite) ? '<small>Last</small>' : ''}</button>`;
    return `<div class="site-grid"><span class="col-h">Left</span><span class="col-h">Right</span>
      ${areas.map((a) => btn(`Left ${a}`, a) + btn(`Right ${a}`, a)).join('')}</div>
      ${other.length ? `<div class="chips wrap">${other.map((s) => btn(s, s)).join('')}</div>` : ''}`;
  }

  function doseSheetHTML(s) {
    const tab = tabBy(s.tab), f = s.f, color = colorOf(tab);
    const stepper = (k, text, sub) => `<div class="stepper big"><button data-act="step" data-k="${k}" data-d="-1" aria-label="Less">−</button>
      <button class="val" data-act="pad" data-k="${k}"><span>${esc(text || '–')}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</button>
      <button data-act="step" data-k="${k}" data-d="1" aria-label="More">+</button></div>`;
    let html = '';
    if (s.reasons.length) html += `<div class="banner warn">${s.reasons.map(esc).join('<br>')}</div>`;

    if (has(tab, 'dose')) {
      const recent = [];
      for (const r of tab.rows.slice().reverse()) {
        const d = r.v.taken && normDose(r.v.dose || '');
        if (d && !recent.some((x) => same(x, d))) recent.push(d);
        if (recent.length === 4) break;
      }
      const chips = recent.length > 1 ? `<div class="chips wrap">${recent.map((d) => `<button class="chip${same(d, f.dose) ? ' on' : ''}" data-act="set" data-k="dose" data-v="${esc(d)}">${esc(d)}</button>`).join('')}</div>` : '';
      html += field(tab.labels.dose, stepper('dose', f.dose) + chips);
    }
    if (has(tab, 'units')) {
      const calc = calcUnits(f);
      const hint = calc && f.units && !same(calc, f.units)
        ? `<button class="hint-btn" data-act="set" data-k="units" data-v="${esc(calc)}">By the vial math this is ${esc(calc)} units. Tap to use.</button>` : '';
      html += field('Units on the syringe', stepper('units', f.units ? `${f.units} units` : '') + hint);
    }
    if (has(tab, 'site')) {
      const last = lastTaken(tab, s.date);
      html += field(tab.labels.site, siteGridHTML(tab, f.site, last && last.v.site ? normSite(last.v.site) : ''));
    }
    if (has(tab, 'time')) {
      html += field(tab.labels.time, `<div class="time-row"><input type="time" data-f="time" value="${esc(to24(f.time))}" aria-label="Time">
        <button class="chip" data-act="now">Now</button></div>`);
    }
    if (has(tab, 'pair')) html += field(tab.labels.pair, stepper('pair', f.pair ? `Pair ${f.pair}` : ''));

    const vialBits = [f.vial && `Vial ${f.vial}`, f.vialSize, f.bacWater && `${f.bacWater} water`, f.syringe && `${f.syringe} syringe`].filter(Boolean).join(' · ');
    if (['vial', 'vialSize', 'bacWater', 'syringe'].some((k) => has(tab, k))) {
      if (!s.showVial) {
        html += field('Vial', `<button class="row-btn" data-act="showvial"><span>${esc(vialBits || 'Set up vial')}</span>${I.pencil}</button>`);
      } else {
        let inner = '';
        if (has(tab, 'vial')) inner += `<div class="pair-row"><input type="text" data-f="vial" value="${esc(f.vial)}" placeholder="#1" aria-label="${esc(tab.labels.vial)}" autocapitalize="off">
          <button class="chip" data-act="newvial">New vial</button></div>`;
        const amount = (k, label, unit) => (has(tab, k) ? `<button class="row-btn" data-act="pad" data-k="${k}"><span>${label}</span><b>${esc(f[k] || `– ${unit}`)}</b></button>` : '');
        inner += amount('vialSize', 'Vial size', 'mg') + amount('bacWater', 'BAC water added', 'mL');
        if (has(tab, 'syringe')) {
          const opts = SYRINGES.includes(f.syringe) || !f.syringe ? SYRINGES : SYRINGES.concat(f.syringe);
          inner += `<div class="seg" role="group" aria-label="Syringe">${opts.map((x) => `<button class="${same(x, f.syringe) ? 'on' : ''}" data-act="set" data-k="syringe" data-v="${esc(x)}">${esc(x)}</button>`).join('')}</div>`;
          const cap = num(f.syringe) * 100;
          if (num(f.units) > cap + 1e-9) inner += `<div class="banner warn">${esc(f.units)} units will not fit a ${esc(f.syringe)} syringe (${cap} units).</div>`;
        }
        html += field('Vial', inner, 'box');
      }
    }
    html += notesFieldsHTML(tab, f);
    const title = f.peptide || titleOf(tab);
    const footer = s.taken
      ? `<button class="btn ghost" data-act="untake">Not taken</button><button class="btn primary grow" data-act="save-dose">Save</button>`
      : `<button class="btn ghost" data-act="save-plan">Save, not taken</button><button class="btn primary grow" data-act="save-dose">${I.check}Log dose</button>`;
    return `<div class="s-head" style="${tint(color)}"><div><b><i></i>${esc(title)}</b><span>${esc(relDay(s.date))}${relDay(s.date) !== fmtDay(s.date) ? ' · ' + esc(fmtDay(s.date)) : ''}</span></div>
        <button class="icon-btn" data-act="close" aria-label="Close">${I.close}</button></div>
      <div class="s-body">${html}</div><div class="s-foot" style="${tint(color)}">${footer}</div>`;
  }

  function notesFieldsHTML(tab, f) {
    let html = '';
    if (has(tab, 'sideEffects')) {
      const picked = f.sideEffects.split(',').map((x) => x.trim()).filter(Boolean);
      const options = BASE_EFFECTS.slice();
      for (const r of tab.rows) for (const x of String(r.v.sideEffects || '').split(',')) {
        const t = x.trim();
        if (t && t.length <= 24 && !options.some((o) => same(o, t))) options.push(t);
      }
      for (const p of picked) if (!options.some((o) => same(o, p))) options.push(p);
      html += field(tab.labels.sideEffects, `<div class="chips wrap">${options.slice(0, 16).map((o) => `<button class="chip${picked.some((p) => same(p, o)) ? ' on' : ''}" data-act="effect" data-v="${esc(o)}">${esc(o)}</button>`).join('')}</div>`);
    }
    for (const c of tab.extras) html += field(c.label, `<input type="text" data-f="${esc(c.key)}" value="${esc(f[c.key])}" aria-label="${esc(c.label)}">`);
    if (has(tab, 'notes')) html += field(tab.labels.notes, `<textarea data-f="notes" rows="3" aria-label="Notes" placeholder="Anything worth remembering">${esc(f.notes)}</textarea>`);
    return html;
  }

  function openNotes(date) {
    const tab = dailyTab('weight') || dailyTab('poops');
    if (!tab) return;
    const v = rowV(tab, date);
    state.sheet = { type: 'notes', tab: tab.name, date, f: { sideEffects: v.sideEffects || '', notes: v.notes || '' } };
    renderSheet();
  }
  function notesSheetHTML(s) {
    const tab = tabBy(s.tab);
    const only = { keys: new Set(['sideEffects', 'notes'].filter((k) => has(tab, k))), labels: tab.labels, rows: tab.rows, extras: [] };
    return `<div class="s-head"><div><b>How do you feel?</b><span>${esc(relDay(s.date))}${relDay(s.date) !== fmtDay(s.date) ? ' · ' + esc(fmtDay(s.date)) : ''}</span></div>
        <button class="icon-btn" data-act="close" aria-label="Close">${I.close}</button></div>
      <div class="s-body">${notesFieldsHTML(only, s.f)}</div>
      <div class="s-foot"><button class="btn primary grow" data-act="save-notes">Save</button></div>`;
  }

  function colorsHTML() {
    const open = state.sheet.colorTab;
    return tabs().map((t) => {
      const cur = colorOf(t), name = esc(t.name);
      const row = `<button class="row-btn c-row${open === t.name ? ' on' : ''}" style="${tint(cur)}" data-act="color-open" data-tab="${name}" aria-expanded="${open === t.name}"><span><i></i>${esc(titleOf(t))}</span><em>${open === t.name ? 'Done' : 'Change'}</em></button>`;
      if (open !== t.name) return row;
      const preset = SWATCHES.some(([hex]) => hex === cur);
      const sw = SWATCHES.map(([hex, label]) => `<button class="sw${hex === cur ? ' on' : ''}" style="${tint(hex)}" data-act="color-set" data-tab="${name}" data-hex="${hex}" aria-label="${label}" aria-pressed="${hex === cur}"></button>`).join('');
      return `${row}<div class="swatches">${sw}</div>
        <label class="row-btn c-custom${preset ? '' : ' on'}" style="${tint(cur)}"><span><i></i>Custom color</span><em>${preset ? 'Pick' : esc(cur.toUpperCase())}</em>
          <input type="color" data-color-tab="${name}" value="${cur}" aria-label="Custom color for ${esc(titleOf(t))}"></label>`;
    }).join('');
  }

  function settingsHTML() {
    const p = state.prefs;
    const hours = [0, 3, 4, 5, 6].map((h) => `<button class="${p.rollover === h ? 'on' : ''}" data-act="rollover" data-h="${h}">${h === 0 ? 'Midnight' : h + ' AM'}</button>`).join('');
    const when = state.syncedAt ? new Date(state.syncedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'not yet';
    return `<div class="s-head"><div><b>Settings</b><span>${esc(state.data ? state.data.name : '')}</span></div>
        <button class="icon-btn" data-act="close" aria-label="Close">${I.close}</button></div>
      <div class="s-body">
        ${field('A new day starts at', `<div class="seg">${hours}</div><p class="fine">A dose logged before this hour goes on the night before, the way your sheet already does it.</p>`)}
        ${field('One-tap logging', `<div class="seg"><button class="${p.oneTap ? 'on' : ''}" data-act="onetap" data-v="1">On</button><button class="${!p.oneTap ? 'on' : ''}" data-act="onetap" data-v="0">Off</button></div>
          <p class="fine">On: the round button logs the dose shown on the card right away. Off: it opens the details first.</p>`)}
        ${field('Injection site suggestion', `<div class="seg"><button class="${!p.siteSame ? 'on' : ''}" data-act="sitepick" data-v="flip">Opposite side</button><button class="${p.siteSame ? 'on' : ''}" data-act="sitepick" data-v="same">Same as last</button></div>
          <p class="fine">The site the app picks for the next dose. Each card shows the last site used either way.</p>`)}
        ${tabs().length > 1 ? field('Dose order', `<p class="fine">On the main page, press and hold a dose, then drag it up or down. Saved on this phone only. Your sheet is not changed.</p>
          ${(p.order || []).length ? '<div class="stack"><button class="row-btn" data-act="order-reset"><span>Back to the sheet\'s order</span></button></div>' : ''}`) : ''}
        ${tabs().length ? field('Dot colors', `<div class="stack">${colorsHTML()}</div><p class="fine">Saved on this phone only. Your sheet is not changed.</p>`) : ''}
        ${field('Sheet', `<p class="fine">Last synced ${esc(when)}.${state.outbox.length ? ` ${state.outbox.length} change${state.outbox.length === 1 ? '' : 's'} waiting to send.` : ''}</p>
          <div class="stack"><button class="row-btn" data-act="sync"><span>Sync now</span></button>
          ${state.data && state.data.url ? `<a class="row-btn" href="${esc(state.data.url)}" target="_blank" rel="noopener"><span>Open the Google Sheet</span>${I.back}</a>` : ''}
          <button class="row-btn danger" data-act="disconnect"><span>Disconnect this phone</span></button></div>`)}
        ${field('Scale shortcut', `<p class="fine">For the iPhone Shortcut that sends your scale weight to the sheet. The key is a password: keep it to yourself.</p>
          <div class="stack"><button class="row-btn" data-act="copy" data-what="u"><span>Copy the web app URL</span></button>
          <button class="row-btn" data-act="copy" data-what="k"><span>Copy the key</span></button></div>`)}
      </div>`;
  }

  /* ---------------------------------------------------------- number pad */
  function openPad(opts) { state.pad = Object.assign({ text: '' }, opts); renderPad(); }
  function renderPad() {
    const root = $('#pad-root'), p = state.pad;
    if (!p) { root.innerHTML = ''; return; }
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', p.decimals === 0 ? '' : '.', '0', 'del'];
    const inner = `
      <div class="s-head"><div><b>${esc(p.title)}</b>${p.sub ? `<span>${esc(p.sub)}</span>` : ''}</div><button class="icon-btn" data-act="pad-cancel" aria-label="Close">${I.close}</button></div>
      <div class="pad-out${p.text ? '' : ' ph'}">${esc(p.text || p.placeholder || '0')}<small>${esc(p.unit || '')}</small></div>
      <div class="keys">${keys.map((k) => (k === '' ? '<span></span>' : `<button data-act="key" data-k="${k}" ${k === 'del' ? 'aria-label="Delete"' : ''}>${k === 'del' ? I.del : k}</button>`)).join('')}</div>
      <div class="s-foot"><button class="btn primary grow" data-act="pad-ok" ${p.text && !isNaN(parseFloat(p.text)) ? '' : 'disabled'}>Done</button></div>`;
    const open = $('.sheet', root);
    if (open) open.innerHTML = inner;
    else root.innerHTML = `<div class="scrim" data-act="pad-cancel"></div><div class="sheet pad" role="dialog" aria-modal="true">${inner}</div>`;
  }

  /* ---------------------------------------------------------- actions */
  function logDose(tab, date, f, opts = {}) {
    const cur = rowV(tab, date), values = {}, undo = {};
    const keys = DOSE_KEYS.concat(opts.extraKeys || []);
    for (const k of keys) {
      if (!has(tab, k)) continue;
      const nv = String(f[k] == null ? '' : f[k]).trim();
      if (!same(nv, cur[k] || '')) { values[k] = nv; undo[k] = cur[k] || ''; }
    }
    if (opts.taken === true && !cur.taken) { values.taken = true; undo.taken = false; }
    if (opts.taken === false && cur.taken) { values.taken = false; undo.taken = true; }
    if (!Object.keys(values).length) return null;
    queueWrite(tab.name, date, values);
    return undo;
  }

  const actions = {
    view(el) { state.view = el.dataset.view; state.histLimit = 40; window.scrollTo(0, 0); render(); },
    date(el) { setDate(el.dataset.date); },
    'date-go'(el) { state.date = el.dataset.date; state.view = 'today'; window.scrollTo(0, 0); render(); },
    sync() { sync(); },
    hist(el) { state.hist = el.dataset.tab; state.histLimit = 40; render(); },
    more() { state.histLimit += 40; render(); },
    range(el) { state.prefs.range = +el.dataset.n; save(LS.prefs, state.prefs); render(); },
    hidehint() { state.prefs.hint = false; save(LS.prefs, state.prefs); render(); },
    settings() { state.sheet = { type: 'settings' }; renderSheet(); },
    close() { closeSheet(); },

    weight() {
      const tab = dailyTab('weight'), date = state.date;
      const cur = num(rowV(tab, date).weight);
      const prior = weightSeries().filter((p) => p.d < date).pop();
      openPad({ title: 'Weight', sub: relDay(date), unit: 'lbs', decimals: 1,
        placeholder: !isNaN(cur) ? cur.toFixed(1) : prior ? prior.v.toFixed(1) : '0.0',
        done(n) {
          if (n < 50 || n > 700) { toast('That does not look like a weight in lbs.'); return false; }
          queueWrite(tab.name, date, { weight: Math.round(n * 10) / 10 });
          return true;
        } });
    },
    poop(el) {
      const tab = dailyTab('poops'), date = state.date;
      const cur = num(rowV(tab, date).poops);
      const next = isNaN(cur) ? (el.dataset.d === '1' ? 1 : 0) : Math.max(0, cur + +el.dataset.d);
      queueWrite(tab.name, date, { poops: next }, 900);
    },
    gym() {
      const tab = dailyTab('gym'), date = state.date;
      queueWrite(tab.name, date, { gym: rowV(tab, date).gym ? '' : 'Yes' }, 600);
    },
    daynotes() { openNotes(state.date); },
    'save-notes'() {
      const s = state.sheet, tab = tabBy(s.tab), cur = rowV(tab, s.date), values = {};
      for (const k of ['sideEffects', 'notes']) if (has(tab, k) && !same(s.f[k], cur[k] || '')) values[k] = s.f[k].trim();
      closeSheet();
      if (Object.keys(values).length) queueWrite(tab.name, s.date, values);
    },

    open(el) { openDose(el.dataset.tab, el.dataset.date || state.date); },
    quick(el) {
      const tab = tabBy(el.dataset.tab), date = state.date;
      const def = defaultsFor(tab, date);
      if (rowV(tab, date).taken || def.reasons.length || !state.prefs.oneTap) { openDose(tab.name, date); return; }
      const undo = logDose(tab, date, def.f, { taken: true });
      if (undo) toast(`${def.f.peptide} logged · ${def.f.time}`, { label: 'Undo', run: () => queueWrite(tab.name, date, undo) });
    },
    set(el) {
      const s = state.sheet, k = el.dataset.k;
      s.f[k] = el.dataset.v;
      if (k === 'units') s.unitsManual = true;
      else if (k === 'dose') { s.unitsManual = false; recalcUnits(s); }
      renderSheet();
    },
    step(el) {
      const s = state.sheet, k = el.dataset.k, dir = +el.dataset.d;
      if (k === 'dose') {
        const n = num(s.f.dose);
        const base = isNaN(n) ? 0 : n, st = doseStep(dir < 0 ? base - 1e-9 : base);
        s.f.dose = withUnit(Math.max(0, Math.round((base + dir * st) / st) * st), unitOf(s.f.dose, 'mg'));
        s.unitsManual = false;
        recalcUnits(s);
      } else if (k === 'units') {
        const n = num(s.f.units);
        s.f.units = fmtNum(Math.max(0, (isNaN(n) ? 0 : n) + dir), 1);
        s.unitsManual = true;
      } else if (k === 'pair') {
        const n = num(s.f.pair);
        s.f.pair = String(Math.max(1, (isNaN(n) ? 0 : n) + dir));
      }
      renderSheet();
    },
    pad(el) {
      const s = state.sheet, k = el.dataset.k, tab = tabBy(s.tab);
      const cfg = {
        dose: { title: tab.labels.dose, unit: unitOf(s.f.dose, 'mg'), put: (n) => withUnit(n, unitOf(s.f.dose, 'mg')) },
        units: { title: 'Units on the syringe', unit: 'units', put: (n) => fmtNum(n, 1) },
        pair: { title: tab.labels.pair, unit: '', decimals: 0, put: (n) => String(Math.round(n)) },
        vialSize: { title: 'Vial size', unit: 'mg', put: (n) => withUnit(n, 'mg') },
        bacWater: { title: 'BAC water added', unit: 'mL', put: (n) => withUnit(n, 'mL') },
      }[k];
      openPad(Object.assign(cfg, { placeholder: isNaN(num(s.f[k])) ? '0' : fmtNum(num(s.f[k])),
        done(n) {
          s.f[k] = cfg.put(n);
          if (k === 'units') s.unitsManual = true; else if (k !== 'pair') { s.unitsManual = false; recalcUnits(s); }
          renderSheet();
          return true;
        } }));
    },
    now() { state.sheet.f.time = nowTime(); renderSheet(); },
    showvial() { state.sheet.showVial = true; renderSheet(); },
    newvial() {
      const s = state.sheet;
      s.f.vial = bumpVial(s.f.vial);
      s.reasons = s.reasons.filter((r) => !/New vial\?$/.test(r));
      renderSheet();
    },
    effect(el) {
      const s = state.sheet, v = el.dataset.v;
      let picked = s.f.sideEffects.split(',').map((x) => x.trim()).filter(Boolean);
      if (picked.some((p) => same(p, v))) picked = picked.filter((p) => !same(p, v));
      else if (same(v, 'Nothing')) picked = ['Nothing'];
      else picked = picked.filter((p) => !same(p, 'Nothing')).concat(v);
      s.f.sideEffects = picked.join(', ');
      renderSheet();
    },
    'save-dose'() { finishDose(true); },
    'save-plan'() { finishDose(null); },
    untake() {
      const s = state.sheet;
      s.f.time = '';
      finishDose(false);
    },

    key(el) {
      const p = state.pad, k = el.dataset.k;
      if (k === 'del') p.text = p.text.slice(0, -1);
      else if (k === '.') { if (!p.text.includes('.')) p.text = (p.text || '0') + '.'; }
      else if (p.text.replace('.', '').length < 6 && !(/\.\d{3}$/.test(p.text))) p.text = p.text === '0' ? k : p.text + k;
      renderPad();
    },
    'pad-ok'() {
      const p = state.pad, n = parseFloat(p.text);
      if (isNaN(n)) return;
      if (p.done(n) !== false) { state.pad = null; renderPad(); }
    },
    'pad-cancel'() { state.pad = null; renderPad(); },

    rollover(el) { state.prefs.rollover = +el.dataset.h; save(LS.prefs, state.prefs); state.date = logicalToday(); renderSheet(); render(); },
    onetap(el) { state.prefs.oneTap = el.dataset.v === '1'; save(LS.prefs, state.prefs); renderSheet(); render(); },
    'order-reset'() { state.prefs.order = []; save(LS.prefs, state.prefs); renderSheet(); render(); },
    sitepick(el) { state.prefs.siteSame = el.dataset.v === 'same'; save(LS.prefs, state.prefs); renderSheet(); render(); },
    'color-open'(el) { state.sheet.colorTab = state.sheet.colorTab === el.dataset.tab ? null : el.dataset.tab; renderSheet(); },
    'color-set'(el) { setColor(el.dataset.tab, el.dataset.hex); renderSheet(); },
    async copy(el) {
      const text = state.conn[el.dataset.what], label = $('span', el);
      try { await navigator.clipboard.writeText(text); label.textContent = 'Copied'; }
      catch (e) { prompt('Copy this:', text); }
    },
    disconnect() {
      if (!confirm('Disconnect this phone? Your sheet is not touched.')) return;
      [LS.conn, LS.cache, LS.outbox].forEach((k) => localStorage.removeItem(k));
      state.conn = null; state.data = null; state.outbox = []; state.sheet = null;
      renderSheet(); render();
    },
    async connect() {
      const errEl = $('#conn-err');
      const conn = parseConn($('#conn-code').value);
      if (!conn) {
        errEl.textContent = /^https:\/\/script\.google\.com\//.test($('#conn-code').value.trim())
          ? 'That is the web app URL, not the connect link. In the sheet\'s "Connect my phone" window, copy the link under the QR code and paste that here.'
          : 'That does not look like a connect link. Copy it again from the sheet.';
        return;
      }
      errEl.textContent = 'Connecting…';
      try { await connect(conn, false); } catch (err) {
        if ($('#conn-err')) $('#conn-err').textContent = err.api ? errorTextFor(err.message) : connectFailText(err);
      }
    },
  };
  function connectFailText(err) {
    if (navigator.onLine === false) return 'This phone is offline. Connect to the internet and try again.';
    if (err.kind === 'page') return 'The web app sent back a page instead of data: “' + err.detail + '”. In Apps Script, deploy a new version and try again.';
    if (err.kind === 'http') return 'The web app answered with error ' + err.detail + '. In Apps Script, deploy a new version and try again.';
    return 'The phone could not get an answer from the web app. Usual cause: in Apps Script > Deploy > Manage deployments, “Who has access” is not set to “Anyone”. (' + (err.detail || err.message) + ')';
  }
  const errorTextFor = (m) => (m === 'unauthorized' ? 'The sheet did not accept that key. Make a fresh link from the sheet menu.' : m);

  function setColor(tabName, hex) {
    if (!isHex(hex) || !tabBy(tabName)) return;
    state.prefs.colors[tabName] = hex.toLowerCase();
    save(LS.prefs, state.prefs);
    render();
  }
  function recalcUnits(s) {
    if (s.unitsManual) return;
    const c = autoUnits(tabBy(s.tab), s.date, s.f);
    if (c) s.f.units = c;
  }
  function finishDose(taken) {
    const s = state.sheet, tab = tabBy(s.tab);
    if (taken === true && has(tab, 'time') && !s.f.time) s.f.time = nowTime();
    const undo = logDose(tab, s.date, s.f, { taken: taken === null ? undefined : taken, extraKeys: ['sideEffects', 'notes'].concat(tab.extras.map((c) => c.key)) });
    const title = s.f.peptide || titleOf(tab), date = s.date;
    closeSheet();
    if (!undo) return;
    const msg = taken === true && !s.taken ? `${title} logged · ${s.f.time}` : taken === false ? `${title} marked not taken` : 'Saved';
    toast(msg, { label: 'Undo', run: () => queueWrite(tab.name, date, undo) });
  }

  /* ----------------------------------------------------------- events */
  // Week strip: drag it sideways. Right goes back a week, left goes forward one.
  // Up-and-down movement is left to the page (touch-action: pan-y in the styles).
  let drag = null, justDragged = false;
  const dragEl = () => $('.strip .days');
  document.addEventListener('pointerdown', (ev) => {
    drag = null; justDragged = false;
    if (!ev.isPrimary || (ev.pointerType === 'mouse' && ev.button !== 0) || state.sheet || state.pad) return;
    if (ev.target.closest && ev.target.closest('.strip .days')) drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, t: ev.timeStamp, dx: 0, on: false };
  });
  document.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if (!drag.on) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dx) <= Math.abs(dy)) { drag = null; return; }
      drag.on = true;
    }
    drag.dx = dx;
    const el = dragEl();
    if (!el) return;
    // follows the finger; drags stiffly when there is no week to go to
    const shown = canWeek(dx > 0 ? -1 : 1) ? dx : dx * 0.25;
    el.style.transition = 'none';
    el.style.transform = `translateX(${shown.toFixed(1)}px)`;
    el.style.opacity = String(Math.max(0.35, 1 - Math.abs(shown) / 320));
  });
  const endDrag = (ev, cancelled) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.on) return;
    // A mouse drag ends with a click on the row; a finger drag does not. Swallow that one click only.
    justDragged = ev.pointerType === 'mouse';
    const speed = Math.abs(d.dx) / Math.max(1, ev.timeStamp - d.t);
    const far = Math.abs(d.dx) > 56 || (Math.abs(d.dx) > 24 && speed > 0.45);
    if (!cancelled && far && goWeek(d.dx > 0 ? -1 : 1)) return;
    const el = dragEl();
    if (el) { el.style.transition = 'transform 0.2s ease, opacity 0.2s ease'; el.style.transform = ''; el.style.opacity = ''; }
  };
  document.addEventListener('pointerup', (ev) => endDrag(ev, false));
  document.addEventListener('pointercancel', (ev) => endDrag(ev, true));
  /* ------------------------------------------- reorder the dose cards */
  // Press and hold a card, then drag it up or down. Only the order on this phone
  // changes; nothing is sent to the sheet. A quick touch still scrolls or taps.
  const HOLD_MS = 380, HOLD_SLOP = 9;
  let hold = null, eatClick = false;
  const holdStop = () => { if (hold) { clearTimeout(hold.timer); hold = null; } };
  function holdStart(el, x, y, touch) {
    holdStop();
    if (lift || state.sheet || state.pad || el.parentNode.children.length < 2) return;
    hold = { el, x, y, touch, timer: setTimeout(() => { const h = hold; hold = null; if (h && h.el.isConnected) liftStart(h); }, HOLD_MS) };
  }
  function liftStart(h) {
    const el = h.el;
    lift = { el, cont: el.parentNode, touch: h.touch, y: h.y, startPage: h.y + window.scrollY, startTop: el.offsetTop, stale: false, raf: 0 };
    el.classList.add('lift');
    lift.cont.classList.add('sorting');
    const tick = () => { if (!lift) return; liftScroll(); lift.raf = requestAnimationFrame(tick); };
    lift.raf = requestAnimationFrame(tick);
  }
  // Slide a neighbour into the gap the dragged card left behind.
  function glide(el, from) {
    const d = from - el.offsetTop;
    if (!d) return;
    el.style.transition = 'none';
    el.style.transform = `translateY(${d}px)`;
    void el.offsetHeight;
    el.style.transition = 'transform 0.18s ease';
    el.style.transform = '';
  }
  function liftMove(y) {
    if (!lift) return;
    lift.y = y;
    const { el, cont } = lift;
    const first = cont.firstElementChild, last = cont.lastElementChild;
    // where the card should sit, kept inside its own list
    let top = lift.startTop + (y + window.scrollY - lift.startPage);
    top = Math.max(first.offsetTop - 14, Math.min(last.offsetTop + last.offsetHeight - el.offsetHeight + 14, top));
    const mid = top + el.offsetHeight / 2;
    for (;;) {
      const next = el.nextElementSibling, prev = el.previousElementSibling;
      if (next && mid > next.offsetTop + next.offsetHeight / 2) { const from = next.offsetTop; cont.insertBefore(next, el); glide(next, from); }
      else if (prev && mid < prev.offsetTop + prev.offsetHeight / 2) { const from = prev.offsetTop; cont.insertBefore(el, prev); glide(prev, from); }
      else break;
    }
    el.style.transform = `translateY(${(top - el.offsetTop).toFixed(1)}px)`;
  }
  // Near the top or bottom of the screen the page scrolls under the finger.
  function liftScroll() {
    const zone = 96, y = lift.y, bottom = window.innerHeight - 84;
    const push = y < zone ? -(zone - y) : y > bottom - zone ? y - (bottom - zone) : 0;
    if (!push) return;
    const before = window.scrollY;
    window.scrollBy(0, Math.max(-16, Math.min(16, push / 6)));
    if (window.scrollY !== before) liftMove(y);
  }
  function liftEnd(cancelled) {
    if (!lift) return;
    const l = lift;
    cancelAnimationFrame(l.raf);
    if (!cancelled) {
      // the cards of this list, in their new places, among all the peptides
      const names = [...l.cont.children].map((c) => c.dataset.tab), mine = new Set(names);
      let i = 0;
      const order = orderedTabs().map((t) => (mine.has(t.name) ? names[i++] : t.name));
      const changed = order.some((n, k) => n !== orderedTabs()[k].name);
      if (changed) { state.prefs.order = order; save(LS.prefs, state.prefs); }
    }
    l.el.style.transition = 'transform 0.18s ease';
    l.el.style.transform = '';
    l.el.classList.remove('lift');
    l.el.classList.add('drop');
    setTimeout(() => { lift = null; l.cont.classList.remove('sorting'); render(); }, cancelled ? 0 : 190);
  }
  document.addEventListener('touchstart', (ev) => {
    const el = ev.touches.length === 1 && ev.target.closest && ev.target.closest('.doses > .dose');
    if (el) holdStart(el, ev.touches[0].clientX, ev.touches[0].clientY, true); else { holdStop(); if (lift && lift.touch) liftEnd(false); }
  }, { passive: true });
  document.addEventListener('touchmove', (ev) => {
    const t = ev.touches[0];
    if (lift && lift.touch) { if (ev.cancelable) ev.preventDefault(); liftMove(t.clientY); return; }
    if (hold && (Math.abs(t.clientX - hold.x) > HOLD_SLOP || Math.abs(t.clientY - hold.y) > HOLD_SLOP)) holdStop();
  }, { passive: false });
  const touchDone = (ev, cancelled) => {
    holdStop();
    if (!lift || !lift.touch) return;
    if (ev.cancelable) ev.preventDefault(); // no tap on the card that was just set down
    liftEnd(cancelled);
  };
  document.addEventListener('touchend', (ev) => touchDone(ev, false), { passive: false });
  document.addEventListener('touchcancel', (ev) => touchDone(ev, true), { passive: false });
  // The same with a mouse, for the laptop.
  document.addEventListener('mousedown', (ev) => {
    eatClick = false;
    const el = ev.button === 0 && ev.target.closest && ev.target.closest('.doses > .dose');
    if (el && !(hold && hold.touch) && !(lift && lift.touch)) holdStart(el, ev.clientX, ev.clientY, false);
  });
  document.addEventListener('mousemove', (ev) => {
    if (lift && !lift.touch) { ev.preventDefault(); liftMove(ev.clientY); return; }
    if (hold && !hold.touch && (Math.abs(ev.clientX - hold.x) > HOLD_SLOP || Math.abs(ev.clientY - hold.y) > HOLD_SLOP)) holdStop();
  });
  document.addEventListener('mouseup', () => {
    if (hold && !hold.touch) holdStop();
    if (lift && !lift.touch) { eatClick = true; liftEnd(false); }
  });
  // A long press must not open the system menu or select the card's text.
  document.addEventListener('contextmenu', (ev) => { if (ev.target.closest && ev.target.closest('.doses > .dose')) ev.preventDefault(); });

  document.addEventListener('click', (ev) => {
    if (eatClick) { eatClick = false; ev.preventDefault(); return; }
    if (lift) { ev.preventDefault(); return; }
    if (justDragged && ev.target.closest('.strip')) { justDragged = false; ev.preventDefault(); return; }
    const el = ev.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const fn = actions[el.dataset.act];
    if (fn) { ev.preventDefault(); fn(el); }
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { if (state.pad) actions['pad-cancel'](); else if (state.sheet) closeSheet(); }
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches('div[role="button"]')) { ev.preventDefault(); ev.target.click(); }
  });
  document.addEventListener('input', (ev) => {
    const k = ev.target.dataset && ev.target.dataset.f;
    if (!k || !state.sheet || !state.sheet.f) return;
    state.sheet.f[k] = k === 'time' ? from24(ev.target.value) : ev.target.value;
  });
  document.addEventListener('input', (ev) => {
    const name = ev.target.dataset && ev.target.dataset.colorTab;
    if (!name || !isHex(ev.target.value)) return;
    setColor(name, ev.target.value);
    // The picker is still open: repaint around it. Rebuilding the settings panel would close it.
    const row = ev.target.closest('.c-custom'), hex = ev.target.value.toLowerCase();
    for (const el of [row, row.parentNode.querySelector('.c-row.on')]) if (el) el.setAttribute('style', tint(hex));
    $('em', row).textContent = hex.toUpperCase();
  });
  document.addEventListener('change', (ev) => {
    if (ev.target.dataset && ev.target.dataset.colorTab && state.sheet && state.sheet.type === 'settings') renderSheet();
  });
  document.addEventListener('touchstart', () => {}, { passive: true }); // lets :active styles fire on iOS
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !state.conn) return;
    const today = logicalToday();
    if (state.lastToday && state.lastToday !== today && state.date === state.lastToday) state.date = today;
    state.lastToday = today;
    if (Date.now() - state.syncedAt > 20000) sync(true); else flush();
  });
  window.addEventListener('online', () => sync(true));
  window.addEventListener('resize', () => { if (state.view === 'trends' && !state.sheet) render(); });

  /* ------------------------------------------------------------ start */
  async function start() {
    const cached = load(LS.cache, null);
    if (state.conn && cached && cached.data) { state.data = prep(cached.data); state.syncedAt = cached.at || 0; }
    state.lastToday = logicalToday();
    const fromHash = parseConn(location.hash);
    const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
    // In Safari the link stays in the address bar so "Add to Home Screen" carries
    // it into the installed app, which keeps its own separate storage.
    if (fromHash && standalone) history.replaceState(null, '', location.pathname);
    if (!standalone) keepLinkInAddress();
    render();
    if (fromHash && (!state.conn || state.conn.u !== fromHash.u || state.conn.k !== fromHash.k)) {
      try { await connect(fromHash, true); } catch (err) { if (!state.conn) { render(); const e = $('#conn-err'); if (e) e.textContent = err.api ? 'That connect link did not work. Make a fresh one from the sheet menu.' : connectFailText(err); } }
    } else if (state.conn) sync(!!state.data);
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }
  start();
})();
