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
  WEEKS_AHEAD: 1,             // Number of bookable weeks (1 = one week; the next one opens on Sunday)
  WEEKLY_HOURS: 4,            // Weekly allowance per ROOM in hours (one 4h slot, or two 2h slots)
  MAX_PER_PERSON_WEEK: 1,     // Bookings per STUDENT (room + name) per week
  MIN_FLOOR: 0,               // Floor 0 = ground floor (rooms 001-044)
  MAX_FLOOR: 4,               // Floors 0..4 -> rooms 001-044, 101-144 ... 401-444
  ROOMS_PER_FLOOR: 44,
  SITE_PROPERTY: 'SITE_NAME', // Script property with the residence name shown under the title (optional)
  PIN_PROPERTY: 'ADMIN_PIN',  // Script property holding the first admin PIN (never put the PIN in code)
  SHEET_BOOKINGS: 'Bookings',
  SHEET_SETTINGS: 'Settings',
  SHEET_RESIDENTS: 'Residents',
  RESIDENTS_PER_ROOM: 2,      // Registered names per room (the sheet can be edited to exceed it)
  FAIL_LIMIT_USER: 8,         // Failed attempts per room before a temporary lockout
  FAIL_LIMIT_ADMIN: 5,        // Failed admin PIN attempts before a temporary lockout
  LOCK_SECONDS: 600           // Lockout duration (10 minutes)
};

const ST_ACTIVE = 'Active';
const ST_CANCELLED = 'Cancelled';
const DOW_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const COL = { ID: 0, DATE: 1, DAY: 2, START: 3, END: 4, ROOM: 5, NAME: 6, CREATED: 7, STATUS: 8 };
const RES_COL = { ID: 0, ROOM: 1, NAME: 2, REGISTERED: 3, SOURCE: 4 };
const SRC_STUDENT = 'student';
const SRC_ADMIN = 'admin';
const MSG_INVALID_ROOM = 'Invalid room number. Valid rooms: 001-044, 101-144, 201-244, 301-344, 401-444.';

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle(siteName_() ? 'Laundry Booking \u00B7 ' + siteName_() : 'Laundry Booking')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** Run once manually from the editor: grants permissions and creates the sheets. */
function setupSheets() {
  getBookingsSheet_();
  getSettingsSheet_();
  getResidentsSheet_();
  Logger.log('Ready: ' + getSS_().getUrl());
}

// ---------------------------------------------------------------------------
// Public API (called from the browser via google.script.run)
// ---------------------------------------------------------------------------

/**
 * Schedule for the bookable weeks: { room } (optional).
 * Each floor has its own laundry room and its own slot length, so the slot grid (and which slots are
 * taken) depends on the room's floor: only bookings of that floor are shown.
 * Without a room the weeks/days are returned with empty slot lists (needsRoom = true).
 */
function getSchedule(req) {
  return safe_(function () {
    req = req || {};
    const room = normalizeDigits_(req.room).trim();
    if (room && !isValidRoom_(room)) return fail_(MSG_INVALID_ROOM);
    const out = buildSchedule_(room || null);
    out.site = siteName_();
    return out;
  });
}

/**
 * Book a slot: { room, name, date: 'yyyy-MM-dd', start: hour, confirmRegistration? }
 * The name must be registered for the room. A new student who can still register gets
 * { ok: false, needsConfirmation: true, room, name } (nothing is saved) until confirmRegistration is true.
 */
