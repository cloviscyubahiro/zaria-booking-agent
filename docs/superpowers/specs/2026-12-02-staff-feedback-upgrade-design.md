# Staff feedback upgrade: fewer, truer emails, a weekly report for finance, teams added from the sheet

Date: 2026-12-02. Status: approved by the admin on 2026-12-02.

## Why

The agent is live in its Google Sheet + Apps Script email version. The staff who receive the emails gave three pieces of feedback, and the admin added three requests:

| Feedback / request | What it means |
|---|---|
| "No spamming email" | Far fewer emails, and each one must be worth opening. |
| "Wait 3-5 minutes before confirming a booking" | Staff get "New booking" and minutes later "Booking cancelled" for the same slot. They have started saying the system "is a scam". **Trust is the real problem here.** |
| "Make the booking emails relevant" | An email should be about something the reader has to act on soon, and should name the team when it is known. |
| Load the new timetable (three PDFs) | Pitch A, Pitch B and the Multi-Purpose Court, as of December 2026. The pitch teams were not showing in the updates. |
| Add new regular teams from the sheet, without code | The admin wants to add a team and see that the agent took it in. |
| Weekly report of the regular teams who played | Goes to finance, who **invoice the teams that came to play**. Only regular teams; ordinary online bookings are left out. "Booked on Ticqet" counts as played, as long as the booking stayed (was not a 5-minute hold). |
| Free-slots email is hard to read | The people who offer playing time picked a timetable layout (B1, below). |

## What we found (and it changes the build)

- **Expired end dates hid the pitch teams and caused most of the spam.** Every pitch row on the Regular Clients tab has Until = 31/10/2026; the court rows have none. Since 1 November the agent no longer knows the pitch teams: their sessions show as "Ticqet booking", and when the admin blocked the pitches for the next month (29 Oct for November, 28 and 30 Nov for December, about 60 blocks each time) the blocks were announced to five people as new bookings.
- **Ticqet does not say whether a booking is paid.** Seat records carry `block, seats, category, dateFormatted, seatType, section, scanners, claimedAt`. `claimedAt`, when present, equals the creation time; `scanners` is the number of hour slots. Nothing tells a payment hold from a real booking, so a time-based wait is the only filter. Firestore's REST API does return each record's `createTime` (already collected in `TicqetRest.createTimes`).
- **Regular teams are blocked a month ahead, in batches.** Only Horizon (Court, Friday 3-5 PM) is booked the day before, when they say they are coming (20 Nov booked 19 Nov; 27 Nov booked 26 Nov). So for most teams "booked" means "paid for the month", which the admin has decided is what finance bills on.
- **The court's December is not blocked on Ticqet yet** (nothing after Thu 3 Dec). Because "Ticqet decides who plays", the court teams drop out of the updates until it is. This is for the admin to do on Ticqet; the admin's morning note already lists such open hours.
- **Reminders are the steady volume.** Attendants get two reminders (60 and 15 min) per start time: 4-8 emails on a normal evening.
- The new timetable differs from the sheet: **Habesha** is new (Pitch B, Thu 20:00-22:00); **Invincible** (Pitch A, Wed 20:00-22:00) and **Lacraola** (Pitch B, Tue 09:00-11:00) are gone, which Ticqet confirms (no December blocks); **Horizon** is back (Court, Fri 15:00-17:00, books when coming). The list printed under the court grid (The Rec, Kigali Hoops League, K-Town Hoops) is not on the grid and is left out.

## Goals

1. No email ever turns out to be false: a booking that disappears within the wait is never mentioned, not even as "cancelled".
2. Cut the volume: monthly blocks never email anyone; booking emails only for today and tomorrow; one reminder per start time; one admin email in the morning.
3. Name the regular teams wherever they appear (updates, reminders).
4. A weekly report finance can invoice from, with a record the admin can correct.
5. The admin adds or changes regular teams on the sheet and sees, on the row, what the agent understood.
6. A free-slots email laid out as a timetable with "Free" written in the free hours.

## Non-goals

