// End-to-end test of the built Google Apps Script file (Code.gs). It runs in a
// bare JavaScript context - no Node features, like Apps Script - against fake
// Google services: a sheet, script properties, Gmail, a timer, and a fake
// Ticqet answering the same HTTPS calls the real one does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { buildAppsScript, localDefaults } from '../apps-script/build.mjs';

const KEY = `AIza${'K'.repeat(35)}`;
const COURT = 'wyUcHcKLSP52EBIr9asf';
const PITCH_A = 'MX9KuPLIoNeBGlskCFba';
const PITCH_B = 'lfbaTFIZ2wc1rS5QjbUs';

// ---------- fake Google services ----------

// Any formatting call (setFontWeight, setBackground, ...) is accepted and ignored.
function chainable(target) {
  const proxy = new Proxy(target, {
    get: (t, prop) => (prop in t ? t[prop] : () => proxy),
  });
  return proxy;
}

class FakeSheet {
  constructor(name) {
    this.name = name;
    this.cells = []; // rows of values
    this.validations = []; // { row, col, numRows, numCols, rule } per setDataValidation
  }
  getName() { return this.name; }
  getMaxColumns() { return 26; } // a new Google Sheet tab has columns A-Z
  // Like Google Sheets: a checkbox (true/false) counts as content.
  getLastRow() {
    for (let r = this.cells.length; r > 0; r--) if ((this.cells[r - 1] || []).some((v) => v !== '' && v !== undefined && v !== null)) return r;
    return 0;
  }
  getDataRange() {
    const rows = this.getLastRow();
    const cols = Math.max(0, ...this.cells.slice(0, rows).map((r) => (r || []).length));
    return this.getRange(1, 1, Math.max(rows, 1), Math.max(cols, 1));
  }
  getRange(row, col, numRows = 1, numCols = 1) {
    if (typeof row !== 'number') return chainable({}); // "A:D" style ranges: formatting only
    const sheet = this;
    return chainable({
      setValues(values) {
        values.forEach((vals, i) => vals.forEach((v, j) => sheet.set(row + i, col + j, v)));
        return this;
      },
      setValue(v) { sheet.set(row, col, v); return this; },
      getValues() {
        return Array.from({ length: numRows }, (_, i) => Array.from({ length: numCols }, (_, j) => sheet.get(row + i, col + j)));
      },
      insertCheckboxes() {
        for (let i = 0; i < numRows; i++) for (let j = 0; j < numCols; j++) if (sheet.get(row + i, col + j) === '') sheet.set(row + i, col + j, false);
        return this;
      },
      setDataValidation(rule) {
        sheet.validations.push({ row, col, numRows, numCols, rule });
        return this;
      },
    });
  }
  set(r, c, v) {
    while (this.cells.length < r) this.cells.push([]);
    const line = this.cells[r - 1];
    while (line.length < c) line.push('');
    line[c - 1] = v;
  }
  get(r, c) {
    const v = (this.cells[r - 1] || [])[c - 1];
    return v === undefined ? '' : v;
  }
  deleteRows(start, count) { this.cells.splice(start - 1, count); }
  insertColumnAfter(col) {
    for (const line of this.cells) if (line && line.length > col) line.splice(col, 0, '');
  }
  // test helpers
  rows() { return this.cells.slice(0, this.getLastRow()); }
  find(text) { return this.cells.findIndex((r) => (r || []).includes(text)) + 1; }
}

class FakeSpreadsheet {
  constructor() {
    this.sheets = [new FakeSheet('Sheet1')];
    this.toasts = [];
  }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  getSheets() { return [...this.sheets]; }
  insertSheet(name, index = this.sheets.length) {
    const s = chainable(new FakeSheet(name));
    this.sheets.splice(index, 0, s);
    return s;
  }
  deleteSheet(s) { this.sheets = this.sheets.filter((x) => x !== s); }
  getSpreadsheetTimeZone() { return 'Africa/Kigali'; }
  setSpreadsheetTimeZone() {}
  setSpreadsheetLocale() {}
  toast(msg) { this.toasts.push(msg); }
}

// Ticqet: bookings per facility (event) and date, and each facility's name.
class FakeTicqet {
  constructor() {
    this.days = new Map(); // "eventId|label" -> [{ id, seats, created }]
    this.names = { [COURT]: 'MULTI-PURPOSE COURT ', [PITCH_A]: '5-A-SIDE PITCH (A)', [PITCH_B]: '5-A-SIDE PITCH (B)' };
    this.down = false;
    this.calls = 0;
    this.idChecks = 0;
  }
  add(label, id, seats, created = '2026-10-07T07:00:00.123456Z', event = COURT) {
    const k = `${event}|${label}`;
    this.days.set(k, [...(this.days.get(k) || []), { id, seats, created }]);
  }
  remove(label, id, event = COURT) {
    const k = `${event}|${label}`;
    this.days.set(k, (this.days.get(k) || []).filter((r) => r.id !== id));
  }
  fetch(url, options = {}) {
    const reply = (code, text) => ({ getResponseCode: () => code, getContentText: () => text });
    if (url === 'https://ticqet.rw/main.dart.js') return reply(200, `x="kigali-arena";y="${KEY}"`);
    this.calls += 1;
    if (this.down) return reply(503, 'Service Unavailable');
    const m = url.match(/\/documents\/events\/([^/:?]+)(:runQuery)?\?key=([^&]+)/);
    assert.ok(m, url);
    assert.equal(decodeURIComponent(m[3]), KEY);
    const event = decodeURIComponent(m[1]);
    if (!m[2]) { // the daily check of a facility's Ticqet ID
      this.idChecks += 1;
      if (!this.names[event]) return reply(403, '{"error":{"code":403,"message":"Missing or insufficient permissions.","status":"PERMISSION_DENIED"}}');
      return reply(200, JSON.stringify({ fields: { name: { stringValue: this.names[event] }, status: { stringValue: 'Active' }, cancelled: { booleanValue: false } } }));
    }
    const labels = JSON.parse(options.payload).structuredQuery.where.fieldFilter.value.arrayValue.values.map((v) => v.stringValue);
    assert.ok(labels.length <= 30, 'Firestore allows at most 30 values per IN filter');
    const docs = labels.flatMap((label) => (this.days.get(`${event}|${label}`) || []).map((r) => ({
      document: {
        name: `projects/kigali-arena/databases/(default)/documents/events/${event}/seats/${r.id}`,
        fields: {
          dateFormatted: { stringValue: label },
          seats: { arrayValue: { values: r.seats.map((s) => ({ stringValue: s })) } },
          section: { stringValue: 'MULTI PURPOSE COURT' },
        },
        createTime: r.created,
      },
      readTime: '2026-10-07T08:00:00Z',
    })));
    return reply(200, JSON.stringify(docs.length ? docs : [{ readTime: '2026-10-07T08:00:00Z' }]));
  }
}

function makeGoogle(startIso) {
  const clock = { now: Date.parse(startIso) };
  const RealDate = Date;
  class ClockDate extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(clock.now); }
    static now() { return clock.now; }
  }
  const ss = new FakeSpreadsheet();
  const ticqet = new FakeTicqet();
  const props = {};
  const sent = [];
  const triggers = [];
  const logs = [];
  const services = {
    Date: ClockDate,
    console: { log: (m) => logs.push(m), warn: (m) => logs.push(`WARN ${m}`), error: (m) => logs.push(`ERROR ${m}`) },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      // A drop-down list is recorded ({ list, allowInvalid }); other rules are ignored.
      newDataValidation: () => {
        const rule = {};
        const builder = chainable({
          requireValueInList(values) { rule.list = values; return builder; },
          setAllowInvalid(v) { rule.allowInvalid = v; return builder; },
          build() { return rule; },
        });
        return builder;
      },
      getUi: () => chainable({}),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({ ...props }),
        setProperties: (o) => Object.assign(props, o),
        deleteProperty: (k) => { delete props[k]; },
      }),
    },
    MailApp: {
      sendEmail: (m) => { sent.push(m); },
      getRemainingDailyQuota: () => 100 - sent.length,
    },
    UrlFetchApp: { fetch: (url, o) => ticqet.fetch(url, o) },
    ScriptApp: {
      getProjectTriggers: () => triggers.map((t) => ({ getHandlerFunction: () => t.fn, t })),
      deleteTrigger: (h) => triggers.splice(triggers.indexOf(h.t), 1),
      newTrigger: (fn) => ({ timeBased: () => ({ everyMinutes: (minutes) => ({ create: () => triggers.push({ fn, minutes }) }) }) }),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Session: { getActiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
    Utilities: {
      formatDate: (d, tz, f) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
          timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
        }).formatToParts(d).map((x) => [x.type, x.value]));
        return f === 'HH:mm' ? `${p.hour}:${p.minute}` : `${p.year}-${p.month}-${p.day}`;
      },
    },
  };
  const context = vm.createContext(services);
  return {
    context, clock, ss, ticqet, props, sent, triggers, logs,
    at: (iso) => { clock.now = Date.parse(iso); },
    run: (fn) => vm.runInContext(`${fn}()`, context),
    sheet: (name) => ss.getSheetByName(name),
    clearSent: () => sent.splice(0),
    status: () => Object.fromEntries(ss.getSheetByName('Status').rows().slice(2)),
  };
}