function bookSlot(req) {
  return safe_(function () {
    req = req || {};
    const room = normalizeDigits_(req.room).trim();
    const name = cleanName_(req.name);
    const date = String(req.date || '');
    const start = Number(req.start);

    if (!isValidRoom_(room)) return fail_(MSG_INVALID_ROOM);
    if (name.length < 2) return fail_('Please enter your name (at least 2 characters).');
    if (!parseDate_(date)) return fail_('Invalid date.', true);

    return withLock_(function () {
      const settings = readSettings_();
      const hours = hoursForRoom_(settings, room);   // slot length of this room's floor

      if (parseBlocked_(settings.blockedRaw).set[room]) {
        return fail_('Sorry, this room is not allowed to book laundry slots.');
      }

      const now = nowInfo_();
      const ws0 = baseWeekStart_(now.today);
      const windowEnd = addDays_(ws0, 7 * CONFIG.WEEKS_AHEAD);
      if (date < ws0 || date >= windowEnd) return fail_('This date is outside the booking window.', true);
      if (CONFIG.OFF_DAYS.indexOf(dowOf_(date)) >= 0) return fail_('Sunday is a day off. Bookings are not available.', true);
      if (slotStarts_(hours).indexOf(start) < 0) return fail_('This slot does not match the slot length of your floor (' + hours + ' hours). The schedule has been refreshed.', true);
      if (isPast_(date, start, now)) return fail_('This slot has already started or ended.', true);

      const end = start + hours;
      const active = readBookings_().filter(isActive_);

      // Overlap check. Every floor has its own laundry room, so only bookings of the SAME floor can clash
      // (this also covers bookings made earlier under a different slot length).
      if (active.some(function (b) { return sameFloor_(b.room, room) && b.date === date && b.start < end && b.end > start; })) {
        return fail_('This slot was just booked by someone else. Please choose another one.', true);
      }

      // Weekly limits (Monday-based weeks):
      //  - room limit: WEEKLY_HOURS hours per room (one 4h slot, or two 2h slots)
      //  - student limit: MAX_PER_PERSON_WEEK booking(s) per person; a person is identified by room + name
      const wk = weekStart_(date);
      const roomWeek = active.filter(function (b) { return b.room === room && weekStart_(b.date) === wk; });
      const used = roomWeek.reduce(function (sum, b) { return sum + (b.end - b.start); }, 0);
      const personKey = nameKey_(name);
      const personCount = roomWeek.filter(function (b) { return nameKey_(b.name) === personKey; }).length;
      const roomMsg = 'Room ' + room + ' has already used its weekly allowance (' + quotaText_(hours) + ').';

      if (personCount >= CONFIG.MAX_PER_PERSON_WEEK) {
        return fail_(hours === 4
          ? roomMsg
          : 'You have already booked a slot this week. Each student can book one slot per week.');
      }
      if (used + hours > CONFIG.WEEKLY_HOURS) return fail_(roomMsg);

      // Resident check comes last, so nobody confirms a registration for a slot that cannot be booked.
      // No lockout here: anyone could lock a room out by failing on purpose.
      const residents = readResidents_();
      const resident = findResident_(residents, room, name);
      if (!resident) {
        if (settings.registration !== 'open' || residentsOfRoom_(residents, room).length >= CONFIG.RESIDENTS_PER_ROOM) {
          return fail_(notRegisteredMsg_(room));
        }
        if (!isFullName_(name)) return fail_('Please enter your full name (first and last name).');
        if (req.confirmRegistration !== true) return { ok: false, needsConfirmation: true, room: room, name: name };
        addResident_(room, name, SRC_STUDENT);   // only reached when every booking check has passed
      }
      const bookedName = resident ? resident.name : name;

      const sh = getBookingsSheet_();
      const row = sh.getLastRow() + 1;
      const rng = sh.getRange(row, 1, 1, 9);
      // Text format keeps dates/room numbers from being auto-converted by Sheets
      rng.setNumberFormats([['@', '@', '@', '0', '0', '@', '@', '@', '@']]);
      rng.setValues([[
        newId_(),
        date,
        DOW_EN[dowOf_(date)],
        start,
        end,
        room,
        bookedName,
        Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyy-MM-dd HH:mm'),
        ST_ACTIVE
      ]]);

      return {
        ok: true,
        booking: { date: date, dow: dowOf_(date), start: start, end: end, room: room },
        schedule: buildSchedule_(room)
      };
    });
  });
}

/** Upcoming bookings of a registered resident: { room, name } */
function getMyBookings(req) {
  return safe_(function () {
    req = req || {};
    const room = normalizeDigits_(req.room).trim();
    const name = cleanName_(req.name);
    if (!isValidRoom_(room)) return fail_('Invalid room number.');
    if (name.length < 2) return fail_('Please enter your name.');
    if (isLocked_('f_room_' + room, CONFIG.FAIL_LIMIT_USER)) return fail_(tooManyMsg_());

    const now = nowInfo_();
    const residents = readResidents_();
    if (!findResident_(residents, room, name)) {
      // Count a failed attempt only when the room has names that could be guessed
      if (residentsOfRoom_(residents, room).length) addFail_('f_room_' + room);
      return fail_(notRegisteredMsg_(room));
    }
    clearFails_('f_room_' + room);
    const mine = readBookings_().filter(function (b) {
      return isActive_(b) && b.room === room && nameKey_(b.name) === nameKey_(name) && isUpcoming_(b, now);
    });

    return { ok: true, bookings: mine.map(function (b) { return publicBooking_(b, now); }) };
  });
}

