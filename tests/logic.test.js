const assert = require('assert');
const { createServer } = require('./gas-mock');

let pass = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); } catch (e) { console.log('  ✗', name, '\n     ', e.message); process.exitCode = 1; }
}
// The booking-rule tests are not about registration, so their bookings confirm it automatically.
// The resident verification tests use createServer() directly.
const confirming = m => { const raw = m.ctx.bookSlot; m.ctx.bookSlot = req => raw(Object.assign({ confirmRegistration: true }, req)); return m; };
const S = () => confirming(createServer()); // the mock's "now": Sunday 2026-11-22 01:56, Bucharest time
// Moves the clock to 12:00 UTC on the given Sunday, which opens the week that starts the next day
const openWeekAfter = (m, sunday) => { m.clock.now = new Date(sunday + 'T12:00:00Z'); };

console.log('Base schedule');
{
  const { ctx } = S();
  const r0 = ctx.getSchedule();
  t('without a room: weeks and days but no slots (needsRoom)', () => {
    assert.ok(r0.ok); assert.equal(r0.needsRoom, true); assert.equal(r0.slotHours, null);
    assert.equal(r0.weeks.length, 1); assert.ok(r0.weeks.every(w => w.days.every(d => d.slots.length === 0)));
  });
  t('an invalid room is refused by getSchedule', () => { assert.ok(!ctx.getSchedule({ room: '999' }).ok); assert.ok(!ctx.getSchedule({ room: '15' }).ok); });
  const r = ctx.getSchedule({ room: '215' });
  t('ok', () => { assert.ok(r.ok); assert.equal(r.needsRoom, false); assert.equal(r.room, '215'); });
  t('one week of 6 days, no Sunday', () => {
    assert.equal(r.weeks.length, 1);
    assert.equal(r.weeks[0].days.length, 6); assert.ok(r.weeks[0].days.every(d => d.dow !== 0));
  });
  t('on a Sunday the coming week (Monday to Saturday) is open', () => { assert.equal(r.weeks[0].start, '2026-11-23'); assert.equal(r.weeks[0].end, '2026-11-28'); assert.equal(r.weeks[0].days[0].dow, 1); });
  t('2-hour mode: 8 slots from 07 to 23', () => {
    const s = r.weeks[0].days[0].slots;
    assert.equal(s.length, 8); assert.equal(s[0].start, 7); assert.equal(s[7].end, 23);
  });
  t('all slots are free (no dead week on Sunday)', () => r.weeks.forEach(w => assert.ok(w.days.every(d => d.slots.every(s => s.status === 'free')))));
  t('limits in 2h mode: room 2, student 1', () => { assert.equal(r.roomLimit, 2); assert.equal(r.personLimit, 1); });
}

console.log('English sheet layout');
{
  const { ctx, sheets } = S();
  ctx.bookSlot({ room: '215', name: 'Ali Test', date: '2026-11-23', start: 7 });
  t('sheet names are English', () => { assert.ok(sheets['Bookings']); assert.ok(sheets['Settings']); });
  t('bookings header is English', () => assert.deepEqual(sheets['Bookings'].data[0], ['ID','Date','Day','From (hour)','To (hour)','Room','Name','Booked at','Status']));
  t('row stores English day + status', () => { const r = sheets['Bookings'].data[1]; assert.equal(r[2], 'Monday'); assert.equal(r[8], 'Active'); });
  t('settings sheet is English', () => assert.deepEqual(sheets['Settings'].data[0], ['Key','Value','Description']));
  t('settings sheet has a floorHours row (default 2h on every floor)', () => {
    const row = sheets['Settings'].data.find(r => r[0] === 'floorHours');
    assert.ok(row); assert.equal(row[1], '2,2,2,2,2'); assert.ok(!/[\u0600-\u06FF]/.test(row[2]));
  });
  const msgs = [
    ctx.bookSlot({ room: '999', name: 'Ali Test', date: '2026-11-23', start: 9 }),
    ctx.bookSlot({ room: '215', name: 'A', date: '2026-11-23', start: 9 }),
    ctx.bookSlot({ room: '215', name: 'Ali Test', date: '2026-11-29', start: 9 }),
    ctx.adminLogin('nope'),
    ctx.getMyBookings({ room: '215', name: '' }),
  ];
  t('all error messages are English (no Arabic letters)', () => msgs.forEach(m => { assert.ok(!m.ok); assert.ok(!/[\u0600-\u06FF]/.test(m.error), m.error); }));
  t('Arabic names still match across hamza variants', () => {
    ctx.bookSlot({ room: '216', name: '\u0623\u062d\u0645\u062f \u062d\u0633\u0646', date: '2026-11-24', start: 7 });
    assert.equal(ctx.getMyBookings({ room: '216', name: '\u0627\u062d\u0645\u062f \u062d\u0633\u0646' }).bookings.length, 1);
  });
}