// The pre-fill the build takes from the local config: names and ticks only,
// the regular clients (with the pitches), and a schedule change.
const DEFAULTS = {
  regulars: [
    { client: 'MTN', facility: 'Multi-Purpose Court', day: 'Thursday', start: '17:00', end: '19:00', type: 'Monthly', from: null, until: null },
    { client: 'LOCAL CHAMPIONS', facility: '5-a-side Pitch A', day: 'Saturday', start: '08:00', end: '10:00', type: 'Monthly', from: '2026-10-09', until: '2026-10-31' },
    { client: 'LOCAL CHAMPIONS', facility: '5-a-side Pitch B', day: 'Saturday', start: '08:00', end: '10:00', type: 'Monthly', from: '2026-10-09', until: '2026-10-31' },
  ],
  contacts: [
    { name: 'Jimmy', role: 'Operations', alerts: true, summaries: true, reminders: false, admin: false, freeSlots: true },
    { name: 'Alex', role: 'Attendant', alerts: true, summaries: true, reminders: true, admin: false },
    { name: 'Clovis', role: 'Admin', alerts: false, summaries: false, reminders: false, admin: true },
  ],
  changes: [
    { date: '2026-10-10', facility: '', client: 'Local Champions', newTime: '12:00-14:00', reason: 'Car-free day', email: false },
  ],
};
const EMAILS = { Jimmy: 'jimmy@zaria.rw', Alex: 'alex@gmail.com', Clovis: 'clovis@gmail.com' };
const EVERYONE = Object.values(EMAILS).sort();

const code = await buildAppsScript({ defaults: DEFAULTS, write: false });

// Fill in the Email column and the channel, as the admin does after setup.
function goLive(g, channel = 'Email') {
  const contacts = g.sheet('Contacts');
  for (let r = 5; r <= contacts.getLastRow(); r++) contacts.set(r, 3, EMAILS[contacts.get(r, 1)] || '');
  const settings = g.sheet('Settings');
  settings.set(settings.find('Channel'), 2, channel);
}

const to = (msgs) => msgs.map((m) => m.to).sort();