/** Cancel a booking: { id, room, name } - a registered resident whose room and name match the booking. */
function cancelMyBooking(req) {
  return safe_(function () {
    req = req || {};
    const room = normalizeDigits_(req.room).trim();
    const name = cleanName_(req.name);
    const id = String(req.id || '');
    if (isLocked_('f_room_' + room, CONFIG.FAIL_LIMIT_USER)) return fail_(tooManyMsg_());

    return withLock_(function () {
      const residents = readResidents_();
      if (!findResident_(residents, room, name)) {
        if (residentsOfRoom_(residents, room).length) addFail_('f_room_' + room);
        return fail_(notRegisteredMsg_(room));
      }
      const now = nowInfo_();
      const b = readBookings_().filter(function (x) { return isActive_(x) && x.id === id; })[0];
      if (!b) return fail_('This booking does not exist or was already cancelled.');
      if (b.room !== room || nameKey_(b.name) !== nameKey_(name)) {
        addFail_('f_room_' + room);
        return fail_('Room number or name does not match this booking.');
      }
      if (isPast_(b.date, b.start, now)) return fail_('A slot that has started or ended cannot be cancelled.');
      setBookingStatus_(b.row, ST_CANCELLED);
      clearFails_('f_room_' + room);

      const mine = readBookings_().filter(function (x) {
        return isActive_(x) && x.room === room && nameKey_(x.name) === nameKey_(name) && isUpcoming_(x, now);
      });
      return {
        ok: true,
        bookings: mine.map(function (x) { return publicBooking_(x, now); })
      };
    });
  });
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

function adminLogin(pin) {
  return safe_(function () {
    const g = adminGuard_(pin);
    if (g) return g;
    return withLock_(function () { return adminState_(pin); });   // may write missing resident IDs
  });
}

/**
 * { pin, floorHours: [h0, h1, h2, h3, h4], blockedRaw: 'text listing the blocked rooms', registration? }
 * floorHours[i] = slot length (2 or 4 hours) for floor i (floor 0 = rooms 001-044).
 * registration = 'open' or 'closed'; when omitted the current mode is kept.
 */
function adminSaveSettings(req) {
  return safe_(function () {
    req = req || {};
    const g = adminGuard_(req.pin);
    if (g) return g;
    const floors = floorCount_();
    const fh = Array.isArray(req.floorHours) ? req.floorHours.map(Number) : [];
    if (fh.length !== floors || fh.some(function (h) { return h !== 2 && h !== 4; })) {
      return fail_('Please choose a slot length (2 or 4 hours) for every floor.');
    }
    const raw = String(req.blockedRaw == null ? '' : req.blockedRaw).slice(0, 4000);
    const parsed = parseBlocked_(raw);
    const reg = req.registration;
    if (reg != null && reg !== 'open' && reg !== 'closed') return fail_('Registration must be open or closed.');

    return withLock_(function () {
      writeSetting_('floorHours', fh.join(','));
      writeSetting_('blockedRaw', raw);
      if (reg != null) writeSetting_('registration', reg);
      const st = adminState_(req.pin);
      st.blockedCount = Object.keys(parsed.set).length;
      st.ignored = parsed.invalid;
      return st;
    });
  });
}

/** { pin, id } */
function adminCancel(req) {
  return safe_(function () {
    req = req || {};
    const g = adminGuard_(req.pin);
    if (g) return g;
    return withLock_(function () {
      const b = readBookings_().filter(function (x) { return isActive_(x) && x.id === String(req.id || ''); })[0];
      if (!b) return fail_('This booking does not exist or was already cancelled.');
      setBookingStatus_(b.row, ST_CANCELLED);
      return adminState_(req.pin);
    });
  });
}

/** { pin, room, name } */
function adminAddResident(req) {
  return safe_(function () {
    req = req || {};
    const g = adminGuard_(req.pin);
    if (g) return g;
    return withLock_(function () {
      const v = checkResident_(req, readResidents_(), null);
      if (v.error) return fail_(v.error);
      addResident_(v.room, v.name, SRC_ADMIN);
      return adminState_(req.pin);
    });
  });
}

/**
 * { pin, id, room, name }. The resident's upcoming bookings follow the change on the same floor and are
 * cancelled on a move to another floor (another laundry room). Returns the counts as moved / cancelled.
 */
function adminUpdateResident(req) {
  return safe_(function () {
    req = req || {};
    const g = adminGuard_(req.pin);
    if (g) return g;
    return withLock_(function () {
      ensureResidentIds_();
      const residents = readResidents_();
      const old = residentById_(residents, req.id);
      if (!old) return fail_('This resident does not exist or was already deleted.');
      const v = checkResident_(req, residents, old);
      if (v.error) return fail_(v.error);
      setResident_(old.row, v.room, v.name);

      let moved = 0, cancelled = 0;
      if (v.room !== old.room || v.name !== old.name) {
        const now = nowInfo_();
        readBookings_().filter(function (b) {
          return isActive_(b) && isUpcoming_(b, now) && b.room === old.room && nameKey_(b.name) === nameKey_(old.name);
        }).forEach(function (b) {
          if (sameFloor_(old.room, v.room)) { setBookingResident_(b.row, v.room, v.name); moved++; }
          else { setBookingStatus_(b.row, ST_CANCELLED); cancelled++; }
        });
      }
      const st = adminState_(req.pin);
      st.moved = moved;
      st.cancelled = cancelled;
      return st;
    });
  });
}

/** { pin, id }. The resident's bookings are kept; they can be cancelled from the bookings list. */
function adminDeleteResident(req) {
  return safe_(function () {
    req = req || {};
    const g = adminGuard_(req.pin);
    if (g) return g;
    return withLock_(function () {
      ensureResidentIds_();
      const r = residentById_(readResidents_(), req.id);
      if (!r) return fail_('This resident does not exist or was already deleted.');
      getResidentsSheet_().deleteRow(r.row);
      return adminState_(req.pin);
    });
  });
}

/** Validates a resident entered in the panel. old = the entry being edited, or null when adding. */
function checkResident_(req, residents, old) {
  const room = normalizeDigits_(req.room).trim();
  const name = cleanName_(req.name);
  if (!isValidRoom_(room)) return { error: MSG_INVALID_ROOM };
  if (name.length < 2) return { error: 'Please enter a name (at least 2 characters).' };
  const others = residentsOfRoom_(residents, room).filter(function (r) { return !old || r.row !== old.row; });
  if (findResident_(others, room, name)) return { error: 'This name is already registered for room ' + room + '.' };
  if ((!old || old.room !== room) && others.length >= CONFIG.RESIDENTS_PER_ROOM) {
    return { error: 'Room ' + room + ' already has ' + CONFIG.RESIDENTS_PER_ROOM + ' registered names.' };
  }
  return { room: room, name: name };
}

/** { pin, newPin } */
function adminChangePin(req) {
  return safe_(function () {
    req = req || {};
    const g = adminGuard_(req.pin);
    if (g) return g;
    const np = String(req.newPin || '').trim();
    if (!/^[A-Za-z0-9]{4,12}$/.test(np)) return fail_('The new PIN must be 4-12 characters (letters or digits).');
    return withLock_(function () {
      writeSetting_('adminPin', np);
      return adminState_(np);
    });
  });
}

/** Everything the panel shows. Call it inside withLock_. */
function adminState_(pin) {
  ensureResidentIds_();
  const s = readSettings_();
  const residents = readResidents_()
    .sort(function (a, b) { return a.room === b.room ? a.row - b.row : (a.room < b.room ? -1 : 1); })
    .map(function (r) { return { id: r.id, room: r.room, name: r.name, registered: r.registered, source: r.source }; });
  const now = nowInfo_();
  const list = readBookings_()
    .filter(function (b) { return isActive_(b) && isUpcoming_(b, now); })
    .sort(function (a, b) { return a.date === b.date ? a.start - b.start : (a.date < b.date ? -1 : 1); })
    .map(function (b) {
      return {
        id: b.id, date: b.date, dow: dowOf_(b.date), start: b.start, end: b.end,
        room: b.room, name: b.name, canCancel: true
      };
    });
  return {
    ok: true,
    pin: pin,
    settings: { floorHours: s.floorHours, blockedRaw: s.blockedRaw, registration: s.registration },
    residents: residents,   // only ever sent to an authenticated admin
    bookings: list
  };
}

/** Returns null when the PIN is correct, otherwise an error response. */
function adminGuard_(pin) {
  if (isLocked_('f_admin', CONFIG.FAIL_LIMIT_ADMIN)) return fail_(tooManyMsg_());
  const current = readSettings_().adminPin;
  if (!current) {
    return fail_('The admin PIN is not set up yet. In the Apps Script editor, add the script property ' + CONFIG.PIN_PROPERTY + '.');
  }
  if (String(pin == null ? '' : pin) === current) {
    clearFails_('f_admin');
    return null;
  }
  addFail_('f_admin');
  return fail_('Incorrect admin PIN.');
}

// ---------------------------------------------------------------------------
// Schedule builder
// ---------------------------------------------------------------------------

/** room = null -> weeks and days only (no slots); otherwise the grid for the room's floor. */
function buildSchedule_(room) {
  const settings = readSettings_();
  const hours = room ? hoursForRoom_(settings, room) : null;
  const active = readBookings_().filter(isActive_);
  const now = nowInfo_();
  const starts = hours ? slotStarts_(hours) : [];
  const ws0 = baseWeekStart_(now.today);
  const weeks = [];

  for (let w = 0; w < CONFIG.WEEKS_AHEAD; w++) {
    const ws = addDays_(ws0, 7 * w);
    const days = [];
    for (let i = 0; i < 7; i++) {
      const date = addDays_(ws, i);
      const dow = dowOf_(date);
      if (CONFIG.OFF_DAYS.indexOf(dow) >= 0) continue;
      // Only the bookings of the room's own floor (each floor has its own laundry room)
      const dayBookings = !room ? [] : active.filter(function (b) { return b.date === date && sameFloor_(b.room, room); });
      const slots = starts.map(function (s) {
        const e = s + hours;
        const hit = dayBookings.filter(function (b) { return b.start < e && b.end > s; })[0];
        let status = 'free';
        if (isPast_(date, s, now)) status = 'past';
        else if (hit) status = 'taken';
        return { start: s, end: e, status: status, room: hit ? hit.room : null };
      });
      days.push({ date: date, dow: dow, isToday: date === now.today, slots: slots });
    }
    weeks.push({ start: ws, end: addDays_(ws, 5), days: days });
  }

  // Note: the blocked-rooms list and booker names are never sent to the browser
  return {
    ok: true,
    needsRoom: !room,
    room: room || null,
    slotHours: hours,                                // slot length of the room's floor (null without a room)
    roomLimit: hours ? CONFIG.WEEKLY_HOURS / hours : null,   // bookings per room per week
    personLimit: CONFIG.MAX_PER_PERSON_WEEK,         // bookings per student per week
    openHour: CONFIG.OPEN_HOUR,
    closeHour: CONFIG.CLOSE_HOUR,
    today: now.today,
    weeks: weeks
  };
}

function publicBooking_(b, now) {
  return {
    id: b.id, date: b.date, dow: dowOf_(b.date), start: b.start, end: b.end,
    canCancel: !isPast_(b.date, b.start, now)
  };
}

// ---------------------------------------------------------------------------
// Storage (Google Sheets)
// ---------------------------------------------------------------------------

function getSS_() {
  let ss = null;
  try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { ss = null; }
  if (ss) return ss;
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('SS_ID');
  if (id) {
    try { return SpreadsheetApp.openById(id); } catch (e) { /* fall through and create a new one */ }
  }
  ss = SpreadsheetApp.create('Laundry Booking');
  props.setProperty('SS_ID', ss.getId());
  return ss;
}

function getBookingsSheet_() {
  const ss = getSS_();
  let sh = ss.getSheetByName(CONFIG.SHEET_BOOKINGS);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.SHEET_BOOKINGS);
    sh.getRange(1, 1, 1, 9).setValues([['ID', 'Date', 'Day', 'From (hour)', 'To (hour)', 'Room', 'Name', 'Booked at', 'Status']]);
    sh.getRange(1, 1, 1, 9).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function getSettingsSheet_() {
  const ss = getSS_();
  let sh = ss.getSheetByName(CONFIG.SHEET_SETTINGS);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.SHEET_SETTINGS);
    sh.getRange(1, 1, 1, 3).setValues([['Key', 'Value', 'Description']]);
    sh.getRange(1, 1, 1, 3).setFontWeight('bold');
    const rows = [
      ['floorHours', '2,2,2,2,2', 'Slot length (2 or 4 hours) for floors 0,1,2,3,4 in order (floor 0 = rooms 001-044). Edit from the admin panel.'],
      ['slotHours', '2', 'Fallback slot length (2 or 4) for a floor that has no valid entry in floorHours'],
      ['blockedRaw', '', 'Rooms not allowed to book. Separate with commas or new lines; ranges like 101-110 are allowed.'],
      ['adminPin', '', 'Admin panel PIN. Empty = use the ' + CONFIG.PIN_PROPERTY + ' script property. Set from the admin panel.'],
      ['registration', 'open', 'open = new students register at their first booking; closed = only the admin adds names.']
    ];
    sh.getRange(2, 1, rows.length, 3).setNumberFormat('@').setValues(rows);
    sh.setFrozenRows(1);
  }
  return sh;
}