console.log('Booking and allowance (2-hour mode)');
{
  const m = S(); const { ctx, sheets } = m;
  const b1 = ctx.bookSlot({ room: '215', name: 'علي حسن', date: '2026-11-23', start: 7 });
  t('successful booking', () => assert.ok(b1.ok, b1.error));
  t('shows as taken with the room number', () => {
    const slot = b1.schedule.weeks[0].days[0].slots[0];
    assert.equal(slot.status, 'taken'); assert.equal(slot.room, '215');
  });
  t('the date is stored as text, not as a date', () => assert.equal(sheets['Bookings'].autoConverted.length, 0));
  t('the same slot cannot be booked twice', () => { const r = ctx.bookSlot({ room: '216', name: 'سعيد حسن', date: '2026-11-23', start: 7 }); assert.ok(!r.ok); assert.ok(r.refresh); });
  t('same student cannot book a 2nd slot in the same week', () => {
    const r = ctx.bookSlot({ room: '215', name: 'علي حسن', date: '2026-11-25', start: 11 });
    assert.ok(!r.ok); assert.match(r.error, /already booked a slot this week/);
  });
  t('name match is case-insensitive / ignores extra spaces', () => {
    ctx.bookSlot({ room: '218', name: 'Omar Hassan', date: '2026-11-24', start: 21 });
    const r = ctx.bookSlot({ room: '218', name: '  omar   HASSAN ', date: '2026-11-25', start: 21 });
    assert.ok(!r.ok); assert.match(r.error, /already booked a slot this week/);
  });
  t('name match ignores the word order', () => {
    const r = ctx.bookSlot({ room: '218', name: 'Hassan Omar', date: '2026-11-25', start: 21 });
    assert.ok(!r.ok); assert.match(r.error, /already booked a slot this week/);
  });
  t('roommate (different name) can book the 2nd slot of the room',() => assert.ok(ctx.bookSlot({ room: '215', name: 'سعيد حسن', date: '2026-11-25', start: 11 }).ok));
  t('a third booking for the room is refused (room allowance)', () => {
    const r = ctx.bookSlot({ room: '215', name: 'نور حسن', date: '2026-11-26', start: 9 });
    assert.ok(!r.ok); assert.match(r.error, /allowance/);
  });
  t('the first student still cannot book again (even after roommate booked)', () => {
    const r = ctx.bookSlot({ room: '215', name: 'علي حسن', date: '2026-11-26', start: 9 });
    assert.ok(!r.ok); assert.match(r.error, /already booked a slot this week/);
  });
  t('next week (Monday start) gives a fresh allowance to each student', () => {
    const now = m.clock.now; openWeekAfter(m, '2026-11-29');
    const a = ctx.bookSlot({ room: '215', name: 'علي حسن', date: '2026-11-30', start: 9 });
    const b = ctx.bookSlot({ room: '215', name: 'سعيد حسن', date: '2026-12-01', start: 9 });
    m.clock.now = now;
    assert.ok(a.ok, a.error); assert.ok(b.ok, b.error);
  });
  t('Saturday counts in the same week as the Monday before it', () => {
    assert.ok(ctx.bookSlot({ room: '301', name: 'omar Test', date: '2026-11-28', start: 21 }).ok);   // Saturday
    assert.ok(!ctx.bookSlot({ room: '301', name: 'omar Test', date: '2026-11-23', start: 21 }).ok);  // same student, same week (Monday)
    assert.ok(ctx.bookSlot({ room: '301', name: 'sami Test', date: '2026-11-23', start: 21 }).ok);   // roommate, same week
    assert.ok(!ctx.bookSlot({ room: '301', name: 'rami Test', date: '2026-11-24', start: 21 }).ok);  // third booking for the room
  });
  t('Arabic digits are accepted for the room', () => assert.ok(ctx.bookSlot({ room: '٤٤٤', name: 'نور حسن', date: '2026-11-24', start: 7 }).ok));
  t('rooms outside the ranges are refused', () => ['000', '100', '145', '045', '501', '2150', '15', '5', 'abc', '', '244x'].forEach(r => assert.ok(!ctx.bookSlot({ room: r, name: 'x y', date: '2026-11-24', start: 9 }).ok, r)));
  t('range boundaries are accepted', () => ['001', '044', '101', '144', '201', '244', '344', '401'].forEach((r, i) => assert.ok(ctx.bookSlot({ room: r, name: 'حد حسن', date: '2026-11-27', start: 7 + 2 * i }).ok, r)));
  t('Sunday is refused', () => assert.ok(!ctx.bookSlot({ room: '110', name: 'سامر حسن', date: '2026-11-29', start: 9 }).ok));
  t('the past is refused', () => assert.ok(!ctx.bookSlot({ room: '110', name: 'سامر حسن', date: '2026-11-20', start: 9 }).ok));
  t('the following week is not open yet', () => assert.match(ctx.bookSlot({ room: '110', name: 'سامر حسن', date: '2026-11-30', start: 9 }).error, /outside the booking window/));
  t('an invalid start hour is refused', () => assert.ok(!ctx.bookSlot({ room: '110', name: 'سامر حسن', date: '2026-11-24', start: 8 }).ok));
  t('a too-short name is refused', () => assert.ok(!ctx.bookSlot({ room: '110', name: ' a ', date: '2026-11-24', start: 13 }).ok));
  t('formula injection in the name is neutralised', () => {
    ctx.bookSlot({ room: '120', name: '=HYPERLINK("x") Test', date: '2026-11-24', start: 15 });
    const rows = sheets['Bookings'].data; const last = rows[rows.length - 1];
    assert.ok(!/^[=+\-@]/.test(last[6]), last[6]);
  });
}

console.log('Booking window');
{
  const m = confirming(createServer({ now: new Date('2026-11-23T06:00:00Z') }));  // Monday 08:00, Bucharest time
  const week = () => m.ctx.getSchedule({ room: '130' }).weeks.map(w => w.start + '..' + w.end);
  const book = date => m.ctx.bookSlot({ room: '130', name: 'Window Test', date, start: 21 });
  t('Monday: only the current week is open', () => { assert.deepEqual(week(), ['2026-11-23..2026-11-28']); assert.ok(!book('2026-11-30').ok); });
  t('Saturday 23:59: the next week is still closed', () => {
    m.clock.now = new Date('2026-11-28T21:59:00Z');
    assert.deepEqual(week(), ['2026-11-23..2026-11-28']); assert.ok(!book('2026-11-30').ok);
  });
  t('Sunday 00:00: the next week opens', () => {
    m.clock.now = new Date('2026-11-28T22:00:00Z');
    assert.deepEqual(week(), ['2026-11-30..2026-12-05']); const r = book('2026-11-30'); assert.ok(r.ok, r.error);
  });
}

console.log('Same day and current time');
{
  const m = confirming(createServer({ now: new Date('2026-11-24T08:30:00Z') })); // Tuesday 10:30, Bucharest time
  const r = m.ctx.getSchedule({ room: '130' });
  const tue = r.weeks[0].days.find(d => d.date === '2026-11-24');
  t('slots that have started are past', () => { assert.equal(tue.slots[0].status, 'past'); assert.equal(tue.slots[1].status, 'past'); assert.equal(tue.slots[2].status, 'free'); });
  t('booking a slot that has started is refused', () => assert.ok(!m.ctx.bookSlot({ room: '130', name: 'ياسر حسن', date: '2026-11-24', start: 9 }).ok));
  t('booking an upcoming slot today is accepted', () => assert.ok(m.ctx.bookSlot({ room: '130', name: 'ياسر حسن', date: '2026-11-24', start: 11 }).ok));
}

