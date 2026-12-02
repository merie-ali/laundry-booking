# Laundry Booking

A Google Apps Script web app for booking laundry slots. Data is stored in a Google Sheet (a **Bookings**, a **Settings** and a **Residents** tab).

## Setup (one time)

1. Create a new Google Sheet, then open **Extensions > Apps Script**.
2. Paste the contents of `src/Code.gs` over the default file.
3. Add a new HTML file named exactly **`Index`** (the **+** button > HTML) and paste the contents of `src/Index.html` into it.
4. In **Project Settings**, enable "Show `appsscript.json` manifest file in editor", then replace its contents with the provided `src/appsscript.json`. It sets the time zone to Europe/Bucharest and allows access without a Google account.
5. Set the admin PIN: **Project Settings > Script properties > Add script property**, name `ADMIN_PIN`, value a PIN of your choice (4-12 letters or digits). The PIN is never stored in the code; until this property exists, the admin panel stays locked.
   Optional: add a second property `SITE_NAME` with your residence name; it is shown under the title. It is kept out of the code on purpose.
6. Run the **`setupSheets`** function once from the editor and approve the permissions.
7. **Deploy > New deployment > Web app**
   - Execute as: **Me**
   - Who has access: **Anyone**
   - Copy the web app URL and share it with the residents.

After any later code change: **Deploy > Manage deployments >** edit the deployment **> New version**.

### Upgrading from a version without resident verification

Start with an empty booking list, so that every student registers with a first booking:

1. Tell the residents that current bookings will be cleared and that they need to book again.
2. Update `Code.gs` and `Index.html`, then publish a new version of the existing deployment (the URL stays the same).
3. In the spreadsheet, rename the `Bookings` tab to `Bookings-old` (it keeps the history).
4. Run **`setupSheets`** once. It creates an empty `Bookings` tab and the `Residents` tab; your settings stay.
5. Keep registration **Open** until most students have booked once, check the Residents list, then switch it to **Closed**.

## Using the app

- **Book a slot:** type your room number at the top (the slot length depends on your floor), pick the week, the day and a slot, then enter your full name. At the first booking you are asked to confirm your room and name, which registers you. The room is remembered on the device.
- **My bookings:** enter your room number and registered name to see your upcoming slots or cancel them.
- **Admin (gear icon):** log in with the PIN you set in the `ADMIN_PIN` script property. You can change it later from the panel (the new PIN is saved in the Settings tab, which then takes priority over the script property).
  - **Slot length per floor:** choose 2 hours or 4 hours separately for each floor (ground floor, 1, 2, 3, 4), or use *All 2 h* / *All 4 h*. This is what lets you run an A/B test, e.g. floors 1-2 on 2-hour slots and floors 3-4 on 4-hour slots.
  - **Blocked rooms:** 3-digit room numbers separated by commas or new lines. Ground-floor rooms start with 0 (e.g. `005`). Ranges such as `301-305` or `001-010` are allowed.
  - **Residents:** search, add, edit and delete registered names, and set registration to **Open** or **Closed** (applied with *Save settings*). Editing a resident moves their upcoming bookings if the new room is on the same floor and cancels them if it is on another floor. Deleting a resident keeps their bookings.
  - View every upcoming booking and cancel any of them.

## Rules implemented

- Open Monday to Saturday, 07:00 to 23:00. Closed on Sundays.
- Weeks start on Monday. Bookings are open for the current week and the next one (on Sunday, the window starts from the coming Monday).
- Valid rooms: 001-044 (ground floor), 101-144, 201-244, 301-344 and 401-444.
- The slot length is set **per floor** (2 or 4 hours). Slots are on a fixed grid: 2-hour slots start at 07, 09, ..., 21 and 4-hour slots at 07, 11, 15, 19. A 4-hour slot is exactly two 2-hour slots.
- Weekly limits follow the mode of the room's floor:
  - **2-hour floor:** each student can book **one** slot per week, and each room can hold **two** bookings per week (one per student, since a room has two students).
  - **4-hour floor:** each room can book **one** slot per week.
- **Each floor has its own laundry room**, so bookings are independent per floor: a student only sees (and can only clash with) bookings of their own floor. A 4-hour booking on floor 2 has no effect on the slots of floor 1. Within a floor, a booking blocks any overlapping slot, so it also holds if the slot length of that floor is changed later.
- **Only registered names can book.** Each room holds up to two names. A new student registers at the first successful booking by confirming a full name (first and last name); after that only the admin can change it. With registration closed, only the admin adds names.
- A student is identified by room number + name. Case, extra spaces, word order, Arabic diacritics and alef variants are ignored; the spelling must otherwise match. The booking is stored under the registered name.
- The room limit is counted in hours (4 hours per room per week), so it still holds if a floor's slot length is changed in the middle of a week. Changing a floor affects new bookings only; existing bookings keep their length.
- A slot that has already started cannot be booked or cancelled, and a booked slot cannot be double-booked.

