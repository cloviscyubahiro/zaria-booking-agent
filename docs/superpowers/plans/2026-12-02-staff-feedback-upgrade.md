# Staff Feedback Upgrade Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the live Zaria Court email agent so that it:
- sends fewer emails, and none that turn out false:
  - a booking is announced only after it has stayed on Ticqet for 5 minutes
  - booking emails go out straight away only for today and tomorrow
  - regular teams' bookings send nothing
  - attendants get one reminder
  - the admin gets one email in the morning
- lets the admin add teams on the sheet and see, on each row, what the agent understood
- records which regular teams played and emails finance a weekly report
- lays out the free-slots email as the B1 timetable

**Architecture:** The rules live in the decision code shared with the Node version (`src/engine.js`, `src/formatter.js`, `src/regulars.js`, `src/config.js`, `src/workbook.js`). That code keeps its state through the `store` interface: files in `data/` for Node, Script Properties for Apps Script. The Apps Script layer (`apps-script/src/*.js`):
- upgrades the sheet in place: the new Settings rows, the Reminder 2 cell, the Agent status column, the Type list, the Played tab and the timetable fixes
- reads and writes the new tabs
- adds a menu item

The build carries the local report address into the pre-fill. The admin pastes the one built `Code.gs`.

**Tech Stack:**
- Node 20 ESM with `node:test`
- esbuild, which bundles `Code.gs`
- Google Apps Script V8: SpreadsheetApp, MailApp, PropertiesService, UrlFetchApp
- Ticqet's Firestore REST API

**Spec:** `docs/superpowers/specs/2026-12-02-staff-feedback-upgrade-design.md`

## Global Constraints

- **Free Google account.** A 5-minute timer and a fresh start every run. State lives only in Script Properties, through `Props` (9 KB per value, chunked). `maxMessagesPerDay` is 90 in Apps Script. Script run time is 90 minutes a day.
- **One channel.** Email through Gmail (`MailApp`) is the only live channel. No new Google services or permissions: only the sheet, Gmail and fetching Ticqet.
- **Paste-only update.** The admin's whole update is pasting `apps-script/dist/Code.gs`. No setup run and no manual sheet edits. Sheet upgrades add only what is missing, once, and never overwrite what the team typed.
- **Shared code.** `src/` is shared with the Node server version. Both keep working and `npm test` stays green (138 tests at the start).
- **Message text.** Messages are plain lines from `src/formatter.js`, with GSM characters only in the text. The formatter's GSM test lists every message function. The only HTML is the free-slots grid.
- **No personal data in git.** The weekly report address lives only in the local, gitignored `config/settings.json`, as `weeklyReportTo`. Tests use `finance@example.com`.
- **Calendar days are Kigali days** (Africa/Kigali, UTC+2). Apps Script tests set the clock in UTC (`g.at('...Z')`). Engine tests use `timezone: 'UTC'` unless a test says otherwise.
- **Commit messages** end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A held booking that Ticqet re-writes during the wait** (deleted and created again, new id, same hours). It is announced once, timed from the first record, and is not logged as "Gone before it was confirmed". (Task 2)
2. **Hand-edited Played rows** are counted by the weekly report:
   - a Date cell, typed `08/12/2026` or `2026-12-09`
   - Played as `yes`, `YES` or `No`
   - Hours typed as text `2`

   Rows with no readable date are skipped. (Task 12)
3. **Kigali, not UTC.** The first run after 00:00 Kigali (22:00 UTC) records the day just ended. The report goes at Monday 08:00 Kigali (06:00 UTC) and covers the Monday to Sunday before it. (Tasks 11, 12)
4. **The live install's first run on old saved state:**
   - deferred entries without `id` or `wait`
   - admin entries with only `text`
   - job marks without the new keys

   Old team lines appear in the morning under "New since yesterday:" and old admin items under the Admin notes' "Overnight:". Nothing is lost and nothing crashes. (Tasks 3, 6)
5. **"Weekly report to" typed with semicolons, spaces, capitals or a trailing comma** gives clean lower-case addresses. A typo is a Settings mistake: the last good settings are kept and the admin is told once. It is never dropped silently. (Task 1)

---

## Files

| File | What changes |
|---|---|
| `src/config.js` | New settings and their checks; `regularKind`; `cleanRegulars` adds `kind`; one reminder by default |
| `src/workbook.js` | New Settings rows; Regular Clients problems stay on their row (`regularRows`, `regularProblems`); reminder warning |
| `src/engine.js` | Held bookings; today/tomorrow vs morning; untold drops; regular last-minute; one reminder; Admin notes; what's new; free-slots HTML; Played rows; weekly report |
| `src/formatter.js` | Wording; `adminNotes`, `whatsNew`, `freeSlots` returns `{ text, html }`, `regularStatus`, `weeklyReport` |
| `src/regulars.js` | Windows carry `kind`; on-request teams are never "open" |
| `src/time.js` | `spacedRange` |
| `src/email.js` | `html` option; list kinds; double spaces kept |
| `src/store.js` | `loadHeld`/`saveHeld`, `appendPlayed`/`loadPlayed` |
| `apps-script/src/store.js` | The same on Script Properties, plus `setPlayed`/`takePlayed` |
| `apps-script/src/sender.js` | HTML passthrough; the preview notes the timetable |
| `apps-script/src/sheets.js` | Settings rows; `clearReminder2`; `upgradeRegularClients`; `writeRegularStatuses`; `clearDates` fix; Played tab; `appendPlayedRows`; `readPlayed`; Bookings Log wording |
| `apps-script/src/main.js` | Per-row config problems and statuses; Played read and write; `sendWeeklyReportNow`; menu item; Status row |
| `apps-script/build.mjs` | `weeklyReportTo` in the pre-fill; the new global function |
| `config/*.json` (local, not in git) | Timetable, fixes, report address |
| `config/regular-clients.example.json`, `README.md` | Books-when-coming example; docs |

Each task ends with the same two steps. The test run command is named in the task; after it, run `node --test` for the whole suite, which must pass. Then commit the task's files with a `feat:` message that names the task.

---

### Task 1: New settings

**Files:**
- Modify: `src/config.js` (`DEFAULT_SETTINGS`, `withDefaults`)
- Modify: `src/workbook.js` (`SETTINGS_ROWS`)
- Modify: `apps-script/src/sheets.js` (`SETTING_ROWS_ADDED`, `upgradeSettings`, the Settings builder, `upgradeSheet`)
- Modify: `apps-script/build.mjs` (`localDefaults`), `apps-script/src/main.js` (the `PREFILL` fallback)
- Test: `test/config.test.js`, `test/converter.test.js`, `test/apps-script.test.js`, `test/engine.test.js`

**Interfaces:**
- Produces these settings:

  | Setting | Type | Default |
  |---|---|---|
  | `confirmMinutes` | integer, 0-60 | 5 |
  | `instantAlertDays` | integer, 1-14 | 2 |
  | `weeklyReportTo` | `string[]` of normalized emails | `[]` |
  | `weeklyReportDay` | weekday name | `'Monday'` |
  | `weeklyReportTime` | `'HH:MM'` | `'08:00'` |

- Produces the pre-fill field `weeklyReportTo`, a string.

- [ ] **Step 1: Pin the engine tests to today's behaviour.** In `test/engine.test.js`, `setup()` builds the settings as follows:

  ```js
  withDefaults({ timezone: 'UTC', sendWelcome: false, confirmMinutes: 0, instantAlertDays: 14, attendantReminderMinutes: [60, 15], ...settings, watch: { ... } })
  ```

  Existing scenarios keep their meaning, and new scenarios pass the new values explicitly.

- [ ] **Step 2: Write the failing tests**

```js
// test/config.test.js
test('new settings: defaults and checks', () => {
  const s = withDefaults({});
  assert.equal(s.confirmMinutes, 5);
  assert.equal(s.instantAlertDays, 2);
  assert.deepEqual(s.weeklyReportTo, []);
  assert.equal(s.weeklyReportDay, 'Monday');
  assert.equal(s.weeklyReportTime, '08:00');
  assert.throws(() => withDefaults({ confirmMinutes: 61 }), /confirmMinutes/);
  assert.throws(() => withDefaults({ confirmMinutes: 2.5 }), /confirmMinutes/);
  assert.throws(() => withDefaults({ instantAlertDays: 0 }), /instantAlertDays/);
  assert.throws(() => withDefaults({ weeklyReportDay: 'Someday' }), /weeklyReportDay/);
  assert.throws(() => withDefaults({ weeklyReportTime: '8am' }), /weeklyReportTime/);
});

test('weekly report addresses: separators, capitals, repeats and typos', () => { // Review Focus 5
  assert.deepEqual(withDefaults({ weeklyReportTo: ' Finance@Example.com; boss@example.com, ' }).weeklyReportTo, ['finance@example.com', 'boss@example.com']);
  assert.deepEqual(withDefaults({ weeklyReportTo: ['a@example.com', 'A@example.com'] }).weeklyReportTo, ['a@example.com']);
  assert.deepEqual(withDefaults({ weeklyReportTo: '' }).weeklyReportTo, []);
  assert.throws(() => withDefaults({ weeklyReportTo: 'finance@example' }), /Weekly report to/);
});

// test/converter.test.js: googleSheet() with these rows added to its Settings sheet
test('Settings rows: confirmation wait, instant days and the weekly report', () => {
  // ['Announce a new booking after (minutes)', '3'], ['Email bookings straight away for the next (days)', '1'],
  // ['Weekly report to', 'Finance@Example.com'], ['Weekly report day', 'Tuesday'], ['Weekly report time', '09:30']
  const s = withDefaults(res.settings);
  assert.equal(s.confirmMinutes, 3);
  assert.equal(s.instantAlertDays, 1);
  assert.deepEqual(s.weeklyReportTo, ['finance@example.com']);
  assert.equal(s.weeklyReportDay, 'Tuesday');
  assert.equal(s.weeklyReportTime, '09:30');
  // a second sheet with those five values empty keeps 5, 2, [], 'Monday', '08:00'
});
```