console.log('4-hour mode');
{
  const m = S(); const { ctx } = m;
  const adm = ctx.adminSaveSettings({ pin: '1234', floorHours: [4, 4, 4, 4, 4], blockedRaw: '' });
  t('saving succeeds', () => assert.ok(adm.ok));
  const r = ctx.getSchedule({ room: '140' });
  t('4 slots: 7, 11, 15, 19', () => assert.deepEqual(r.weeks[0].days[0].slots.map(s => s.start), [7, 11, 15, 19]));
  t('the first slot is accepted', () => assert.ok(ctx.bookSlot({ room: '140', name: 'ريم حسن', date: '2026-11-23', start: 7 }).ok));
  t('limits in 4h mode: room 1', () => assert.equal(r.roomLimit, 1));
  t('same student cannot book a 2nd 4h slot that week', () => assert.ok(!ctx.bookSlot({ room: '140', name: 'ريم حسن', date: '2026-11-24', start: 11 }).ok));
  t('roommate cannot either: ONE slot per room in 4h mode', () => {
    const x = ctx.bookSlot({ room: '140', name: 'Different Student', date: '2026-11-24', start: 11 });
    assert.ok(!x.ok); assert.match(x.error, /allowance/); assert.match(x.error, /one 4-hour slot per room/);
  });
  t('next week is fine', () => {
    const now = m.clock.now; openWeekAfter(m, '2026-11-29');
    const x = ctx.bookSlot({ room: '140', name: 'ريم حسن', date: '2026-12-01', start: 11 });
    m.clock.now = now;
    assert.ok(x.ok, x.error);
  });
  t('a 4-hour booking blocks another room from the same period', () => assert.ok(!ctx.bookSlot({ room: '141', name: 'ليلى حسن', date: '2026-11-23', start: 7 }).ok));
  // switching the mode while a 2-hour booking exists: clashes use overlap, the allowance uses hours
  const m2 = S();
  m2.ctx.bookSlot({ room: '142', name: 'كمال حسن', date: '2026-11-23', start: 9 });          // 9-11 (2 hours)
  m2.ctx.adminSaveSettings({ pin: '1234', floorHours: [4, 4, 4, 4, 4], blockedRaw: '' });
  const s2 = m2.ctx.getSchedule({ room: '142' }).weeks[0].days[0].slots;
  t('a 2-hour booking occupies the 7-11 slot after the switch', () => { assert.equal(s2[0].status, 'taken'); assert.equal(s2[1].status, 'free'); });
  t('room with a 2h booking cannot add a 4h slot', () => assert.ok(!m2.ctx.bookSlot({ room: '142', name: 'كمال حسن', date: '2026-11-25', start: 11 }).ok));
  t('even a roommate cannot (room allowance counts hours)', () => assert.ok(!m2.ctx.bookSlot({ room: '142', name: 'Roommate Test', date: '2026-11-25', start: 11 }).ok));
}

