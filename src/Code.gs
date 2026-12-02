/**
 * Laundry Booking
 * Google Apps Script web app. Data is stored in a Google Sheet.
 *
 * Files: Code.gs + Index.html + appsscript.json
 */

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const CONFIG = {
  TZ: 'Europe/Bucharest',     // Time zone of the residence
  OPEN_HOUR: 7,               // Opening time (07:00)
  CLOSE_HOUR: 23,             // Closing time (23:00)
  OFF_DAYS: [0],              // Days off: 0 = Sunday
  WEEKS_AHEAD: 2,             // Number of bookable weeks (current + next)
  WEEKLY_HOURS: 4,            // Weekly allowance per ROOM in hours (one 4h slot, or two 2h slots)
  MAX_PER_PERSON_WEEK: 1,     // Bookings per STUDENT (room + name) per week
  MIN_FLOOR: 0,               // Floor 0 = ground floor (rooms 001-044)
  MAX_FLOOR: 4,               // Floors 0..4 -> rooms 001-044, 101-144 ... 401-444
  ROOMS_PER_FLOOR: 44,
  SITE_PROPERTY: 'SITE_NAME', // Script property with the residence name shown under the title (optional)
  PIN_PROPERTY: 'ADMIN_PIN',  // Script property holding the first admin PIN (never put the PIN in code)
  SHEET_BOOKINGS: 'Bookings',
  SHEET_SETTINGS: 'Settings',
  FAIL_LIMIT_USER: 8,         // Failed attempts per room before a temporary lockout
  FAIL_LIMIT_ADMIN: 5,        // Failed admin PIN attempts before a temporary lockout
  LOCK_SECONDS: 600           // Lockout duration (10 minutes)
};

const ST_ACTIVE = 'Active';
const ST_CANCELLED = 'Cancelled';
const DOW_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const COL = { ID: 0, DATE: 1, DAY: 2, START: 3, END: 4, ROOM: 5, NAME: 6, CREATED: 7, STATUS: 8 };
const MSG_INVALID_ROOM = 'Invalid room number. Valid rooms: 001-044, 101-144, 201-244, 301-344, 401-444.';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isActive_(b) { return b.status === ST_ACTIVE; }

/** True while the booking has not finished yet. */
function isUpcoming_(b, now) {
  return b.date > now.today || (b.date === now.today && b.end * 60 > now.minutes);
}

/** True once a slot has started (it can no longer be booked or cancelled). */
function isPast_(date, startHour, now) {
  return date < now.today || (date === now.today && startHour * 60 <= now.minutes);
}

/** Current date and minutes-since-midnight in the residence time zone. */
function nowInfo_() {
  const d = new Date();
  return {
    today: Utilities.formatDate(d, CONFIG.TZ, 'yyyy-MM-dd'),
    minutes: Number(Utilities.formatDate(d, CONFIG.TZ, 'H')) * 60 + Number(Utilities.formatDate(d, CONFIG.TZ, 'm'))
  };
}

function floorCount_() { return CONFIG.MAX_FLOOR - CONFIG.MIN_FLOOR + 1; }

/** "2,2,4,4,2" -> [2,2,4,4,2] (index = floor). Missing or invalid entries use the fallback. */
function parseFloorHours_(raw, fallback) {
  const parts = String(raw == null ? '' : raw).split(',');
  const out = [];
  for (let i = 0; i < floorCount_(); i++) {
    const h = Number(String(parts[i] == null ? '' : parts[i]).trim());
    out.push(h === 2 || h === 4 ? h : fallback);
  }
  return out;
}

/** Floor number of a room: first digit of the 3-digit number (0 = ground floor). */
function floorOf_(room) { return +String(room).charAt(0); }

/** Each floor has its own laundry room, so bookings of different floors never affect each other. */
function sameFloor_(roomA, roomB) { return floorOf_(roomA) === floorOf_(roomB); }

/** Slot length (2 or 4 hours) that applies to a room, decided by its floor. */
function hoursForRoom_(settings, room) {
  return settings.floorHours[floorOf_(room) - CONFIG.MIN_FLOOR];
}

/** Start hours of the fixed slot grid: 2h -> 7,9,...,21 / 4h -> 7,11,15,19. */
function slotStarts_(hours) {
  const a = [];
  for (let h = CONFIG.OPEN_HOUR; h + hours <= CONFIG.CLOSE_HOUR; h += hours) a.push(h);
  return a;
}

function quotaText_(hours) {
  return hours === 4 ? 'one 4-hour slot per room per week' : 'two 2-hour slots per room per week, one per student';
}