function readSettings_() {
  const vals = getSettingsSheet_().getDataRange().getValues();
  const map = {};
  for (let i = 1; i < vals.length; i++) map[String(vals[i][0]).trim()] = vals[i][1];
  const fallback = Number(map.slotHours) === 4 ? 4 : 2;
  return {
    floorHours: parseFloorHours_(map.floorHours, fallback),
    blockedRaw: map.blockedRaw == null ? '' : String(map.blockedRaw),
    adminPin: map.adminPin == null || String(map.adminPin) === '' ? propertyPin_() : String(map.adminPin),
    registration: String(map.registration == null ? '' : map.registration).trim().toLowerCase() === 'closed' ? 'closed' : 'open'
  };
}

/** Residence name from Script Properties (kept out of the public code). '' when not set. */
function siteName_() {
  const v = PropertiesService.getScriptProperties().getProperty(CONFIG.SITE_PROPERTY);
  return v == null ? '' : String(v).trim().slice(0, 40);
}

/** The first admin PIN, kept in Script Properties (outside the code and the sheet). '' when not set. */
function propertyPin_() {
  const v = PropertiesService.getScriptProperties().getProperty(CONFIG.PIN_PROPERTY);
  return v == null ? '' : String(v).trim();
}

function writeSetting_(key, value) {
  const sh = getSettingsSheet_();
  const last = sh.getLastRow();
  const keys = last > 0 ? sh.getRange(1, 1, last, 1).getValues() : [];
  for (let i = 1; i < keys.length; i++) {
    if (String(keys[i][0]).trim() === key) {
      sh.getRange(i + 1, 2).setNumberFormat('@').setValue(String(value));
      return;
    }
  }
  const r = last + 1;
  sh.getRange(r, 1, 1, 2).setNumberFormat('@').setValues([[key, String(value)]]);
}