console.log('Per-floor slot length (A/B test)');
{
  const { ctx, sheets } = S();
  const save = fh => ctx.adminSaveSettings({ pin: '1234', floorHours: fh, blockedRaw: '' });
  const saved = save([2, 2, 4, 4, 2]);   // floors 2 and 3 get 4h slots, the others 2h
  t('admin saves a mix of 2h and 4h floors', () => { assert.ok(saved.ok, saved.error); assert.deepEqual(saved.settings.floorHours, [2, 2, 4, 4, 2]); });
  t('settings are stored as text in the Settings sheet', () => assert.strictEqual(sheets['Settings'].data.find(r => r[0] === 'floorHours')[1], '2,2,4,4,2'));
  t('adminLogin returns the per-floor setting', () => assert.deepEqual(ctx.adminLogin('1234').settings.floorHours, [2, 2, 4, 4, 2]));

  const grid = room => ctx.getSchedule({ room });
  t('floor 2 and 3 rooms get the 4h grid (7, 11, 15, 19)', () => ['201', '215', '244', '301', '344'].forEach(r => {
    const g = grid(r); assert.equal(g.slotHours, 4, r); assert.equal(g.roomLimit, 1, r);
    assert.deepEqual(g.weeks[0].days[0].slots.map(s => s.start), [7, 11, 15, 19], r);
  }));
  t('floors 0, 1 and 4 get the 2h grid (7, 9, ..., 21)', () => ['001', '044', '101', '144', '401', '444'].forEach(r => {
    const g = grid(r); assert.equal(g.slotHours, 2, r); assert.equal(g.roomLimit, 2, r);
    assert.deepEqual(g.weeks[0].days[0].slots.map(s => s.start), [7, 9, 11, 13, 15, 17, 19, 21], r);
  }));
  t('Arabic digits work for the room in getSchedule', () => assert.equal(grid('٢١٥').slotHours, 4));
  t('the schedule never mentions blocked rooms or booker names', () => { const j = JSON.stringify(grid('215')); assert.ok(!/blocked|name/i.test(j)); });

  // Booking uses the slot length of the ROOM'S floor
  t('2h start on a 4h floor is refused and asks for a refresh', () => {
    const r = ctx.bookSlot({ room: '215', name: 'Four Hours', date: '2026-11-23', start: 9 });
    assert.ok(!r.ok); assert.ok(r.refresh); assert.match(r.error, /slot length of your floor \(4 hours\)/);
  });
  t('4h-floor room books 07-11', () => {
    const r = ctx.bookSlot({ room: '215', name: 'Four Hours', date: '2026-11-23', start: 7 });
    assert.ok(r.ok, r.error); assert.equal(r.booking.end, 11); assert.equal(r.schedule.slotHours, 4); assert.equal(r.schedule.room, '215');
  });
  t('4h start on a 2h floor is refused (11 is fine, 7+4 grid does not exist there)', () => {
    const r = ctx.bookSlot({ room: '115', name: 'Two Hours', date: '2026-11-24', start: 10 });
    assert.ok(!r.ok); assert.match(r.error, /\(2 hours\)/);
  });
  t('2h-floor room books 2 hours', () => {
    const r = ctx.bookSlot({ room: '115', name: 'Two Hours', date: '2026-11-24', start: 11 });
    assert.ok(r.ok, r.error); assert.equal(r.booking.end, 13); assert.equal(r.schedule.slotHours, 2);
  });

  // Limits follow the floor's mode
  t('4h floor: ONE slot per room, even for a roommate', () => {
    const a = ctx.bookSlot({ room: '215', name: 'Four Hours', date: '2026-11-25', start: 15 });
    const b = ctx.bookSlot({ room: '215', name: 'Roommate Test', date: '2026-11-25', start: 15 });
    assert.ok(!a.ok); assert.match(a.error, /one 4-hour slot per room/);
    assert.ok(!b.ok); assert.match(b.error, /one 4-hour slot per room/);
  });
  t('2h floor: same student refused, roommate gets the 2nd slot, third booking refused', () => {
    const same = ctx.bookSlot({ room: '115', name: 'Two Hours', date: '2026-11-25', start: 7 });
    assert.ok(!same.ok); assert.match(same.error, /already booked a slot this week/);
    assert.ok(ctx.bookSlot({ room: '115', name: 'Roommate Test', date: '2026-11-25', start: 7 }).ok);
    const third = ctx.bookSlot({ room: '115', name: 'Third Test', date: '2026-11-26', start: 7 });
    assert.ok(!third.ok); assert.match(third.error, /allowance/);
  });

  // Every floor has its own laundry room: floors never block each other
  t('a 4h booking (215, 07-11 on Mon 23) does NOT block the same time on a 2h floor', () => {
    const r = ctx.bookSlot({ room: '116', name: 'Other Floor', date: '2026-11-23', start: 9 });
    assert.ok(r.ok, r.error); assert.equal(r.booking.end, 11);
  });
  t('a 2h booking on floor 1 does NOT block the overlapping 4h slot of floor 2 (other room, same time)', () => {
    const r = ctx.bookSlot({ room: '216', name: 'Four B', date: '2026-11-23', start: 11 });
    assert.ok(r.ok, r.error); assert.equal(r.booking.end, 15);
  });
  t('the same time on the same floor is still blocked (4h floor, overlapping slot)', () => {
    const r = ctx.bookSlot({ room: '217', name: 'Four C', date: '2026-11-23', start: 7 });
    assert.ok(!r.ok); assert.ok(r.refresh); assert.match(r.error, /just booked/);
  });
  t('the same time on the same floor is still blocked (2h floor)', () => {
    const r = ctx.bookSlot({ room: '117', name: 'Two C', date: '2026-11-23', start: 9 });
    assert.ok(!r.ok); assert.match(r.error, /just booked/);
  });
  t('a floor grid only shows the bookings of its own floor', () => {
    const f1 = grid('117').weeks[0].days[0].slots.map(x => x.status + ':' + x.room);
    assert.deepEqual(f1.slice(0, 3), ['free:null', 'taken:116', 'free:null']);   // 116 booked 09-11; 215/216 are on floor 2
    const f2 = grid('217').weeks[0].days[0].slots.map(x => x.status + ':' + x.room);
    assert.deepEqual(f2, ['taken:215', 'taken:216', 'free:null', 'free:null']);   // 07-11 by 215, 11-15 by 216
    const f4 = grid('417').weeks[0].days[0].slots;
    assert.ok(f4.every(x => x.status === 'free' && x.room === null), 'floor 4 sees nothing from floors 1-2');
    assert.ok(grid('015').weeks[0].days[0].slots.every(x => x.status === 'free'));
  });
  t('a room number of another floor never appears in a floor grid', () => {
    [['115', /^1/], ['215', /^2/], ['415', /^4/]].forEach(([room, re]) =>
      grid(room).weeks.forEach(w => w.days.forEach(d => d.slots.forEach(x => { if (x.room) assert.match(x.room, re, room); }))));
  });
  t('two floors can use the very same slot on the same day', () => {
    assert.ok(ctx.bookSlot({ room: '416', name: 'Floor Four', date: '2026-11-27', start: 7 }).ok);
    assert.ok(ctx.bookSlot({ room: '016', name: 'Floor Zero', date: '2026-11-27', start: 7 }).ok);
    assert.ok(ctx.bookSlot({ room: '118', name: 'Floor One', date: '2026-11-27', start: 7 }).ok);
    assert.ok(ctx.bookSlot({ room: '218', name: 'Floor Two', date: '2026-11-27', start: 7 }).ok);   // 4h grid, 07-11
    assert.ok(ctx.bookSlot({ room: '318', name: 'Floor Three', date: '2026-11-27', start: 7 }).ok);
  });

  // Changing a floor in the middle of the test
  t('switching floor 2 to 2h: the old 4h booking stays and blocks both halves', () => {
    assert.ok(save([2, 2, 2, 4, 2]).ok);
    const s = grid('215').weeks[0].days[0].slots;
    assert.equal(s.length, 8); assert.equal(s[0].status, 'taken'); assert.equal(s[1].status, 'taken');
    assert.equal(ctx.getMyBookings({ room: '215', name: 'Four Hours' }).bookings[0].end, 11);
  });
  t('after the switch the room has used 4h, so it cannot add a 2h slot this week', () => {
    const r = ctx.bookSlot({ room: '215', name: 'Roommate Test', date: '2026-11-26', start: 19 });
    assert.ok(!r.ok); assert.match(r.error, /allowance/);
  });
  t('a never-booked room on the switched floor now gets 2h slots', () => {
    const r = ctx.bookSlot({ room: '230', name: 'New Floor Two', date: '2026-11-26', start: 19 });
    assert.ok(r.ok, r.error); assert.equal(r.booking.end, 21);
  });
  t('Bookings sheet keeps start/end so the slot length can be analysed per floor', () => {
    const rows = sheets['Bookings'].data.slice(1);
    const len = room => rows.filter(r => r[5] === room).map(r => r[4] - r[3]);
    assert.deepEqual(len('215'), [4]); assert.deepEqual(len('115'), [2, 2]); assert.deepEqual(len('230'), [2]);
  });

  // Validation of the admin payload
  t('floorHours must have one valid value per floor', () => {
    [[2, 2, 2, 2], [2, 2, 2, 2, 2, 2], [2, 2, 3, 2, 2], [2, 2, 2, 2, 'x'], null, undefined, '2,2,2,2,2'].forEach(v =>
      assert.ok(!ctx.adminSaveSettings({ pin: '1234', floorHours: v, blockedRaw: '' }).ok, JSON.stringify(v)));
    assert.deepEqual(ctx.adminLogin('1234').settings.floorHours, [2, 2, 2, 4, 2]);   // nothing was overwritten
  });
  t('numeric strings are accepted ("4")', () => assert.ok(save(['4', '2', '2', '2', '4']).ok));
  t('the legacy slotHours key is no longer accepted on its own', () => assert.ok(!ctx.adminSaveSettings({ pin: '1234', slotHours: 4, blockedRaw: '' }).ok));
}