In `test/apps-script.test.js`:
- In 'setup creates the tabs...', assert that the last five Settings rows are the five labels below, with the values `5`, `2`, `''`, `Monday`, `08:00`.
- In the court-only upgrade test, change the added-rows assertion from `slice(-4)` to `slice(-9)`.
- In 'the build pre-fills...':
  - `localDefaults(dir)` with `settings.json` `{ "weeklyReportTo": "finance@example.com" }` returns `weeklyReportTo: 'finance@example.com'`.
  - A sheet upgraded by a build whose defaults carry it shows `finance@example.com` on the "Weekly report to" row.

- [ ] **Step 3: Run the tests to see them fail.** Run `node --test test/config.test.js test/converter.test.js test/apps-script.test.js`. Expected: FAIL on the new assertions.

- [ ] **Step 4: Implement**
  - `DEFAULT_SETTINGS` gains the five keys.
  - `withDefaults`:
    - Add `['weeklyReportTime', s.weeklyReportTime]` to the 24-hour time checks, and a weekday check for `weeklyReportDay`.
    - Integer checks with these messages:
      - `confirmMinutes must be a whole number of minutes from 0 to 60 (got "x").`
      - `instantAlertDays must be a whole number of days from 1 to 14 (got "x").`
    - `weeklyReportTo`: join an array with `,`, split on `/[\s,;]+/` and drop empties. Run `normalizeEmail` on each; a failure adds the problem `Weekly report to: ${e.message}`. Then de-duplicate.
  - `SETTINGS_ROWS` keys (lower-case label starts):
    - `'announce a new booking after'` and `'email bookings straight away'`: numbers. An empty cell keeps the default.
    - `'weekly report to'`: `str(v)`.
    - `'weekly report day'`: `weekday(v) || str(v)`. An empty cell keeps the default.
    - `'weekly report time'`: `toHHMM(v) || str(v)`. An empty cell keeps the default.
  - `SETTING_ROWS_ADDED`: the value functions take `(settings, prefill)`. Append:

| Label | Value | What it does |
|---|---|---|
| `Announce a new booking after (minutes)` | `String(s.confirmMinutes)` | `A new booking is emailed only after it has stayed on Ticqet this long. If it disappears first (an unpaid hold), nobody is told. 0 = straight away.` |
| `Email bookings straight away for the next (days)` | `String(s.instantAlertDays)` | `2 = today and tomorrow. Bookings further ahead are listed in the next morning's update.` |
| `Weekly report to` | `s.weeklyReportTo.join(', ') \|\| p.weeklyReportTo \|\| ''` | `Who gets the Monday report of the regular teams who played, for invoicing. Several addresses: separate them with commas. Empty = no report.` |
| `Weekly report day` | `s.weeklyReportDay` | `The report covers the 7 days before this day.` |
| `Weekly report time` | `s.weeklyReportTime` | `24-hour time, like 08:00.` |

  - `upgradeSettings(ss, settings, prefill = {})` is called from `upgradeSheet` with `prefill`. The Settings builder passes `defaults` as the pre-fill.
  - `localDefaults()` returns `weeklyReportTo: settings.weeklyReportTo || ''`, as a string, with an array joined by `', '`. The `PREFILL` fallback gains `weeklyReportTo: ''`.

- [ ] **Step 5: Run the tests to see them pass.** The same command, then `node --test`. Expected: PASS.

- [ ] **Step 6: Commit.** `git commit -m "feat: settings for the confirmation wait, instant alert days and the weekly report"`

---

### Task 2: The 5-minute wait (held bookings)

**Files:**
- Modify: `src/engine.js` (constructor, `tick`, `pinIgnored`)
- Modify: `src/store.js` and `apps-script/src/store.js` (`loadHeld`, `saveHeld`)
- Modify: `apps-script/src/sheets.js` (`WHAT`, and the created time in `appendBookingLog`)
- Test: `test/engine.test.js`, `test/apps-script.test.js`

**Interfaces:**
- Consumes:
  - `settings.confirmMinutes` (Task 1)
  - `source.createTimes`, a `Map<id, ISO string>`, from Apps Script only. It is absent in Node.
- Produces:
  - `store.loadHeld()`, which returns `{ [id]: { facilityId, label, slots, since, created } }`:
    - `since`: ms, when the wait starts
    - `created`: ISO string or null
  - `store.saveHeld(map)`. Node stores it in `data/held.json`, Apps Script in the prop `held`.
  - Bookings Log event `'gone-unconfirmed'`, with `{ at, facility, facilityId, date, id, slots, created }`. Its "What happened" text is `Gone before it was confirmed - nobody told`.

Rules in `tick()`, per facility and date, after the first-seen branch:

```
confirmMs = settings.confirmMinutes * 60000          // 0: no wait, none of this runs
1. Before the fingerprint short-cut. For each held entry h of this facility and date
   whose id is no longer on Ticqet:
     twin = a current record that is not in `known`, not held, and has the same slots
     twin  -> move the entry to twin.id, keeping `since` (Ticqet re-wrote it)
     none  -> delete the entry and log { event: 'gone-unconfirmed', ... }   (nobody told)
2. After diffDay + pairReissues (a re-issue of a known record is never held). For each added b:
     since = held[b.id]?.since ?? createdMs(b.id) ?? nowMs
     nowMs - since < confirmMs
       -> held[b.id] = { facilityId, label, slots: b.slots, since, created }
          (b is not dispatched and not put in the snapshot)
     otherwise
       -> delete held[b.id]; events.push(added)
   seen[label] = current, minus the ids held now
```

More rules:
- `createdMs(id)` is `Date.parse(source.createTimes.get(id))` when that gives a number, else null.
- The window-change block deletes held entries whose facility or date has left the watch window.
- `pinIgnored()` checks the held records of that date and facility as well as the snapshot.
- `appendBookingLog` in sheets.js takes the created time as `e.created || createTimes.get(e.id)`.

- [ ] **Step 1: Write the failing tests** (engine; each test uses `setup({ settings: { confirmMinutes: 5 } })`, does a first `tick()`, then adds a booking)

```js
test('a new booking is emailed only after it has stayed on Ticqet for 5 minutes', async () => {
  await engine.tick();
  ticqet.add(WED7, { id: 'b1', seats: ['10', '11'] });
  await engine.tick();
  clock.addMinutes(4);
  await engine.tick();
  assert.equal(phone.sent.length, 0);
  assert.equal(engine.bookingsOn({ ticqetEventId: COURT }, { label: WED7 }).length, 0, 'not in any message while held');
  clock.addMinutes(1);
  await engine.tick();
  assert.deepEqual(to(phone.kind('new-booking')), [TEAM1, ATTENDANT, TEAM3].sort());
});

test('a hold that disappears within the wait is never mentioned, and is logged', async () => {
  // add b1 (WED7 10-12), tick; +3 min: remove b1, tick; +10 min: tick
  assert.equal(phone.sent.length, 0);
  assert.ok(readLog().some((e) => e.event === 'gone-unconfirmed' && e.id === 'b1' && e.slots.join() === '10,11'));
});

test("the wait counts from Ticqet's creation time when it is known", async () => {
  // ticqet.createTimes = new Map([['old', <clock - 6 min, ISO>], ['young', <clock - 2 min, ISO>]]); add both to WED7, tick
  assert.equal(phone.kind('new-booking').length, 3, "'old' at once");
  // +2 min: tick -> still 3; +1 min: tick -> 6 ('young' 5 minutes after its creation)
});

test('a re-issued record (new id, same hours) is not held and is not news', async () => {
  // 'b1' WED7 10-12 already confirmed (in the snapshot); Ticqet replaces it with 'b2', same seats; tick
  assert.equal(phone.sent.length, 0);
  assert.deepEqual(engine.bookingsOn({ ticqetEventId: COURT }, { label: WED7 }).map((b) => b.id), ['b2']);
});

test('held bookings survive a restart and keep their first-seen time', async () => {
  // add b1 at T, tick; make() a new engine at T+3, tick -> nothing; T+5, tick -> announced once
});

test('an Ignore row added while a booking is held catches it', async () => {
  // add b1 (WED7 10-12), tick (held); cfg.changes = cleanChanges([{ row: 5, date: '2026-10-07', facility: 'Multi-Purpose Court',
  //   newTime: '10:00-12:00', reason: 'Ignore' }], { regulars: cfg.regulars, facilities: cfg.settings.facilities }); +5 min, tick
  assert.equal(phone.sent.length, 0);
  assert.ok(readLog().some((e) => e.id === 'b1' && e.ignored));
});

test('a held booking re-written by Ticqet during the wait is announced once', async () => { // Review Focus 1
  // add b1 at T, tick; at T+3: remove b1, add b2 with the same seats, tick; at T+5: tick
  assert.equal(phone.kind('new-booking').length, 3);
  assert.ok(!readLog().some((e) => e.event === 'gone-unconfirmed'));
});
```