test('Code.gs runs in a plain JavaScript context and exposes only the five entry points', () => {
  const g = makeGoogle('2026-10-07T08:00:00Z');
  vm.runInContext(code, g.context);
  for (const fn of ['setup', 'runAgent', 'sendTestEmail', 'onOpen', 'sendWeeklyReportNow']) assert.equal(typeof g.context[fn], 'function', fn);
  assert.match(code, /addItem\(["']Send the weekly report again["'], ["']sendWeeklyReportNow["']\)/, 'in the Zaria Agent menu');
  assert.match(code, /@OnlyCurrentDoc/);
  assert.doesNotMatch(code, /\brequire\(|\bprocess\.|setTimeout|setInterval/, 'no Node-only features');
  assert.doesNotMatch(code, /07\d{8}/, 'no phone numbers in the built file');
});

test('setup creates the tabs and the 5-minute timer; the first check is silent', async () => {
  const g = makeGoogle('2026-10-07T08:00:00Z'); // Wed 7 Oct, 10:00 in Kigali
  g.ticqet.add('Thursday 08 October 2026', 'mtn8', ['17', '18'], '2026-07-02T09:14:03.571518Z');
  g.ticqet.add('Saturday 10 October 2026', 'sat10', Array.from({ length: 17 }, (_, i) => String(7 + i)));
  g.ticqet.add('Saturday 10 October 2026', 'lc', ['12', '13'], '2026-10-09T13:32:00Z', PITCH_A);
  vm.runInContext(code, g.context);
  await g.run('setup');

  assert.deepEqual(g.ss.getSheets().map((s) => s.getName()),
    ['Status', 'Schedule Changes', 'Bookings Log', 'Played', 'Contacts', 'Regular Clients', 'Settings', 'Facilities', 'Preview'], 'Sheet1 removed');
  assert.deepEqual(g.triggers, [{ fn: 'runAgent', minutes: 5 }]);
  assert.equal(g.sent.length, 0, 'nothing emailed: channel is Preview and no emails are filled in yet');

  const contacts = g.sheet('Contacts').rows();
  assert.deepEqual(contacts[3].slice(5, 7), ['Reminder 1 (60 min before)', 'Reminder 2 (15 min before)']);
  assert.deepEqual(contacts[4], ['Jimmy', 'Operations', '', true, true, false, false, false, true]);
  assert.equal(contacts[3][8], 'Free slots');
  assert.deepEqual(contacts[5].slice(0, 7), ['Alex', 'Attendant', '', true, true, true, true]);
  assert.equal(g.sheet('Settings').get(g.sheet('Settings').find('Channel'), 2), 'Preview');
  assert.deepEqual(g.sheet('Settings').rows().slice(-9).map((r) => r.slice(0, 2)), [
    ['Event day: one booking of at least (hours)', '6'],
    ['Umuganda (last Saturday of the month)', '08:00-11:00'],
    ['Car-free day hours', '07:00-10:00'],
    ['Free slots: opening hours', '08:00-23:00'],
    ['Announce a new booking after (minutes)', '5'],
    ['Email bookings straight away for the next (days)', '2'],
    ['Weekly report to', ''],
    ['Weekly report day', 'Monday'],
    ['Weekly report time', '08:00'],
  ]);
  assert.deepEqual(g.sheet('Facilities').rows().slice(3).map((r) => r.slice(0, 3)), [
    ['Multi-Purpose Court', COURT, 'Yes'],
    ['5-a-side Pitch A', PITCH_A, 'Yes'],
    ['5-a-side Pitch B', PITCH_B, 'Yes'],
  ]);
  assert.deepEqual(g.sheet('Regular Clients').rows().slice(4).map((r) => [r[0], r[1], r[6], r[7]]), [
    ['MTN', 'Multi-Purpose Court', '', ''],
    ['LOCAL CHAMPIONS', '5-a-side Pitch A', '09/10/2026', '31/10/2026'],
    ['LOCAL CHAMPIONS', '5-a-side Pitch B', '09/10/2026', '31/10/2026'],
  ]);
  const changes = g.sheet('Schedule Changes').rows();
  assert.deepEqual(changes[3], ['Date', 'Facility', 'Client', 'New time', 'Reason / message', 'Email everyone', 'Agent status']);
  assert.deepEqual(changes[4].slice(0, 6), ['10/10/2026', '', 'Local Champions', '12:00-14:00', 'Car-free day', false]);
  assert.equal(changes[4][6], 'OK: LOCAL CHAMPIONS play 12:00-2:00 PM instead of 8:00-10:00 AM, at 5-a-side Pitch A and 5-a-side Pitch B. Not emailed (tick Email everyone to send it).');

  const log = g.sheet('Bookings Log').rows();
  assert.equal(log.length, 4, 'header + the bookings already on Ticqet');
  assert.deepEqual(log[0].slice(0, 4), ['Logged (Kigali time)', 'What happened', 'Facility', 'Date']);
  assert.deepEqual(log[1].slice(1, 8), ['Already on Ticqet', 'Multi-Purpose Court', 'Thu 8 Oct 2026', '5:00-7:00 PM', 2, 'MTN', '2026-07-02 11:14']);
  assert.deepEqual(log[2].slice(1, 6), ['Already on Ticqet (event / setup)', 'Multi-Purpose Court', 'Sat 10 Oct 2026', '7:00 AM-12:00 AM', 17]);
  assert.deepEqual(log[3].slice(1, 7), ['Already on Ticqet', '5-a-side Pitch A', 'Sat 10 Oct 2026', '12:00-2:00 PM', 2, 'LOCAL CHAMPIONS']);

  const status = g.status();
  assert.match(status.Ticqet, /^OK - last read 2026-10-07 10:00/);
  assert.match(status.Channel, /^Preview/);
  assert.equal(status.Watching, 'Multi-Purpose Court, 5-a-side Pitch A and 5-a-side Pitch B - the next 60 days');
  assert.equal(status['Event days ahead (2 weeks)'], 'Sat 10 Oct: Multi-Purpose Court 7AM-12AM');
  assert.match(status['Things to check'], /Contacts row 5 \(Jimmy\): no email yet/);
  assert.equal(status['Mistakes in the sheet'], 'None');
  assert.equal(status['Errors in the last check'], 'None');
  assert.equal(g.ticqet.idChecks, 3, 'each Ticqet ID checked');

  // Running setup again (the menu's "Set up / repair") changes nothing the team typed.
  goLive(g, 'Preview');
  await g.run('setup');
  assert.equal(g.sheet('Contacts').get(5, 3), 'jimmy@zaria.rw');
  assert.equal(g.triggers.length, 1, 'still one timer');
  assert.equal(g.sheet('Regular Clients').rows().length, 7, 'no rows added twice');
  assert.equal(g.ticqet.idChecks, 3, 'IDs are checked once a day, not every run');
});

test('preview, then email: welcome, new booking, nothing twice, reminders, Ticqet down and back', async () => {
  const g = makeGoogle('2026-10-07T08:00:00Z'); // Wed 7 Oct, 10:00 Kigali
  g.ticqet.add('Thursday 08 October 2026', 'mtn8', ['17', '18']);
  vm.runInContext(code, g.context);
  await g.run('setup');

  // Preview day: emails are only written to the Preview tab.
  goLive(g, 'Preview');
  g.at('2026-10-07T08:05:00Z');
  await g.run('runAgent');
  assert.equal(g.sent.length, 0);
  const preview = g.sheet('Preview').rows();
  assert.equal(preview.length, 4, 'header + one welcome per person');
  assert.equal(preview[1][1], 'welcome');
  assert.equal(preview[1][3], 'Booking alerts are on');
  assert.match(preview[1][4], /You will now get Multi-Purpose Court, 5-a-side Pitch A and 5-a-side Pitch B alerts: new Ticqet bookings/);

  // Switch to Email: the welcome goes out once more, for real.
  g.sheet('Settings').set(g.sheet('Settings').find('Channel'), 2, 'Email');
  g.at('2026-10-07T08:10:00Z');
  await g.run('runAgent');
  assert.deepEqual(to(g.sent), EVERYONE);
  const welcome = g.sent.find((m) => m.to === 'jimmy@zaria.rw');
  assert.equal(welcome.subject, 'Booking alerts are on');
  assert.equal(welcome.name, 'Zaria Court Bookings');
  assert.equal(welcome.replyTo, 'clovis@gmail.com', 'replies reach the admin');
  assert.match(welcome.body, /alerts by email: new Ticqet bookings, a daily update at 6:30 AM/);
  assert.match(welcome.body, /Tell Clovis/);
  assert.match(welcome.htmlBody, /#093254/);
  g.clearSent();

  // A new online booking reaches the team (not the admin) once it has stayed
  // on Ticqet for 5 minutes: not at the check right after it was made.
  g.ticqet.add('Thursday 08 October 2026', 'new1', ['10', '11'], '2026-10-07T08:12:30.5Z');
  g.at('2026-10-07T08:15:00Z');
  await g.run('runAgent');
  assert.equal(g.sent.length, 0, 'made 2.5 minutes ago: not announced yet');
  g.at('2026-10-07T08:20:00Z');
  await g.run('runAgent');
  assert.deepEqual(to(g.sent), ['alex@gmail.com', 'jimmy@zaria.rw']);
  assert.equal(g.sent[0].subject, 'Online booking: Multi-Purpose Court, tomorrow 10:00 AM-12:00 PM (2 hrs)');
  const last = g.sheet('Bookings Log').rows().at(-1);
  assert.deepEqual(last.slice(1, 9), ['New booking', 'Multi-Purpose Court', 'Thu 8 Oct 2026', '10:00 AM-12:00 PM', 2, '', '2026-10-07 10:12', 'new1']);
  g.clearSent();

  // ... and one on a pitch says so. A hold gone within 5 minutes is never emailed.
  g.ticqet.add('Thursday 08 October 2026', 'p1', ['20', '21'], '2026-10-07T08:21:00Z', PITCH_B);
  g.ticqet.add('Thursday 08 October 2026', 'flash', ['10', '11'], '2026-10-07T08:22:00Z', PITCH_B);
  g.at('2026-10-07T08:25:00Z');
  await g.run('runAgent');
  assert.equal(g.sent.length, 0);
  g.ticqet.remove('Thursday 08 October 2026', 'flash', PITCH_B);
  g.at('2026-10-07T08:30:00Z');
  await g.run('runAgent');
  assert.equal(g.sent[0].subject, 'Online booking: 5-a-side Pitch B, tomorrow 8:00-10:00 PM (2 hrs)');
  assert.ok(g.sent.every((m) => !/10:00 AM/.test(m.subject)), 'the hold that disappeared is never emailed');
  const gone = g.sheet('Bookings Log').rows().find((r) => r[8] === 'flash');
  assert.deepEqual(gone.slice(1, 9), ['Gone before it was confirmed - nobody told', '5-a-side Pitch B', 'Thu 8 Oct 2026', '10:00 AM-12:00 PM', 2, '', '2026-10-07 10:22', 'flash']);
  g.clearSent();

  // The next checks remember what was already sent.
  g.at('2026-10-07T08:35:00Z');
  await g.run('runAgent');
  g.at('2026-10-07T08:40:00Z');
  await g.run('runAgent');
  assert.equal(g.sent.length, 0, 'nothing twice');

  // Thursday: MTN plays 5-7 PM. Checks every 5 minutes, slightly off the hour.
  for (const t of ['13:52', '13:57', '14:02', '14:07', '14:12', '14:17', '14:22', '14:27', '14:32', '14:37', '14:42', '14:47', '14:52', '14:57']) {
    g.at(`2026-10-08T${t}:30Z`);
    await g.run('runAgent');
  }
  const reminders = g.sent.filter((m) => /Reminder|Starts in/.test(m.subject));
  assert.deepEqual(reminders.map((m) => [m.to, m.subject.split(':')[0]]), [
    ['alex@gmail.com', 'Reminder'],
  ], 'one reminder, once, to the attendant only');
  g.clearSent();

  // Ticqet stops answering: the admin hears once, after 15 minutes, and again when it is back.
  g.ticqet.down = true;
  for (const t of ['15:02', '15:07', '15:12', '15:17', '15:22']) {
    g.at(`2026-10-08T${t}:30Z`);
    await g.run('runAgent');
  }
  assert.deepEqual(g.sent.map((m) => [m.to, m.subject.split(':')[0]]), [['clovis@gmail.com', 'Agent alert']]);
  assert.match(g.status().Ticqet, /NOT READABLE since 2026-10-08 17:02/);
  g.ticqet.down = false;
  g.at('2026-10-08T15:27:30Z');
  await g.run('runAgent');
  assert.equal(g.sent.at(-1).subject.split(':')[0], 'Agent back to normal');
});

test('a mistake in the sheet keeps the last good settings and tells the admin once', async () => {
  const g = makeGoogle('2026-10-07T08:00:00Z');
  vm.runInContext(code, g.context);
  await g.run('setup');
  goLive(g);
  g.at('2026-10-07T08:05:00Z');
  await g.run('runAgent');
  g.clearSent();

  g.sheet('Contacts').set(6, 3, 'alex@gmail'); // a typo
  g.ticqet.add('Thursday 08 October 2026', 'b2', ['15']);
  g.at('2026-10-07T08:10:00Z');
  await g.run('runAgent');
  const problem = g.sent.find((m) => m.subject === 'Settings problem');
  assert.equal(problem.to, 'clovis@gmail.com');
  assert.match(problem.body, /Contacts row 6: "alex@gmail" is not a valid email address/);
  assert.ok(g.sent.some((m) => m.to === 'alex@gmail.com' && /^Online booking/.test(m.subject)), 'alerts continue with the last good settings');
  assert.match(g.status()['Mistakes in the sheet'], /row 6/);

  g.clearSent();
  g.at('2026-10-07T08:15:00Z');
  await g.run('runAgent');
  assert.equal(g.sent.length, 0, 'the same mistake is reported only once');
});

test('a Ticqet ID that Ticqet does not know is reported to the admin', async () => {
  const g = makeGoogle('2026-10-07T08:00:00Z');
  vm.runInContext(code, g.context);
  await g.run('setup');
  goLive(g);
  g.sheet('Facilities').set(6, 2, 'TypoInTheId12345678');
  g.at('2026-10-08T08:05:00Z'); // a day later: the IDs are checked again
  await g.run('runAgent');
  const problem = g.sent.find((m) => m.subject === 'Settings problem');
  assert.equal(problem.to, 'clovis@gmail.com');
  assert.match(problem.body, /Ticqet does not know the ID "TypoInTheId12345678" \(5-a-side Pitch B\)/);
  assert.match(g.status()['Mistakes in the sheet'], /TypoInTheId12345678/);
});

test('a sheet made before the split gets Reminder 1 and Reminder 2 columns, with the same ticks', async () => {
  const g = makeGoogle('2026-10-08T08:00:00Z'); // Thu 8 Oct, 10:00 Kigali; MTN plays 5-7 PM
  g.ticqet.add('Thursday 08 October 2026', 'mtn8', ['17', '18']);
  vm.runInContext(code, g.context);
  await g.run('setup');
  // Rebuild the Contacts tab the way the first version made it (one reminder column).
  const sh = g.sheet('Contacts');
  sh.cells.splice(3);
  sh.cells.push(
    ['Name', 'Role', 'Email', 'New booking alerts', 'Daily & weekly updates', 'Attendant reminders', 'Admin alerts'],
    ['Jimmy', 'Operations', 'jimmy@zaria.rw', true, true, false, false],
    ['Alex', 'Attendant', 'alex@gmail.com', true, true, true, false],
    ['Clovis', 'Admin', 'clovis@gmail.com', false, false, false, true],
    ['', '', '', false, false, false, false],
  );
  g.sheet('Settings').set(g.sheet('Settings').find('Channel'), 2, 'Email');
  g.at('2026-10-08T08:05:00Z');
  await g.run('runAgent');
  assert.deepEqual(sh.rows()[3], ['Name', 'Role', 'Email', 'New booking alerts', 'Daily & weekly updates',
    'Reminder 1 (60 min before)', 'Reminder 2 (15 min before)', 'Admin alerts', 'Free slots']);
  assert.deepEqual(sh.rows()[5], ['Alex', 'Attendant', 'alex@gmail.com', true, true, true, true, false, false], 'same ticks in both');
  assert.deepEqual(sh.rows()[6].slice(5), [false, false, true, false], 'Admin alerts moved one column right, still ticked');
  assert.equal(sh.rows()[4][8], true, 'Free slots ticked for Jimmy, as the build says');

  // The team then ticks Jimmy for Reminder 1 and keeps Alex on Reminder 2 only.
  // With one reminder (60 min), everyone ticked in either column gets it.
  sh.set(5, 6, true);
  sh.set(6, 6, false);
  g.clearSent();
  for (const t of ['13:57', '14:02', '14:47']) {
    g.at(`2026-10-08T${t}:30Z`);
    await g.run('runAgent');
  }
  assert.deepEqual(g.sent.filter((m) => /^(Reminder|Starts in)/.test(m.subject)).map((m) => [m.to, m.subject.split(':')[0]]), [
    ['jimmy@zaria.rw', 'Reminder'],
    ['alex@gmail.com', 'Reminder'],
  ]);
});

// The sheet as the court-only version left it on Fri 9 Oct 2026: the pitches
// listed with Watch = Yes but no Ticqet ID, the court's history in the agent's
// memory, Channel = Email.
function courtOnlySheet(g) {
  const tab = (name, rows) => {
    const sh = g.ss.insertSheet(name);
    sh.cells = rows.map((r) => [...r]);
    return sh;
  };
  g.ss.sheets = [];
  tab('Status', [['Agent status'], ['Updated every time the agent checks Ticqet (every 5 minutes).']]);
  tab('Bookings Log', [
    ['Logged (Kigali time)', 'What happened', 'Date', 'Time', 'Hours', 'Regular client', 'Created on Ticqet', 'Ticqet record'],
    ['2026-10-07 14:51', 'Already on Ticqet', 'Sat 10 Oct 2026', '7:00 AM-12:00 AM', 17, '', '2026-10-02 15:07', 'sat10'],
    ['2026-10-07 14:51', 'Already on Ticqet', 'Sun 11 Oct 2026', '10:00 AM-12:00 PM', 2, '', '2026-08-20 12:06', 'sun11'],
  ]);
  tab('Contacts', [
    ['Who gets the emails'], ['One person per row.'], [],
    ['Name', 'Role', 'Email', 'New booking alerts', 'Daily & weekly updates', 'Reminder 1 (60 min before)', 'Reminder 2 (15 min before)', 'Admin alerts'],
    ['Jimmy', 'Operations', 'jimmy@zaria.rw', true, true, true, false, false],
    ['Alex', 'Attendant', 'alex@gmail.com', true, true, false, true, false],
    ['Clovis', 'Admin', 'clovis@gmail.com', false, false, false, false, true],
  ]);
  tab('Regular Clients', [
    ['Regular clients (booked directly with Zaria)'], ['Their hours are never announced as new bookings.'], [],
    ['Client', 'Facility', 'Day', 'Start', 'End', 'Type', 'From', 'Until'],
    ['MTN', 'Multi-Purpose Court', 'Thursday', '17:00', '19:00', 'Monthly', '', ''],
  ]);
  tab('Settings', [
    ['Settings'], ['Changes apply at the next check (within 5 minutes).'],
    ['Setting', 'Value', 'What it does'],
    ['Channel', 'Email', ''], ['Email sender name', 'Zaria Court Bookings', ''], ['Daily update time', '06:30', ''],
    ['Weekly overview day', 'Monday', ''], ['Weekly overview time', '06:30', ''],
    ['Attendant reminder 1 (minutes before)', '60', ''], ['Attendant reminder 2 (minutes before)', '15', ''],
    ['Quiet hours start', '23:00', ''], ['Quiet hours end', '06:00', ''], ['Technical alert after (minutes)', '15', ''],
    ['Renewal reminder (days before Until)', '3', ''], ['Open regular slot check (days ahead)', '7', ''],
    ['Watch Ticqet (days ahead)', '60', ''], ['Max separate alerts', '5', ''], ['Max messages per day', '90', ''],
    ['Send welcome message', 'Yes', ''],
  ]);
  tab('Facilities', [
    ['Facilities on Ticqet'], ['Only the facility with Watch = Yes is watched.'],
    ['Facility', 'Ticqet ID', 'Watch', 'Notes'],
    ['Multi-Purpose Court', COURT, 'Yes', ''],
    ['5-a-side Pitch A', '', 'Yes', 'Closed for new carpet. Add its Ticqet ID when it is back on sale.'],
    ['5-a-side Pitch B', '', 'Yes', 'Closed for new carpet. Add its Ticqet ID when it is back on sale.'],
  ]);
  tab('Preview', [['Time (Kigali)', 'Type', 'To', 'Subject', 'Message']]);
  // What the court-only version remembered (Script Properties).
  const put = (key, value) => {
    const text = JSON.stringify(value);
    g.props[`${key}#n`] = '1';
    g.props[`${key}#0`] = text;
  };
  put('snapshot', { days: {
    'Saturday 10 October 2026': [['sat10', Array.from({ length: 17 }, (_, i) => 7 + i)]],
    'Sunday 11 October 2026': [['ev11', [7, 8, 9, ...Array.from({ length: 12 }, (_, i) => 12 + i)]], ['sun11', [10, 11]]],
  } });
  put('reminders', []);
  put('jobs', { 'welcome|email': '2026-10-08T07:00:00.000Z', 'morning|2026-10-10': true, 'sent|2026-10-10': 4 });
  put('runtime', { apiKey: KEY, firstRunAt: Date.parse('2026-10-07T12:50:00Z'), lastContactAt: Date.parse('2026-10-10T06:55:00Z') });
  put('lastGoodConfig', {
    settings: { court: { name: 'Multi-Purpose Court', ticqetEventId: COURT }, channel: 'email', maxMessagesPerDay: 90, watch: { windowDays: 60, settleSeconds: 0, probeMinutes: 5 } },
    regulars: [{ client: 'MTN', facility: 'Multi-Purpose Court', day: 'Thursday', start: '17:00', end: '19:00', type: 'Monthly', from: null, until: null }],
    contacts: [{ email: 'clovis@gmail.com', name: 'Clovis', admin: true }],
  });
}

test('the sheet the court-only version made is upgraded in place, and the pitches are watched from then on', async () => {
  const g = makeGoogle('2026-10-10T07:00:00Z'); // Sat 10 Oct, 9:00 in Kigali
  g.ticqet.add('Saturday 10 October 2026', 'sat10', Array.from({ length: 17 }, (_, i) => String(7 + i)), '2026-10-02T13:07:00Z');
  g.ticqet.add('Sunday 11 October 2026', 'ev11', [...['7', '8', '9'], ...Array.from({ length: 12 }, (_, i) => String(12 + i))], '2026-10-08T07:57:00Z');
  g.ticqet.add('Sunday 11 October 2026', 'sun11', ['10', '11'], '2026-08-20T10:06:00Z');
  for (const [event, id] of [[PITCH_A, 'lcA'], [PITCH_B, 'lcB']]) {
    g.ticqet.add('Saturday 10 October 2026', id, ['12', '13'], '2026-10-09T13:32:00Z', event);
    g.ticqet.add('Saturday 10 October 2026', `${id}-is`, ['18', '19'], '2026-10-09T13:33:00Z', event);
  }
  vm.runInContext(code, g.context);
  courtOnlySheet(g);

  await g.run('runAgent'); // the first check with the new version

  // The sheet: pitch IDs filled in, new settings rows, a Facility column, the
  // pitches' timetable, and the Schedule Changes tab - nothing typed was lost.
  assert.deepEqual(g.ss.getSheets().map((s) => s.getName()),
    ['Status', 'Schedule Changes', 'Bookings Log', 'Played', 'Contacts', 'Regular Clients', 'Settings', 'Facilities', 'Preview']);
  assert.deepEqual(g.sheet('Facilities').rows().slice(3).map((r) => r.slice(0, 4)), [
    ['Multi-Purpose Court', COURT, 'Yes', ''],
    ['5-a-side Pitch A', PITCH_A, 'Yes', ''],
    ['5-a-side Pitch B', PITCH_B, 'Yes', ''],
  ]);
  assert.match(g.sheet('Facilities').get(2, 1), /^Every facility with Watch = Yes is watched/);
  assert.deepEqual(g.sheet('Settings').rows().slice(-9).map((r) => r.slice(0, 2)), [
    ['Event day: one booking of at least (hours)', '6'],
    ['Umuganda (last Saturday of the month)', '08:00-11:00'],
    ['Car-free day hours', '07:00-10:00'],
    ['Free slots: opening hours', '08:00-23:00'],
    ['Announce a new booking after (minutes)', '5'],
    ['Email bookings straight away for the next (days)', '2'],
    ['Weekly report to', ''],
    ['Weekly report day', 'Monday'],
    ['Weekly report time', '08:00'],
  ]);
  assert.equal(g.sheet('Settings').get(4, 2), 'Email', 'the channel is kept');
  const log = g.sheet('Bookings Log').rows();
  assert.deepEqual(log[0].slice(0, 4), ['Logged (Kigali time)', 'What happened', 'Facility', 'Date']);
  assert.deepEqual(log[1].slice(1, 4), ['Already on Ticqet', 'Multi-Purpose Court', 'Sat 10 Oct 2026'], 'old rows: the court');
  assert.deepEqual(g.sheet('Regular Clients').rows().slice(4).map((r) => [r[0], r[1], r[2]]), [
    ['MTN', 'Multi-Purpose Court', 'Thursday'],
    ['LOCAL CHAMPIONS', '5-a-side Pitch A', 'Saturday'],
    ['LOCAL CHAMPIONS', '5-a-side Pitch B', 'Saturday'],
  ]);
  assert.equal(g.status()['Mistakes in the sheet'], 'None');
  assert.ok(!g.sent.some((m) => m.subject === 'Settings problem'), 'no false alarm about the missing IDs');
  const ct = g.sheet('Contacts').rows();
  assert.deepEqual([ct[3][8], ct[4][8], ct[5][8], ct[6][8]], ['Free slots', true, false, false], 'a Free slots column, ticked for Jimmy as the build says');

  // Only the pitches' bookings are new to the log; the court's were known.
  const added = log.slice(3);
  assert.deepEqual(added.map((r) => [r[1], r[2], r[4], r[6]]).sort(), [
    ['Already on Ticqet', '5-a-side Pitch A', '12:00-2:00 PM', 'LOCAL CHAMPIONS'],
    ['Already on Ticqet', '5-a-side Pitch A', '6:00-8:00 PM', ''],
    ['Already on Ticqet', '5-a-side Pitch B', '12:00-2:00 PM', 'LOCAL CHAMPIONS'],
    ['Already on Ticqet', '5-a-side Pitch B', '6:00-8:00 PM', ''],
  ]);

  // The emails: everyone hears the pitches are now covered and what changed in
  // the emails; the team and the admin get tomorrow's event with the team to
  // call. Nothing else.
  assert.deepEqual(to(g.sent.filter((m) => m.subject === 'Now also watching 5-a-side Pitch A and 5-a-side Pitch B')), EVERYONE);
  const event = g.sent.filter((m) => /^Event tomorrow/.test(m.subject));
  assert.deepEqual(to(event), ['alex@gmail.com', 'clovis@gmail.com', 'jimmy@zaria.rw']);
  assert.equal(event[0].subject, 'Event tomorrow, Sun 11 Oct: Multi-Purpose Court: booked 7:00-10:00 AM + 12:00 PM-12:00 AM (15 hrs) for an event or setup');
  assert.match(event[0].body, /Please call these teams - Multi-Purpose Court is not available tomorrow:\n10:00 AM-12:00 PM Ticqet booking/);
  // Today's event (7 AM-midnight) was never reminded by the old version: the
  // people who open the court get one "event today" message instead.
  const today = g.sent.filter((m) => /^Event today/.test(m.subject));
  assert.deepEqual(to(today), ['alex@gmail.com', 'jimmy@zaria.rw']);
  assert.equal(today[0].subject, 'Event today, Sat 10 Oct: Multi-Purpose Court is booked 7:00 AM-12:00 AM for an event or setup');
  assert.match(today[0].body, /It has started - please make sure it is open\./);
  assert.deepEqual(to(g.sent.filter((m) => m.subject === 'Booking emails have changed')), EVERYONE);
  assert.equal(g.sent.length, 11);
  assert.equal(g.sheet('Schedule Changes').get(5, 7), 'OK: LOCAL CHAMPIONS play 12:00-2:00 PM instead of 8:00-10:00 AM, at 5-a-side Pitch A and 5-a-side Pitch B. Not emailed (tick Email everyone to send it).');
  g.clearSent();

  // The admin ticks "Email everyone": the change goes out at the next check.
  g.sheet('Schedule Changes').set(5, 6, true);
  g.at('2026-10-10T07:05:00Z');
  await g.run('runAgent');
  const change = g.sent.filter((m) => m.subject.startsWith('Schedule change'));
  assert.deepEqual(to(change), EVERYONE);
  assert.equal(change[0].subject, 'Schedule change, Sat 10 Oct: LOCAL CHAMPIONS play 12:00-2:00 PM instead of 8:00-10:00 AM, at 5-a-side Pitch A and 5-a-side Pitch B');
  assert.match(change[0].body, /Reason: Car-free day\./);
  assert.match(g.sheet('Schedule Changes').get(5, 7), /Emailed to 3 people on Sat 10 Oct, 9:05 AM\.$/);
  g.clearSent();

  // 11:00: one reminder for both pitches' 12 PM session, with the reason.
  for (const t of ['07:10', '08:00', '08:55', '09:00']) {
    g.at(`2026-10-10T${t}:00Z`);
    await g.run('runAgent');
  }
  const reminders = g.sent.filter((m) => /^Reminder/.test(m.subject));
  assert.deepEqual(reminders.map((m) => m.to), ['jimmy@zaria.rw', 'alex@gmail.com'], 'one reminder: Jimmy (Reminder 1) and Alex (Reminder 2)');
  assert.equal(reminders[0].subject, 'Reminder: Today 12:00 PM: 5-a-side Pitch A and 5-a-side Pitch B');
  assert.match(reminders[0].body, /5-a-side Pitch A, 12:00-2:00 PM: LOCAL CHAMPIONS \(regular client\) - moved from 8:00-10:00 AM \(Car-free day\)\./);
  assert.ok(!g.sent.some((m) => /8:00-10:00 AM: LOCAL CHAMPIONS/.test(m.body)), 'nothing for the usual morning hours');
});

test('a new version adds its Schedule Changes rows (bookings to ignore) once; a row the team deletes stays deleted', async () => {
  const g = makeGoogle('2026-10-11T10:00:00Z'); // Sun 11 Oct, noon in Kigali
  for (const label of ['Sunday 18 October 2026', 'Sunday 25 October 2026']) g.ticqet.add(label, `stray-${label.slice(7, 9)}`, ['10', '11'], '2026-08-20T10:07:00Z');
  vm.runInContext(code, g.context);
  await g.run('setup');
  const tab = g.sheet('Schedule Changes');
  tab.set(2, 1, 'For one-off changes: car-free day, Umuganda, an event, a team not coming. New time like 12:00-14:00, or Cancelled; leave it empty for a note. Tick Email everyone when the row is ready - the agent emails it within 5 minutes and uses it in reminders and the daily update.');
  assert.equal(tab.getLastRow(), 304, 'the empty rows have checkboxes');

  // The admin pastes the new version.
  const ignore = (date) => ({ date, facility: 'Multi-Purpose Court', client: '', newTime: '10:00-12:00', reason: 'Ignore - booked by mistake, Ticqet will delete it', email: false });
  const next = await buildAppsScript({ defaults: { ...DEFAULTS, changes: [...DEFAULTS.changes, ignore('2026-10-18'), ignore('2026-10-25')] }, write: false });
  vm.runInContext(next, g.context);
  g.at('2026-10-11T10:05:00Z');
  await g.run('runAgent');
  assert.match(tab.get(2, 1), /^One-off changes\. .*"Ignore" in the message/, 'the note explains the new rows');
  assert.deepEqual(tab.rows().slice(4, 6).map((r) => r.slice(0, 6)), [
    ['2026-10-18', 'Multi-Purpose Court', '', '10:00-12:00', 'Ignore - booked by mistake, Ticqet will delete it', false],
    ['2026-10-25', 'Multi-Purpose Court', '', '10:00-12:00', 'Ignore - booked by mistake, Ticqet will delete it', false],
  ], 'right under the header, not below the checkboxes');
  assert.equal(tab.get(5, 7), 'OK: Ignoring the 10:00 AM-12:00 PM booking at Multi-Purpose Court: no alerts, no reminders, not in the daily update, and no message when Ticqet removes it. Never emailed.');

  // The team deletes one row; Ticqet deletes both bookings: nobody is told.
  tab.deleteRows(6, 1);
  g.ticqet.remove('Sunday 18 October 2026', 'stray-18');
  g.at('2026-10-11T10:10:00Z');
  await g.run('runAgent');
  assert.equal(tab.find('2026-10-25'), 0, 'not added again');
  assert.match(tab.get(5, 7), /^OK: The ignored 10:00 AM-12:00 PM booking at Multi-Purpose Court has been removed from Ticqet/);
  assert.equal(g.sent.filter((m) => m.subject.startsWith('Booking cancelled')).length, 0);
  assert.ok(g.sheet('Bookings Log').rows().some((r) => /^Cancelled \/ freed - ignored \(Schedule Changes\), nobody told$/.test(r[1])));
});

test('a sheet change that fails (say, a protected range) is reported, and the agent carries on', async () => {
  const g = makeGoogle('2026-10-10T07:00:00Z');
  g.ticqet.add('Sunday 11 October 2026', 'ev11', [...['7', '8', '9'], ...Array.from({ length: 12 }, (_, i) => String(12 + i))], '2026-10-08T07:57:00Z');
  vm.runInContext(code, g.context);
  courtOnlySheet(g);
  g.sheet('Bookings Log').insertColumnAfter = () => { throw new Error('You are trying to edit a protected cell.'); };
  await g.run('runAgent');
  assert.match(g.status()['Errors in the last check'], /could not update the sheet \(Bookings Log: You are trying to edit a protected cell\.\) - the agent carries on/);
  assert.equal(g.sheet('Facilities').get(5, 2), PITCH_A, 'the other steps were done');
  assert.ok(g.sent.some((m) => m.subject.startsWith('Now also watching')), 'and the agent ran');
  const log = g.sheet('Bookings Log').rows();
  assert.equal(log[0][2], 'Date', 'no Facility column');
  assert.equal(log.at(-1).length, 8, 'new rows match the old columns');
});

test('the build pre-fills names and emails from config/, never phone numbers', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaria-build-'));
  fs.writeFileSync(path.join(dir, 'contacts.json'), JSON.stringify([
    { number: '0788123456', email: 'boss@example.com', role: 'Admin', name: 'Clovis', alerts: false, summaries: false, reminders: false, admin: true },
    { number: '0788123457', role: 'Attendant', name: 'Alex', alerts: true, summaries: true, reminders: true, admin: false },
  ]));
  fs.writeFileSync(path.join(dir, 'schedule-changes.json'), JSON.stringify([
    { date: '2026-10-10', facility: '', client: 'Local Champions', newTime: '12:00-14:00', reason: 'Car-free day', email: false },
  ]));
  const d = localDefaults(dir);
  assert.deepEqual(d.contacts.map((c) => [c.name, c.email]), [['Clovis', 'boss@example.com'], ['Alex', '']]);
  assert.doesNotMatch(JSON.stringify(d), /0788/, 'no phone numbers');
  assert.deepEqual(d.changes, [{ date: '2026-10-10', facility: '', client: 'Local Champions', newTime: '12:00-14:00', reason: 'Car-free day', email: false }]);
  assert.equal(d.weeklyReportTo, '', 'no report address in the local settings: none in the build');
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ weeklyReportTo: 'finance@example.com' }));
  assert.equal(localDefaults(dir).weeklyReportTo, 'finance@example.com');
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ weeklyReportTo: ['finance@example.com', 'boss@example.com'] }));
  assert.equal(localDefaults(dir).weeklyReportTo, 'finance@example.com, boss@example.com');
});

