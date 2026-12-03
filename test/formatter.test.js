import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fmt from '../src/formatter.js';
import { bookingFromDoc } from '../src/bookings.js';
import { toEmail } from '../src/email.js';
import { nonGsmChars, smsSegments } from '../src/senders/pindo.js';

const day = { y: 2026, m: 10, d: 6, label: 'Tuesday 06 October 2026' };
const COURT = 'Multi-Purpose Court';
const booking = { ...bookingFromDoc({ id: 'x', seats: ['21', '22'] }, day), facility: COURT };
const PITCH_A = '5-a-side Pitch A';
const PITCH_B = '5-a-side Pitch B';

test('newBooking: an online booking, with today or tomorrow in words', () => {
  assert.equal(fmt.newBooking(booking, COURT, 'tomorrow'), 'ZARIA COURT: Online booking\nMulti-Purpose Court, tomorrow 9:00-11:00 PM (2 hrs)');
  assert.equal(toEmail(fmt.newBooking(booking, COURT), { kind: 'new-booking' }).subject, 'Online booking: Multi-Purpose Court, Tue 6 Oct, 9:00-11:00 PM (2 hrs)');
  assert.match(fmt.cancelledBooking(booking, COURT, 'Oxygen 250', 'today'), /\nMulti-Purpose Court, today 9:00-11:00 PM \(2 hrs\) is now FREE \(was Oxygen 250's regular slot\)\.$/);
  const later = { ...bookingFromDoc({ id: 'x', seats: ['20', '21'] }, day), facility: COURT };
  assert.equal(fmt.changedBooking(booking, later, COURT, 'tomorrow'), 'ZARIA COURT: Booking changed\nMulti-Purpose Court, tomorrow: was 9:00-11:00 PM (2 hrs), now 8:00-10:00 PM (2 hrs).');
  assert.equal(fmt.overnightLine('new', booking), 'Online booking: Multi-Purpose Court, Tue 6 Oct, 9:00-11:00 PM (2 hrs)');
  assert.match(fmt.dailyUpdate(day, [{ name: COURT, sessions: [] }], { overnight: ['Online booking: x'] }), /\nNew since yesterday:\nOnline booking: x$/);
  assert.match(fmt.weeklyOverview('Mon 5 Oct - Sun 11 Oct', [{ name: COURT, days: [] }], { overnight: ['Online booking: x'] }), /\nNew since yesterday:\nOnline booking: x$/);
});

test('reminders: first one says when to be ready, last one says players are arriving', () => {
  const s = { facility: COURT, startHour: 15, endHour: 17, client: null };
  const first = fmt.reminder([s], 60, true, 15 * 60 - 15);
  assert.equal(first, 'ZARIA COURT: Reminder\nMulti-Purpose Court, today 3:00-5:00 PM: Ticqet booking.\nPlease open it and have balls ready by 2:45 PM.');
  assert.match(first, /ready by 2:45 PM/, 'matches the example agreed with Zaria');
  assert.equal(
    fmt.reminder([{ ...s, client: 'MTN' }], 15, false, 0),
    'ZARIA COURT: Starts in 15 min\nMulti-Purpose Court, 3:00-5:00 PM: MTN (regular client).\nPlayers are arriving. It should be open, with balls ready.',
  );
});

test('reminders for sessions starting together are one message, naming every facility', () => {
  const a = { facility: PITCH_A, startHour: 18, endHour: 20, client: 'INSPIRE STARS' };
  const b = { facility: PITCH_B, startHour: 18, endHour: 20, client: 'INSPIRE STARS' };
  const m = fmt.reminder([a, b], 60, true, 17 * 60 + 45);
  assert.equal(m, [
    'ZARIA COURT: Reminder',
    'Today 6:00 PM: 5-a-side Pitch A and 5-a-side Pitch B.',
    '5-a-side Pitch A, 6:00-8:00 PM: INSPIRE STARS (regular client).',
    '5-a-side Pitch B, 6:00-8:00 PM: INSPIRE STARS (regular client).',
    'Please open them and have balls ready by 5:45 PM.',
  ].join('\n'));
  assert.equal(toEmail(m, { kind: 'reminder' }).subject, 'Reminder: Today 6:00 PM: 5-a-side Pitch A and 5-a-side Pitch B');
  const moved = { ...a, startHour: 12, endHour: 14, client: 'LOCAL CHAMPIONS', change: { kind: 'moved', reason: 'Car-free day', from: [{ startHour: 8, endHour: 10 }] } };
  assert.match(fmt.reminder([moved], 60, true, 11 * 60 + 45), /LOCAL CHAMPIONS \(regular client\) - moved from 8:00-10:00 AM \(Car-free day\)\./);
  assert.match(fmt.reminder([{ facility: COURT, startHour: 7, endHour: 24, event: true }], 60, true, 6 * 60 + 45), /Multi-Purpose Court, today 7:00 AM-12:00 AM: event \/ setup\.\nPlease open it by 6:45 AM\./);
});

test('daily update: one facility reads as before; several get a heading each', () => {
  const sessions = [{ startHour: 17, endHour: 19, client: 'RwandAir' }, { startHour: 19, endHour: 21, client: 'Oxygen 250' }];
  assert.equal(
    fmt.dailyUpdate({ y: 2026, m: 9, d: 28 }, [{ name: COURT, sessions }]),
    'ZARIA COURT: Today, Mon 28 Sep\nMulti-Purpose Court\n5:00-7:00 PM RwandAir (regular)\n7:00-9:00 PM Oxygen 250 (regular)\nTotal booked: 4 hrs',
  );
  const sat = { y: 2026, m: 10, d: 10 };
  const moved = { startHour: 12, endHour: 14, client: 'LOCAL CHAMPIONS', change: { kind: 'moved', reason: 'Car-free day', from: [{ startHour: 8, endHour: 10 }] } };
  const m = fmt.dailyUpdate(sat, [
    { name: COURT, sessions: [{ startHour: 7, endHour: 24, client: null, event: true }] },
    { name: PITCH_A, sessions: [moved, { startHour: 18, endHour: 20, client: 'INSPIRE STARS' }] },
    { name: PITCH_B, sessions: [] },
  ], { notes: ['Bring bibs'] });
  assert.equal(m, [
    'ZARIA COURT: Today, Sat 10 Oct',
    'Multi-Purpose Court (17 hrs):',
    '7:00 AM-12:00 AM Event / setup',
    '5-a-side Pitch A (4 hrs):',
    '12:00-2:00 PM LOCAL CHAMPIONS (regular) - moved from 8:00-10:00 AM (Car-free day)',
    '6:00-8:00 PM INSPIRE STARS (regular)',
    '5-a-side Pitch B: no bookings yet.',
    'Notes:',
    'Bring bibs',
  ].join('\n'));
  assert.match(fmt.dailyUpdate(day, [{ name: COURT, sessions: [] }], { dataOk: false }), /may be incomplete/);
  const umuganda = fmt.dailyUpdate({ y: 2026, m: 10, d: 31 }, [{ name: PITCH_A, sessions: [{ startHour: 8, endHour: 10, client: 'LOCAL CHAMPIONS' }] }], { umuganda: { start: 480, end: 660 } });
  assert.match(umuganda, /Umuganda today, 8:00-11:00 AM\.\n5-a-side Pitch A\n8:00-10:00 AM LOCAL CHAMPIONS \(regular\) - during Umuganda/);
});

test('weekly overview: compact lines per facility', () => {
  const sessions = [{ startHour: 17, endHour: 19, client: 'RwandAir' }, { startHour: 19, endHour: 21, client: 'Oxygen 250' }];
  const w = fmt.weeklyOverview('Mon 28 Sep - Sun 4 Oct', [{ name: COURT, days: [
    { label: 'Mon', sessions },
    { label: 'Sat', sessions: [] },
    { label: 'Sun', sessions: [] },
  ] }]);
  assert.match(w, /Mon 5-7PM RwandAir, 7-9PM Oxygen 250\nSat, Sun: none yet\nTotal: 4 hrs/);
  const two = fmt.weeklyOverview('Mon 12 Oct - Sun 18 Oct', [
    { name: COURT, days: [{ label: 'Sat', sessions: [{ startHour: 7, endHour: 24, event: true }] }] },
    { name: PITCH_A, days: [{ label: 'Sat', sessions: [{ startHour: 8, endHour: 10, client: 'LOCAL CHAMPIONS' }], umuganda: { start: 480, end: 660 } }] },
  ]);
  assert.match(two, /Multi-Purpose Court \(17 hrs\):\nSat 7AM-12AM Event\n5-a-side Pitch A \(2 hrs\):\nSat \(Umuganda 8:00-11:00 AM\) 8-10AM LOCAL CHAMPIONS/);
});

test('event notice: the facility, the hours, and the teams to call', () => {
  const m = fmt.eventDay({
    facility: COURT,
    date: { y: 2026, m: 10, d: 9 },
    when: 'tomorrow',
    ranges: [{ startHour: 7, endHour: 19 }, { startHour: 21, endHour: 24 }],
    teams: [{ startHour: 15, endHour: 17, client: 'Horizon', displaced: true }, { startHour: 19, endHour: 21, client: 'Oxygen 250' }],
  });
  assert.equal(m, [
    'ZARIA COURT: Event tomorrow, Fri 9 Oct',
    'Multi-Purpose Court: booked 7:00 AM-7:00 PM + 9:00 PM-12:00 AM (15 hrs) for an event or setup.',
    'Please call these teams - Multi-Purpose Court is not available tomorrow:',
    '3:00-5:00 PM Horizon (regular) - their usual hours are inside the event booking',
    '7:00-9:00 PM Oxygen 250 (regular)',
  ].join('\n'));
  assert.equal(toEmail(m, { kind: 'event-day' }).subject,
    'Event tomorrow, Fri 9 Oct: Multi-Purpose Court: booked 7:00 AM-7:00 PM + 9:00 PM-12:00 AM (15 hrs) for an event or setup');
  assert.match(fmt.eventDay({ facility: COURT, date: { y: 2026, m: 10, d: 10 }, when: 'tomorrow', ranges: [{ startHour: 7, endHour: 24 }], teams: [] }),
    /No other team is booked at Multi-Purpose Court that day\./);
});

test('schedule change email: what changed, where, and why', () => {
  const c = { date: '2026-10-10', kind: 'moved', client: 'LOCAL CHAMPIONS', reason: 'Car-free day.', summary: 'LOCAL CHAMPIONS play 12:00-2:00 PM instead of 8:00-10:00 AM, at 5-a-side Pitch A and 5-a-side Pitch B.' };
  const m = fmt.scheduleChange(c);
  assert.equal(m, 'ZARIA COURT: Schedule change, Sat 10 Oct\nLOCAL CHAMPIONS play 12:00-2:00 PM instead of 8:00-10:00 AM, at 5-a-side Pitch A and 5-a-side Pitch B.\nReason: Car-free day.');
  assert.ok(toEmail(m, { kind: 'schedule-change' }).subject.length <= 140);
  assert.match(fmt.scheduleChange(c, { updated: true }), /^ZARIA COURT: Updated: Schedule change/);
  assert.equal(fmt.scheduleChange({ date: '2026-10-10', kind: 'notice', facility: PITCH_A, reason: 'Closed 2-4 PM for repairs' }), 'ZARIA COURT: Notice for Sat 10 Oct\n5-a-side Pitch A: Closed 2-4 PM for repairs');
});

test('event today: one short message with the hours and when to open', () => {
  const m = fmt.eventToday({ facility: COURT, date: { y: 2026, m: 10, d: 11 }, ranges: [{ startHour: 7, endHour: 10 }, { startHour: 12, endHour: 24 }], readyBy: 6 * 60 + 45 });
  assert.equal(m, 'ZARIA COURT: Event today, Sun 11 Oct\nMulti-Purpose Court is booked 7:00-10:00 AM and 12:00 PM-12:00 AM for an event or setup.\nPlease open it by 6:45 AM.');
  assert.equal(toEmail(m, { kind: 'event-today' }).subject, 'Event today, Sun 11 Oct: Multi-Purpose Court is booked 7:00-10:00 AM and 12:00 PM-12:00 AM for an event or setup');
  assert.match(fmt.eventToday({ facility: COURT, date: { y: 2026, m: 10, d: 11 }, ranges: [{ startHour: 7, endHour: 24 }], readyBy: 405, started: true }), /It has started - please make sure it is open\.$/);
});

test('car-free day: the email to everyone, and the admin\'s heads-up', () => {
  const sun18 = { y: 2026, m: 10, d: 18 };
  assert.equal(fmt.scheduleChange({ date: '2026-10-18', kind: 'carfree', reason: 'Car-free day', span: { start: 420, end: 600 } }),
    'ZARIA COURT: Car-free day on Sun 18 Oct\nKigali car-free day, 7:00-10:00 AM.');
  assert.equal(fmt.scheduleChange({ date: '2026-10-18', kind: 'carfree', reason: 'Car free day: players use the back gate', span: { start: 420, end: 660 }, facility: PITCH_A }),
    'ZARIA COURT: Car-free day on Sun 18 Oct\nKigali car-free day, 7:00-11:00 AM (5-a-side Pitch A).\nPlayers use the back gate.');
  assert.equal(fmt.carFreeHeadsUp(sun18, { start: 420, end: 600 }, [{ facility: PITCH_A, startHour: 8, endHour: 10, client: 'LOCAL CHAMPIONS' }]), [
    'ZARIA COURT: Car-free day on Sun 18 Oct',
    'Car-free day is 7:00-10:00 AM. Booked during it:',
    '5-a-side Pitch A: 8:00-10:00 AM LOCAL CHAMPIONS (regular)',
    'If they move or will not play, add a row on the Schedule Changes tab and tick Email everyone.',
  ].join('\n'));
  const daily = fmt.dailyUpdate(sun18, [{ name: PITCH_A, sessions: [{ startHour: 8, endHour: 10, client: 'LOCAL CHAMPIONS' }, { startHour: 15, endHour: 17, client: null }] }], { carFree: { start: 420, end: 600 } });
  assert.match(daily, /^ZARIA COURT: Today, Sun 18 Oct\nCar-free day today, 7:00-10:00 AM\.\n5-a-side Pitch A\n8:00-10:00 AM LOCAL CHAMPIONS \(regular\) - during car-free day\n3:00-5:00 PM Ticqet booking\n/);
  const week = fmt.weeklyOverview('Mon 12 Oct - Sun 18 Oct', [{ name: PITCH_A, days: [{ label: 'Sun', sessions: [{ startHour: 8, endHour: 10, client: 'LOCAL CHAMPIONS' }], carFree: { start: 420, end: 600 } }] }]);
  assert.match(week, /Sun \(Car-free day 7:00-10:00 AM\) 8-10AM LOCAL CHAMPIONS/);
});

test('cancelled message says the slot is free, and whose it was', () => {
  assert.match(fmt.cancelledBooking(booking, COURT), /Multi-Purpose Court, Tue 6 Oct, 9:00-11:00 PM \(2 hrs\) is now FREE\./);
  assert.match(fmt.cancelledBooking(booking, COURT, 'LOCAL CHAMPIONS'), /FREE \(was LOCAL CHAMPIONS' regular slot\)/);
  assert.match(fmt.cancelledBooking(booking, COURT, 'MTN'), /FREE \(was MTN's regular slot\)/);
});

test('adminNotes: only the sections that have something; null when empty', () => {
  assert.equal(fmt.adminNotes({}), null);
  const t = fmt.adminNotes({ blocks: [{ facility: '5-a-side Pitch B', date: '2026-12-17', startHour: 20, endHour: 22, client: 'Habesha' }],
    rowProblems: [{ row: 7, client: 'Habesha', problem: 'End must be after Start.' }] });
  assert.equal(t, 'ZARIA COURT: Admin notes\nCheck these were your blocks:\n5-a-side Pitch B, Thu 17 Dec, 8:00-10:00 PM: Habesha\nRegular Clients rows to fix:\nRow 7 (Habesha): End must be after Start.');
});

test('adminNotes: every section, in order; renewals grouped by end date', () => {
  const until = { y: 2026, m: 10, d: 31 };
  const s = { facility: COURT, startHour: 17, endHour: 19, client: 'Oxygen 250' };
  const t = fmt.adminNotes({
    overnight: ['Ticqet booking in MTN\'s usual slot, Tue 6 Oct 5:00-7:00 PM (2 hrs).'],
    blocks: [{ facility: COURT, date: '2026-10-13', startHour: 17, endHour: 19, client: 'MTN' }],
    open: [{ day, facility: COURT, client: 'MTN', range: { startHour: 17, endHour: 19 }, hidden: true }],
    renewals: [
      { client: 'LIONS', until, daysLeft: 3, hours: '5-a-side Pitch B: Wed 7-9PM' },
      { client: 'KESA', until, daysLeft: 3, hours: '5-a-side Pitch B: Mon 6-7PM' },
    ],
    umuganda: { date: { y: 2026, m: 10, d: 31 }, span: { start: 480, end: 660 }, items: [s] },
    rowProblems: [{ row: 7, client: 'Habesha', problem: 'End must be after Start.' }],
  });
  assert.equal(t, [
    'ZARIA COURT: Admin notes',
    'Overnight:',
    'Ticqet booking in MTN\'s usual slot, Tue 6 Oct 5:00-7:00 PM (2 hrs).',
    'Check these were your blocks:',
    'Multi-Purpose Court, Tue 13 Oct, 5:00-7:00 PM: MTN',
    'Regular hours not booked on Ticqet:',
    'Tue 6 Oct: Multi-Purpose Court 5-7PM MTN',
    'Renewals due:',
    'Ending Sat 31 Oct (in 3 days):',
    'KESA - 5-a-side Pitch B: Mon 6-7PM',
    'LIONS - 5-a-side Pitch B: Wed 7-9PM',
    'Umuganda on Sat 31 Oct, 8:00-11:00 AM:',
    'Multi-Purpose Court: 5:00-7:00 PM Oxygen 250 (regular)',
    'Regular Clients rows to fix:',
    'Row 7 (Habesha): End must be after Start.',
  ].join('\n'));
  assert.equal(toEmail(t, { kind: 'admin-notes' }).subject, 'Admin notes');
});

test('every message uses plain SMS characters, and alerts fit in one SMS', () => {
  const s = { facility: COURT, startHour: 17, endHour: 19, client: 'Oxygen 250' };
  const all = [
    fmt.newBooking(booking, COURT), fmt.cancelledBooking(booking, COURT, 'Oxygen 250'),
    fmt.changedBooking(booking, booking, COURT), fmt.reminder([s], 60, true, 1005),
    fmt.reminder([s], 15, false, 0), fmt.lastMinute({ ...s, client: null }, COURT, 40), fmt.lastMinute({ ...s, client: null }, COURT, -5),
    // A regular team named in a last-minute message may take two SMS (email is the channel in use).
    fmt.lastMinute(s, COURT, 40),
    fmt.dailyUpdate(day, [{ name: COURT, sessions: [s] }], { overnight: ['New: Multi-Purpose Court, Fri 9 Oct, 10:00 AM-12:00 PM (2 hrs)'] }),
    fmt.bookingsDigest([booking, booking]), fmt.regularSlotCheck([{ booking, client: 'MTN', inside: true }]),
    fmt.adminNotes({ overnight: ['x'], blocks: [{ facility: COURT, date: '2026-10-13', startHour: 17, endHour: 19, client: 'MTN' }],
      open: [{ day, facility: COURT, client: 'MTN', range: { startHour: 17, endHour: 19 } }],
      renewals: [{ client: 'RwandAir', until: day, daysLeft: 3, hours: 'Multi-Purpose Court: Mon 5-7PM' }],
      umuganda: { date: day, span: { start: 480, end: 660 }, items: [s] }, rowProblems: [{ row: 7, client: 'Habesha', problem: 'End must be after Start.' }] }),
    fmt.massRemoval([booking]), fmt.technicalAlert(16), fmt.technicalRecovered(20),
    fmt.sendCapReached(300),
    fmt.alertsPaused(60, 90), fmt.testMessage('WhatsApp'), fmt.facilitiesAdded([PITCH_A, PITCH_B]),
    fmt.welcome({ channelName: 'WhatsApp', facilities: [COURT, PITCH_A], dailyTime: '6:30 AM', adminName: 'Clovis' }),
    fmt.eventDay({ facility: COURT, date: day, when: 'today', ranges: [{ startHour: 7, endHour: 24 }], teams: [s] }),
    fmt.carFreeHeadsUp(day, { start: 420, end: 600 }, [s]),
    fmt.eventToday({ facility: COURT, date: day, ranges: [{ startHour: 7, endHour: 10 }, { startHour: 12, endHour: 24 }], readyBy: 405 }),
    fmt.scheduleChange({ date: '2026-10-18', kind: 'carfree', reason: 'Car-free day - roads closed near the court', span: { start: 420, end: 600 } }),
    fmt.weeklyReport({ from: { y: 2026, m: 12, d: 7 }, to: { y: 2026, m: 12, d: 13 }, rows: [{ date: '2026-12-08', facility: COURT, client: 'MTN', time: '7-9 PM', hours: 2, played: 'Yes' }],
      quiet: ['Horizon'], unrecorded: [{ y: 2026, m: 12, d: 12 }], facilities: [COURT] }),
  ];
  for (const m of all) assert.deepEqual(nonGsmChars(m), [], m);
  for (const m of all.slice(0, 7)) assert.equal(smsSegments(m), 1, `one SMS: ${m}`);
});

test('lastMinute names a regular team', () => {
  assert.equal(fmt.lastMinute({ startHour: 15, endHour: 17, client: 'Horizon' }, COURT, 50).split('\n')[1],
    'Multi-Purpose Court, today 3:00-5:00 PM: Horizon (regular client), just booked on Ticqet.');
  assert.equal(fmt.lastMinute({ startHour: 15, endHour: 17, client: null }, COURT, 50).split('\n')[1],
    'Multi-Purpose Court, today 3:00-5:00 PM, just booked on Ticqet.');
});

test('whatsNew: the text, and its variants', () => {
  assert.equal(fmt.whatsNew({ confirmMinutes: 5, instantAlertDays: 2, reminderMinutes: [60], adminName: 'Clovis' }), [
    'ZARIA COURT: Booking emails have changed',
    'A new booking is now emailed only after it has stayed on Ticqet for 5 minutes, so you will no longer get "new booking" and then "cancelled".',
    'Only bookings for today and tomorrow are emailed straight away; later ones are in the morning update.',
    'Regular teams are named in the daily update and the reminders, and attendants get one reminder, 60 minutes before.',
    'The free slots email is now a timetable.',
    'Tell Clovis if anything looks wrong.',
  ].join('\n'));
  const noWait = fmt.whatsNew({ confirmMinutes: 0, instantAlertDays: 2, reminderMinutes: [60], adminName: 'Clovis' });
  assert.doesNotMatch(noWait, /stayed on Ticqet/);
  assert.match(noWait, /^ZARIA COURT: Booking emails have changed\nOnly bookings for today and tomorrow/);
  assert.match(fmt.whatsNew({ confirmMinutes: 5, instantAlertDays: 1, reminderMinutes: [60], adminName: 'Clovis' }),
    /\nOnly bookings for today are emailed straight away; later ones are in the morning update\.\n/);
  assert.match(fmt.whatsNew({ confirmMinutes: 5, instantAlertDays: 4, reminderMinutes: [60], adminName: 'Clovis' }),
    /\nOnly bookings for the next 4 days are emailed straight away; later ones are in the morning update\.\n/);
  assert.match(fmt.whatsNew({ confirmMinutes: 5, instantAlertDays: 2, reminderMinutes: [60, 15], adminName: 'Clovis' }),
    /, and attendants get reminders 60 and 15 minutes before\.\n/);
  assert.equal(toEmail(fmt.whatsNew({ adminName: 'Clovis' }), { kind: 'whats-new' }).subject, 'Booking emails have changed');
});

// ---------- the free-slots timetable ----------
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

test('free slots: across two months, and an Umuganda note', () => {
  const sections = [{ name: '5-a-side Pitch B', days: [
    { date: { y: 2026, m: 12, d: 26 }, free: [{ startHour: 11, endHour: 13 }], umuganda: { start: 480, end: 660 } },
    { date: { y: 2027, m: 1, d: 1 }, free: [{ startHour: 23, endHour: 24 }] },
  ] }];
  const { text } = fmt.freeSlots(sections, { open: 8, close: 24, asOf: '6:30 AM' });
  assert.match(text, /^ZARIA COURT: Free slots this week\nSat 26 Dec - Fri 1 Jan, open 8 AM-12 AM\nToday, Sat 26 Dec\nPitch B: 11 AM-1 PM\nFri 1 Jan\nPitch B: 11 PM-12 AM\nSat 26 Dec: Umuganda 8-11 AM\.\n/);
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
  assert.match(html, /Wed 2 - Thu 3 Dec &middot; open 8 AM-11 PM/);
  assert.match(html, /Free = you can offer it\. Grey = booked, a regular team's hours, or Umuganda\./);
  assert.match(html, /border-collapse:collapse;width:100%;table-layout:fixed/);
  assert.match(html, /As of 6:30 AM\. Check Ticqet before you confirm a time/);
  assert.doesNotMatch(html, /<script|<style/i, 'inline styles only');
});

test('free slots: open until midnight labels the rows up to 11 PM', () => {
  assert.match(fmt.freeSlots(SECTIONS, { open: 7, close: 24, asOf: '6:30 AM' }).html, />11 PM</);
});

test('toEmail puts a given HTML body inside the wrapper', () => {
  const { text } = fmt.freeSlots(SECTIONS, { open: 8, close: 23, asOf: '6:30 AM' });
  const e = toEmail(text, { kind: 'free-slots', html: '<table>X</table>' });
  assert.equal(e.subject, 'Free slots this week: Wed 2 - Thu 3 Dec, open 8 AM-11 PM');
  assert.match(e.html, /<table>X<\/table>/);
  assert.match(e.html, /Zaria Court<\/p>/, 'the usual wrapper: label, title, footer');
  assert.doesNotMatch(e.html, /Pitch A: 8 AM-5 PM/);
  assert.equal(e.text, toEmail(text, { kind: 'free-slots' }).text, 'the text part is the day-by-day text, as for any email');
  assert.match(e.text, /^Free slots this week\nWed 2 - Thu 3 Dec, open 8 AM-11 PM\nToday, Wed 2 Dec\n/);
});

// ---------- Regular Clients: the Agent status column ----------
const RROW = {
  row: 5, client: 'Habesha', facility: '5-a-side Pitch B', day: 'Thursday', start: '20:00', end: '22:00',
  type: 'Monthly', kind: 'monthly', from: null, until: null, overlaps: [],
};
const TODAY = { todayIso: '2026-12-03' };

test('regularStatus: what the agent made of each Regular Clients row', () => {
  assert.equal(fmt.regularStatus(RROW, TODAY), 'OK: plays Thursdays 8:00-10:00 PM at 5-a-side Pitch B. Counted in the weekly report.');
  assert.equal(fmt.regularStatus({ ...RROW, client: 'Horizon', facility: 'Multi-Purpose Court', day: 'Friday', start: '15:00', end: '17:00', type: 'Books when coming', kind: 'on-request' }, TODAY),
    'OK: books when coming - Fridays 3:00-5:00 PM at Multi-Purpose Court. Named in the reminders when you book them on Ticqet.');
  assert.equal(fmt.regularStatus({ ...RROW, from: '2027-01-04' }, TODAY), 'Starts Mon 4 Jan 2027.');
  assert.equal(fmt.regularStatus({ ...RROW, until: '2026-10-31' }, TODAY), 'Ended 31/10/2026, so not used. Clear Until to bring them back.');
  assert.equal(fmt.regularStatus({ ...RROW, problem: 'End must be after Start.' }, TODAY), 'Problem: End must be after Start. This row is not used until it is fixed.');
  assert.equal(fmt.regularStatus(RROW, { ...TODAY, inUse: false }),
    'Not used yet: a mistake on the Settings, Contacts or Facilities tab (see the Status tab) keeps the agent on its last good settings.');
});

test('regularStatus: the first and last days count; a problem comes first, then "not used yet"', () => {
  assert.match(fmt.regularStatus({ ...RROW, from: '2026-12-03', until: '2026-12-03' }, TODAY), /^OK: plays/);
  assert.match(fmt.regularStatus({ ...RROW, problem: 'Day must be a weekday name.', until: '2026-10-31' }, { ...TODAY, inUse: false }), /^Problem: Day must be a weekday name\./);
  assert.match(fmt.regularStatus({ ...RROW, until: '2026-10-31' }, { ...TODAY, inUse: false }), /^Not used yet: /);
  assert.match(fmt.regularStatus({ ...RROW, from: '2027-01-04' }, { ...TODAY, inUse: false }), /^Not used yet: /);
});

test('regularStatus: each overlap adds a note', () => {
  const overlaps = [{ client: 'BSC', day: 'Thursday', start: '19:00', end: '21:00' }, { client: 'Vets', day: 'Thursday', start: '21:00', end: '23:00' }];
  assert.equal(fmt.regularStatus({ ...RROW, overlaps: overlaps.slice(0, 1) }, TODAY),
    'OK: plays Thursdays 8:00-10:00 PM at 5-a-side Pitch B. Counted in the weekly report. Note: overlaps BSC (Thursday 19:00-21:00).');
  assert.equal(fmt.regularStatus({ ...RROW, overlaps }, TODAY),
    'OK: plays Thursdays 8:00-10:00 PM at 5-a-side Pitch B. Counted in the weekly report. Note: overlaps BSC (Thursday 19:00-21:00). Note: overlaps Vets (Thursday 21:00-23:00).');
});

// ---------- the weekly report for finance ----------
const WEEK = { from: { y: 2026, m: 12, d: 7 }, to: { y: 2026, m: 12, d: 13 }, facilities: [COURT, PITCH_A, PITCH_B] };
const played = (client, facility, date, extra = {}) => ({ date, day: '', facility, client, time: '7-9 PM', hours: 2, played: 'Yes', note: '', ...extra });
// Out of order on purpose: teams, facilities and dates are sorted by the report.
const WEEK_ROWS = [
  played('Oxygen 250', COURT, '2026-12-11'), played('MTN', PITCH_A, '2026-12-10'), played('MTN', COURT, '2026-12-10'),
  played('Oxygen 250', COURT, '2026-12-07'), played('MTN', PITCH_A, '2026-12-08'), played('MTN', COURT, '2026-12-08'),
  played('Oxygen 250', COURT, '2026-12-09'),
];

test('weekly report: the regular teams who played, with the teams who did not and the days not recorded', () => {
  const m = fmt.weeklyReport({ ...WEEK, rows: WEEK_ROWS, quiet: ['Horizon'], unrecorded: [{ y: 2026, m: 12, d: 12 }, { y: 2026, m: 12, d: 13 }] });
  assert.equal(m, [
    'ZARIA COURT: Regular teams who played: Mon 7 - Sun 13 Dec',
    'MTN: 4 sessions, 8 hrs',
    'Multi-Purpose Court  Tue 8, Thu 10  7-9 PM',
    '5-a-side Pitch A  Tue 8, Thu 10  7-9 PM',
    'Oxygen 250: 3 sessions, 6 hrs',
    'Multi-Purpose Court  Mon 7, Wed 9, Fri 11  7-9 PM',
    'No sessions booked this week: Horizon',
    'Not recorded: Sat 12, Sun 13',
    'Total: 2 teams, 7 sessions, 14 hrs',
    'From the Played tab. To correct it, change the tab and use Zaria Agent > Send the weekly report again.',
  ].join('\n'));
  const plain = fmt.weeklyReport({ ...WEEK, rows: WEEK_ROWS, quiet: [], unrecorded: [] });
  assert.doesNotMatch(plain, /No sessions|Not recorded/);
  const mail = toEmail(m, { kind: 'weekly-report' });
  assert.equal(mail.subject, 'Regular teams who played: Mon 7 - Sun 13 Dec');
  assert.match(mail.html, /Multi-Purpose Court &nbsp;Tue 8, Thu 10 &nbsp;7-9 PM/, 'the two spaces survive in the email');
});

test('weekly report: names sorted ignoring case, times in order, one session, decimal hours', () => {
  const rows = [
    played('vets', COURT, '2026-12-09', { time: '9-11 PM' }),
    played('vets', COURT, '2026-12-08', { time: '10 AM-12 PM', hours: 1.5 }),
    played('Habesha', PITCH_B, '2026-12-12', { time: '5-6 PM', hours: 1 }),
  ];
  const unrecorded = [{ y: 2026, m: 12, d: 13, teams: ['MTN', 'BSC', 'mtn'] }];
  assert.equal(fmt.weeklyReport({ ...WEEK, rows, quiet: ['Oxygen 250', 'APR'], unrecorded }), [
    'ZARIA COURT: Regular teams who played: Mon 7 - Sun 13 Dec',
    'Habesha: 1 session, 1 hr',
    '5-a-side Pitch B  Sat 12  5-6 PM',
    'vets: 2 sessions, 3.5 hrs',
    'Multi-Purpose Court  Tue 8  10 AM-12 PM',
    'Multi-Purpose Court  Wed 9  9-11 PM',
    'No sessions booked this week: APR, Oxygen 250',
    'Not recorded: Sun 13 (BSC, MTN)',
    'Total: 2 teams, 3 sessions, 4.5 hrs',
    'From the Played tab. To correct it, change the tab and use Zaria Agent > Send the weekly report again.',
  ].join('\n'));
});