In `test/apps-script.test.js`, rework 'preview, then email':
- The new booking's Ticqet `created` time is the minute of the run where it first appears. It is not emailed at that run, and is emailed at the run 5 minutes later.
- Add a flash hold: a booking added and removed between two runs less than 5 minutes apart. It is never emailed, and the Bookings Log shows a `Gone before it was confirmed - nobody told` row with its hours.

- [ ] **Step 2: Run the tests to see them fail.** Run `node --test test/engine.test.js test/apps-script.test.js`. Expected: FAIL. Bookings are announced at once and nothing is logged as gone.

- [ ] **Step 3: Implement** the rules above.

- [ ] **Step 4: Run the tests to see them pass.** The same command, then `node --test`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat: announce a booking only after it has stayed on Ticqet for 5 minutes"`

---

### Task 3: Today and tomorrow straight away; the rest in the morning update

**Files:**
- Modify: `src/engine.js` (`dispatch`, `announceNew`, `announceEvent`, `teamAlert`, `takeDeferred`, `flushDeferredIfDue`, `morningJobs`)
- Modify: `src/formatter.js` (`newBooking`, `cancelledBooking`, `changedBooking`, `overnightLine`, `dailyUpdate`, `weeklyOverview`)
- Test: `test/engine.test.js`, `test/formatter.test.js`, `test/apps-script.test.js`

**Interfaces:**
- Consumes: `settings.instantAlertDays` (Task 1).
- Produces:
  - `engine.isSoon(date, n)`, which is `daysBetween(today, date) < instantAlertDays`. `engine.whenWord(date, n)` returns `'today'`, `'tomorrow'` or `null`.
  - `engine.teamAlert(kind, text, refs, to?)` and `engine.waitForMorning(kind, refs)`. Here `refs = [{ line, id, type }]`, and `type` is `'new'`, `'cancelled'`, `'changed'` or `'event'`.
  - A deferred team entry is `{ audience: 'team', kind, lines: [line], id, type, at, wait?: 'morning' }`, one per ref. Entries saved by the previous version have no `id` and several lines; they are read as they are.
  - `engine.takeDeferred(audience, keep = () => true)` takes only the entries that `keep` accepts.
  - `fmt.newBooking(b, facility, when = null)`, `fmt.cancelledBooking(b, facility, regular = null, when = null)` and `fmt.changedBooking(before, after, facility, when = null)`.

Rules in `dispatch`. The ignore and past-time checks stay first.
- **Removal of an untold booking.** A `'new'` or `'event'` entry with the same id is still waiting (for quiet hours to end, or for the morning). Drop that entry and any `'changed'` entry for the id, and send nothing. These removals are taken out before the mass-removal count.
- **Change of an untold booking.** Rewrite its waiting line with `fmt.overnightLine(type, after)` and send nothing.
- **Everything else:** online bookings, event bookings, cancellations and changes.
  - If `isSoon(date)`: it goes now, as today. That covers `teamAlert`, the digest above `maxAlertsAtOnce`, and last-minute bookings. Only these instant items count toward `maxAlertsAtOnce`.
  - Otherwise: `waitForMorning`.
- **In the morning.** `morningJobs` takes every team entry, in order: those held for quiet hours and those waiting for the morning. `flushDeferredIfDue` takes only the entries without `wait`, so waiting lines are never sent on their own.

Wording:
- `newBooking`: the title is `Online booking`. Line 2 is `${facility}, ${when} ${ranges}` for today or tomorrow, otherwise `${facility}, ${date}, ${ranges}`.
- `cancelledBooking` and `changedBooking` follow the same rule: `when`, or else the date.
- `overnightLine('new', b)` becomes `Online booking: ${facility}, ${date}, ${ranges}`. The other types are unchanged. Morning lines always carry the date.
- `dailyUpdate` and `weeklyOverview` use the section heading `New since yesterday:` instead of `Overnight:`. The option is still called `overnight`.

- [ ] **Step 1: Write the failing tests**

```js
// test/formatter.test.js (replaces the newBooking test)
test('newBooking: an online booking, with today or tomorrow in words', () => {
  assert.equal(fmt.newBooking(booking, COURT, 'tomorrow'), 'ZARIA COURT: Online booking\nMulti-Purpose Court, tomorrow 9:00-11:00 PM (2 hrs)');
  assert.equal(toEmail(fmt.newBooking(booking, COURT), { kind: 'new-booking' }).subject, 'Online booking: Multi-Purpose Court, Tue 6 Oct, 9:00-11:00 PM (2 hrs)');
  assert.match(fmt.cancelledBooking(booking, COURT, 'Oxygen 250', 'today'), /\nMulti-Purpose Court, today 9:00-11:00 PM \(2 hrs\) is now FREE \(was Oxygen 250's regular slot\)\.$/);
});

// test/engine.test.js, all with setup({ settings: { instantAlertDays: 2 } }) at Tue 6 Oct 08:00
test('bookings for today and tomorrow are emailed at once; later ones wait for the next morning update', async () => {
  await engine.tick();
  ticqet.add(WED7, { id: 'soon', seats: ['10', '11'] });
  ticqet.add(THU8, { id: 'later', seats: ['10', '11'] });
  await engine.tick();
  assert.equal(phone.kind('new-booking').length, 3);
  assert.equal(phone.kind('new-booking')[0].text, 'ZARIA COURT: Online booking\nMulti-Purpose Court, tomorrow 10:00 AM-12:00 PM (2 hrs)');
  clock.set('2026-10-06T14:00:00Z');
  await engine.minuteTick();
  assert.equal(phone.kind('overnight').length, 0, 'a waiting line is never sent on its own');
  clock.set('2026-10-07T06:30:00Z');
  await engine.tick();
  await engine.minuteTick();
  assert.match(phone.kind('daily')[0].text, /\nNew since yesterday:\nOnline booking: Multi-Purpose Court, Thu 8 Oct, 10:00 AM-12:00 PM \(2 hrs\)$/);
});

test('a later booking cancelled before the morning update: neither line is in it', async () => {
  // add THU8 'x', tick; remove 'x', tick -> nothing sent; Wed 06:30 -> the daily update has no 'New since yesterday'
});

test('a booking held by quiet hours and cancelled before the morning: nothing about it', async () => {
  // at Tue 23:30 add WED7 'q', tick; Wed 01:00 remove it, tick; Wed 06:30 -> the daily update has no 'New since yesterday', and nothing else was sent
});

test('a waiting booking whose hours change: the morning line shows the new hours, nothing is sent', async () => {
  // add THU8 'x' 10-12, tick; set THU8 to [{ id: 'x', seats: ['14', '15'] }], tick -> nothing sent
  // Wed 06:30 -> 'Online booking: Multi-Purpose Court, Thu 8 Oct, 2:00-4:00 PM (2 hrs)', and no '10:00 AM'
});

test('cancellations of bookings people were told about follow the same rule', async () => {
  // WED7 'a' and THU8 'b' already there at the first tick; remove both, tick:
  assert.equal(phone.kind('cancelled')[0].text, 'ZARIA COURT: Booking cancelled\nMulti-Purpose Court, tomorrow 10:00 AM-12:00 PM (2 hrs) is now FREE.');
  // only WED7's; Wed 06:30 -> 'Cancelled: Multi-Purpose Court, Thu 8 Oct, 10:00 AM-12:00 PM (2 hrs) (now free)'
});

test('a later event booking is a line in the morning update', async () => {
  // add THU8 'ev' with seats 8..15 (8 hrs) -> no 'event-booked' now; Wed 06:30 -> 'Event booked: Multi-Purpose Court, Thu 8 Oct, 8:00 AM-4:00 PM (8 hrs)'
});

test('alerts saved by the previous version still reach the morning update', async () => { // Review Focus 4
  // dir with deferred.json = [{ audience: 'team', kind: 'bookings-digest', at: '2026-10-06T23:30:00Z',
  //   lines: ['New: Multi-Purpose Court, Thu 8 Oct, 10:00 AM-12:00 PM (2 hrs)', 'Cancelled: Multi-Purpose Court, Fri 9 Oct, 6:00-8:00 PM (2 hrs) (now free)'] }]
  // setup({ at: '2026-10-07T06:30:00Z', dir }); tick; minuteTick
  assert.match(phone.kind('daily')[0].text, /New since yesterday:\nNew: Multi-Purpose Court, Thu 8 Oct, 10:00 AM-12:00 PM \(2 hrs\)\nCancelled: Multi-Purpose Court, Fri 9 Oct/);
});
```

Existing tests to bring in line with the new wording:
- In `test/engine.test.js`: "New booking" (around lines 136, 177, 353, 372, 583, 686 and 866), and "Overnight:", which becomes "New since yesterday:".
- In `test/apps-script.test.js`:
  - The subjects become `Online booking: Multi-Purpose Court, tomorrow 10:00 AM-12:00 PM (2 hrs)` and `Online booking: 5-a-side Pitch B, tomorrow 4:00-6:00 PM (2 hrs)`.
  - In 'mistake in the sheet', booking `b2` moves to Thu 8, and its subject must match `/^Online booking/`.

- [ ] **Step 2: Run the tests to see them fail.** Run `node --test test/formatter.test.js test/engine.test.js test/apps-script.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** the rules and wording above.

- [ ] **Step 4: Run the tests to see them pass.** The same command, then `node --test`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat: email bookings for today and tomorrow at once, the rest in the morning update"`

---

### Task 4: Regular teams' bookings are silent; a last-minute one tells the attendants

**Files:**
- Modify: `src/engine.js` (the `win` branch of `dispatch`, `lastMinuteToAttendants`), `src/formatter.js` (`lastMinute`)
- Test: `test/engine.test.js`, `test/formatter.test.js`