function readBookings_() {
  const sh = getBookingsSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const tz = getSS_().getSpreadsheetTimeZone();
  const vals = sh.getRange(2, 1, last - 1, 9).getValues();
  const out = [];
  for (let i = 0; i < vals.length; i++) {
    const r = vals[i];
    if (!r[COL.ID]) continue;
    out.push({
      row: i + 2,
      id: String(r[COL.ID]),
      // If someone edited a date cell by hand, Sheets may have converted it to a Date object
      date: r[COL.DATE] instanceof Date ? Utilities.formatDate(r[COL.DATE], tz, 'yyyy-MM-dd') : String(r[COL.DATE]).trim(),
      start: Number(r[COL.START]),
      end: Number(r[COL.END]),
      room: padRoom_(String(r[COL.ROOM]).trim()),
      name: String(r[COL.NAME]),
      status: String(r[COL.STATUS]).trim()
    });
  }
  return out;
}

function setBookingStatus_(row, status) {
  getBookingsSheet_().getRange(row, COL.STATUS + 1).setNumberFormat('@').setValue(status);
}

function getResidentsSheet_() {
  const ss = getSS_();
  let sh = ss.getSheetByName(CONFIG.SHEET_RESIDENTS);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.SHEET_RESIDENTS);
    sh.getRange(1, 1, 1, 5).setValues([['ID', 'Room', 'Name', 'Registered', 'Source']]);
    sh.getRange(1, 1, 1, 5).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