## Settings in `CONFIG` (top of `Code.gs`)

`TZ` time zone - `OPEN_HOUR` / `CLOSE_HOUR` opening hours - `WEEKS_AHEAD` number of bookable weeks - `WEEKLY_HOURS` weekly allowance per room (hours) - `MAX_PER_PERSON_WEEK` bookings per student per week - `MIN_FLOOR` / `MAX_FLOOR` floors (0 = ground floor) - `OFF_DAYS` days off.

## Data sheets

- **Bookings:** one row per booking (ID, date, day, from/to hour, room, name, booked at, status `Active` / `Cancelled`). Cancelled bookings stay in the sheet as a history.
- **Residents:** one row per registered name (ID, room, name, registered at, source `student` / `admin`). You may paste a roster into the Room and Name columns; missing IDs are filled in when the admin panel loads.
- **Settings:** `floorHours`, `slotHours`, `blockedRaw`, `registration` (`open` / `closed`) and `adminPin` (empty until you change the PIN from the panel; empty means the `ADMIN_PIN` script property is used). You can also edit these directly in the sheet. Keep the spreadsheet private: it holds the residents' names and the PIN.
  - `floorHours` is a list for floors 0, 1, 2, 3, 4 in order, e.g. `2,2,4,4,2` (floors 2 and 3 on 4-hour slots).
  - `slotHours` is only a fallback, used for a floor that has no valid entry in `floorHours` (so older deployments that only had `slotHours` keep working).

## Security note

Residents are identified by room number and name only (no accounts), so anyone who knows both can book or cancel as that student. While registration is open, anyone can also take a free place in a room; the admin can correct this, and closing registration prevents it. After several wrong attempts in *My bookings* or cancellation the app locks that room for 10 minutes (the admin login has its own lockout). Booking attempts are never locked, so nobody can lock a room out of booking on purpose. Registered names and booker names are never shown to students; the public schedule shows only the room number.

## Running the 2h vs 4h test

1. Open the admin panel and give some floors 2-hour slots and the others 4-hour slots, then save. Keep the setup unchanged for a few weeks.
2. Every booking row stores its start and end hour and its room, so the slot length and the floor can be read straight from the **Bookings** sheet: slot length = `To - From`, floor = first digit of the room.
3. Useful things to compare per group of floors: number of bookings per week, share of slots that stay free, cancellations (`Status = Cancelled`) and how many different rooms book at all.
4. Because every floor has its own laundry room, the floors are independent of each other, which keeps the comparison clean. Floors differ in size and habits, so if you can, swap the modes between groups of floors after a few weeks to check that the result does not come from the floors themselves.

## Project structure

```
src/                     Everything that is deployed to Apps Script
  Code.gs                Server code (rules, Google Sheets storage, admin API)
  Index.html             The web page (HTML, CSS and JavaScript in one file)
  appsscript.json        Manifest: time zone, V8 runtime, web app access
tests/
  gas-mock.js            Small mock of SpreadsheetApp, CacheService, LockService, ...
  logic.test.js          Server logic tests (run Code.gs inside Node)
  ui.test.js             Browser test (Playwright) of Index.html against the mock
docs/features/           Design notes for features
CLAUDE.md                Project notes and conventions for Claude Code
```

## Development

Requirements: Node.js 20 or newer.

```bash
npm install
npx playwright install chromium   # once, for the UI test
npm test                          # logic tests + browser test
```

The tests never touch Google: `tests/gas-mock.js` imitates the Apps Script services, and the browser test connects `google.script.run` to the same mock.

### Deploying with clasp (optional)

[clasp](https://github.com/google/clasp) pushes `src/` to the Apps Script project, so the editor copy/paste is no longer needed.

1. `npm install -g @google/clasp`, then `clasp login`. Turn on the **Apps Script API** at <https://script.google.com/home/usersettings>.
2. Copy `.clasp.json.example` to `.clasp.json` and put the project's Script ID in it (Project Settings > IDs). `.clasp.json` is git-ignored.
3. `clasp push` uploads the code. To publish it under the existing web app URL, create a new version on the existing deployment: `clasp deploy --deploymentId <ID> --description "what changed"` (see `clasp deployments` for the ID).