**Interfaces:**
- Produces:
  - `engine.lastMinuteToAttendants(b, n, client = null)`.
  - `fmt.lastMinute({ startHour, endHour, client }, facility, minutesToStart)` names the team when `client` is set.

Rule: a booking inside a regular team's window (exact or partial) is a last-minute one when `isLastMinute(b, n)` is true and no `rem|<today>|<fid>|<startHour>|<m>` mark exists for any reminder minute `m`. Then call `lastMinuteToAttendants(b, n, regular)`. The admin checks are unchanged.

- [ ] **Step 1: Write the failing tests**

```js
// test/formatter.test.js
test('lastMinute names a regular team', () => {
  assert.equal(fmt.lastMinute({ startHour: 15, endHour: 17, client: 'Horizon' }, COURT, 50).split('\n')[1],
    'Multi-Purpose Court, today 3:00-5:00 PM: Horizon (regular client), just booked on Ticqet.');
});

// test/engine.test.js
test('a regular team booked at the last minute: one "starting soon" to the attendants, naming the team', async () => {
  const { clock, ticqet, phone, engine } = setup({ at: '2026-10-09T13:00:00Z', regulars: COURT_REGULARS });
  await engine.tick();
  clock.set('2026-10-09T14:10:00Z');
  ticqet.add(FRI9, { id: 'hz', seats: ['15', '16'] });
  await engine.tick();
  await engine.minuteTick();
  assert.deepEqual(phone.sent.map((m) => [m.kind, m.to]), [['last-minute', ATTENDANT]]);
  assert.match(phone.sent[0].text, /Multi-Purpose Court, today 3:00-5:00 PM: Horizon \(regular client\), just booked on Ticqet\./);
  clock.set('2026-10-09T14:45:00Z');
  await engine.minuteTick();
  assert.equal(phone.sent.length, 1, 'no reminders after it');
});

test("a regular team's booking made the day before sends nothing; the reminder names the team", async () => {
  // Thu 8 Oct 18:00: add FRI9 'hz' 15-17, tick -> phone.sent.length === 0
  // Fri 14:00: minuteTick -> the reminder has /Multi-Purpose Court, today 3:00-5:00 PM: Horizon \(regular client\)\. Please open it and have balls ready by 2:45 PM\./
});
```

- [ ] **Step 2: Run the tests to see them fail.** Run `node --test test/formatter.test.js test/engine.test.js`. Expected: FAIL. Nothing is sent for Horizon at 14:10.

- [ ] **Step 3: Implement** the rule above.

- [ ] **Step 4: Run the tests to see them pass.** The same command, then `node --test`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat: a regular team booked at the last minute tells the attendants, by name"`

---

### Task 5: One reminder

**Files:**
- Modify: `src/config.js` (`DEFAULT_SETTINGS.attendantReminderMinutes = [60]`)
- Modify: `src/engine.js` (`tickReminders`, `eventTodayNotices`)
- Modify: `src/workbook.js` (reminder warning), `apps-script/src/sheets.js` (`clearReminder2`, `upgradeSheet`)
- Test: `test/config.test.js`, `test/engine.test.js`, `test/converter.test.js`, `test/apps-script.test.js`

**Interfaces:**
- Produces:
  - `READY_GAP_MIN = 15` in the engine: the "ready by" time when there is one reminder.
  - `sheets.clearReminder2(ss, props)`, which returns `string[]`. It runs once, with the flag `'reminder2-cleared'` in `sheetUpgrades`.

Rules:
- With one reminder, it goes to `recipients(cfg, 'attendants')`: everyone ticked for Reminder 1 or Reminder 2. With two, the columns work as now.
- `readyGap = mins.length > 1 ? mins[mins.length - 1] : READY_GAP_MIN`, in `tickReminders` and in `eventTodayNotices`.
- `clearReminder2` empties the Settings value of the row starting `Attendant reminder 2`, only if it is exactly `15`. It reports `Settings: emptied "Attendant reminder 2" - one reminder, 60 minutes before`. It sets the flag either way, so a value typed later is kept.
- The workbook warning `Nobody gets Reminder N` is given:
  - with one reminder, only when nobody is ticked in either column
  - with two, per column, as now

- [ ] **Step 1: Write the failing tests**

```js
// test/config.test.js
assert.deepEqual(withDefaults({}).attendantReminderMinutes, [60]);

// test/engine.test.js
test('one reminder: 60 minutes before, to anyone ticked for either reminder, ready by 15 minutes before', async () => {
  const contacts = [{ phone: TEAM1, reminder1: true }, { phone: ATTENDANT, reminder2: true }, { phone: TEAM3, alerts: true }];
  const { clock, ticqet, phone, engine } = setup({ at: '2026-10-06T15:00:00Z', contacts, settings: { attendantReminderMinutes: [60] } });
  ticqet.set(TUE6, [{ id: 'mtn', seats: ['17', '18'] }]);
  await engine.tick();
  clock.set('2026-10-06T16:00:00Z');
  await engine.minuteTick();
  assert.deepEqual(to(phone.kind('reminder')), [TEAM1, ATTENDANT].sort());
  assert.match(phone.kind('reminder')[0].text, /have balls ready by 4:45 PM\./);
  clock.set('2026-10-06T16:45:00Z');
  await engine.minuteTick();
  assert.equal(phone.kind('reminder').length, 2, 'no second reminder');
});

test('event day with one reminder: ready by 15 minutes before the event', async () => {
  // eventMinHours 6; TUE6 'ev' 10-18; at 09:00 minuteTick -> event-today text has 'by 9:45 AM'
});

// test/converter.test.js
test('one reminder: no Reminder 2 warning while someone is ticked for a reminder', () => {
  // Settings: Reminder 1 '60', Reminder 2 ''; one contact ticked only in Reminder 2
  assert.ok(!res.warnings.some((w) => /Reminder 2/.test(w)));
});
```

In `test/apps-script.test.js`:
- An upgraded sheet whose Reminder 2 says `15` has it emptied once, and the Status tab lists the line.
- A `15` typed again afterwards stays after the next run.
- Reminder expectations:
  - 'preview, then email': one reminder, to `alex@gmail.com`.
  - The court-only upgrade and before-split tests: one reminder, to jimmy and alex.

- [ ] **Step 2: Run the tests to see them fail.** Run `node --test test/config.test.js test/engine.test.js test/converter.test.js test/apps-script.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** the rules above.

- [ ] **Step 4: Run the tests to see them pass.** The same command, then `node --test`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat: one reminder, 60 minutes before, to everyone ticked for reminders"`

---

### Task 6: One Admin notes email in the morning

**Files:**
- Modify: `src/formatter.js` (add `adminNotes`; remove `openRegularSlots`, `renewals` and `umugandaHeadsUp`, moving their per-item line code into `adminNotes`)
- Modify: `src/engine.js`:
  - add `openSlotItems`, `renewalItems`, `umugandaItems`, `sendAdminNotes`
  - change `flushAdminDeferred`, `morningJobs`, the exact-block branch of `dispatch` and `ADMIN_KINDS`
- Modify: `src/email.js` (`LIST_KINDS`)
- Test: `test/engine.test.js`, `test/formatter.test.js`

**Interfaces:**
- Consumes:
  - `engine.isSoon` (Task 3)
  - `cfg.regularProblems`, as `[{ row, client, problem }]` (Task 9; treated as `[]` when absent)
- Produces:
  - `fmt.adminNotes({ overnight = [], blocks = [], open = [], renewals = [], umuganda = null, rowProblems = [] })`, which returns a string, or null when every section is empty.
  - An admin deferred entry for an exact block on a later date: `{ audience: 'admin', kind: 'block-check', block: { facility, date: iso, startHour, endHour, client }, wait: 'morning', at }`.
  - Kind `'admin-notes'`, in `ADMIN_KINDS` and `LIST_KINDS`. Remove `'open-regular-slots'`, `'renewal'` and `'umuganda'` from both.

Text. Only the sections with something in them appear, in this order:

```
ZARIA COURT: Admin notes
Overnight:
<each held admin item's lines after its title, joined with a space>
Check these were your blocks:
5-a-side Pitch B, Thu 17 Dec, 8:00-10:00 PM: Habesha
Regular hours not booked on Ticqet:
<the item lines openRegularSlots writes today>
Renewals due:
<the item lines renewals writes today>
Umuganda on Sat 26 Dec, 8:00-11:00 AM:
<the item lines umugandaHeadsUp writes today>
Regular Clients rows to fix:
Row 7 (Habesha): End must be after Start.
```

Rules:
- `morningJobs`, after the free slots, calls `sendAdminNotes(today)`. This replaces `flushAdminDeferred`, `openSlotsDigest`, `renewals` and `umugandaHeadsUp`. It takes every admin deferred entry:
  - old `{ text }` entries become Overnight lines
  - `block-check` entries become block lines

  It adds the items, then sends one email, or none if `adminNotes` returns null.
- `flushAdminDeferred`, called by `flushDeferredIfDue`, takes only the entries without `wait`. It still sends quiet-hours items on their own when the morning update has been sent, or the morning job is past its 3-hour window.
- An exact block of a slot that the Admin notes listed as open: if `isSoon`, a `regular-slot-check` goes now, as today; otherwise it becomes a `block-check` entry.

- [ ] **Step 1: Write the failing tests**