test('the report address from the build fills the new "Weekly report to" row of an existing sheet', async () => {
  const g = makeGoogle('2026-10-10T07:00:00Z');
  vm.runInContext(await buildAppsScript({ defaults: { ...DEFAULTS, weeklyReportTo: 'finance@example.com' }, write: false }), g.context);
  courtOnlySheet(g);
  await g.run('runAgent');
  const settings = g.sheet('Settings');
  assert.equal(settings.get(settings.find('Weekly report to'), 2), 'finance@example.com');
  assert.equal(g.status()['Mistakes in the sheet'], 'None');
});

test('the test email goes to the admin and to whoever runs it', async () => {
  const g = makeGoogle('2026-10-07T08:00:00Z');
  vm.runInContext(code, g.context);
  await g.run('setup');
  goLive(g, 'Preview');
  await g.run('sendTestEmail');
  assert.deepEqual(to(g.sent), ['clovis@gmail.com', 'owner@example.com']);
  assert.equal(g.sent[0].subject, 'Test message');
  assert.match(g.ss.toasts.at(-1), /clovis@gmail.com: sent/);
});

// Timetable changes the build carries (config/regular-fixes.json), as for the
// timetable of 15 Oct 2026.
const FIXES = [
  { id: 'mtn-tue', change: { client: 'MTN', facility: 'Multi-Purpose Court', day: 'Tuesday', start: '17:00', end: '19:00' }, to: { start: '19:00', end: '21:00' } },
  { id: 'mtn-thu', change: { client: 'MTN', facility: 'Multi-Purpose Court', day: 'Thursday', start: '17:00', end: '19:00' }, to: { start: '19:00', end: '21:00' } },
  { id: 'horizon', remove: { client: 'Horizon', facility: 'Multi-Purpose Court', day: 'Friday', start: '15:00', end: '17:00' } },
  { id: 'invincible', add: { client: 'Invincible', facility: '5-a-side Pitch A', day: 'Wednesday', start: '20:00', end: '22:00', type: 'Monthly', from: '2026-10-09', until: '2026-10-31' } },
  { id: 'lc', add: { client: 'Local Champions', facility: '5-a-side Pitch A', day: 'Saturday', start: '08:00', end: '10:00', type: 'Monthly', from: '2026-10-09', until: '2026-10-31' } },
];
const codeWithFixes = await buildAppsScript({ defaults: { ...DEFAULTS, regularFixes: FIXES }, write: false });

