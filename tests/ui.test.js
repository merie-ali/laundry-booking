const { chromium } = require('playwright');
const { createServer } = require('./gas-mock');
const path = require('path');
const assert = require('assert');

(async () => {
  const srv = createServer();
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'en' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/fonts\.g|ERR_|net::/.test(m.text())) errors.push('console: ' + m.text()); });

  await page.exposeFunction('__srv', (fn, args) => {
    const r = srv.ctx[fn](...args);
    return JSON.parse(JSON.stringify(r));
  });
  await page.addInitScript(() => {
    function makeRun() {
      let ok, fail;
      const o = { withSuccessHandler(f) { ok = f; return px; }, withFailureHandler(f) { fail = f; return px; } };
      const px = new Proxy(o, { get(t, k) { if (k in t) return t[k]; return (...a) => { window.__srv(k, a).then(r => ok && ok(r)).catch(e => fail && fail(e)); }; } });
      return px;
    }
    window.google = { script: {} };
    Object.defineProperty(window.google.script, 'run', { get: makeRun });
  });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());

  const SHOTS = path.join(__dirname, 'shots');   // git-ignored
  require('fs').mkdirSync(SHOTS, { recursive: true });
  const shot = n => page.screenshot({ path: path.join(SHOTS, n + '.png') });
  const ok = (n) => console.log('  ✓', n);

  await page.goto('file://' + path.resolve(__dirname, '..', 'src', 'Index.html'));
  await page.waitForSelector('#days .day');   // no saved room: weeks and days appear, slots wait for a room

  const AR = /[\u0600-\u06FF]/;
  const noArabic = async (where) => { const txt = await page.evaluate(() => document.body.innerText); assert.ok(!AR.test(txt), where + ' still has Arabic: ' + (txt.match(/.{0,20}[\u0600-\u06FF]+.{0,20}/) || [''])[0]); };
  assert.equal(await page.evaluate(() => document.documentElement.dir), 'ltr');
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
  ok('document is lang=en dir=ltr');
  assert.equal(await page.locator('#weeks .seg-btn b').first().innerText(), 'Next week');
  assert.equal(await page.locator('#weeks .seg-btn').count(), 1);
  assert.match(await page.locator('#info').innerText(), /next week opens on Sunday/);
  ok('Sunday: only the coming week is shown, labelled "Next week"');
  await noArabic('home');

  // 1) no room yet: weeks and days are shown, slots wait for the room number
  assert.equal(await page.locator('#slots .slot').count(), 0);
  assert.match(await page.locator('#slots .empty').innerText(), /Enter your room number/);
  assert.match(await page.locator('#roomNote').innerText(), /Enter your 3-digit room number/);
  assert.equal(await page.locator('#days .day').count(), 6);
  assert.equal(await page.locator('#days .pip:visible').count(), 0);
  assert.equal(await page.locator('.day.on b').innerText(), '23');
  assert.match(await page.locator('#info').innerText(), /depend on your floor/);
  ok('before a room is entered: 6 days, no slots, prompt shown'); await shot('1-home-no-room'); await noArabic('home without room');

  // 2) typing the room (Arabic digits + junk) loads the grid of its floor (all floors are 2h by default)
  await page.fill('#gRoom', '٢١٥abc');
  assert.equal(await page.inputValue('#gRoom'), '215');
  await page.waitForSelector('#roomNote.ok');
  assert.match(await page.locator('#roomNote').innerText(), /Floor 2 · 2-hour slots/);
  assert.equal(await page.locator('#slots .slot').count(), 8);
  assert.equal(await page.locator('.day.on b').innerText(), '23');
  ok('room 215 (default 2h) -> 8 slots, "Floor 2 · 2-hour slots"'); await shot('1b-home-room');

  // 3) booking dialog asks for the name only; the room is taken from the top field
  await page.locator('#slots .slot.free').first().click();
  await page.waitForSelector('#mBook.open');
  assert.equal(await page.locator('#bRoom').count(), 0);
  assert.match(await page.locator('#bookSum').innerText(), /Room 215/);
  await shot('2-modal'); await noArabic('booking dialog');
  assert.match(await page.locator('#bHint').innerText(), /Use your full name \(first and last name\)/);
  await page.fill('#bName', 'Ali Ahmed');
  await page.click('#bGo');
  await page.waitForSelector('#mVerify.open');
  assert.match(await page.locator('#mVerify').innerText(), /Please check your details[\s\S]*Room 215 · Ali Ahmed[\s\S]*locked to you/);
  await shot('2b-verify'); await noArabic('verification dialog');
  await page.click('#vNo');
  await page.waitForSelector('#mVerify:not(.open)', { state: 'attached' });
  assert.equal(await page.locator('#mBook.open').count(), 1);
  assert.equal(srv.ctx.readResidents_().length, 0);
  ok('a new name opens the verification dialog; "Go back" returns to the booking dialog');
  await page.click('#bGo');
  await page.waitForSelector('#mVerify.open');
  await page.click('#vYes');
  await page.waitForSelector('.toast.show.ok');
  assert.match(await page.locator('#toast').innerText(), /Booked/);
  assert.equal(await page.locator('#slots .slot.mine').count(), 1);
  ok('booking with the name only works and shows "Yours"'); await shot('3-booked');

  // 4) per-student limit, roommate, room allowance (2h floor)
  await page.locator('#slots .slot.free').nth(0).click();
  assert.match(await page.locator('#bHint').innerText(), /Each student can book one slot per week/);
  await page.click('#bGo');   // name is pre-filled with "Ali Ahmed"
  await page.waitForFunction(() => /already booked a slot this week/.test(document.querySelector('#bookErr').textContent));
  ok('2h floor: the same student cannot book a second slot'); await shot('4-quota');
  await page.fill('#bName', 'Sara Ahmed'); await page.click('#bGo');
  await page.click('#mVerify.open #vYes');
  await page.waitForSelector('#mBook:not(.open)', { state: 'attached' });
  assert.match(await page.locator('#toast').innerText(), /Booked/);
  ok('2h floor: a roommate can book the room\'s second slot');
  await page.locator('#slots .slot.free').nth(0).click();
  await page.fill('#bName', 'Third Student'); await page.click('#bGo');
  await page.waitForFunction(() => /weekly allowance/.test(document.querySelector('#bookErr').textContent));
  ok('2h floor: a third booking for the room is refused'); await shot('4b-room-limit');
  await page.click('#mBook [data-close]');

  // 4b) a week later: a name that is not registered is refused, a registered one books straight away
  const firstSunday = srv.clock.now;
  srv.clock.now = new Date('2026-11-29T12:00:00Z');
  await page.reload();
  await page.waitForSelector('#slots .slot.free');
  await page.locator('#slots .slot.free').nth(0).click();
  await page.fill('#bName', 'Third Student'); await page.click('#bGo');
  await page.waitForFunction(() => /not registered for room 215/.test(document.querySelector('#bookErr').textContent));
  assert.equal(await page.locator('#mVerify.open').count(), 0);
  ok('a name that is not registered gets the generic refusal');
  await page.fill('#bName', 'ahmed ali'); await page.click('#bGo');
  await page.waitForSelector('#mBook:not(.open)', { state: 'attached' });
  assert.equal(await page.locator('#mVerify.open').count(), 0);
  ok('a registered name books without the verification dialog');
  srv.ctx.readBookings_().filter(b => b.date >= '2026-11-30').forEach(b => srv.ctx.setBookingStatus_(b.row, 'Cancelled'));   // keep the later steps simple
  srv.clock.now = firstSunday;
  await page.evaluate(() => localStorage.setItem('laundryBooking', JSON.stringify({ room: '215', name: 'Sara Ahmed' })));
  await page.reload();
  await page.waitForSelector('#slots .slot.mine');

  // 5) My bookings + cancel (saved identity is now "Sara Ahmed" in room 215)
  await page.click('#tabMine');
  await page.waitForSelector('#mineList .bk');
  assert.equal(await page.locator('#mineList .bk').count(), 1);
  await shot('5-mine'); await noArabic('my bookings');
  await page.locator('#mineList [data-cancel]').first().click();
  await page.waitForSelector('#mConfirm.open');
  await page.click('#cYes');
  await page.waitForSelector('#mineList .empty');
  ok('My bookings: list + cancel with confirmation');
  await page.fill('#mineName', 'Some One'); await page.click('#btnMine');
  await page.waitForFunction(() => /not registered for room 215/.test(document.querySelector('#mineErr').textContent));
  assert.equal(await page.locator('#mineList .bk').count(), 0);
  ok('My bookings: an unregistered name gets the generic refusal');
  await page.click('#tabBook');
  await page.waitForFunction(() => document.querySelectorAll('#slots .slot.free').length === 7);   // Sara's slot is free again, Ali's remains

  // 6) admin: slot length per floor (A/B)
  await page.click('#btnAdmin');
  await page.fill('#aPin', '0000'); await page.click('#aGo');
  await page.waitForSelector('#aErr.show');
  ok('wrong admin PIN is refused');
  await page.fill('#aPin', '1234'); await page.click('#aGo');
  await page.waitForSelector('#aBlocked');
  assert.equal(await page.locator('#aFloors .frow').count(), 5);
  assert.match(await page.locator('#aFloors .frow').first().innerText(), /Ground floor[\s\S]*001 – 044/);
  assert.match(await page.locator('#aFloors .frow').nth(4).innerText(), /Floor 4[\s\S]*401 – 444/);
  assert.equal(await page.locator('#aFloors button.on[data-h="2"]').count(), 5);
  assert.match(await page.locator('#aSummary').innerText(), /2 h: Ground, 1, 2, 3, 4/);
  await shot('6-admin'); await noArabic('admin panel');
  await page.click('#aAll4'); assert.equal(await page.locator('#aFloors button.on[data-h="4"]').count(), 5);
  await page.click('#aAll2'); assert.equal(await page.locator('#aFloors button.on[data-h="2"]').count(), 5);
  await page.click('#aFloors .mini[data-f="2"] button[data-h="4"]');
  await page.click('#aFloors .mini[data-f="3"] button[data-h="4"]');
  assert.match(await page.locator('#aSummary').innerText(), /2 h: Ground, 1, 4\s*·\s*4 h: 2, 3/);
  await page.fill('#aBlocked', '212, ٣٠١-٣٠٥، 999');
  await page.click('#aSave');
  await page.waitForSelector('.note-ok');
  assert.match(await page.locator('.note-ok').innerText(), /6/);
  assert.match(await page.locator('.note-warn').innerText(), /999/);
  assert.match(await page.locator('#aSummary').innerText(), /4 h: 2, 3/);
  ok('admin: floors 2 and 3 set to 4h, the others stay 2h; blocked rooms (6), 999 ignored'); await shot('7-admin-saved');
  await page.locator('#aList [data-id]').first().click();
  await page.click('#cNo', { timeout: 3000 });   // the confirm dialog must be on top of the admin panel
  ok('admin: the cancel confirmation opens above the admin panel');
  await page.click('#aClose2');
  await page.waitForFunction(() => document.querySelectorAll('#slots .slot').length === 4);
  assert.match(await page.locator('#roomNote').innerText(), /Floor 2 · 4-hour slots/);
  assert.equal(await page.locator('#slots .slot.mine').count(), 1);   // Ali's 2h booking (07-09) blocks the 07-11 slot of the new grid
  ok('the open grid refreshes: room 215 now sees 4 slots of 4h'); await shot('8-4h');

  // 7) changing / clearing the room
  await page.fill('#gRoom', '21');
  assert.equal(await page.locator('#slots .slot').count(), 0);
  assert.match(await page.locator('#slots .empty').innerText(), /Enter your room number/);
  assert.equal(await page.locator('#roomNote.bad').count(), 0);
  await page.fill('#gRoom', '999');
  assert.equal(await page.locator('#slots .slot').count(), 0);
  assert.match(await page.locator('#roomNote.bad').innerText(), /Valid rooms: 001-044/);
  ok('an incomplete or invalid room removes the slots (invalid shows the error)'); await shot('8b-invalid-room');
  await page.fill('#gRoom', '115');
  await page.waitForFunction(() => document.querySelectorAll('#slots .slot').length === 8);
  assert.match(await page.locator('#roomNote').innerText(), /Floor 1 · 2-hour slots/);
  assert.equal(await page.locator('#slots .slot.taken').count(), 0);
  assert.equal(await page.locator('#slots .slot.free').count(), 8);
  assert.match(await page.locator('#slots').innerText(), /^(?![\s\S]*Room 215)/);
  ok('room 115 (floor 1) -> 8 free slots of 2h: room 215\'s booking (floor 2) is not shown, floors are independent'); await shot('8c-floor1');

  // 8) blocked room on a 4h floor
  await page.fill('#gRoom', '302');
  await page.waitForFunction(() => document.querySelectorAll('#slots .slot').length === 4);
  await page.locator('#slots .slot.free').first().click();
  await page.fill('#bName', 'Samer'); await page.click('#bGo');
  await page.waitForFunction(() => /not allowed/.test(document.querySelector('#bookErr').textContent));
  ok('blocked room (302 is inside 301-305) is refused'); await shot('9-blocked');
  await page.click('#mBook [data-close]');

  // 9) ground floor (2h) keeps its leading zero
  await page.fill('#gRoom', '001');
  await page.waitForFunction(() => document.querySelectorAll('#slots .slot').length === 8);
  assert.match(await page.locator('#roomNote').innerText(), /Ground floor · 2-hour slots/);
  await page.locator('#slots .slot.free').first().click();
  await page.fill('#bName', 'Ground Floor'); await page.click('#bGo');
  await page.click('#mVerify.open #vYes');
  await page.waitForSelector('#mBook:not(.open)', { state: 'attached' });
  assert.match(await page.locator('#toast').innerText(), /Room 001/);
  assert.equal(await page.locator('#slots .slot.mine').count(), 1);
  ok('ground-floor room 001 books a 2h slot and keeps its leading zero'); await shot('9b-ground-floor');

  // 10) 4h floor: one slot per room, a roommate is refused
  await page.fill('#gRoom', '201');
  await page.waitForFunction(() => document.querySelectorAll('#slots .slot').length === 4);
  await page.locator('#slots .slot.free').first().click();
  assert.match(await page.locator('#bookSum').innerText(), /4 hours/);
  await page.fill('#bName', 'Four Owner'); await page.click('#bGo');
  await page.click('#mVerify.open #vYes');
  await page.waitForSelector('#mBook:not(.open)', { state: 'attached' });
  assert.match(await page.locator('#toast').innerText(), /Room 201/);
  await page.locator('#slots .slot.free').nth(0).click();
  assert.match(await page.locator('#bHint').innerText(), /Each room can book one slot per week/);
  await page.fill('#bName', 'Roommate Of 201'); await page.click('#bGo');
  await page.waitForFunction(() => /one 4-hour slot per room/.test(document.querySelector('#bookErr').textContent));
  ok('4h floor: one slot per room, a roommate is refused'); await shot('9c-4h-room-limit');
  await page.click('#mBook [data-close]');

  // 10b) admin: residents card
  const toastSays = re => page.waitForFunction(s => new RegExp(s).test(document.querySelector('#toast').textContent), re.source);
  await page.click('#btnAdmin');
  await page.waitForSelector('#aResList .bk');
  const total = srv.ctx.readResidents_().length;
  assert.equal(await page.locator('#aResList .bk').count(), total);
  assert.equal(await page.locator('#aResCount').innerText(), '(' + total + ')');
  await page.fill('#aBlocked', '212, 440');   // not saved yet: must survive the resident changes
  await page.fill('#aResRoom', '٤١٠'); await page.fill('#aResName', 'Nora Salem'); await page.click('#aResAdd');
  await toastSays(/Resident added/);
  assert.equal(await page.locator('#aResList .bk').count(), total + 1);
  assert.equal(await page.inputValue('#aBlocked'), '212, 440');
  ok('admin: a resident is added and unsaved settings are kept'); await shot('11-residents');
  await page.fill('#aResRoom', '410'); await page.fill('#aResName', 'salem nora'); await page.click('#aResAdd');
  await page.waitForFunction(() => /already registered/.test(document.querySelector('#aResErr').textContent));
  await page.fill('#aResSearch', 'ali ahmed');
  assert.equal(await page.locator('#aResList .bk').count(), 1);
  ok('admin: duplicates are refused and the residents can be searched');
  await page.click('#aResList [data-edit]');
  assert.equal(await page.inputValue('#aResName'), 'Ali Ahmed');
  await page.fill('#aResRoom', '220'); await page.click('#aResAdd');
  await toastSays(/bookings moved: 1, cancelled: 0/);
  assert.match(await page.locator('#aResList').innerText(), /220[\s\S]*Ali Ahmed/);
  ok('admin: editing a resident reports the moved bookings'); await noArabic('residents card');
  await page.fill('#aResSearch', 'nora');
  await page.click('#aResList [data-del]');
  assert.equal(await page.locator('#cYes').innerText(), 'Yes, delete');
  await page.click('#cYes');
  await toastSays(/Resident deleted/);
  assert.equal(await page.locator('#aResList .bk').count(), 0);
  ok('admin: a resident is deleted after confirmation');
  await page.click('#aReg button[data-reg="closed"]');
  await page.click('#aSave');
  await page.waitForSelector('.note-ok');
  assert.equal(await page.locator('#aReg button.on').innerText(), 'Closed');
  assert.equal(srv.ctx.readSettings_().registration, 'closed');
  await page.click('#aClose2');
  await page.fill('#gRoom', '430');
  await page.waitForFunction(() => /Floor 4/.test(document.querySelector('#roomNote').textContent));
  await page.locator('#slots .slot.free').first().click();
  await page.fill('#bName', 'New Student'); await page.click('#bGo');
  await page.waitForFunction(() => /not registered for room 430/.test(document.querySelector('#bookErr').textContent));
  assert.equal(await page.locator('#mVerify.open').count(), 0);
  ok('admin: with registration closed a new student is refused');
  await page.click('#mBook [data-close]');
  await page.fill('#gRoom', '201');
  await page.waitForFunction(() => /Floor 2/.test(document.querySelector('#roomNote').textContent));

  // 11) the room is remembered on this device
  await page.reload();
  await page.waitForSelector('.slot.free, .slot.taken, .slot.mine');
  assert.equal(await page.inputValue('#gRoom'), '201');
  assert.equal(await page.locator('#slots .slot').count(), 4);
  ok('the last room is remembered after a reload and its grid loads straight away');

  // 12) desktop view
  await page.setViewportSize({ width: 1100, height: 800 });
  await shot('10-desktop');

  console.log(errors.length ? 'Browser errors:\n' + errors.join('\n') : '  ✓ no JS errors in the browser');
  await browser.close();
  if (errors.length) process.exit(1);
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