console.log('Per-floor settings: backward compatibility and bad data');
{
  const { ctx, sheets } = S();
  ctx.getSchedule();   // creates the sheets
  // An older deployment: only slotHours = 4 (no floorHours row) -> every floor is 4h
  sheets['Settings'].data = [['Key', 'Value', 'Description'], ['slotHours', '4', ''], ['blockedRaw', '', ''], ['adminPin', '1234', '']];
  t('legacy sheet (slotHours=4, no floorHours): every floor is 4h', () => ['015', '115', '215', '315', '415'].forEach(r => assert.equal(ctx.getSchedule({ room: r }).slotHours, 4, r)));
  t('adminLogin reports 4h for all floors for a legacy sheet', () => assert.deepEqual(ctx.adminLogin('1234').settings.floorHours, [4, 4, 4, 4, 4]));
  t('saving appends the floorHours row and keeps the other rows', () => {
    assert.ok(ctx.adminSaveSettings({ pin: '1234', floorHours: [2, 4, 2, 4, 2], blockedRaw: '' }).ok);
    assert.deepEqual(ctx.getSchedule({ room: '115' }).slotHours, 4);
    assert.deepEqual(ctx.getSchedule({ room: '215' }).slotHours, 2);
    assert.equal(sheets['Settings'].data.filter(r => r[0] === 'floorHours').length, 1);
    assert.equal(sheets['Settings'].data.find(r => r[0] === 'adminPin')[1], '1234');
  });
  // A hand-edited, damaged cell falls back to slotHours for the bad / missing floors
  const row = sheets['Settings'].data.find(r => r[0] === 'floorHours');
  row[1] = '4, x ,2';
  sheets['Settings'].data.find(r => r[0] === 'slotHours')[1] = '2';
  t('damaged floorHours cell: valid entries kept (with spaces), others fall back to slotHours', () => {
    assert.deepEqual(ctx.adminLogin('1234').settings.floorHours, [4, 2, 2, 2, 2]);
  });
  row[1] = ''; sheets['Settings'].data.find(r => r[0] === 'slotHours')[1] = 'banana';
  t('empty floorHours and garbage slotHours: everything is 2h', () => assert.deepEqual(ctx.adminLogin('1234').settings.floorHours, [2, 2, 2, 2, 2]));
}

console.log('Ground-floor rooms (leading zero)');
{
  const { ctx, sheets } = S();
  const b = ctx.bookSlot({ room: '001', name: 'Ground One', date: '2026-11-23', start: 7 });
  t('room 001 can book', () => assert.ok(b.ok, b.error));
  t('room is shown as "001" in the schedule', () => assert.equal(b.schedule.weeks[0].days[0].slots[0].room, '001'));
  t('room is stored as text "001" in the sheet', () => assert.strictEqual(sheets['Bookings'].data[1][5], '001'));
  t('044 is the last ground-floor room; 000 and 045 are invalid', () => {
    assert.ok(ctx.bookSlot({ room: '044', name: 'Last One', date: '2026-11-23', start: 9 }).ok);
    assert.ok(!ctx.bookSlot({ room: '000', name: 'Nobody Test', date: '2026-11-23', start: 11 }).ok);
    assert.ok(!ctx.bookSlot({ room: '045', name: 'Nobody Test', date: '2026-11-23', start: 11 }).ok);
  });
  t('"My bookings" works for room 001', () => assert.equal(ctx.getMyBookings({ room: '001', name: 'ground one' }).bookings.length, 1));
  t('room number hand-edited to a number (1) is read back as 001', () => {
    sheets['Bookings'].data[1][5] = 1;
    assert.equal(ctx.getMyBookings({ room: '001', name: 'Ground One' }).bookings.length, 1);
  });
  const adm = ctx.adminSaveSettings({ pin: '1234', floorHours: [2, 2, 2, 2, 2], blockedRaw: '002-004, 010, 5' });
  t('blocked ranges keep leading zeros (002-004 + 010 = 4 rooms, "5" ignored)', () => {
    assert.equal(adm.blockedCount, 4); assert.deepEqual(adm.ignored, ['5']);
  });
  t('002, 003, 004, 010 are blocked', () => ['002', '003', '004', '010'].forEach(r => { const x = ctx.bookSlot({ room: r, name: 'Blocked Test', date: '2026-11-24', start: 7 }); assert.ok(!x.ok); assert.match(x.error, /not allowed/); }));
  t('001 and 005 are not blocked', () => { assert.ok(ctx.bookSlot({ room: '005', name: 'Free Room', date: '2026-11-24', start: 7 }).ok); });
  t('cross-floor range 040-102 blocks 040-044 and 101-102 only', () => {
    const r = ctx.adminSaveSettings({ pin: '1234', floorHours: [2, 2, 2, 2, 2], blockedRaw: '040-102' });
    assert.equal(r.blockedCount, 7);
  });
}

console.log('Blocked rooms');
{
  const { ctx } = S();
  const r = ctx.adminSaveSettings({ pin: '1234', floorHours: [2, 2, 2, 2, 2], blockedRaw: '105, ٢١٢\n301 - 303،  999 abc 130-120' });
  t('counting valid entries and ignoring the rest', () => {
    // 105, 212, 301, 302, 303 and 120..130 (a reversed range is accepted) = 5 + 11
    assert.equal(r.blockedCount, 16);
    assert.deepEqual(r.ignored.sort(), ['999', 'abc'].sort());
  });
  t('a blocked room cannot book', () => { const b = ctx.bookSlot({ room: '212', name: 'خالد حسن', date: '2026-11-23', start: 7 }); assert.ok(!b.ok); assert.match(b.error, /not allowed/); });
  t('rooms inside a blocked range are refused', () => { assert.ok(!ctx.bookSlot({ room: '302', name: 'خالد حسن', date: '2026-11-23', start: 7 }).ok); assert.ok(!ctx.bookSlot({ room: '125', name: 'خالد حسن', date: '2026-11-23', start: 7 }).ok); });
  t('rooms outside the range are allowed', () => assert.ok(ctx.bookSlot({ room: '304', name: 'خالد حسن', date: '2026-11-23', start: 7 }).ok));
  t('the blocked list is never sent to the browser', () => assert.ok(!JSON.stringify(ctx.getSchedule({ room: '212' })).includes('blocked')));
}

