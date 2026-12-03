// A small mock of the Apps Script environment, used to run src/Code.gs inside Node.
const vm = require('vm');
const fs = require('fs');
const path = require('path');

function tzParts(date, tz) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  });
  const o = {};
  f.formatToParts(date).forEach(p => { o[p.type] = p.value; });
  if (o.hour === '24') o.hour = '00';
  return o;
}

class Range {
  constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) {
        const v = (this.sheet.data[this.r - 1 + i] || [])[this.c - 1 + j];
        row.push(v === undefined ? '' : v);
      }
      out.push(row);
    }
    return out;
  }
  setValues(vals) {
    for (let i = 0; i < vals.length; i++) for (let j = 0; j < vals[i].length; j++) {
      const rr = this.r - 1 + i;
      this.sheet.data[rr] = this.sheet.data[rr] || [];
      let v = vals[i][j];
      const fmt = (this.sheet.fmt[rr] || [])[this.c - 1 + j];
      // Sheets converts date-like / number-like text unless the cell format is plain text
      if (fmt !== '@' && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) { this.sheet.autoConverted.push(v); v = new Date(v + 'T00:00:00Z'); }
      this.sheet.data[rr][this.c - 1 + j] = v;
    }
    return this;
  }
  setValue(v) { return this.setValues([[v]]); }
  setNumberFormat(f) { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this._fmt(i, j, f); return this; }
  setNumberFormats(fs_) { for (let i = 0; i < fs_.length; i++) for (let j = 0; j < fs_[i].length; j++) this._fmt(i, j, fs_[i][j]); return this; }
  _fmt(i, j, f) { const rr = this.r - 1 + i; this.sheet.fmt[rr] = this.sheet.fmt[rr] || []; this.sheet.fmt[rr][this.c - 1 + j] = f; }
  setFontWeight() { return this; }
}

class Sheet {
  constructor(name) { this.name = name; this.data = []; this.fmt = []; this.autoConverted = []; }
  getRange(r, c, nr = 1, nc = 1) { return new Range(this, r, c, nr, nc); }
  getLastRow() { let last = 0; this.data.forEach((row, i) => { if (row && row.some(v => v !== '' && v !== undefined)) last = i + 1; }); return last; }
  getDataRange() { const lr = this.getLastRow(); const lc = Math.max(0, ...this.data.map(r => (r || []).length)); return new Range(this, 1, 1, lr, lc); }
  deleteRow(r) { this.data.splice(r - 1, 1); this.fmt.splice(r - 1, 1); }
  setFrozenRows() {}
  setRightToLeft() {}
}

function createServer(opts = {}) {
  const sheets = {};
  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = new Sheet(n)),
    getSpreadsheetTimeZone: () => 'Europe/Bucharest',
    getUrl: () => 'https://docs.google.com/spreadsheets/d/TEST',
    getId: () => 'TEST'
  };
  // Script Properties. Tests use the made-up PIN '1234' unless opts.props says otherwise.
  const store = Object.assign({ ADMIN_PIN: '1234' }, opts.props || {});
  const cacheStore = {};
  const clock = { now: opts.now || new Date('2026-11-21T23:56:00Z') };

  class FakeDate extends Date {
    constructor(...a) { if (a.length === 0) super(clock.now.getTime()); else super(...a); }
    static now() { return clock.now.getTime(); }
  }

  const ctx = {
    console, Logger: { log: console.log }, Date: FakeDate, Math, JSON, Number, String, Object, Array, RegExp, Error,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, create: () => ss, openById: () => ss },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => store[k] || null, setProperty: (k, v) => { store[k] = v; } }) },
    CacheService: { getScriptCache: () => ({
      get: k => (cacheStore[k] === undefined ? null : cacheStore[k]),
      put: (k, v) => { cacheStore[k] = v; },
      remove: k => { delete cacheStore[k]; }
    }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    HtmlService: {
      XFrameOptionsMode: { ALLOWALL: 1 },
      createHtmlOutputFromFile: f => { const o = { f, setTitle() { return o; }, addMetaTag() { return o; }, setXFrameOptionsMode() { return o; } }; return o; }
    },
    Utilities: {
      getUuid: () => require('crypto').randomUUID(),
      formatDate: (d, tz, fmt) => {
        const p = tzParts(d, tz);
        if (fmt === 'yyyy-MM-dd') return `${p.year}-${p.month}-${p.day}`;
        if (fmt === 'yyyy-MM-dd HH:mm') return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
        if (fmt === 'H') return String(+p.hour);
        if (fmt === 'm') return String(+p.minute);
        throw new Error('fmt not mocked: ' + fmt);
      }
    }
  };
  vm.createContext(ctx);
  // Top-level const/let are not visible on the vm context, so they are turned into var (tests only)
  const src = fs.readFileSync(opts.codePath || path.join(__dirname, '..', 'src', 'Code.gs'), 'utf8').replace(/^const /gm, 'var ');
  vm.runInContext(src, ctx);
  return { ctx, sheets, clock, cacheStore, props: store };
}

module.exports = { createServer };