/** The admin may paste a roster into the sheet, so IDs and dates can be missing. */
function readResidents_() {
  const sh = getResidentsSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const tz = getSS_().getSpreadsheetTimeZone();
  const vals = sh.getRange(2, 1, last - 1, 5).getValues();
  const out = [];
  for (let i = 0; i < vals.length; i++) {
    const r = vals[i];
    const room = padRoom_(normalizeDigits_(r[RES_COL.ROOM]).trim());
    const name = cleanName_(r[RES_COL.NAME]);
    if (!isValidRoom_(room) || !name) continue;
    const reg = r[RES_COL.REGISTERED];
    out.push({
      row: i + 2,
      id: String(r[RES_COL.ID]).trim(),
      room: room,
      name: name,
      registered: reg instanceof Date ? Utilities.formatDate(reg, tz, 'yyyy-MM-dd HH:mm') : String(reg).trim(),
      source: String(r[RES_COL.SOURCE]).trim() === SRC_STUDENT ? SRC_STUDENT : SRC_ADMIN
    });
  }
  return out;
}

function addResident_(room, name, source) {
  const sh = getResidentsSheet_();
  const rng = sh.getRange(sh.getLastRow() + 1, 1, 1, 5);
  rng.setNumberFormat('@');
  rng.setValues([[newId_(), room, name, Utilities.formatDate(new Date(), CONFIG.TZ, 'yyyy-MM-dd HH:mm'), source]]);
}