console.log('My bookings and cancellation');
{
  const { ctx, cacheStore } = S();
  const b = ctx.bookSlot({ room: '215', name: 'أحمد حسن', date: '2026-11-23', start: 7 });
  const id = ctx.getMyBookings({ room: '215', name: 'احمد حسن' }).bookings[0].id; // a different alef form
  t('name matching ignores the alef form', () => assert.ok(id));
  t('a wrong name is refused', () => { const r = ctx.getMyBookings({ room: '215', name: 'محمد حسن' }); assert.ok(!r.ok); assert.match(r.error, /not registered for room 215/); });
  t('cancelling with a wrong name is refused', () => assert.ok(!ctx.cancelMyBooking({ id, room: '215', name: 'محمد حسن' }).ok));
  t('cancelling with a wrong room is refused', () => assert.ok(!ctx.cancelMyBooking({ id, room: '216', name: 'أحمد حسن' }).ok));
  t('a valid cancellation frees the slot', () => {
    const r = ctx.cancelMyBooking({ id, room: '215', name: 'أحمد حسن' });
    assert.ok(r.ok); assert.equal(r.bookings.length, 0);
    assert.equal(ctx.getSchedule({ room: '215' }).weeks[0].days[0].slots[0].status, 'free');
  });
  t('the slot can be booked again after a cancellation', () => assert.ok(ctx.bookSlot({ room: '216', name: 'سعد حسن', date: '2026-11-23', start: 7 }).ok));
  t('cancelling twice fails', () => assert.ok(!ctx.cancelMyBooking({ id, room: '215', name: 'أحمد حسن' }).ok));
  t('temporary lockout after repeated wrong attempts', () => {
    const id2 = ctx.getMyBookings({ room: '216', name: 'سعد حسن' }).bookings[0].id;
    for (let i = 0; i < 8; i++) ctx.cancelMyBooking({ id: id2, room: '216', name: 'غلط حسن' });
    const r = ctx.cancelMyBooking({ id: id2, room: '216', name: 'سعد حسن' });
    assert.ok(!r.ok); assert.match(r.error, /Too many/);
  });
}

console.log('Admin');
{
  const { ctx, cacheStore, sheets } = S();
  ctx.bookSlot({ room: '215', name: 'أحمد حسن', date: '2026-11-23', start: 7 });
  t('wrong PIN', () => assert.ok(!ctx.adminLogin('0000').ok));
  t('the PIN from the ADMIN_PIN script property works', () => { const r = ctx.adminLogin('1234'); assert.ok(r.ok); assert.equal(r.bookings.length, 1); assert.equal(r.bookings[0].name, 'أحمد حسن'); });
  t('the new Settings sheet keeps the adminPin cell empty (no PIN in the sheet by default)', () => assert.equal(sheets['Settings'].data.find(r => r[0] === 'adminPin')[1], ''));
  t('changing the PIN', () => { assert.ok(ctx.adminChangePin({ pin: '1234', newPin: 'abc12345' }).ok); assert.ok(!ctx.adminLogin('1234').ok); assert.ok(ctx.adminLogin('abc12345').ok); });
  t('a short new PIN is refused', () => assert.ok(!ctx.adminChangePin({ pin: 'abc12345', newPin: '12' }).ok));
  t('admin cancellation', () => { const id = ctx.adminLogin('abc12345').bookings[0].id; const r = ctx.adminCancel({ pin: 'abc12345', id }); assert.ok(r.ok); assert.equal(r.bookings.length, 0); });
  t('invalid floorHours value is refused', () => assert.ok(!ctx.adminSaveSettings({ pin: 'abc12345', floorHours: [2, 2, 3, 2, 2], blockedRaw: '' }).ok));
  t('lockout after 5 wrong attempts', () => { for (let i = 0; i < 5; i++) ctx.adminLogin('x'); const r = ctx.adminLogin('abc12345'); assert.ok(!r.ok); assert.match(r.error, /Too many/); });
  t('admin functions without a PIN are refused', () => { delete cacheStore.f_admin; assert.ok(!ctx.adminCancel({ id: 'x' }).ok); assert.ok(!ctx.adminSaveSettings({ floorHours: [2, 2, 2, 2, 2] }).ok); });
}

console.log('Residence name (SITE_NAME script property)');
{
  t('no residence name in the code: empty by default', () => assert.equal(S().ctx.getSchedule().site, ''));
  t('the SITE_NAME script property is returned (trimmed)', () => assert.equal(createServer({ props: { SITE_NAME: '  Dorm A  ' } }).ctx.getSchedule({ room: '215' }).site, 'Dorm A'));
}

console.log('Admin PIN not set up');
{
  const { ctx, props } = createServer({ props: { ADMIN_PIN: null } });
  ctx.getSchedule();
  t('with no script property and an empty sheet cell, every PIN is refused', () => {
    ['', '1234', 'anything'].forEach(p => { const r = ctx.adminLogin(p); assert.ok(!r.ok); assert.match(r.error, /not set up/); });
  });
  t('an empty PIN never unlocks the admin API', () => assert.ok(!ctx.adminChangePin({ pin: '', newPin: 'abcd1234' }).ok));
  t('setting the script property enables the admin panel', () => { props.ADMIN_PIN = ' s3cret '; assert.ok(ctx.adminLogin('s3cret').ok); });
  t('a PIN saved from the panel takes priority over the script property', () => {
    assert.ok(ctx.adminChangePin({ pin: 's3cret', newPin: 'n3wpin' }).ok);
    assert.ok(!ctx.adminLogin('s3cret').ok); assert.ok(ctx.adminLogin('n3wpin').ok);
  });
}

console.log('Residents registry (storage)');
{
  const { ctx, sheets } = S();
  ctx.setupSheets();
  t('setupSheets creates the Residents sheet', () => assert.deepEqual(sheets['Residents'].data[0], ['ID', 'Room', 'Name', 'Registered', 'Source']));
  t('registration is open by default', () => {
    assert.equal(sheets['Settings'].data.find(r => r[0] === 'registration')[1], 'open');
    assert.equal(ctx.readSettings_().registration, 'open');
  });
  t('a hand-edited "Closed" cell is understood', () => {
    sheets['Settings'].data.find(r => r[0] === 'registration')[1] = ' Closed ';
    assert.equal(ctx.readSettings_().registration, 'closed');
  });
  t('an added resident is stored as text', () => {
    ctx.addResident_('001', 'Ground One', 'student');
    const row = sheets['Residents'].data[1];
    assert.strictEqual(row[1], '001'); assert.equal(row[2], 'Ground One'); assert.equal(row[4], 'student'); assert.ok(row[0] && row[3]);
  });
  t('a pasted roster (no ID or date, numeric or Arabic-digit rooms) is read; bad rows are ignored', () => {
    sheets['Residents'].data.push(['', 5, 'Pasted Number'], ['', '٢١٥', 'Arabic Digits'], ['', '999', 'Bad Room'], ['', '216', '  '], ['', '', '']);
    const list = ctx.readResidents_();
    assert.deepEqual(list.map(r => r.room + ':' + r.name), ['001:Ground One', '005:Pasted Number', '215:Arabic Digits']);
    assert.equal(list[1].source, 'admin');
  });
  t('a resident is found by room and name key only', () => {
    const list = ctx.readResidents_();
    assert.equal(ctx.findResident_(list, '215', 'digits  ARABIC').name, 'Arabic Digits');
    assert.equal(ctx.findResident_(list, '216', 'Arabic Digits'), null);
    assert.equal(ctx.residentsOfRoom_(list, '215').length, 1);
  });
}