```js
// test/formatter.test.js
test('adminNotes: only the sections that have something; null when empty', () => {
  assert.equal(fmt.adminNotes({}), null);
  const t = fmt.adminNotes({ blocks: [{ facility: '5-a-side Pitch B', date: '2026-12-17', startHour: 20, endHour: 22, client: 'Habesha' }],
    rowProblems: [{ row: 7, client: 'Habesha', problem: 'End must be after Start.' }] });
  assert.equal(t, 'ZARIA COURT: Admin notes\nCheck these were your blocks:\n5-a-side Pitch B, Thu 17 Dec, 8:00-10:00 PM: Habesha\nRegular Clients rows to fix:\nRow 7 (Habesha): End must be after Start.');
});
// The GSM test's list: replace openRegularSlots, renewals and umugandaHeadsUp with adminNotes.

// test/engine.test.js
test('one Admin notes email after the morning update, with only the sections that have something', async () => {
  // Tue 6 Oct 06:30, regulars REGULARS (MTN Tue 17-19 not booked on TUE13; RwandAir until 2026-10-09); tick, minuteTick
  const notes = phone.kind('admin-notes');
  assert.deepEqual(to(notes), [ADMIN]);
  assert.match(notes[0].text, /^ZARIA COURT: Admin notes\n/);
  assert.match(notes[0].text, /\nRegular hours not booked on Ticqet:\n/);
  assert.match(notes[0].text, /\nRenewals due:\n/);
  for (const k of ['admin-overnight', 'open-regular-slots', 'renewal', 'umuganda']) assert.equal(phone.kind(k).length, 0);
});

test('no Admin notes email when there is nothing to say', async () => { /* regulars [] -> phone.kind('admin-notes').length === 0 */ });

test('an exact block of a slot listed as open: today or tomorrow at once, later dates in the Admin notes', async () => {
  // instantAlertDays 2. Tue 6 Oct 06:30 morning: MTN's TUE6 and TUE13 hours are listed as open.
  // 09:00: add TUE6 'm1' 17-19 and TUE13 'm2' 17-19, tick
  assert.equal(phone.kind('regular-slot-check').length, 1);
  // Wed 7 Oct 06:30, morning:
  assert.match(phone.kind('admin-notes').at(-1).text, /Check these were your blocks:\nMulti-Purpose Court, Tue 13 Oct, 5:00-7:00 PM: MTN/);
});

test('admin items saved by the previous version appear under Overnight:', async () => { // Review Focus 4
  // deferred.json = [{ audience: 'admin', kind: 'mass-removal', text: 'ZARIA COURT: Bookings removed\n7 bookings disappeared at once.', at: '2026-10-06T23:40:00Z' }]
  assert.match(phone.kind('admin-notes')[0].text, /Overnight:\n7 bookings disappeared at once\./);
});
```

Bring the existing engine tests for open regular slots, renewals and the Umuganda heads-up in line: they now read the `admin-notes` message.

- [ ] **Step 2: Run the tests to see them fail.** Run `node --test test/formatter.test.js test/engine.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** the rules above.

- [ ] **Step 4: Run the tests to see them pass.** The same command, then `node --test`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat: one Admin notes email in the morning"`

---

### Task 7: The "what changed" email, once

**Files:**
- Modify: `src/engine.js` (`WHATS_NEW_KEY`, constructor, `maybeWhatsNew`, `tick`)
- Modify: `src/formatter.js` (`whatsNew`), `src/email.js` (add `'whats-new'` to `LIST_KINDS`)
- Test: `test/engine.test.js`, `test/formatter.test.js`, `test/apps-script.test.js`

**Interfaces:**
- Produces:
  - `fmt.whatsNew({ confirmMinutes, instantAlertDays, reminderMinutes, adminName })`, which returns a string.
  - The job mark `whatsnew|2026-12`.

The text with the default settings:

```
ZARIA COURT: Booking emails have changed
A new booking is now emailed only after it has stayed on Ticqet for 5 minutes, so you will no longer get "new booking" and then "cancelled".
Only bookings for today and tomorrow are emailed straight away; later ones are in the morning update.
Regular teams are named in the daily update and the reminders, and attendants get one reminder, 60 minutes before.
The free slots email is now a timetable.
Tell Clovis if anything looks wrong.
```

Variants:
- `confirmMinutes` 0: line 2 is left out.
- `instantAlertDays`: 1 gives `Only bookings for today are emailed straight away; ...`. More than 2 gives `Only bookings for the next ${n} days are emailed straight away; ...`.
- Two or more reminders give `... and attendants get reminders 60 and 15 minutes before.`

Rules:
- A new install has no job marks yet. The constructor sets the mark, which is saved with the first job save, and nothing is sent.
- Otherwise, at the end of `tick()` it goes to `recipients(cfg, 'everyone')`, once, when it is outside quiet hours and the first facility's today has been read. Set the mark first, then send.

- [ ] **Step 1: Write the failing tests**

```js
// test/formatter.test.js
test('whatsNew: the text, and its variants', () => {
  assert.equal(fmt.whatsNew({ confirmMinutes: 5, instantAlertDays: 2, reminderMinutes: [60], adminName: 'Clovis' }), [
    'ZARIA COURT: Booking emails have changed',
    'A new booking is now emailed only after it has stayed on Ticqet for 5 minutes, so you will no longer get "new booking" and then "cancelled".',
    'Only bookings for today and tomorrow are emailed straight away; later ones are in the morning update.',
    'Regular teams are named in the daily update and the reminders, and attendants get one reminder, 60 minutes before.',
    'The free slots email is now a timetable.',
    'Tell Clovis if anything looks wrong.',
  ].join('\n'));
  // confirmMinutes 0 -> no 'stayed on Ticqet' line; instantAlertDays 1 -> 'Only bookings for today are';
  // reminderMinutes [60, 15] -> 'attendants get reminders 60 and 15 minutes before.'
});

// test/engine.test.js
test('the what-changed email goes to everyone once, outside quiet hours, after Ticqet has been read', async () => {
  // dir with jobs.json { 'welcome|preview': '2026-10-01T08:00:00Z' }; setup({ at: '2026-10-06T23:30:00Z', dir })
  // tick -> nothing (quiet hours); 06:05 tick -> one 'whats-new' to each of the 4 contacts; 06:10 tick -> still 4
});

test('a new install gets the welcome, not the what-changed email', async () => {
  // setup({ settings: { sendWelcome: true } }); tick -> 'welcome' x4, 'whats-new' x0
});
```

In `test/apps-script.test.js`, the court-only upgrade now also sends `whats-new` to the three contacts, so the sent count goes from 8 to 11.

- [ ] **Step 2: Run the tests to see them fail.** Run `node --test test/formatter.test.js test/engine.test.js test/apps-script.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** the rules above.

- [ ] **Step 4: Run the tests to see them pass.** The same command, then `node --test`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat: tell everyone once what changed in the emails"`

---

### Task 8: The free-slots timetable (B1)

**Files:**
- Modify: `src/time.js` (`spacedRange`), `src/formatter.js` (`freeSlots`)
- Modify: `src/email.js` (the `toEmail` `html` option; `LIST_KINDS`)
- Modify: `src/engine.js` (`send` extra, `sendFreeSlots`), `apps-script/src/sender.js`
- Test: `test/time.test.js`, `test/formatter.test.js`, `test/engine.test.js`, `test/apps-script.test.js`

**Interfaces:**
- Produces:
  - `spacedRange(startHour, endHour)`, which returns a string:

    | Call | Result |
    |---|---|
    | `(8, 17)` | `8 AM-5 PM` |
    | `(8, 10)` | `8-10 AM` |
    | `(22, 23)` | `10-11 PM` |
    | `(12, 23)` | `12 PM-11 PM` |
    | `(11, 13)` | `11 AM-1 PM` |
    | `(23, 24)` | `11 PM-12 AM` |

    The meridiem is shared only when both ends have it and the start's 12-hour number is smaller.
  - `fmt.freeSlots(sections, { open, close, asOf })`, which returns `{ text, html }`. Each section day is `{ date, free: [{ startHour, endHour }] | null, carFree, umuganda }`.
  - `toEmail(text, { kind, courtName, footer, html })`: when `html` is given, it is the body inside the usual wrapper.
  - `engine.send(kind, text, to, extra = {})` calls `sender.send({ to, text, kind, ...extra })`.

The text part:
- Line 1 is `ZARIA COURT: Free slots this week`.
- Line 2 is `${range}, open ${spacedRange(open, close)}`. The range is `Wed 2 - Tue 8 Dec`, or `Mon 28 Dec - Sun 3 Jan` across months.
- Then, per day: `Today, Wed 2 Dec` or `Thu 3 Dec`, followed by one line per facility. Names are shortened by dropping a leading `5-a-side ` or `Multi-Purpose `: `Court:`, `Pitch A:`. The value is the free hours (`spacedRange`, joined with `, `), `full`, or `not read - check Ticqet`.
- Then notes in date order:
  - `${date}: car-free day ${span}.`
  - `${date}: Umuganda ${span}.`
  - `${date}: not read from Ticqet - check Ticqet.`
- Finally `As of ${asOf}. Check Ticqet before you confirm a time: it may have been booked since.`

The HTML part uses inline styles only, with the spec's §8 values:
- A line `Wed 2 - Tue 8 Dec &middot; open 8 AM-11 PM` in grey `#5b6475`.
- The legend `Free = you can offer it. Grey = booked, a regular team's hours, or Umuganda.`
- Per facility:
  - Its name, bold navy `#093254`.
  - A table with `border-collapse:collapse;width:100%;table-layout:fixed`.
  - A header row: an empty cell 40 px wide, then `Today` or `Thu`, with the date number below in grey (10.5 px, bold navy).
  - One row per hour from `open` to `close - 1`, labelled `8 AM` to `10 PM` (10 px grey, right-aligned).
  - Cells about 17 px high with a 1 px white border:
    - free hours: background `#c8e6c9`, with `Free` 10 px bold `#1b5e20`
    - a date not read: `?`
    - any other hour: background `#e3e6eb`, empty
