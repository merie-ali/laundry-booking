# Plan: building the initial git history

The code in this folder was written as one working version. This plan turns it into a readable history of 16 commits, **without changing the final result**: the tree at the last commit must be identical to the files you start with. The history is a logical reconstruction ordered by layers (core -> storage -> schedule -> booking -> admin -> UI -> tests -> docs). It does not claim to be the real chronological development, so do not fake commit dates.

## Rules

- Do not edit, reformat or fix any content. If you find a bug or something worth improving, write it down and tell the owner at the end; do not change it.
- Before touching anything: `cp -r . ../laundry-booking-final` (the reference copy, kept outside the repo). Do not commit it.
- Create the repo with `git init -b main`. The owner has already set `user.name`, `user.email` and the `origin` remote for this repo; do not change them. **Do not push.**
- Build each intermediate commit by writing a *partial* version of a file into the working tree, committing it, and continuing. Partial files keep the final order of the sections, so each later commit only adds hunks. Generate partial files with a throwaway script in `/tmp` (select sections by the banner comments), never by hand-editing the repo files.
- Files that have not reached their commit yet stay untracked; only `git add` what the commit lists.
- Every intermediate `src/Code.gs` must pass `node --check` (copy it to a `.js` file in `/tmp` first). Every intermediate `src/Index.html` must be valid HTML, and its `<script>` block (when present) must parse.
- The browser script in `src/Index.html` is one wrapper function that ends with `})();`. In partial versions (commits 10 and 11) include only the sections listed, then close the wrapper with `})();` so the script still parses. The script sections are marked by `// ───────── Name ─────────` comments (Helpers, Modals, Schedule, Booking, My bookings, Admin, Start). For `Code.gs`, the banners are `// ----...` lines, with the section name on the line between two of them.
- Commit messages follow Conventional Commits, with a short body saying what the commit adds and why.

## Commits

`src/Code.gs` has these sections, marked by banner comments: file header, Configuration, Entry points, Public API, Admin, Schedule builder, Storage (Google Sheets), Helpers, Locking and abuse protection.

| # | Message | Contents |
|---|---------|----------|
| 1 | `chore: add project scaffolding` | `.gitignore`, `.gitattributes`, `.clasp.json.example`, `src/appsscript.json` |
| 2 | `feat(core): add configuration and shared helpers` | `Code.gs` with the file header, Configuration, Helpers, Locking and abuse protection |
| 3 | `feat(storage): store bookings and settings in Google Sheets` | + the Storage section |
| 4 | `feat(schedule): build the weekly schedule per floor` | + Entry points (`doGet`, `setupSheets`), Schedule builder, and `getSchedule` from the Public API section |
| 5 | `feat(booking): book slots with weekly limits and per-floor overlap checks` | + `bookSlot` |
| 6 | `feat(bookings): list and cancel my bookings` | + `getMyBookings`, `cancelMyBooking` (Code.gs is now complete except Admin) |
| 7 | `feat(admin): add the PIN-protected admin API` | + the Admin section (Code.gs is now final) |
| 8 | `feat(ui): add the dark theme styles` | `src/Index.html` with `<head>` and the `<style>` block, empty `<body>` |
| 9 | `feat(ui): add the page layout and dialogs` | + the `<body>` markup (header, room bar, views, tab bar, modals), no script yet |
| 10 | `feat(ui): add the room-first schedule view` | + the `<script>` block with the Helpers, Modals and Schedule sections |
| 11 | `feat(ui): add the booking dialog and My bookings` | + the Booking and My bookings sections |
| 12 | `feat(ui): add the admin panel` | + the Admin and Start sections (Index.html is now final) |
| 13 | `test: add the Apps Script mock and server logic tests` | `package.json`, `package-lock.json`, `tests/gas-mock.js`, `tests/logic.test.js` |
| 14 | `test: add the Playwright browser test` | `tests/ui.test.js` |
| 15 | `docs: add the README with setup, rules and development guide` | `README.md` |
| 16 | `docs: add CLAUDE.md and the resident verification design` | `CLAUDE.md`, `docs/features/resident-verification.md`, `docs/COMMIT_PLAN.md` |

## Verification (do this before reporting)

1. `diff -r --exclude=.git --exclude=node_modules --exclude=shots . ../laundry-booking-final` prints nothing, and `git status` is clean (`node_modules/` and `tests/shots/` are git-ignored). `package-lock.json` is already included in the package, so `npm install` must not change it; if it does, tell the owner instead of committing the change.
2. `npm install && npx playwright install chromium && npm test` passes (119 logic tests and the browser test).
3. `grep -nP '[^\x00-\x7F]' src/Code.gs` prints nothing.
4. `git log --oneline` shows exactly the 16 commits above, in order.
5. Tag the result: `git tag -a v1.0.0 -m "First version: slots per floor, blocked rooms, admin panel"`.
6. Show the owner `git log --oneline --stat`. Do not push; the owner pushes after reviewing.