const NOT_REGISTERED = /This name is not registered for room \d{3}\. Check the spelling of your full name, or ask the admin\./;

console.log('Resident verification: booking');
{
  const m = createServer(); const { ctx, sheets } = m;
  const book = (room, name, date, start, confirm) => ctx.bookSlot({ room, name, date, start, confirmRegistration: confirm });
  const residents = () => ctx.readResidents_().map(r => r.room + ':' + r.name);
  const bookings = () => ctx.readBookings_();

  t('a new student is asked to confirm, and nothing is saved', () => {
    const r = book('201', '  Ali   Ahmed ', '2026-11-23', 7);
    assert.equal(r.ok, false); assert.equal(r.needsConfirmation, true); assert.equal(r.room, '201'); assert.equal(r.name, 'Ali Ahmed');
    assert.deepEqual(residents(), []); assert.equal(bookings().length, 0);
  });
  t('a single word is not enough to register', () => {
    const r = book('201', 'Ali', '2026-11-23', 7, true);
    assert.ok(!r.ok); assert.ok(!r.needsConfirmation); assert.match(r.error, /full name/); assert.deepEqual(residents(), []);
  });
  t('confirming registers the student and books', () => {
    const r = book('201', 'Ali Ahmed', '2026-11-23', 7, true);
    assert.ok(r.ok, r.error); assert.deepEqual(residents(), ['201:Ali Ahmed']); assert.equal(bookings().length, 1);
    assert.equal(ctx.readResidents_()[0].source, 'student');
  });
  t('a failed booking never registers anyone', () => {
    assert.ok(!book('201', 'Late Comer', '2026-11-23', 7, true).ok);   // slot taken
    assert.ok(!book('202', 'Past Person', '2026-11-20', 7, true).ok);  // past
    assert.deepEqual(residents(), ['201:Ali Ahmed']);
  });
  t('a known name books without confirmation; word order and case do not matter', () => {
    openWeekAfter(m, '2026-11-29');
    const r = book('201', 'ahmed  ALI', '2026-11-30', 7);
    assert.ok(r.ok, r.error);
  });
  t('the booking is stored under the registered name', () => assert.deepEqual(bookings().map(b => b.name), ['Ali Ahmed', 'Ali Ahmed']));
  t('both students of a room can book one 2h slot each; a third name is refused', () => {
    assert.ok(book('201', 'Bilal Omar', '2026-12-01', 7, true).ok);
    openWeekAfter(m, '2026-12-06');   // a week in which the room still has its full allowance
    const r = book('201', 'Third Person', '2026-12-11', 7, true);
    assert.ok(!r.ok); assert.ok(!r.needsConfirmation); assert.match(r.error, NOT_REGISTERED);
    assert.deepEqual(residents(), ['201:Ali Ahmed', '201:Bilal Omar']);
  });
  t('the same name can register in another room', () => {
    assert.ok(book('305', 'Ali Ahmed', '2026-12-08', 7, true).ok);
    assert.deepEqual(residents(), ['201:Ali Ahmed', '201:Bilal Omar', '305:Ali Ahmed']);
  });
  t('closed registration refuses new names with the same message and keeps known names working', () => {
    openWeekAfter(m, '2026-12-13');
    sheets['Settings'].data.find(r => r[0] === 'registration')[1] = 'closed';
    const closed = book('202', 'New Student', '2026-12-16', 7, true);
    const wrong = book('305', 'Wrong Name', '2026-12-16', 9, true);
    const full = book('201', 'Third Person', '2026-12-18', 9, true);
    [closed, wrong, full].forEach(r => { assert.ok(!r.ok); assert.ok(!r.needsConfirmation); assert.match(r.error, NOT_REGISTERED); });
    assert.equal(closed.error.replace('202', ''), full.error.replace('201', ''));
    assert.ok(book('305', 'Ali Ahmed', '2026-12-15', 7).ok);
  });
  t('refusals never reveal registered names', () => assert.ok(!/Ali|Bilal/.test(book('201', 'Third Person', '2026-12-18', 9).error)));
  t('repeated refusals never lock bookSlot', () => {
    for (let i = 0; i < 20; i++) book('201', 'Third Person', '2026-12-18', 9);
    assert.ok(book('201', 'Bilal Omar', '2026-12-18', 9).ok);
  });
  t('the registry is never sent with the schedule', () => assert.ok(!/Ahmed|Bilal|resident/i.test(JSON.stringify(ctx.getSchedule({ room: '201' })))));
}
{
  const m = createServer(); const { ctx } = m;
  ctx.adminSaveSettings({ pin: '1234', floorHours: [4, 4, 4, 4, 4], blockedRaw: '102' });
  t('a blocked room cannot register', () => {
    const r = ctx.bookSlot({ room: '102', name: 'Blocked Person', date: '2026-11-23', start: 7, confirmRegistration: true });
    assert.ok(!r.ok); assert.match(r.error, /not allowed/); assert.equal(ctx.readResidents_().length, 0);
  });
  t('4h floor: one booking per room per week; the roommate gets the next week', () => {
    const book = (name, date) => ctx.bookSlot({ room: '101', name, date, start: 7, confirmRegistration: true });
    assert.ok(book('First Student', '2026-11-23').ok);
    assert.match(book('Second Student', '2026-11-24').error, /one 4-hour slot per room/);
    assert.equal(ctx.readResidents_().length, 1);
    openWeekAfter(m, '2026-11-29');
    assert.ok(book('Second Student', '2026-12-01').ok);
  });
}