- Prices or invoice amounts in the report.
- Customer names for online bookings (Ticqet's public schedule has none).
- Monthly patterns such as "first Saturday of the month" (Kigali Hoops League).
- Real attendance tracking beyond "booked" (the admin's decision; corrections go in the Played tab).
- An email channel for the Node server version.

## Anti-goals (would be failures even if it "works")

- A "New booking" followed by "Cancelled" for the same hold.
- Billing a team for a session that was really someone else's booking, with no way to see or fix it.
- Overwriting anything the team typed in the sheet during the upgrade.
- Going over a free Google account's limits (90 min of script run time and 100 emails a day).
- Committing personal data (email addresses, phone numbers) to git.

## Constraints

- Runs as Google Apps Script on a free account: a 5-minute timer, every run starts fresh (state in Script Properties, 9 KB per value, chunked by `Props`), MailApp for email.
- Email through Gmail is the only channel. Nothing may need Zaria's own business credentials: the admin could not apply for Zaria's MTN MoMo API, for lack of those credentials. So the agent cannot see whether a booking was paid; the 5-minute wait stands in for that.
- The admin deploys by pasting: the builder updates the local config, runs the tests and builds `apps-script/dist/Code.gs` on this laptop; the admin pastes that one file over everything in the Apps Script editor's `Code.gs`. The update must need nothing else from the admin: no new Google permissions, no setup run, no manual sheet edits.
- The decision code (`src/engine.js`, `src/formatter.js`, `src/regulars.js`, `src/config.js`, `src/workbook.js`) is shared with the Node server version; both must keep working and all tests must pass (138 today).
- An existing sheet is upgraded in place by `sheets.upgradeSheet` on every run: only what is missing is added, once.
- Messages are plain lines (`formatter.js`); the email sender turns them into HTML (`email.js`).

## Approaches considered

| Approach | Verdict |
|---|---|
| **Upgrade the existing Apps Script agent in place** (same sheet, same 5-minute timer, shared engine) | **Chosen.** No cost, nothing new to run, the sheet keeps everything typed in it, and the engine already has the hooks (settle wait, deferred lines, job marks, sheet upgrades). Trade-off: booking emails arrive 5-10 minutes after the booking. |
| Run the Node agent on an always-on server for live updates | Rejected: monthly cost, and email is only built in the Apps Script version. |
| Run the Apps Script timer every minute to make the wait exact | Rejected: about 1,440 runs a day would exceed the free account's daily run-time limit. |

Inside the chosen approach: the wait is measured from Ticqet's `createTime`; the weekly report is built from a new **Played** tab (so corrections count); teams are added on the existing Regular Clients tab plus an **Agent status** column (a pop-up form was considered and dropped: more code for what the tab already does); the free-slots email is an HTML grid with a plain-text alternative.

## Design

### 1. The 5-minute wait before announcing a new booking

- New setting `confirmMinutes`, default 5. Sheet row "Announce a new booking after (minutes)": *A new booking is emailed only after it has stayed on Ticqet this long. If it disappears first (an unpaid hold), nobody is told. 0 = straight away.*
- A booking's age is `now - createTime` when the source knows the creation time (`source.createTimes`, Apps Script), otherwise `now - firstSeen` (Node).
- In `tick()`, after `pairReissues`, an added record younger than `confirmMinutes` is **held**: it is not added to the day's snapshot and not dispatched. Because it is not in the snapshot, it appears in no message (daily update, reminders, sessions, event notices) until it is confirmed. The next run sees it again as added and re-checks its age.
- Held records are tracked in a small persisted map, `held`: `id -> { facilityId, label, slots, firstSeen }` (Apps Script: a Script Property; Node: `data/held.json`). An entry is removed when the record is confirmed, when it is gone (its date was read and the id is absent), or when its date leaves the watch window.
- A held record that disappears is logged to the Bookings Log as **"Gone before it was confirmed - nobody told"**, with its hours and creation time. Nobody is emailed.
- Unchanged: a date seen for the first time is recorded silently; a re-issued record (new id, same hours, same check) is not news; `settleSeconds` stays (0 in Apps Script, 60 in Node).
- `pinIgnored` also considers held records for the date and facility, so an Ignore row added while a mistaken booking is still held catches it.
- With the 5-minute timer, a booking is announced 5 to 10 minutes after it was made.
- Known limits:
  - The free-slots email reads the snapshot, so a held booking's hours can show as free for up to 10 minutes.
  - A booking moved by deleting it and booking again (a new record with other hours) still gives two emails, as today: "Cancelled" at once, then the new booking once it is confirmed.
  - If unpaid holds turn out to last longer than 5 minutes (the Bookings Log would show "New booking" then "Cancelled / freed" a few minutes apart), the admin raises the setting.

### 2. Which booking emails go out straight away

- New setting `instantAlertDays`, default 2. Sheet row "Email bookings straight away for the next (days)": *2 = today and tomorrow. Bookings further ahead are listed in the next morning's update.*
- After the wait, an **online booking** (not inside a regular team's hours), a **cancellation**, an **hours change** or an **event booking** is emailed to the "New booking alerts" people straight away only if its date is today or tomorrow (Kigali calendar days, `< today + instantAlertDays`). Otherwise it becomes one line in the next morning update.
- Lines that wait go in a section **"New since yesterday:"** of the next daily update or weekly overview. This one section replaces the old "Overnight:" section: lines held by quiet hours and lines for later dates go in it together, in the order they happened.
- Lines held only by quiet hours are still flushed on their own ("Overnight updates") if the morning update has already gone. Lines for later dates are never sent on their own; they always wait for the next morning update. (A date that is still later than tomorrow always has a morning update before it, so nothing arrives too late.)
- If a booking's line and the line for its cancellation are both waiting for the same morning update, both are dropped; the Bookings Log keeps them. This keeps "new, then cancelled" out of the morning update too.
- The existing rules stay: more than `maxAlertsAtOnce` instant items in one run become one summary; a booking whose hours have passed is not alerted; quiet hours hold everything until the morning; the daily cap pauses booking alerts first.
- Wording of an online booking: `Online booking: 5-a-side Pitch A, tomorrow 6:00-8:00 PM (2 hrs)` (today/tomorrow said in words).
- Event bookings: today or tomorrow, as now (team and admin, with the teams to call). Later dates: a line "Event booked: ..." in the morning update. The existing day-before event notice is unchanged.

### 3. Regular teams' bookings send nothing

- A Ticqet booking that lies entirely inside a regular team's hours on that date (either Type) is **never emailed to the team and never listed as new**, whatever its date. That covers monthly blocks and Horizon's day-before booking.
- The team is named, as now, in the daily update, the weekly overview and the attendants' reminders, for example: `Multi-Purpose Court, today 3:00-5:00 PM: Horizon (regular client). Please open it and have balls ready by 2:45 PM.`
- Last minute: if such a booking is confirmed when the first reminder is already due or past (it starts within 60 minutes), the attendants get one **"Booking starting soon"** email naming the team. The reminder marks are set so nothing repeats; nobody else is emailed.
- Admin checks are unchanged in kind:
  - A booking for only part of a regular slot, or one that overlaps a slot, is a possible double-booking: the admin is emailed straight away.
  - A booking for exactly a Monthly team's slot that the morning note had listed as open: for today or tomorrow, the admin is emailed straight away, as now. For a later date it becomes a line in the next Admin notes ("check these were your blocks"), because it is almost always the admin's own block for next month.
  - "Books when coming" teams are never listed as open, so they are never in this check.

### 4. Cancellations and changes

- A held record that disappears: nothing (section 1).
- A confirmed booking that is removed, or whose hours change, follows section 2: straight away if today or tomorrow, otherwise a morning-update line. A freed regular slot keeps its wording, for example `Cancelled: Multi-Purpose Court, today 7:00-9:00 PM is now FREE (was Oxygen 250's regular slot).`
- Mass removal (more than `maxAlertsAtOnce` at once): admin only, as now. Bookings the admin asked to ignore: as now.

### 5. One reminder

- `DEFAULT_SETTINGS.attendantReminderMinutes` becomes `[60]` (new installs).
- Existing sheets: a one-time upgrade empties Settings "Attendant reminder 2 (minutes before)" **only if it still says 15**, and reports it under "Last changes the agent made to this sheet". If the admin later types a value again, it is respected (the upgrade runs once, flag in `sheetUpgrades`).
- The "ready by" time is 15 minutes before the start when there is only one reminder (today it is the second reminder's lead time). Same for the event-day notice.
- **Who gets it:** with one reminder, it goes to everyone ticked in the Contacts tab's Reminder 1 *or* Reminder 2 column, so nobody who gets reminders today loses them. With two reminders, the columns work as now.

### 6. Admin emails

- One **"Admin notes"** email after the morning update, in the same run, with only the sections that have something in them:
  - Overnight: anything for the admin held by quiet hours (checks, mass removal, Ticqet back).
  - Check these were your blocks: exact blocks, for later dates, of slots that were listed as open (section 3).
  - Regular hours not booked on Ticqet (next 7 days; Monthly teams only).
  - Renewals due.
  - Umuganda heads-up.
  - Regular Clients rows with a problem (section 9), every morning until they are fixed.

  No email if every section is empty. This replaces the separate `admin-overnight`, `open-regular-slots`, `renewal` and `umuganda` emails. If the morning update was missed, quiet-hours items are flushed on their own, as now.
- Straight away, as now: a possible double-booking, mass removal, Ticqet unreadable or back, a mistake on the Settings, Contacts or Facilities tab (once per distinct mistake), the daily cap. The car-free-day heads-up stays its own email, because it comes whenever the row is added.

### 7. "What changed" email, once

- Once per install, to everyone on the Contacts tab: at the first run after this update, outside quiet hours, after Ticqet has been read. Skipped on a brand-new install (the welcome covers it). Job mark e.g. `whatsnew|2026-12`. With Channel = Preview it goes to the Preview tab like everything else.
- Draft text (final wording is the builder's, keep it this short):
  `ZARIA COURT: Booking emails have changed` / `A new booking is now emailed only after it has stayed on Ticqet for 5 minutes, so you will no longer get "new booking" and then "cancelled".` / `Only bookings for today and tomorrow are emailed straight away; later ones are in the morning update.` / `Regular teams are named in the daily update and the reminders, and attendants get one reminder, 60 minutes before.` / `The free slots email is now a timetable.` / `Tell <admin name> if anything looks wrong.`

### 8. Free-slots email: the B1 timetable

Chosen by the person who receives it: **one grid per facility, hours down the side, days across, the word "Free" in every free hour.**

- HTML body (inline styles only, phone width about 360-400 px). For each watched facility: its name, then a table with a header row: blank, then `Today` and the next six days as `Thu` / `3`. One row per opening hour, `8 AM` to `10 PM` for opening hours 08:00-23:00, labelled on the left. A free cell is light green with **Free** in dark green bold. Any other cell is plain light grey, empty.
- Above the grids: `Free slots this week` / `Wed 2 - Tue 8 Dec · open 8 AM-11 PM` / legend `Free = you can offer it. Grey = booked, a regular team's hours, or Umuganda.`
- Below the grids: notes, if any. Examples: `Sun 6 Dec: car-free day 7-10 AM.`, `Sat 26 Dec: Umuganda 8-11 AM.`, and for a date Ticqet could not be read, `Thu 3 Dec: not read from Ticqet - check Ticqet.` The cells for that day show `?`.
- Footer as now: `As of 6:30 AM. Check Ticqet before you confirm a time: it may have been booked since.`
- What counts as free is unchanged (`freeHoursOn`): not booked on Ticqet, not a regular team's usual hours (either Type, booked or not), not during Umuganda, not already started today.
- Plain-text alternative (the email's text part, and the text the Preview tab, WhatsApp and SMS get), day by day:
  ```
  Free slots this week: Wed 2 - Tue 8 Dec
  Today, Wed 2 Dec
  Court: full
  Pitch A: 8 AM-5 PM, 10-11 PM
  Pitch B: 8 AM-7 PM, 9-11 PM
  Thu 3 Dec
  ...
  ```
- Mechanics: `formatter.freeSlots` returns `{ text, html }`. The engine passes `html` through `sender.send({ to, text, html, kind })`. `toEmail(text, { kind, html })` puts a given HTML body inside the usual wrapper (Zaria Court label, title, footer) instead of turning the lines into paragraphs. Senders that do not do HTML ignore it. The Preview tab stores the text plus `(sent as a timetable)`.
- Look of the approved mockup, to match: Arial; a white card about 380 px wide; title 20 px bold navy `#093254`; secondary text grey `#5b6475`; facility names bold navy; table `border-collapse:collapse; width:100%; table-layout:fixed`; day headers 10.5 px bold navy with the date number below in grey; hour labels 10 px grey, right-aligned, about 40 px wide; cells about 17 px high with a 1 px white border; free cells background `#c8e6c9` with "Free" 10 px bold `#1b5e20`; other cells background `#e3e6eb`.

### 9. Regular Clients tab: Type, Agent status, mistakes stay on their row

- **Type** gets a drop-down: `Monthly`, `Books when coming`. It allows other values too (today every row says Monthly). Empty or any value not recognised means Monthly. A value containing "when", "request" or "call" (any case) means books-when-coming. Internally: `regular.kind = 'monthly' | 'on-request'`.
- **On-request (books when coming)** differs from Monthly only in that it is left out of the "Regular hours not booked on Ticqet" note and out of the exact-block check. It behaves like Monthly in every other respect: silent when booked, named in updates and reminders, counted when booked, and its hours are never offered as free.
- **Agent status**: a new last column, added by the upgrade (grey, wrapped). It is written every run, only for cells that changed, like the Schedule Changes "Agent status" column. Texts, in this spirit:
  - `OK: plays Thursdays 8:00-10:00 PM at 5-a-side Pitch B. Counted in the weekly report.`
  - `OK: books when coming - Fridays 3:00-5:00 PM at Multi-Purpose Court. Named in the reminders when you book them on Ticqet.`
  - `Starts Mon 4 Jan 2027.` (From in the future)
  - `Ended 31/10/2026, so not used. Clear Until to bring them back.`
  - `Problem: End must be after Start. This row is not used until it is fixed.`
  - and, appended when relevant: ` Note: overlaps Habesha (Thursday 20:00-22:00).`
  - While a mistake on the Settings, Contacts or Facilities tab makes the agent use its last good settings, rows the agent is not using as typed say so instead of OK.
- **A mistake in a Regular Clients row affects only that row**. Today any such mistake sends the whole sheet back to the last good settings. Instead, the row is skipped, its Agent status says why, it is listed on the Status tab under "Things to check", and it appears in the Admin notes each morning until it is fixed (no separate instant email). Settings, Contacts and Facilities mistakes keep today's last-good-settings behaviour.
- The "Things to check" warning that rows have no From/Until date is dropped: with this update, no dates is the normal case.
- Tab note (row 2) replaced, only while it still has today's wording: `One row per day a team plays. Type: Monthly (blocked on Ticqet for the month) or Books when coming (booked when they confirm). Leave From/Until empty unless a team starts later or stops. Check the Agent status column a few minutes after a change.`

### 10. This update's timetable, applied once

- `config/regular-fixes.json` (local, not in git) gets new entries, applied once each by `applyRegularFixes` on the first run after the paste, touching only rows that still have the old values:
  - remove Invincible, 5-a-side Pitch A, Wednesday 20:00-22:00
  - remove Lacraola, 5-a-side Pitch B, Tuesday 09:00-11:00
  - add Habesha, 5-a-side Pitch B, Thursday 20:00-22:00, Monthly, no From/Until
  - add Horizon, Multi-Purpose Court, Friday 15:00-17:00, Books when coming, no From/Until (an earlier fix removed Horizon; this has a new id)
  - **new fix kind** `clearDates: { facilities: ['5-a-side Pitch A', '5-a-side Pitch B'], from: '2026-10-09', until: '2026-10-31' }`: on every row at those facilities, empties Until if it is 31/10/2026 and From if it is 09/10/2026, whether the cell holds a date or that text. (The expired Until is what hid the pitch teams; the old From is harmless but would contradict the new tab note.)
- The "Last changes the agent made to this sheet" row on the Status tab lists what was done.
- `config/regular-clients.json` (local, used to pre-fill new sheets and by the Node version) is rewritten to the new timetable, with no From/Until and Horizon as Books when coming. `config/regular-clients.example.json` gains a Books-when-coming example row.

The new timetable (24-hour times):

| Facility | Team | Day | Time | Type |
|---|---|---|---|---|
| Multi-Purpose Court | RwandAir | Mon, Wed | 17-19 | Monthly |
| Multi-Purpose Court | Oxygen 250 | Mon, Wed, Fri | 19-21 | Monthly |
| Multi-Purpose Court | MTN | Tue, Thu | 19-21 | Monthly |
| Multi-Purpose Court | Horizon | Fri | 15-17 | Books when coming |
| 5-a-side Pitch A | BSC | Tue | 18-19 | Monthly |
| 5-a-side Pitch A | MTN | Tue, Thu | 19-21 | Monthly |
| 5-a-side Pitch A | Ace Titans FC | Wed | 17-19 | Monthly |
| 5-a-side Pitch A | Airtel | Wed | 19-20 | Monthly |
| 5-a-side Pitch A | Inspire Stars | Fri, Sat | 18-20 | Monthly |
| 5-a-side Pitch A | Local Champions | Sat, Sun | 08-10 | Monthly |
| 5-a-side Pitch B | KESA | Mon | 18-19 | Monthly |
| 5-a-side Pitch B | Lions | Wed | 19-21 | Monthly |
| 5-a-side Pitch B | BSC | Thu | 18-20 | Monthly |
| 5-a-side Pitch B | Habesha | Thu | 20-22 | Monthly |
| 5-a-side Pitch B | World Vision | Fri | 16-18 | Monthly |
| 5-a-side Pitch B | Inspire Stars | Fri, Sat | 18-20 | Monthly |
| 5-a-side Pitch B | Local Champions | Sat, Sun | 08-10 | Monthly |

### 11. Played tab: the record finance bills from

- New tab **Played**, created by the upgrade and placed after Bookings Log.
  - Title: `Regular teams' sessions`. Note: `One row per regular team's usual session, written each night. Played = Yes when their slot was booked on Ticqet. Before the Monday report, change Played to No if a team did not come, or to Yes if they played without a booking.`
  - Header: `Date | Day | Facility | Team | Time | Hours | Played | Note`. Date is a real date cell in dd/mm/yyyy; Played is a Yes/No drop-down.
- **When:** each past date is recorded once (job mark `played|<iso>`), at the first run after midnight, inside `tick()` before the date is pruned from the snapshot. Any past date still in memory and not yet recorded is caught up at the same point. Dates the agent never read are not recorded (the report says so, below).
- **What:** for each watched facility and each regular window of that date, both Types (`planForDate`: active rows, schedule changes applied):
  - The window was moved by a Schedule Changes row: **Yes**. Hours are the moved hours. Note: `Moved (Schedule Changes): <reason>`. A deliberate change by the admin counts whether or not it is on Ticqet.
  - Otherwise, take the hours of the window covered by non-ignored, non-event Ticqet bookings that lie entirely inside the window, which is the same rule `matchRegular` uses. Any such hours: **Yes**. Hours = those hours; Time = their range(s). Note `Part of their usual hours` if not the whole window.
  - Otherwise: **No**. Note: `Event booked` if an event booking covers the window, else `Not booked on Ticqet`.
  - A window given up by a Schedule Changes "Cancelled" row: **No**. Note: `Cancelled (Schedule Changes): <reason>`.
  - On a No row, Time and Hours show the usual hours, so changing Played to Yes counts them as they are.
- The admin may also add a row by hand (for example an extra session); the report counts it like any other.
- Mechanics: the engine calls `store.appendPlayed(rows)`. In Apps Script, rows are collected and written to the tab at the end of the run, like the Bookings Log. In Node, rows are appended to `data/played.jsonl`. Reading back for the report: Apps Script's `main.js` reads the tab at the start of the run (`Date, Facility, Team, Time, Hours, Played`, rows of the last 14 days) and hands them to the engine through `store.loadPlayed()`. Node reads the file.

### 12. Weekly report for finance

- Settings rows:
  - "Weekly report to": one or more addresses, comma-separated; empty = off. The address the admin gave lives in `config/settings.json` as `weeklyReportTo` (local, not in git). The build carries it into the pre-fill so the upgrade can fill the new row. It is never in committed code.
  - "Weekly report day": Monday.
  - "Weekly report time": 08:00.
- Sent once a week (job mark `report|<iso of the report day>`), in the morning grace window like the other morning jobs. Kind `weekly-report`, added to `ADMIN_KINDS` so the daily cap never blocks it. It covers the 7 days before the report day, Monday to Sunday.
- Built only from Played rows with Played = Yes. Wording follows the sketch the admin approved:
  ```
  ZARIA COURT: Regular teams who played: Mon 7 - Sun 13 Dec
  ...
  MTN: 4 sessions, 8 hrs
  Multi-Purpose Court  Tue 8, Thu 10  7-9 PM
  5-a-side Pitch A  Tue 8, Thu 10  7-9 PM
  Oxygen 250: 3 sessions, 6 hrs
  Multi-Purpose Court  Mon 7, Wed 9, Fri 11  7-9 PM
  ...
  No sessions booked this week: Horizon
  Not recorded: <dates in the week with usual sessions and no Played rows at all, each with its teams, if any>
  Total: 12 teams, 25 sessions, 47 hrs
  From the Played tab. To correct it, change the tab and use Zaria Agent > Send the weekly report again.
  ```
  Teams are sorted by name. Each team's lines are grouped by facility and time, with the dates joined. A session is one Played row (one team, one facility, one date). "No sessions booked this week" lists teams with a Regular Clients row active that week and no Yes row, except teams with a usual session on a date that was not recorded (they may have played; they are named on the "Not recorded" line instead, e.g. `Not recorded: Mon 30 (KESA, RwandAir)`). "Not recorded" also covers the first, partial week after the update. (Updated after the final review.) Past days are not back-filled from Ticqet. (A full week of the new timetable is 13 teams, 26 sessions, 49 hrs.)
- Menu item **Zaria Agent > Send the weekly report again**: sends the latest complete week now, to the configured addresses, ignoring the job mark.
- Status tab row `Weekly report`: `Last sent Mon 7 Dec, 8:00 AM` / `Next: Mon 14 Dec, 8:00 AM` / `Off (no address)`.
- Node version: the report is built the same way, but only Preview can deliver it (WhatsApp/SMS cannot reach an email address); otherwise a warning is logged.

### 13. Settings rows added (summary)

Added by `upgradeSettings` with their defaults, and parsed in `workbook.js` `SETTINGS_ROWS` for both versions:

| Row | Setting | Default |
|---|---|---|
| Announce a new booking after (minutes) | `confirmMinutes` | 5 |
| Email bookings straight away for the next (days) | `instantAlertDays` | 2 |
| Weekly report to | `weeklyReportTo` | from local config; empty = off |
| Weekly report day | `weeklyReportDay` | Monday |
| Weekly report time | `weeklyReportTime` | 08:00 |

`withDefaults` validates them: whole minutes 0-60, days 1-14, a weekday name, a 24-hour time, valid emails.

### 14. Logs and status

- Bookings Log "What happened" gains `Gone before it was confirmed - nobody told`. "New booking" is logged at confirmation; the "Created on Ticqet" column keeps the real creation time.
- Status tab gains the Weekly report row (section 12). "Things to check" includes Regular Clients row problems.

## Rollout (what the admin does)

1. The builder, on this laptop: updates the local config (`regular-clients.json`, `regular-fixes.json`, `settings.json` `weeklyReportTo`), runs `npm test`, runs `npm run build:apps-script`, and copies `apps-script/dist/Code.gs` to the clipboard (as in the README).
2. The admin, in the Apps Script editor: select everything in `Code.gs`, paste, save. Nothing else: no setup run, and no new Google permissions (the script uses the same Google services as now: the sheet, Gmail, fetching Ticqet). The new menu item appears the next time the sheet is opened.
3. Within 5 minutes, the next run upgrades the sheet:
   - the Played tab
   - the Agent status column and Type drop-down
   - the new Settings rows
   - Reminder 2 emptied
   - the timetable fixes

   The Status tab lists all of this. Everyone gets the "what changed" email (Preview tab if Channel is Preview).
4. Check the Agent status column on Regular Clients.
5. Block the court's December sessions on Ticqet.

## Testing

- Test-first, with the existing fakes: `engine.test.js` (fake clock, source, sender) and `apps-script.test.js` (the built `Code.gs` in a bare VM against a fake sheet, properties, Gmail and Ticqet).
- New behaviour to cover, at least:
  - a hold is never announced, and is logged
  - confirmation measured from `createTime`, with first-seen as the fallback
  - a re-issued record is not held
  - instant vs morning-line rules for adds, cancellations, changes and events
  - a waiting booking and its cancellation both dropped from the morning update
  - regular bookings are silent, and a last-minute one sends "starting soon" naming the team
  - one reminder by default, the ready-by time, and that it reaches people ticked in either reminder column
  - one admin morning email, and the exact-block check: straight away for today/tomorrow, in the Admin notes for later dates
  - the what-changed email is sent once
  - the free-slots HTML grid ("Free" cells, `?` for unread dates, notes) and its text part
  - Agent status texts, and a per-row problem not freezing the rest
  - the Type drop-down and On-request behaviour
  - the `clearDates` fix, applied once and leaving edited rows alone
  - Played rows at midnight, for every case in section 11, including catch-up
  - the weekly report text, "No sessions" and "Not recorded" lines, the resend menu item, and that the cap never blocks it
  - Settings rows parsed and validated
- Existing tests whose expectations change (two reminders, "Overnight:", separate admin emails, instant alerts for far-ahead bookings) are updated to the new rules. The suite stays green.
- README updated: what it sends, the tabs (Played, Agent status), the settings, how to add a team.

## Decided by the admin

- A 3-5 minute wait before a booking counts (5 chosen); a hold that disappears is never mentioned.
- The weekly report is for finance billing; "booked and stayed booked" = played; regular teams only; sent to the admin's chosen address.
- The email plan: today/tomorrow straight away, the rest in the morning update; teams named; cancellations only for bookings people were told about; one reminder (60 min); one admin morning email; a one-time "what changed" email.
- No "playing" email for regular teams: just the attendants' reminder by name.
- The Played tab, the Agent status column, the Books when coming type, and the timetable changes.
- Free-slots layout B1: timetable grids with "Free" written in every free hour.

## Calls made by the builder of this design (open to change)

- Weekly report on Monday at 08:00 for the previous Monday-Sunday, with a resend menu item.
- Free slots keep their time (with the morning update) and their definition of free.
- The "New since yesterday" section replaces "Overnight". A booking and its cancellation that are both waiting for it are left out.
- Reminder 2 is emptied only if it still says 15. With one reminder, it goes to everyone ticked in either reminder column, so nobody loses theirs.
- An exact block of a regular slot that was listed as open: straight away for today/tomorrow, as now; for later dates, a line in the Admin notes.
- Regular Clients row problems stay on their row instead of freezing the sheet, and are listed in the Admin notes each morning until fixed (no instant email).
- The timetable fix also clears the old From date (09/10/2026) on the pitch rows.
- Moved sessions (Schedule Changes) count as played even if not on Ticqet; partly booked sessions count their booked hours.
- No back-fill of days before the update; the first report says which days are not recorded.
- The report address is kept out of git (local config, carried by the build).

## Left to the builder

Exact message wording within the samples above; HTML details of the grid; internal data shapes; how the held map and Played rows are stored per version; test organisation; the order of work.