test('timetable changes from the build are made on the Regular Clients tab once, only where the old values are still there', async () => {
  const g = makeGoogle('2026-10-19T08:00:00Z');
  const sh = g.ss.insertSheet('Regular Clients');
  sh.cells = [
    ['Regular clients (booked directly with Zaria)'], ['Their hours are never announced as new bookings.'], [],
    ['Client', 'Facility', 'Day', 'Start', 'End', 'Type', 'From', 'Until'],
    ['MTN', 'Multi-Purpose Court', 'Tuesday', '17:00', '19:00', 'Monthly', '', ''],
    ['Horizon', 'multi purpose court', 'Friday', '15:00', '17:00', 'Monthly', '', ''],
    ['MTN', 'Multi-Purpose Court', 'Thursday', '5:00 PM', '7:00 PM', 'Monthly', '', ''],
    ['Oxygen 250', 'Multi-Purpose Court', 'Friday', '19:00', '21:00', 'Monthly', '', ''],
  ];
  vm.runInContext(codeWithFixes, g.context);
  await g.run('setup');
  await g.run('runAgent');
  const rows = () => sh.rows().slice(4).filter((r) => r[0]).map((r) => r.slice(0, 5).concat(r.slice(6, 8)).join(' | '));
  assert.deepEqual(rows(), [
    'MTN | Multi-Purpose Court | Tuesday | 19:00 | 21:00 |  | ',
    'MTN | Multi-Purpose Court | Thursday | 19:00 | 21:00 |  | ',
    'Oxygen 250 | Multi-Purpose Court | Friday | 19:00 | 21:00 |  | ',
    'LOCAL CHAMPIONS | 5-a-side Pitch A | Saturday | 08:00 | 10:00 | 09/10/2026 | 31/10/2026',
    'LOCAL CHAMPIONS | 5-a-side Pitch B | Saturday | 08:00 | 10:00 | 09/10/2026 | 31/10/2026',
    'Invincible | 5-a-side Pitch A | Wednesday | 20:00 | 22:00 | 09/10/2026 | 31/10/2026',
  ], 'MTN moved, Horizon removed, Invincible added; Local Champions was already there');
  const status = g.status();
  assert.equal(status['Mistakes in the sheet'], 'None');
  assert.match(status['Last changes the agent made to this sheet'], /Regular Clients: MTN, Multi-Purpose Court, Tuesday changed to 19:00-21:00\nRegular Clients: MTN, Multi-Purpose Court, Thursday changed to 19:00-21:00\nRegular Clients: removed Horizon, Multi-Purpose Court, Friday 15:00-17:00\nRegular Clients: added Invincible, 5-a-side Pitch A, Wednesday 20:00-22:00/);

  // Done once: the team's own later edits are left alone.
  sh.cells.push(['Horizon', 'Multi-Purpose Court', 'Friday', '15:00', '17:00', 'Monthly', '', '']);
  g.at('2026-10-19T08:05:00Z');
  await g.run('runAgent');
  assert.ok(rows().some((r) => r.startsWith('Horizon')), 'not removed a second time');
});