- The notes, then the "As of" line.

Delivery:
- Remove `'free-slots'` from `LIST_KINDS`, so the subject carries the dates.
- The Apps Script email sender passes `html` to `toEmail`.
- The preview sender stores the text plus `\n(sent as a timetable)` when `html` is given.
- Node's senders ignore `html`.
- `sendFreeSlots` adds `umuganda: this.umugandaOn(d)` to each day and sends `{ html }` as the extra.

- [ ] **Step 1: Write the failing tests**

```js
// spacedRange: the cases above

// test/formatter.test.js
const D = (d) => ({ y: 2026, m: 12, d });
const SECTIONS = [
  { name: 'Multi-Purpose Court', days: [{ date: D(2), free: [] }, { date: D(3), free: null }] },
  { name: '5-a-side Pitch A', days: [
    { date: D(2), free: [{ startHour: 8, endHour: 17 }, { startHour: 22, endHour: 23 }] },
    { date: D(3), free: [{ startHour: 8, endHour: 10 }], carFree: { start: 420, end: 600 } }] },
];
test('free slots: the text part, day by day, with short names and notes', () => {
  assert.equal(fmt.freeSlots(SECTIONS, { open: 8, close: 23, asOf: '6:30 AM' }).text, [
    'ZARIA COURT: Free slots this week',
    'Wed 2 - Thu 3 Dec, open 8 AM-11 PM',
    'Today, Wed 2 Dec', 'Court: full', 'Pitch A: 8 AM-5 PM, 10-11 PM',
    'Thu 3 Dec', 'Court: not read - check Ticqet', 'Pitch A: 8-10 AM',
    'Thu 3 Dec: car-free day 7-10 AM.',
    'Thu 3 Dec: not read from Ticqet - check Ticqet.',
    'As of 6:30 AM. Check Ticqet before you confirm a time: it may have been booked since.',
  ].join('\n'));
});
test('free slots: the HTML grid has "Free" in every free hour and "?" for a date not read', () => {
  const { html } = fmt.freeSlots(SECTIONS, { open: 8, close: 23, asOf: '6:30 AM' });
  assert.equal((html.match(/>Free</g) || []).length, 12);
  assert.equal((html.match(/>\?</g) || []).length, 15);
  assert.match(html, />8 AM</);
  assert.match(html, />10 PM</);
  assert.doesNotMatch(html, />11 PM</);
  assert.match(html, /#c8e6c9/);
  assert.match(html, />Today</);
});
test('free slots: open until midnight labels the rows up to 11 PM', () => {
  assert.match(fmt.freeSlots(SECTIONS, { open: 7, close: 24, asOf: '6:30 AM' }).html, />11 PM</);
});
test('toEmail puts a given HTML body inside the wrapper', () => {
  const { text } = fmt.freeSlots(SECTIONS, { open: 8, close: 23, asOf: '6:30 AM' });
  const e = toEmail(text, { kind: 'free-slots', html: '<table>X</table>' });
  assert.equal(e.subject, 'Free slots this week: Wed 2 - Thu 3 Dec, open 8 AM-11 PM');
  assert.match(e.html, /<table>X<\/table>/);
  assert.doesNotMatch(e.html, /Pitch A: 8 AM-5 PM/);
  assert.equal(e.text, text);
});
```

- The engine's free-slots test checks the new text lines, and that `phone.kind('free-slots')[0].html` contains `>Free<`.
- In `test/apps-script.test.js`:
  - With Channel = Preview, the free-slots Preview row ends with `(sent as a timetable)`.
  - With Channel = Email, `MailApp.sendEmail` gets an `htmlBody` that contains `>Free<`.

- [ ] **Step 2: Run the tests to see them fail.** Run `node --test test/formatter.test.js test/engine.test.js test/apps-script.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** the rules above.

- [ ] **Step 4: Run the tests to see them pass.** The same command, then `node --test`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat: free slots email as a timetable with Free in every free hour"`

---

### Task 9: Regular Clients: Type, Agent status, and problems that stay on their row

**Files:**
- Modify: `src/config.js` (`regularKind`, `cleanRegulars`), `src/regulars.js` (`kind` on windows, `lapsedRegularHours`)
- Modify: `src/workbook.js` (the Regular Clients section), `src/formatter.js` (`regularStatus`)
- Modify: `apps-script/src/main.js` (`loadConfig`, `runAgent`)
- Modify: `apps-script/src/sheets.js` (`REGULARS_NOTE`, the builder, `upgradeRegularClients`, `writeRegularStatuses`, `upgradeSheet`)
- Test: `test/config.test.js`, `test/regulars.test.js`, `test/converter.test.js`, `test/formatter.test.js`, `test/apps-script.test.js`

**Interfaces:**
- Produces:
  - `regularKind(type)`, which returns `'monthly'` or `'on-request'`. A type containing `when`, `request` or `call`, in any case, is `'on-request'`.
  - Regulars, and the windows of `baseRegularsForDate` and `planForDate`, carry `kind`. `lapsedRegularHours` skips on-request windows.
  - `convertSheets(...)` also returns:
    - `regularRows: [{ row, client, facility, day, start, end, type, kind, from, until, problem?, overlaps: [{ client, day, start, end }] }]`
    - `regularProblems: [{ row, client, problem }]`

    A Regular Clients mistake becomes a warning, never an error: `Regular Clients row ${row} (${client}): ${problem} This row is not used until it is fixed.` An unknown facility is a problem: `facility "${typed}" is not on the Facilities tab.` The From/Until missing-dates warning is removed.
  - `fmt.regularStatus(row, { todayIso, inUse = true })`, which returns a string.
  - `sheets.writeRegularStatuses(ss, Map<row, text>)`, which writes only the cells that changed.
  - `sheets.upgradeRegularClients(ss, props)`, which returns `string[]`.
  - `cfg.regularProblems`, set by `main.loadConfig`. `loadConfig` returns `{ cfg, errors, warnings, regularRows, fallback }`.

The `regularStatus` texts, in this order of precedence:

| Case | Text |
|---|---|
| Problem | `Problem: End must be after Start. This row is not used until it is fixed.` |
| Not in use (`inUse` false) | `Not used yet: a mistake on the Settings, Contacts or Facilities tab (see the Status tab) keeps the agent on its last good settings.` |
| Until before today | `Ended 31/10/2026, so not used. Clear Until to bring them back.` |
| From after today | `Starts Mon 4 Jan 2027.` |
| Monthly | `OK: plays Thursdays 8:00-10:00 PM at 5-a-side Pitch B. Counted in the weekly report.` |
| On request | `OK: books when coming - Fridays 3:00-5:00 PM at Multi-Purpose Court. Named in the reminders when you book them on Ticqet.` |

Each overlap appends ` Note: overlaps BSC (Thursday 19:00-21:00).`

`REGULARS_NOTE` is exactly: `One row per day a team plays. Type: Monthly (blocked on Ticqet for the month) or Books when coming (booked when they confirm). Leave From/Until empty unless a team starts later or stops. Check the Agent status column a few minutes after a change.` It replaces row 2 only while row 2 still says `Their hours are never announced as new bookings. Times like 17:00. Dates like 31/10/2026; leave From/Until empty if ongoing.`

`upgradeRegularClients` runs every run and does nothing once everything is there:
- With no `Agent status` header, it adds one after the last header: grey, wrapped, width 420. It reports `Regular Clients: added the Agent status column`.
- Once (flag `'regular-type-list'`), it gives the Type column (100 rows from row 5) the list `Monthly`, `Books when coming`, with other values still allowed. It reports `Regular Clients: Type now offers Monthly or Books when coming`.
- It replaces the note as above and reports `Regular Clients: new note at the top`.

New sheets get the new note, 9 headers with `Agent status` last (width 420), and the same Type list.

In `runAgent`'s `finally`, write the statuses. Rows are matched to the regulars in use by client, facility, day, start and end. While `fallback` is set, a row that does not match is not in use.

- [ ] **Step 1: Write the failing tests**

```js
// test/config.test.js
for (const t of ['Books when coming', 'On request', 'call first']) assert.equal(regularKind(t), 'on-request');
for (const t of ['Monthly', '', null, 'Annual']) assert.equal(regularKind(t), 'monthly');

// test/regulars.test.js
test('teams who book when coming are never listed as open', () => {
  const r = [{ client: 'Horizon', facility: 'Multi-Purpose Court', day: 'Friday', start: '15:00', end: '17:00', kind: 'on-request' }];
  assert.deepEqual(lapsedRegularHours(r, { y: 2026, m: 10, d: 9 }, 'Multi-Purpose Court', new Set()), []);
  assert.equal(planForDate(r, { y: 2026, m: 10, d: 9 }, 'Multi-Purpose Court').windows[0].kind, 'on-request');
});

// test/converter.test.js
test('a mistake in one Regular Clients row affects only that row', () => {
  // rows 5 (MTN, ok) and 6 (X, End 17:00 before Start 19:00)
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.regulars.map((r) => r.client), ['MTN']);
  assert.deepEqual(res.regularProblems, [{ row: 6, client: 'X', problem: 'End must be after Start.' }]);
  assert.ok(res.warnings.includes('Regular Clients row 6 (X): End must be after Start. This row is not used until it is fixed.'));
});
test('a Regular Clients row at an unknown facility is a row problem', () => { /* problem: 'facility "Pool" is not on the Facilities tab.' */ });
test('rows without From/Until give no warning', () => { /* no warning matching /From\/Until/ */ });

// test/formatter.test.js: each regularStatus text in the table above, plus the overlap note
```