console.log('Resident verification: My bookings and cancel');
{
  const { ctx, cacheStore } = createServer();
  const book = (room, name, date) => ctx.bookSlot({ room, name, date, start: 7, confirmRegistration: true });
  book('201', 'Ali Ahmed', '2026-11-23');
  book('201', 'Bilal Omar', '2026-11-24');
  const mine = ctx.getMyBookings({ room: '201', name: 'ahmed ali' });
  t('a registered name sees only its own bookings', () => { assert.ok(mine.ok); assert.deepEqual(mine.bookings.map(b => b.date), ['2026-11-23']); });
  const id = mine.bookings[0].id;
  t('an unregistered name is refused with the generic message', () => {
    [ctx.getMyBookings({ room: '201', name: 'Some One' }), ctx.cancelMyBooking({ id, room: '201', name: 'Some One' })]
      .forEach(r => { assert.ok(!r.ok); assert.match(r.error, NOT_REGISTERED); });
  });
  t('a roommate cannot cancel the booking of the other student', () => {
    const r = ctx.cancelMyBooking({ id, room: '201', name: 'Bilal Omar' });
    assert.ok(!r.ok); assert.match(r.error, /does not match/);
  });
  t('a booking without a registered name cannot be opened', () => {
    ctx.getResidentsSheet_().data.splice(1, 1);   // Ali is removed from the sheet
    assert.ok(!ctx.getMyBookings({ room: '201', name: 'Ali Ahmed' }).ok);
    assert.ok(!ctx.cancelMyBooking({ id, room: '201', name: 'Ali Ahmed' }).ok);
  });
  t('a room with no registered names is refused without counting towards a lockout', () => {
    for (let i = 0; i < 12; i++) assert.match(ctx.getMyBookings({ room: '401', name: 'Some One' }).error, NOT_REGISTERED);
    assert.equal(cacheStore.f_room_401, undefined);
  });
  t('repeated unregistered attempts lock the room', () => {
    for (let i = 0; i < 8; i++) ctx.getMyBookings({ room: '201', name: 'Some One' });
    assert.match(ctx.getMyBookings({ room: '201', name: 'Bilal Omar' }).error, /Too many/);
  });
}

console.log('Resident verification: admin');
{
  const { ctx, sheets } = createServer();
  const pin = '1234';
  const add = (room, name) => ctx.adminAddResident({ pin, room, name });
  const update = (id, room, name) => ctx.adminUpdateResident({ pin, id, room, name });
  const idOf = name => ctx.adminLogin(pin).residents.find(r => r.name === name).id;
  const bookings = () => ctx.readBookings_().map(b => [b.room, b.name, b.status].join(':'));

  t('the resident functions need the PIN', () => {
    [ctx.adminAddResident({ room: '201', name: 'No Pin' }), ctx.adminUpdateResident({ pin: 'x', id: 'x' }), ctx.adminDeleteResident({ id: 'x' })].forEach(r => assert.ok(!r.ok));
    assert.equal(ctx.readResidents_().length, 0);
  });
  t('adding a resident (Arabic digits accepted)', () => {
    const r = add('٢٠١', 'Ali Ahmed');
    assert.ok(r.ok, r.error); assert.deepEqual(r.residents.map(x => [x.room, x.name, x.source].join(':')), ['201:Ali Ahmed:admin']);
  });
  t('invalid room, short name, duplicate and third name are refused', () => {
    assert.match(add('999', 'Some One').error, /Invalid room/);
    assert.match(add('202', 'A').error, /at least 2/);
    assert.match(add('201', 'ahmed ali').error, /already registered/);
    assert.ok(add('201', 'Bilal Omar').ok);
    assert.match(add('201', 'Third Person').error, /already has 2/);
  });
  t('update has the same validation', () => {
    const id = idOf('Bilal Omar');
    assert.match(update(id, '999', 'Bilal Omar').error, /Invalid room/);
    assert.match(update(id, '201', 'B').error, /at least 2/);
    assert.match(update(id, '201', 'Ali Ahmed').error, /already registered/);
    assert.ok(add('305', 'Sami Nour').ok); assert.ok(add('305', 'Rami Said').ok);
    assert.match(update(id, '305', 'Bilal Omar').error, /already has 2/);
    assert.match(update('nope', '201', 'Bilal Omar').error, /does not exist/);
  });
  t('a move on the same floor takes the upcoming bookings along', () => {
    assert.ok(ctx.bookSlot({ room: '201', name: 'Ali Ahmed', date: '2026-11-23', start: 7 }).ok);
    const r = update(idOf('Ali Ahmed'), '210', 'Ali Ahmad');
    assert.ok(r.ok, r.error); assert.equal(r.moved, 1); assert.equal(r.cancelled, 0);
    assert.deepEqual(bookings(), ['210:Ali Ahmad:Active']);
    assert.equal(ctx.getMyBookings({ room: '210', name: 'Ali Ahmad' }).bookings.length, 1);
  });
  t('a move to another floor cancels the upcoming bookings', () => {
    const r = update(idOf('Ali Ahmad'), '110', 'Ali Ahmad');
    assert.ok(r.ok, r.error); assert.equal(r.moved, 0); assert.equal(r.cancelled, 1);
    assert.deepEqual(bookings(), ['210:Ali Ahmad:Cancelled']);
  });
  t('deleting a resident keeps their bookings', () => {
    assert.ok(ctx.bookSlot({ room: '201', name: 'Bilal Omar', date: '2026-11-24', start: 7 }).ok);
    const r = ctx.adminDeleteResident({ pin, id: idOf('Bilal Omar') });
    assert.ok(r.ok); assert.ok(!r.residents.some(x => x.name === 'Bilal Omar'));
    assert.equal(r.bookings.length, 1); assert.equal(r.bookings[0].name, 'Bilal Omar');
  });
  t('pasted rows get unique IDs when the panel loads, so they can be deleted', () => {
    sheets['Residents'].data.push(['', '401', 'Pasted One'], ['same', '402', 'Pasted Two'], ['same', '403', 'Pasted Three']);
    const list = ctx.adminLogin(pin).residents;
    assert.ok(list.every(x => x.id)); assert.equal(new Set(list.map(x => x.id)).size, list.length);
    const r = ctx.adminDeleteResident({ pin, id: idOf('Pasted Three') });
    assert.ok(r.residents.some(x => x.name === 'Pasted Two')); assert.ok(!r.residents.some(x => x.name === 'Pasted Three'));
  });
  t('the registration mode is saved with the settings, and kept when omitted', () => {
    const save = extra => ctx.adminSaveSettings(Object.assign({ pin, floorHours: [2, 2, 2, 2, 2], blockedRaw: '' }, extra));
    assert.equal(save({ registration: 'closed' }).settings.registration, 'closed');
    assert.equal(save({}).settings.registration, 'closed');
    assert.ok(!save({ registration: 'maybe' }).ok);
    assert.equal(save({ registration: 'open' }).settings.registration, 'open');
  });
}

console.log(`\nDone: ${pass} tests passed` + (process.exitCode ? ' - there are failures' : ''));