test('an upgraded sheet whose Reminder 2 says 15 has it emptied once; a 15 typed again stays', async () => {
  const g = makeGoogle('2026-10-10T07:00:00Z');
  vm.runInContext(code, g.context);
  courtOnlySheet(g);
  await g.run('runAgent');
  const settings = g.sheet('Settings');
  const row = settings.find('Attendant reminder 2 (minutes before)');
  assert.equal(settings.get(row, 2), '', 'one reminder, 60 minutes before');
  assert.equal(settings.get(settings.find('Attendant reminder 1 (minutes before)'), 2), '60');
  assert.match(g.status()['Last changes the agent made to this sheet'], /Settings: emptied "Attendant reminder 2" - one reminder, 60 minutes before/);
  settings.set(row, 2, '15');
  g.at('2026-10-10T07:05:00Z');
  await g.run('runAgent');
  assert.equal(settings.get(row, 2), '15', 'a value typed later is kept');
});

test('the free slots email is a timetable: the Preview tab says so, the email carries the grid', async () => {
  const g = makeGoogle('2026-10-07T03:50:00Z'); // Wed 7 Oct, 5:50 in Kigali
  vm.runInContext(code, g.context);
  await g.run('setup');
  goLive(g, 'Preview');
  g.at('2026-10-07T04:30:00Z'); // 6:30: the morning update
  await g.run('runAgent');
  const row = g.sheet('Preview').rows().find((r) => r[1] === 'free-slots');
  assert.equal(row[2], 'jimmy@zaria.rw');
  assert.equal(row[3], 'Free slots this week: Wed 7 - Tue 13 Oct, open 8 AM-11 PM');
  assert.match(String(row[4]), /\n\(sent as a timetable\)$/);

  g.sheet('Settings').set(g.sheet('Settings').find('Channel'), 2, 'Email');
  g.clearSent();
  g.at('2026-10-08T04:30:00Z'); // Thu 8 Oct, 6:30
  await g.run('runAgent');
  const mail = g.sent.find((m) => /^Free slots this week/.test(m.subject));
  assert.equal(mail.to, 'jimmy@zaria.rw');
  assert.match(mail.htmlBody, />Free</);
  assert.match(mail.htmlBody, />Today</);
  assert.match(mail.body, /^Free slots this week\nThu 8 - Wed 14 Oct, open 8 AM-11 PM\nToday, Thu 8 Oct\n/);
  assert.doesNotMatch(mail.body, /sent as a timetable/);
});

