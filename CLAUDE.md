# Laundry Booking

Google Apps Script web app (Google Sheet as the database) that lets the residents of a student dorm book laundry slots. Students open one public URL (shared as a QR code), no accounts. The owner/admin manages it from a PIN-protected panel inside the page.

Everything in this repository (code, comments, UI text, error messages, docs, test names) is written in **English**. The UI is LTR. The owner speaks Arabic, so replies to the owner may be in Arabic, but nothing Arabic goes into the repo except test data (Arabic names/digits used to test normalisation).

## Layout

- `src/Code.gs` - server code. Sections in order: Configuration, Entry points, Public API (called via `google.script.run`), Admin, Schedule builder, Storage (Google Sheets), Helpers, Locking and abuse protection.
- `src/Index.html` - the whole front end (CSS, HTML, JS in one file). JS sections: Helpers, Modals, Schedule, Booking, My bookings, Admin, Start.
- `src/appsscript.json` - manifest (time zone Europe/Bucharest, V8, web app runs as the deployer, access `ANYONE_ANONYMOUS`).
- `tests/` - `gas-mock.js` (mock of Apps Script services), `logic.test.js` (server tests), `ui.test.js` (Playwright test of `Index.html`).
- `docs/features/` - design notes for features that are planned or in progress.

## Commands

```bash
npm install && npx playwright install chromium   # once
npm test            # logic tests, then the browser test
npm run test:logic  # fast, no browser
```

Run `npm test` before every commit. Set `CHROME_PATH` to use an existing Chrome/Chromium instead of the Playwright one.

## Business rules (current behaviour)

- Open Monday-Saturday 07:00-23:00, closed on Sunday. Weeks start on Monday. Bookable window: one week only (`WEEKS_AHEAD = 1`), Monday to Saturday; the next week opens on Sunday at 00:00. Time zone `Europe/Bucharest`.
- Rooms: 001-044 (ground floor, leading zero), 101-144, 201-244, 301-344, 401-444. The floor is the first digit.
- **Every floor has its own laundry room**, so bookings are independent per floor: a floor only sees, and can only clash with, its own bookings.
- **Slot length is set per floor** by the admin (`floorHours` setting, e.g. `2,2,4,4,2`). This is an A/B test of 2-hour vs 4-hour slots. Fixed grids: 2h starts at 7, 9, ..., 21; 4h starts at 7, 11, 15, 19.
- Weekly limits follow the floor's mode. 2h floor: 1 slot per student (identified by room + name) and 2 per room. 4h floor: 1 slot per room. The room allowance is counted in hours (4 per week), so it survives a mode change.
- The admin can block rooms (list/ranges). The blocked list and booker names are never sent to the browser; the public schedule exposes only the room number of a taken slot.
- **Only registered names can book** (`RESIDENTS_PER_ROOM = 2` per room). A new student registers with a full name (two words or more) at the first successful booking, after confirming it; afterwards only the admin changes it. The `registration` setting (`open` / `closed`) controls self-registration. Booking, My bookings and cancellation all match room + name against the registry; the booking is stored under the registered name. One refusal message covers a full room, closed registration and a wrong name. Registered names are only sent to an authenticated admin.
- Name matching (`nameKey_`) ignores case, extra spaces, word order, Arabic diacritics and alef variants.
- The slot grid depends on the room, so the page is room-first: the room field at the top calls `getSchedule({ room })`; the booking dialog only asks for the name.

## Data (Google Sheet, text-formatted cells)

- `Bookings`: ID, Date (`yyyy-MM-dd` text), Day, From, To, Room, Name, Created, Status (`Active` / `Cancelled`).
- `Residents`: ID, Room, Name, Registered, Source (`student` / `admin`). Rows may be pasted by hand without ID or date.
- `Settings` (key/value): `registration`, `floorHours`, `slotHours` (fallback for floors without a valid `floorHours` entry), `blockedRaw`, `adminPin` (empty by default; then the PIN comes from the `ADMIN_PIN` script property, and with neither set the admin API refuses every PIN). There is no default PIN in the code.

## Server API (`google.script.run`)

`getSchedule({room?})`, `bookSlot({room,name,date,start,confirmRegistration?})`, `getMyBookings({room,name})`, `cancelMyBooking({id,room,name})`, `adminLogin(pin)`, `adminSaveSettings({pin,floorHours,blockedRaw,registration?})`, `adminAddResident({pin,room,name})`, `adminUpdateResident({pin,id,room,name})`, `adminDeleteResident({pin,id})`, `adminCancel({pin,id})`, `adminChangePin({pin,newPin})`, `setupSheets()`. All return `{ ok: true, ... }` or `{ ok: false, error, refresh }` (`refresh: true` tells the page to reload the schedule). `bookSlot` may instead return `{ ok: false, needsConfirmation: true, room, name }`, with nothing saved.

## Conventions and gotchas

- **`src/Code.gs` must stay pure ASCII.** Use `\uXXXX` escapes for non-ASCII characters in regex literals. After editing run `grep -nP '[^\x00-\x7F]' src/Code.gs` (must print nothing). Some file-writing tools decode `\uXXXX` sequences in the content they write, so re-check after writing.
- In `src/Index.html` JavaScript, build non-ASCII characters with `String.fromCharCode`, and avoid apostrophes inside single-quoted strings (it broke the page once).
- Dates are `yyyy-MM-dd` strings handled with UTC arithmetic; never store real Date objects in the sheet. Keep sheet cells text-formatted (`@`) so Sheets does not convert dates or turn `001` into `1`.
- Strip formula-injection characters from names. Keep the admin lockout and the per-room failure throttle.
- Everything that changes bookings runs inside `withLock_` (LockService) and re-checks the rules on the server; the browser is never trusted.
- Apps Script has no modules: all `.gs` files share one global scope. Top-level `const` is turned into `var` by the test mock only.
- Public error messages must not reveal private data (booker names, blocked rooms).
- Keep the test hooks stable: `tests/ui.test.js` relies on element IDs in `Index.html` (`#gRoom`, `#roomNote`, `#days`, `#slots`, `#mBook`, `#bName`, `#bGo`, `#tabMine`, `#mineList`, `#btnAdmin`, `#aPin`, `#aFloors`, `#aBlocked`, `#aSave`, `#mVerify`, `#vYes`, `#vNo`, `#aReg`, `#aResRoom`, `#aResName`, `#aResAdd`, `#aResList`, ...). If you rename one, update the test in the same commit.

## Git workflow

- Conventional Commits: `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:` with an optional scope (`feat(admin): ...`). Subject in the imperative, at most 72 characters, body explains why when it is not obvious.
- Small, focused commits; tests pass at every commit that changes behaviour. New behaviour comes with tests.
- Work on `main` only for the initial history; later work goes on `feature/<name>` branches merged through pull requests.
- Never commit secrets or deployment details: no Script ID (`.clasp.json` is git-ignored), no web app URL, no spreadsheet ID, no admin PIN, no residence name or location (it comes from the `SITE_NAME` script property), no real names or room data. The repository is public.

## Deploying

The owner currently pastes `src/` into the Apps Script editor (see README) or uses clasp (`clasp push`, then `clasp deploy --deploymentId <id>` to keep the same URL). After a deploy, run `setupSheets` once if the sheets are new.

## Design notes

- `docs/features/resident-verification.md` - design of the resident registry (implemented).