In `test/apps-script.test.js`, add 'Regular Clients: Agent status column, Type list and note are added once; a row mistake does not freeze the rest':
- After the upgrade the column exists, and after a run each good row shows its `OK: ...` text.
- A row with End before Start shows `Problem: ...`, and the other rows are still used: a booking in their hours sends nothing.
- `Mistakes in the sheet` is `None`, `Things to check` lists the row, and no `config-error` email is sent.
- The next morning's Admin notes have `Regular Clients rows to fix:` and `Row 6 (X): End must be after Start.`

- [ ] **Step 2: Run the tests to see them fail.** Run `node --test test/config.test.js test/regulars.test.js test/converter.test.js test/formatter.test.js test/apps-script.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** the rules above.

- [ ] **Step 4: Run the tests to see them pass.** The same command, then `node --test`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat: Regular Clients Type list and Agent status; a row mistake stays on its row"`

---

### Task 10: This update's timetable, applied once

**Files:**
- Modify: `apps-script/src/sheets.js` (`applyRegularFixes`)
- Modify (local, not in git): `config/regular-fixes.json`, `config/regular-clients.json`
- Modify: `config/regular-clients.example.json`
- Test: `test/apps-script.test.js`

**Interfaces:**
- Produces the fix kind `{ id, clearDates: { facilities: [name], from: 'YYYY-MM-DD', until: 'YYYY-MM-DD' } }`:
  - On every row at those facilities, it empties Until if it equals `until`, and From if it equals `from`. The cell may hold a Date (compared as a spreadsheet-time-zone date) or text (`dd/mm/yyyy` or ISO).
  - It reports `Regular Clients: cleared From 09/10/2026 and Until 31/10/2026 on ${n} rows at 5-a-side Pitch A, 5-a-side Pitch B`.
  - It is applied once: its id is recorded in the `regularFixes` prop, like the other fix kinds.

- [ ] **Step 1: Write the failing test** 'the clearDates fix empties the old dates at the pitches once':
  - Fixture rows:
    - a Pitch A row with From `09/10/2026` (text) and Until a Date cell for 31 Oct 2026
    - a Pitch B row with Until `30/11/2026`
    - a court row with Until `31/10/2026`
  - After the run, only the pitch cells equal to the fix are empty. The court row and `30/11/2026` stay, and the Status tab lists the line.
  - After the next run, an Until typed back as `31/10/2026` stays.

- [ ] **Step 2: Run the test to see it fail.** Run `node --test test/apps-script.test.js`. Expected: FAIL, because the fix kind is unknown.

- [ ] **Step 3: Implement** `clearDates` in `applyRegularFixes`.

- [ ] **Step 4: Update the local config** (not committed):
  - `config/regular-fixes.json` gains five entries, in the shapes the existing kinds use:

    | Id | Kind | Row |
    |---|---|---|
    | `2026-12-02 remove Invincible Pitch A Wednesday` | `remove` | Invincible, 5-a-side Pitch A, Wednesday, 20:00-22:00 |
    | `2026-12-02 remove Lacraola Pitch B Tuesday` | `remove` | Lacraola, 5-a-side Pitch B, Tuesday, 09:00-11:00 |
    | `2026-12-02 add Habesha Pitch B Thursday` | `add` | Habesha, 5-a-side Pitch B, Thursday, 20:00-22:00, Monthly, no dates |
    | `2026-12-02 add Horizon court Friday` | `add` | Horizon, Multi-Purpose Court, Friday, 15:00-17:00, `Books when coming`, no dates |
    | `2026-12-02 clear October dates at the pitches` | `clearDates` | both pitches, from `2026-10-09`, until `2026-10-31` |

  - `config/regular-clients.json` becomes the spec's §10 timetable: one row per team and day, with no dates and Horizon as `Books when coming`. Check it by counting rows, teams and weekly hours with `node -e "..."`. Expected: `26 13 49`.
  - `config/regular-clients.example.json` gains a `Books when coming` example row (committed).

- [ ] **Step 5: Run the tests to see them pass.** Run `node --test test/apps-script.test.js`, then `node --test`. Expected: PASS.

- [ ] **Step 6: Commit** `apps-script/src/sheets.js`, the test and the example file only. `git status` must show no `config/*.json` other than the example. `git commit -m "feat: clearDates timetable fix; Books-when-coming example row"`

---

### Task 11: The Played tab

**Files:**
- Modify: `src/engine.js` (`recordPlayed`, `playedRows`, the window-change block of `tick`, `prune`)
- Modify: `src/store.js` (`appendPlayed`, `loadPlayed`)
- Modify: `apps-script/src/store.js` (`appendPlayed`, `takePlayed`, `setPlayed`, `loadPlayed`)
- Modify: `apps-script/src/sheets.js` (`TABS.played`, `ORDER`, the builder, `appendPlayedRows`, `readPlayed`), `apps-script/src/main.js`
- Test: `test/engine.test.js`, `test/apps-script.test.js`

**Interfaces:**
- Consumes: `spacedRange` (Task 8), and `kind` on windows (Task 9).
- Produces:
  - A Played row: `{ date: 'YYYY-MM-DD', day: 'Mon', facility, client, time: '7-9 PM', hours: number, played: 'Yes' | 'No', note }`.
  - `store.appendPlayed(rows)` and `store.loadPlayed()`, which returns rows:
    - Node: `data/played.jsonl`.
    - Apps Script: the tab's rows, read at the start of the run, plus the rows appended during it.
  - Apps Script: `store.setPlayed(rows)`, `store.takePlayed()`, `sheets.appendPlayedRows(ss, rows)` and `sheets.readPlayed(ss, sinceIso)`, which returns rows.
  - The job mark `played|<iso>`. `prune` also drops old `played|` and `report|` marks.

`playedRows(f, date)` gives one row per regular window of the date, of both kinds, from `plan(f.name, date)`:
1. **Moved by Schedule Changes** (`w.change.kind === 'moved'`): Yes, with its hours. The note is `Moved (Schedule Changes): <reason>`.
2. **Otherwise, booked.** Count the hours covered by live (not ignored), non-event bookings that lie entirely inside the window. If there are any: Yes, with hours = that count and time = their ranges joined with ` + `. The note is `Part of their usual hours` when the hours are fewer than the window's.
3. **Otherwise:** No, with the usual time and hours. The note is `Event booked` if an event booking covers any of its hours, else `Not booked on Ticqet`.
4. **Each `plan.off` entry with `change.kind === 'cancelled'`:** No, with the usual time and hours. The note is `Cancelled (Schedule Changes): <reason>`.

Notes drop `: <reason>` when the Schedule Changes row has no reason.

When: in the window-change block of `tick()`, before dates leave the snapshot, `recordPlayed(keepLabels)` records every date before today that is still in the snapshot and not yet marked. It builds rows for each watched facility that has the date, calls `store.appendPlayed(rows)`, and sets `played|<iso>`. Dates never read are not recorded.

The Played tab (`Played`, placed right after `Bookings Log`):
- Title: `Regular teams' sessions`.
- Note: `One row per regular team's usual session, written each night. Played = Yes when their slot was booked on Ticqet. Before the Monday report, change Played to No if a team did not come, or to Yes if they played without a booking.`
- Header on row 4: `Date | Day | Facility | Team | Time | Hours | Played | Note`, with widths 95, 50, 170, 160, 110, 60, 70 and 320.
- The Date column has the format `dd/mm/yyyy`. Dates are written as `new Date(Date.UTC(y, m - 1, d, 12))`: noon UTC is the same calendar day in Kigali.
- The Played column has the list `Yes`, `No`, with other values allowed.

`readPlayed(ss, sinceIso)` reads the rows below the header that have a readable date on or after `sinceIso`:
- A Date cell becomes `Utilities.formatDate(v, <spreadsheet time zone, or 'Africa/Kigali'>, 'yyyy-MM-dd')`.
- Text goes through `toISODate` (`dd/mm/yyyy` or ISO).
- Played matching `/^\s*y(es)?\s*$/i` is `Yes`; anything else is `No`.
- Hours is `parseFloat` of the text, with a comma read as a decimal point. NaN becomes 0.

In `main.runAgent`:
- After `loadConfig`: `store.setPlayed(sheets.readPlayed(ss, <iso of today minus 14 days>))`.
- In `finally`: `sheets.appendPlayedRows(ss, store.takePlayed())`.

- [ ] **Step 1: Write the failing tests**

```js
// test/engine.test.js (REGULARS: MTN Tue 17-19 at the court)
test('Played: each past day is recorded once, at the first run after midnight', async () => {
  // TUE6 [{ id: 'mtn', seats: ['17', '18'] }]; ticks at Tue 23:55, Wed 00:05, Wed 00:10
  assert.deepEqual(loadPlayed(), [{ date: '2026-10-06', day: 'Tue', facility: 'Multi-Purpose Court', client: 'MTN', time: '5-7 PM', hours: 2, played: 'Yes', note: '' }]);
});
test('Played: part booked, not booked and event booked', async () => {
  // three regular windows on TUE6, at the court and both pitches:
  //   booked 17-18 of 17-19 -> Yes, 1, '5-6 PM', 'Part of their usual hours'
  //   nothing booked        -> No, 2, '5-7 PM', 'Not booked on Ticqet'
  //   an 8-hour event 12-20 -> No, 2, '5-7 PM', 'Event booked'
});
test('Played: moved and cancelled by Schedule Changes', async () => {
  // moved 'Car-free day' -> Yes, 'Moved (Schedule Changes): Car-free day'
  // cancelled 'Umuganda'  -> No, 'Cancelled (Schedule Changes): Umuganda'
});
test('Played: days missed while the agent was off are caught up; dates never read are not recorded', async () => {
  // read Mon 5 and Tue 6 on Mon 22:00; make() a new engine at Wed 00:05 and tick -> rows for both;
  // 2026-10-04, never read -> none
});
```