test('Regular Clients: Agent status column, Type list and note are added once; a row mistake does not freeze the rest', async () => {
  const g = makeGoogle('2026-10-07T08:00:00Z'); // Wed 7 Oct, 10:00 in Kigali
  vm.runInContext(code, g.context);
  // The tab as the last version made it, with a mistake in row 6.
  const sh = g.ss.insertSheet('Regular Clients');
  sh.cells = [
    ['Regular clients (booked directly with Zaria)'],
    ['Their hours are never announced as new bookings. Times like 17:00. Dates like 31/10/2026; leave From/Until empty if ongoing.'],
    [],
    ['Client', 'Facility', 'Day', 'Start', 'End', 'Type', 'From', 'Until'],
    ['MTN', 'Multi-Purpose Court', 'Thursday', '17:00', '19:00', 'Monthly', '', ''],
    ['X', 'Multi-Purpose Court', 'Friday', '19:00', '17:00', 'Monthly', '', ''],
    ['Horizon', 'Multi-Purpose Court', 'Friday', '15:00', '17:00', 'Books when coming', '', ''],
  ];
  await g.run('setup');
  assert.ok(!g.sheet('Preview').rows().some((r) => r[1] === 'config-error'), 'a row mistake is not a "Settings problem"');
  goLive(g);
  g.at('2026-10-07T08:05:00Z');
  await g.run('runAgent');

  assert.deepEqual(sh.rows()[3], ['Client', 'Facility', 'Day', 'Start', 'End', 'Type', 'From', 'Until', 'Agent status']);
  assert.equal(sh.get(2, 1), 'One row per day a team plays. Type: Monthly (blocked on Ticqet for the month) or Books when coming (booked when they confirm). Leave From/Until empty unless a team starts later or stops. Check the Agent status column a few minutes after a change.');
  assert.deepEqual(sh.validations.filter((v) => v.col === 6).map((v) => [v.row, v.numRows, [...v.rule.list], v.rule.allowInvalid]),
    [[5, 100, ['Monthly', 'Books when coming'], true]], 'the Type list, once; other values still allowed');
  const upgrades = g.logs.filter((l) => /Regular Clients: (added the Agent status column|Type now offers Monthly or Books when coming|new note at the top)/.test(l));
  assert.equal(upgrades.length, 3, upgrades.join('\n'));
  assert.equal(sh.get(5, 9), 'OK: plays Thursdays 5:00-7:00 PM at Multi-Purpose Court. Counted in the weekly report.');
  assert.equal(sh.get(6, 9), 'Problem: End must be after Start. This row is not used until it is fixed.');
  assert.equal(sh.get(7, 9), 'OK: books when coming - Fridays 3:00-5:00 PM at Multi-Purpose Court. Named in the reminders when you book them on Ticqet.');
  assert.equal(sh.get(8, 1), 'LOCAL CHAMPIONS', 'the pitches\' rows from the build');
  assert.equal(sh.get(8, 9), 'Starts Fri 9 Oct 2026.');

  const status = g.status();
  assert.equal(status['Mistakes in the sheet'], 'None');
  assert.match(status['Things to check'], /Regular Clients row 6 \(X\): End must be after Start\. This row is not used until it is fixed\./);

  // The other rows are still used: bookings in their hours send nothing.
  g.clearSent();
  g.ticqet.add('Thursday 08 October 2026', 'mtn', ['17', '18']);
  g.ticqet.add('Friday 09 October 2026', 'hz', ['15', '16']);
  g.at('2026-10-07T08:10:00Z');
  await g.run('runAgent');
  assert.deepEqual(g.sent.map((m) => m.subject), []);
  const logged = Object.fromEntries(g.sheet('Bookings Log').rows().slice(1).map((r) => [r[8], r[6]]));
  assert.equal(logged.mtn, 'MTN');
  assert.equal(logged.hz, 'Horizon');

  // The next morning, the Admin notes list the row until it is fixed.
  g.at('2026-10-08T04:30:00Z'); // Thu 8 Oct, 6:30 in Kigali
  await g.run('runAgent');
  const notes = g.sent.find((m) => m.subject === 'Admin notes');
  assert.equal(notes.to, 'clovis@gmail.com');
  assert.match(notes.body, /Regular Clients rows to fix:\nRow 6 \(X\): End must be after Start\./);
  assert.ok(!g.sent.some((m) => m.subject === 'Settings problem'));

  // A mistake on the Contacts tab: the agent keeps its last good settings, so
  // a row changed since then is not used yet.
  g.sheet('Contacts').set(6, 3, 'alex@gmail');
  sh.set(5, 4, '18:00');
  g.at('2026-10-08T04:35:00Z');
  await g.run('runAgent');
  assert.match(sh.get(5, 9), /^Not used yet: a mistake on the Settings, Contacts or Facilities tab \(see the Status tab\)/);
  assert.match(sh.get(7, 9), /^OK: books when coming/);
  assert.match(sh.get(6, 9), /^Problem: /);
});