/** Gives rows pasted into the sheet (or copied, so duplicated) their own ID, so the panel can edit them. */
function ensureResidentIds_() {
  const seen = {};
  readResidents_().forEach(function (r) {
    let id = r.id;
    if (!id || seen[id]) {
      id = newId_();
      getResidentsSheet_().getRange(r.row, RES_COL.ID + 1).setNumberFormat('@').setValue(id);
    }
    seen[id] = true;
  });
}

function setResident_(row, room, name) {
  getResidentsSheet_().getRange(row, RES_COL.ROOM + 1, 1, 2).setNumberFormat('@').setValues([[room, name]]);
}

function setBookingResident_(row, room, name) {
  getBookingsSheet_().getRange(row, COL.ROOM + 1, 1, 2).setNumberFormat('@').setValues([[room, name]]);
}

function newId_() { return Utilities.getUuid().replace(/-/g, '').slice(0, 8); }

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

/** First bookable week: on Sunday (day off) the coming week opens instead of the week that just ended. */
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
 * tatweel, alef variants, alef maksura and teh marbuta. Word order does not matter.
 */
function nameKey_(s) {
  return cleanName_(s).toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .replace(/\u0629/g, '\u0647')
    .split(/\s+/).filter(Boolean).sort().join(' ');
}

function residentsOfRoom_(residents, room) {
  return residents.filter(function (r) { return r.room === room; });
}

/** The registered resident of a room matching a typed name, or null. */
function findResident_(residents, room, name) {
  const key = nameKey_(name);
  return residentsOfRoom_(residents, room).filter(function (r) { return nameKey_(r.name) === key; })[0] || null;
}

/** Required when a student registers: at least a first and a last name. */
function isFullName_(name) { return nameKey_(name).split(' ').length >= 2; }

/** The same refusal for a full room, closed registration and a wrong name; registered names stay private. */
function notRegisteredMsg_(room) {
  return 'This name is not registered for room ' + room + '. Check the spelling of your full name, or ask the admin.';
}

function residentById_(residents, id) {
  return residents.filter(function (r) { return r.id === String(id || ''); })[0] || null;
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