function parseDate_(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return d;
}

function fmtDate_(d) { return d.toISOString().slice(0, 10); }

function addDays_(s, n) {
  const d = parseDate_(s);
  d.setUTCDate(d.getUTCDate() + n);
  return fmtDate_(d);
}

function dowOf_(s) { return parseDate_(s).getUTCDay(); }

/** Monday of the week containing the given date. */
function weekStart_(s) { return addDays_(s, -((dowOf_(s) + 6) % 7)); }

/** First bookable week: on Sunday (day off) the window starts tomorrow instead of the week that just ended. */
function baseWeekStart_(today) {
  return dowOf_(today) === 0 ? addDays_(today, 1) : weekStart_(today);
}

/** Converts Arabic-Indic and Persian digits to ASCII digits. */
function normalizeDigits_(s) {
  return String(s == null ? '' : s)
    .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
    .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); });
}

/** 5 -> "005" (rooms are always 3 digits; ground-floor rooms start with 0). */
function pad3_(n) { return ('000' + n).slice(-3); }

/** Restores leading zeros if a room cell was turned into a number by hand-editing the sheet. */
function padRoom_(s) { return /^\d{1,3}$/.test(s) ? pad3_(s) : s; }

function isValidRoom_(s) {
  s = String(s);
  if (!/^\d{3}$/.test(s)) return false;
  const floor = +s.charAt(0), n = +s.slice(1);
  return floor >= CONFIG.MIN_FLOOR && floor <= CONFIG.MAX_FLOOR && n >= 1 && n <= CONFIG.ROOMS_PER_FLOOR;
}

function cleanName_(v) {
  let s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^[=+\-@'"]+/, '').trim();   // Prevent formula injection in Google Sheets
  return s.slice(0, 40);
}

/**
 * Key used to compare names: case-insensitive, and tolerant of Arabic diacritics,
 * tatweel, alef variants, alef maksura and teh marbuta.
 */
function nameKey_(s) {
  return cleanName_(s).toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .replace(/\u0629/g, '\u0647')
    .replace(/\s+/g, ' ');
}

/**
 * Parses the blocked-rooms text: single rooms or ranges (101-110),
 * separated by commas (Latin or Arabic), semicolons, spaces or new lines.
 * Returns { set: {room: true}, invalid: [ignored tokens] }.
 */
function parseBlocked_(raw) {
  const set = {};
  const invalid = [];
  const text = normalizeDigits_(raw)
    .replace(/[\u060C\u061B;]/g, ',')
    .replace(/\s*[-\u2013\u2014]\s*/g, '-');
  text.split(/[\s,]+/).forEach(function (tok) {
    if (!tok) return;
    const m = /^(\d{3})-(\d{3})$/.exec(tok);
    if (m) {
      const a = +m[1], b = +m[2];
      let any = false;
      for (let n = Math.min(a, b); n <= Math.max(a, b); n++) {
        const key = pad3_(n);   // keep leading zeros: 5 -> "005"
        if (isValidRoom_(key)) { set[key] = true; any = true; }
      }
      if (!any) invalid.push(tok);
      return;
    }
    if (isValidRoom_(tok)) set[tok] = true;
    else invalid.push(tok);
  });
  return { set: set, invalid: invalid };
}

// ---------------------------------------------------------------------------
// Locking and abuse protection
// ---------------------------------------------------------------------------

/** Serializes writes so two people cannot book the same slot at the same time. */
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e) { return fail_('The server is busy. Please try again in a moment.'); }
  try { return fn(); } finally { lock.releaseLock(); }
}

function isLocked_(key, max) {
  const v = CacheService.getScriptCache().get(key);
  return !!v && Number(v) >= max;
}

function addFail_(key) {
  const c = CacheService.getScriptCache();
  c.put(key, String(Number(c.get(key) || 0) + 1), CONFIG.LOCK_SECONDS);
}

function clearFails_(key) { CacheService.getScriptCache().remove(key); }

function tooManyMsg_() { return 'Too many failed attempts. Try again in ' + (CONFIG.LOCK_SECONDS / 60) + ' minutes.'; }

/** Standard error response. refresh = true tells the UI to reload the schedule. */
function fail_(msg, refresh) { return { ok: false, error: msg, refresh: !!refresh }; }

function safe_(fn) {
  try { return fn(); } catch (e) {
    console.error(e && e.stack ? e.stack : e);
    return fail_('Something went wrong. Please try again.');
  }
}