// The timetable of this update: the October dates at the pitches are emptied.
const CLEAR = [{ id: 'clear-oct', clearDates: { facilities: ['5-a-side Pitch A', '5-a-side Pitch B'], from: '2026-10-09', until: '2026-10-31' } }];
const codeWithClear = await buildAppsScript({ defaults: { ...DEFAULTS, regularFixes: CLEAR }, write: false });

test('the clearDates fix empties the old dates at the pitches once', async () => {
  const g = makeGoogle('2026-12-03T08:00:00Z'); // Thu 3 Dec, 10:00 in Kigali
  const sh = g.ss.insertSheet('Regular Clients');
  sh.cells = [
    ['Regular clients (booked directly with Zaria)'], ['Their hours are never announced as new bookings.'], [],
    ['Client', 'Facility', 'Day', 'Start', 'End', 'Type', 'From', 'Until'],
    ['BSC', '5-a-side Pitch A', 'Tuesday', '18:00', '19:00', 'Monthly', '09/10/2026', new Date('2026-10-31T00:00:00+02:00')],
    ['Lions', '5-a-side Pitch B', 'Wednesday', '19:00', '21:00', 'Monthly', '2026-10-09', '30/11/2026'],
    ['MTN', 'Multi-Purpose Court', 'Tuesday', '19:00', '21:00', 'Monthly', '', '31/10/2026'],
  ];
  vm.runInContext(codeWithClear, g.context);
  await g.run('setup');
  const dates = () => sh.rows().slice(4).map((r) => [r[0], r[6], r[7]]);
  assert.deepEqual(dates(), [
    ['BSC', '', ''],
    ['Lions', '', '30/11/2026'],
    ['MTN', '', '31/10/2026'],
  ], 'only the pitch cells equal to the fix are emptied');
  assert.match(g.status()['Last changes the agent made to this sheet'],
    /Regular Clients: cleared From 09\/10\/2026 and Until 31\/10\/2026 on 2 rows at 5-a-side Pitch A, 5-a-side Pitch B/);
  assert.equal(sh.get(5, 9), 'OK: plays Tuesdays 6:00-7:00 PM at 5-a-side Pitch A. Counted in the weekly report.', 'the pitch team is back');

  sh.set(5, 8, '31/10/2026'); // typed back on purpose
  g.at('2026-12-03T08:05:00Z');
  await g.run('runAgent');
  assert.equal(sh.get(5, 8), '31/10/2026', 'applied once');
});

test('the Played tab is added after the Bookings Log and filled at the first run after midnight in Kigali', async () => {
  const g = makeGoogle('2026-10-08T21:55:00Z'); // Thu 8 Oct, 23:55 in Kigali
  vm.runInContext(code, g.context);
  g.ticqet.add('Thursday 08 October 2026', 'mtn', ['17', '18']); // MTN's usual Thursday hours
  await g.run('setup');
  assert.deepEqual(g.ss.getSheets().map((s) => s.getName()).slice(2, 4), ['Bookings Log', 'Played']);
  const sh = g.sheet('Played');
  assert.equal(sh.get(1, 1), "Regular teams' sessions");
  assert.equal(sh.get(2, 1), 'One row per regular team\'s usual session, written each night. Played = Yes when their slot was booked on Ticqet. Before the Monday report, change Played to No if a team did not come, or to Yes if they played without a booking.');
  assert.deepEqual(sh.rows()[3], ['Date', 'Day', 'Facility', 'Team', 'Time', 'Hours', 'Played', 'Note']);
  assert.equal(sh.rows().length, 4, 'nothing before midnight');

  g.at('2026-10-08T22:05:00Z'); // Fri 9 Oct, 00:05 in Kigali
  await g.run('runAgent');
  const rows = sh.rows().slice(4);
  assert.equal(rows.length, 1, 'one row per regular session of Thu 8 Oct');
  assert.equal(rows[0][0].toISOString(), '2026-10-08T12:00:00.000Z', 'a date cell: Thu 8 Oct in Kigali');
  assert.deepEqual(rows[0].slice(1), ['Thu', 'Multi-Purpose Court', 'MTN', '5-7 PM', 2, 'Yes', '']);
  assert.ok(sh.validations.some((v) => v.col === 7 && v.rule.list && [...v.rule.list].join() === 'Yes,No' && v.rule.allowInvalid === true), 'Played: Yes or No');

  g.at('2026-10-08T22:10:00Z');
  await g.run('runAgent');
  assert.equal(sh.rows().length, 5, 'recorded once');
});

test('the weekly report reads the Played tab as the admin left it', async () => { // Review Focus 2
  const g = makeGoogle('2026-12-15T08:00:00Z'); // Tue 15 Dec, 10:00 in Kigali: the week is Mon 7 - Sun 13 Dec
  vm.runInContext(code, g.context);
  await g.run('setup');
  goLive(g);
  const settings = g.sheet('Settings');
  settings.set(settings.find('Weekly report to'), 2, ' Finance@Example.com; ');
  const sh = g.sheet('Played');
  [
    [new Date(Date.UTC(2026, 11, 7, 12)), 'Mon', 'Multi-Purpose Court', 'MTN', '7-9 PM', 2, 'yes', ''],
    ['08/12/2026', 'Tue', 'Multi-Purpose Court', 'MTN', '7-9 PM', '2', 'YES', ''],
    ['2026-12-09', 'Wed', 'Multi-Purpose Court', 'Oxygen 250', '7-9 PM', 2, 'No', 'Did not come'],
    ['soon', 'Thu', 'Multi-Purpose Court', 'MTN', '7-9 PM', 2, 'Yes', 'no readable date: skipped'],
  ].forEach((row, i) => row.forEach((v, j) => sh.set(5 + i, j + 1, v)));
  g.sent.length = 0;
  await g.run('sendWeeklyReportNow');
  assert.equal(g.sent.length, 1, 'only the report');
  assert.equal(g.sent[0].to, 'finance@example.com');
  assert.equal(g.sent[0].subject, 'Regular teams who played: Mon 7 - Sun 13 Dec');
  assert.match(g.sent[0].body, /\nMTN: 2 sessions, 4 hrs\nMulti-Purpose Court {2}Mon 7, Tue 8 {2}7-9 PM\n/);
  assert.match(g.sent[0].body, /\nTotal: 1 team, 2 sessions, 4 hrs\n/);
  assert.match(g.ss.toasts.at(-1), /^Weekly report sent to 1 address\.$/);

  g.at('2026-12-15T08:05:00Z'); // the next check
  await g.run('runAgent');
  assert.equal(g.status()['Weekly report'], 'Last sent Tue 15 Dec, 10:00 AM. Next: Mon 21 Dec, 8:00 AM');
});

test('the weekly report button says where the report is, or what is missing', async () => {
  const g = makeGoogle('2026-12-15T08:00:00Z');
  vm.runInContext(code, g.context);
  await g.run('setup');
  await g.run('sendWeeklyReportNow');
  assert.match(g.ss.toasts.at(-1), /^No address: fill in "Weekly report to" on the Settings tab\.$/);
  const settings = g.sheet('Settings');
  settings.set(settings.find('Weekly report to'), 2, 'finance@example.com');
  await g.run('sendWeeklyReportNow');
  assert.equal(g.sent.length, 0, 'Preview: nothing sent');
  assert.match(g.ss.toasts.at(-1), /^Channel is Preview: the weekly report is on the Preview tab, not sent\.$/);
  assert.ok(g.sheet('Preview').rows().some((r) => r[1] === 'weekly-report' && r[2] === 'finance@example.com'));
});

test('a Played day is written once, even when the agent could not save its memory that run', async () => {
  const g = makeGoogle('2026-10-08T21:55:00Z'); // Thu 8 Oct, 23:55 in Kigali
  vm.runInContext(code, g.context);
  g.ticqet.add('Thursday 08 October 2026', 'mtn', ['17', '18']);
  await g.run('setup');
  const ps = g.context.PropertiesService;
  const real = ps.getScriptProperties;
  ps.getScriptProperties = () => ({ ...real(), setProperties: () => { throw new Error('Service invoked too many times: properties'); } });
  g.at('2026-10-08T22:05:00Z'); // Fri 9 Oct, 00:05 in Kigali: Thu 8 Oct is written to the tab, the memory is not saved
  await g.run('runAgent');
  ps.getScriptProperties = real;
  const sh = g.sheet('Played');
  assert.equal(sh.rows().length, 5, 'written');
  assert.ok(g.logs.some((l) => /could not save the agent's memory/.test(l)), 'the failed save is logged');
  g.at('2026-10-08T22:10:00Z');
  await g.run('runAgent');
  assert.equal(sh.rows().length, 5, 'not written twice');
});
