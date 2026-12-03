# Feature: resident verification (room + name registry)

Status: implemented.

## Problem

Today anyone can type any valid room number and any name (2+ characters) and book. Nothing checks that the person lives in that room, so someone can consume another room's weekly allowance, or book for many rooms.

## Goal

A booking is accepted only when the entered **name matches a name registered for the entered room**. The registration is created the first time a person books, and after that it can only be changed by the admin.

Accepted limitation (decided by the owner, for the sake of simplicity): someone who knows another resident's room number **and** name can still book as them. There are no accounts, codes or device tokens. (Device tokens were rejected: Safari deletes script-written storage after 7 days of inactivity and Apps Script pages run in a third-party iframe. A per-room code remains a possible future hardening.)

## Rules

- A room holds up to **2 registered names** (`RESIDENTS_PER_ROOM = 2`, a constant in `CONFIG`; the admin can exceed it by editing the sheet directly).
- The same name may be registered in different rooms (e.g. `201: Ali, Bilal` and `305: Ali, Mo`). A person books with the pair (room, name), so `Ali` can book in 201 and `Ali` in 305, each only for their own room.
- Name matching ignores case, extra spaces, Arabic diacritics and alef variants (existing `nameKey_`), and is also **word-order independent** ("Ali Ahmed" = "Ahmed Ali"). Make `nameKey_` sort the words, so the registry and the per-student weekly limit use the same key.
- The booking is stored with the **registered (canonical) name**, so the per-student limit can no longer be bypassed by typing variants.
- Registered names are never shown to students. The refusal message is the same whether the room is full, registration is closed, or the name is simply wrong:
  `This name is not registered for room 201. Check the spelling of your full name, or ask the admin.`
- Registering needs a full name (at least two words). Names added by the admin need 2+ characters.
- Registration mode, a setting `registration` = `open` | `closed` (default `open`). When `closed`, only names added by the admin are accepted. The admin switches it in the panel (recommended: open during the first week, then close).
- Blocked rooms cannot register or book (the blocked-room check runs before anything else about the resident).

## Student flow (ordered steps)

1. **Enter the room number.** The page checks the format and shows the slots of that floor's laundry room.
2. **Choose a slot and type your name** (full name: first and last).
3. **Match the name against the room's registry** (server side, inside the lock):
   - found -> continue at step 6;
   - not found, the room has a free place and registration is open -> step 4;
   - otherwise -> refuse with the message above, no names revealed.
4. **Verification message** (new students only). Show the dialog below. "Go back" returns to the booking dialog to fix the name; "Confirm and book" continues.
5. **Save the registration** in the `Residents` sheet. It is saved together with the booking, in the same lock, and only if every booking check passes, so a failed booking never registers anyone.
6. **Run the booking checks** (blocked room, slot valid for the floor's length, not in the past, no overlap on the same floor, weekly limits per student and per room).
7. **Save the booking** under the registered name; show the success message and refresh the schedule.
8. **My bookings and Cancel** use the same match against the registry (and then match the bookings of that room + name).

Order of the checks inside `bookSlot`: validate input -> blocked room -> window/slot/past/overlap/weekly limits -> resident match. If the resident is new and registrable but has not confirmed yet, return `{ ok: false, needsConfirmation: true, room, name }` with **no side effects**; the page shows the verification dialog and calls `bookSlot` again with `confirmRegistration: true`. That way nobody is asked to confirm a registration for a slot that cannot be booked.

### Verification message (exact text, English)

> **Please check your details**
> Room **201** · **Ali Ahmed**
> Make sure your room number and full name are correct. Once you confirm, they are locked to you and cannot be changed later unless you ask the admin directly.
>
> [Go back] [Confirm and book]

Also add a hint under the name field: "Use your full name (first and last name)."

## Data model

New sheet `Residents` (text-formatted cells, created by `setupSheets` and lazily like the other sheets). Columns:

`ID | Room | Name | Registered | Source` where `Source` is `student` (self-registered) or `admin`.

The admin may also paste a roster straight into the sheet. Reading must tolerate missing IDs/dates: normalise the room with `padRoom_`, and ignore rows without a valid room or a name.

New `Settings` row: `registration` (`open` by default).

Existing bookings are not carried over: when upgrading, the owner starts with an empty `Bookings` sheet (see the README), so every student registers with a first booking. Do not auto-import.

## Server changes (`src/Code.gs`)

- `CONFIG.RESIDENTS_PER_ROOM = 2`; `SHEET_RESIDENTS = 'Residents'`.
- Storage: `getResidentsSheet_`, `readResidents_`, `addResident_`; `readSettings_` also returns `registration`.
- Helpers: `residentsOfRoom_(residents, room)`, `findResident_(residents, room, name)`.
- `bookSlot`: as described above; accepts `confirmRegistration`.
- `getMyBookings`, `cancelMyBooking`: require a registered (room, name); otherwise the same refusal message. Keep the existing per-room failure throttle there. Do **not** add a lockout to `bookSlot` mismatches (anyone could lock a room out by failing on purpose).
- Admin API (all behind `adminGuard_`):
  - `adminAddResident({ pin, room, name })`
  - `adminUpdateResident({ pin, id, room, name })`
  - `adminDeleteResident({ pin, id })`
  - the registration mode is saved with `adminSaveSettings` (new field `registration`).
  - Validation for add/update: valid room, name 2+ characters, no duplicate (same room + same name key), and at most `RESIDENTS_PER_ROOM` per room from the panel.
- `adminState_` also returns the residents list (`id, room, name, registered, source`) and the registration mode. Residents are only ever sent to an authenticated admin.
- Side effects of an admin update (room or name changed), applied to the resident's **upcoming active** bookings:
  - same floor -> the bookings are updated to the new room/name;
  - different floor -> the bookings are cancelled (they belong to the old floor's laundry room);
  - return how many were moved/cancelled so the panel can say so.
- Deleting a resident keeps their bookings; the admin can cancel them from the bookings list.

## UI changes (`src/Index.html`)

- Booking dialog: hint under the name field; handle `needsConfirmation` by opening the verification dialog (reuse the confirm modal pattern, with the room and name in bold); resend with `confirmRegistration: true` on "Confirm and book".
- Show the server's refusal in the booking dialog error area (`#bookErr`).
- Admin panel: a **Residents** card with a counter, a search box (room or name), a list (room, name, edit, delete), an "Add resident" form, and the registration **Open / Closed** switch. Editing a resident shows how many upcoming bookings were moved or cancelled.

## Tests to add

Logic (`tests/logic.test.js`): first booking registers (only with confirmation); `needsConfirmation` has no side effects; a failed booking never registers; second name registers, third is refused; the same name in two rooms; word order and case do not matter; the booking is stored with the registered name; unregistered name is refused with the generic message (room full, registration closed, wrong name all alike); blocked rooms cannot register; `getMyBookings`/`cancelMyBooking` reject unregistered names; admin add/update/delete with all validations; update moves bookings on the same floor and cancels them across floors; the registry is never sent in `getSchedule`; a single-word name cannot register; roster pasted in the sheet (rows without ID/date) is read correctly.

UI (`tests/ui.test.js`): the verification dialog appears for a new name and shows the room and name; "Go back" keeps the booking dialog; "Confirm and book" books; a known name books without the dialog; a refused name shows the generic message; the admin Residents card (add, search, edit, delete, open/closed switch).

## Docs to update

README (rules, security note, Residents sheet, admin panel), `CLAUDE.md` (business rules, data model, API list).