In `test/apps-script.test.js`, add 'the Played tab is added after the Bookings Log and filled at the first run after midnight in Kigali':
- Runs at `2026-10-08T21:55:00Z` and `2026-10-08T22:05:00Z` (00:05 Kigali on Fri 9).
- The tab sits right after Bookings Log.
- There is one row per regular session of Thu 8 Oct, and its Date cell is that Kigali date.

- [ ] **Step 2: Run the tests to see them fail.** Run `node --test test/engine.test.js test/apps-script.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** the rules above.

- [ ] **Step 4: Run the tests to see them pass.** The same command, then `node --test`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat: Played tab, one row per regular session, written each night"`

---

### Task 12: The weekly report for finance

**Files:**
- Modify: `src/formatter.js` (`weeklyReport`)
- Modify: `src/engine.js` (`ADMIN_KINDS`, `sendWeeklyReport`, `weeklyReportDue`, `reportStatus`, `minuteTick`)
- Modify: `src/email.js` (`LIST_KINDS`; double spaces kept)
- Modify: `apps-script/src/main.js` (`sendWeeklyReportNow`, `onOpen`, `statusRows`), `apps-script/build.mjs` (`FOOTER`)
- Test: `test/formatter.test.js`, `test/engine.test.js`, `test/apps-script.test.js`

**Interfaces:**
- Consumes: Played rows through `store.loadPlayed()` (Task 11), and `settings.weeklyReportTo`, `weeklyReportDay` and `weeklyReportTime` (Task 1).
- Produces:
  - `fmt.weeklyReport({ from, to, rows, quiet, unrecorded, facilities })`, which returns a string. The arguments:
    - `from`, `to`: dates
    - `rows`: the Yes rows
    - `quiet`: team names
    - `unrecorded`: dates
    - `facilities`: the watched names, which set the line order
  - `engine.sendWeeklyReport({ force = false } = {})`, which returns `{ sent: number, to: string[] }`.
  - `engine.reportStatus()`, which returns a string.
  - Kind `'weekly-report'`, in `ADMIN_KINDS` and `LIST_KINDS`.
  - The global `sendWeeklyReportNow()`, the menu item `Send the weekly report again` and the Status row `Weekly report`.

The text, exactly as the formatter test expects:

```
ZARIA COURT: Regular teams who played: Mon 7 - Sun 13 Dec
MTN: 4 sessions, 8 hrs
Multi-Purpose Court  Tue 8, Thu 10  7-9 PM
5-a-side Pitch A  Tue 8, Thu 10  7-9 PM
Oxygen 250: 3 sessions, 6 hrs
Multi-Purpose Court  Mon 7, Wed 9, Fri 11  7-9 PM
No sessions booked this week: Horizon
Not recorded: Sat 12, Sun 13
Total: 2 teams, 7 sessions, 14 hrs
From the Played tab. To correct it, change the tab and use Zaria Agent > Send the weekly report again.
```

Rules:
- Teams are sorted by name, ignoring case. Each team's lines are grouped by facility (in watched order) and then by time, with the dates joined in date order.
- A session is one Yes row. Hours are summed (`1 hr`, `n hrs`; decimals are kept).
- "No sessions booked this week" lists the teams that have a Regular Clients row active on a day of the week at a watched facility, and no Yes row.
- "Not recorded" lists the week's dates with no Played row at all.
- The "No sessions" and "Not recorded" lines appear only when they have something.
- `toEmail` keeps two spaces (`'  '` becomes `' &nbsp;'`), so the columns survive in HTML.

Engine:
- The report week is the 7 days before the latest report day on or before today.
- `weeklyReportDue()` runs in `minuteTick` after `morningJobs`. On the report day, from the report time to 3 hours after (`MORNING_GRACE_MIN`), it sends once (`report|<iso>`) to `settings.weeklyReportTo`.
  - On a channel other than email or preview, it logs a warning and sends nothing.
  - With no address, it does nothing.
- `force`, used by the menu item, ignores the mark and the time.
- `jobs.lastReport` holds the time of the last send.
- `reportStatus()` returns `Off (no address)`, or `Last sent Mon 7 Dec, 8:00 AM. Next: Mon 14 Dec, 8:00 AM` (`Not sent yet. Next: ...` before the first).

`sendWeeklyReportNow()` in main.js:
1. Take the lock, `store.begin(props)` and `loadConfig`.
2. Read the Played rows into `store.setPlayed`.
3. Build `new Engine({ cfg, source: { get: () => undefined }, sender })` and call `sendWeeklyReport({ force: true })`.
4. Write the Preview tab, then `props.flush()`.
5. Toast `Weekly report sent to N address(es).`, or `No address: fill in "Weekly report to" on the Settings tab.`

The build's `FOOTER` gains the global function `function sendWeeklyReportNow() { return ZariaAgent.sendWeeklyReportNow(); }`. `statusRows` gains `['Weekly report', engine.reportStatus()]` after the emails-left row.

- [ ] **Step 1: Write the failing tests**

```js
// test/formatter.test.js: the exact text above from these rows (all Yes, time '7-9 PM', hours 2):
// MTN at the court on 2026-12-08 and 2026-12-10; MTN at Pitch A on the same dates;
// Oxygen 250 at the court on 2026-12-07, 09 and 11; quiet ['Horizon']; unrecorded Sat 12 and Sun 13 Dec.
// Without quiet and unrecorded, those two lines are absent. weeklyReport goes in the GSM test's list.

// test/engine.test.js: timezone UTC, weeklyReportTo ['finance@example.com'], played.jsonl pre-written for Mon 5 - Sun 11 Oct
test('weekly report: Monday 08:00, the week before, Yes rows only', async () => {
  // Mon 12 Oct 07:55 minuteTick -> none; 08:00 -> one 'weekly-report' to finance@example.com
  //   whose text starts 'ZARIA COURT: Regular teams who played: Mon 5 - Sun 11 Oct'; 08:05 -> still one
});
test('weekly report: never blocked by the daily message cap', async () => { /* jobs['sent|2026-10-12'] = the cap -> still sent */ });
test('weekly report: the resend ignores the mark', async () => { /* after the send, sendWeeklyReport({ force: true }) -> two */ });
test('weekly report: off without an address', async () => { /* no email; reportStatus() === 'Off (no address)' */ });
test('weekly report: 08:00 in Kigali is 06:00 UTC', async () => { // Review Focus 3
  // timezone 'Africa/Kigali'; 2026-10-12T05:55:00Z -> none; 06:00Z -> sent, covering 5-11 Oct
});
```

In `test/apps-script.test.js`:
- The entry-points test expects five functions: `setup`, `runAgent`, `sendTestEmail`, `onOpen` and `sendWeeklyReportNow`.
- Add 'the weekly report reads the Played tab as the admin left it' (Review Focus 2):
  - Played rows with a Date cell, with `08/12/2026` and with `2026-12-09`; Played as `yes`, `YES` and `No`; Hours as `'2'`.
  - After `g.run('sendWeeklyReportNow')`, one email goes to the Settings address, counting the two yes rows (4 hrs).
  - The Status tab's `Weekly report` row starts `Last sent`.

- [ ] **Step 2: Run the tests to see them fail.** Run `node --test test/formatter.test.js test/engine.test.js test/apps-script.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** the rules above.

- [ ] **Step 4: Run the tests to see them pass.** The same command, then `node --test`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat: weekly report of the regular teams who played, for finance"`

---

### Task 13: README, local config, build, hand-over

**Files:** `README.md`; local `config/settings.json`; `apps-script/dist/Code.gs` (built, not in git).

- [ ] **Step 1: Update the README.** Cover:
  - what is sent now:
    - the 5-minute wait
    - today and tomorrow straight away
    - regular teams' bookings are silent
    - one reminder
    - the Admin notes
    - the free-slots timetable
    - the weekly report
  - the new tabs and column: Played and Agent status
  - the five new settings
  - how to add a team: a row on Regular Clients, then a look at its Agent status after a few minutes
- [ ] **Step 2: Set the report address.** In `config/settings.json`, set `weeklyReportTo` to the address the admin gave in the conversation. This is the only file it is written to.
- [ ] **Step 3: Test and build.** Run `npm test`, then `npm run build:apps-script`. Expected: all tests pass and `apps-script/dist/Code.gs` is written.
- [ ] **Step 4: Check nothing private is staged.** `git status --short` lists no `config/*.json` other than the example, and no `apps-script/dist/`.
- [ ] **Step 5: Copy the build.** Run `Get-Content apps-script/dist/Code.gs -Raw | Set-Clipboard`.
- [ ] **Step 6: Commit the README.** `git commit -m "docs: what the agent sends now, the Played tab and the weekly report"`
- [ ] **Step 7: Hand over to the admin:**
  - The paste steps: in the Apps Script editor, select everything in `Code.gs`, paste, save. Nothing else.
  - What to check within 5 minutes: the Status tab's "Last changes the agent made to this sheet", the Agent status column, and the Played tab.
  - A reminder to block the court's December sessions on Ticqet.
