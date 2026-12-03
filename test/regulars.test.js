import { test } from 'node:test';
import assert from 'node:assert/strict';
import { regularsForDate, matchRegular, lapsedRegularHours, planForDate } from '../src/regulars.js';
import { bookingFromDoc } from '../src/bookings.js';

const REGS = [
  { client: 'MTN', facility: 'Multi-Purpose Court', day: 'Tuesday', start: '17:00', end: '19:00', type: 'Monthly', from: null, until: null },
  { client: 'Horizon', facility: 'Multi-Purpose Court', day: 'Friday', start: '15:00', end: '17:00', type: 'Monthly', from: '2026-10-01', until: '2026-10-31' },
];
const TUE = { y: 2026, m: 10, d: 6 };   // Tuesday
const FRI_SEP = { y: 2026, m: 9, d: 25 }; // Friday, before Horizon's "from"
const FRI_OCT = { y: 2026, m: 10, d: 2 }; // Friday, within Horizon's range

test('regularsForDate filters by weekday, facility and active range', () => {
  assert.deepEqual(regularsForDate(REGS, TUE, 'Multi-Purpose Court').map((r) => r.client), ['MTN']);
  assert.deepEqual(regularsForDate(REGS, FRI_SEP, 'Multi-Purpose Court').map((r) => r.client), []); // before "from"
  assert.deepEqual(regularsForDate(REGS, FRI_OCT, 'Multi-Purpose Court').map((r) => r.client), ['Horizon']);
});

test('matchRegular labels a booking that sits inside a regular block, else null', () => {
  const inside = bookingFromDoc({ id: '1', seats: ['17', '18'] }, TUE);
  const outside = bookingFromDoc({ id: '2', seats: ['20', '21'] }, TUE);
  assert.equal(matchRegular(inside, REGS, TUE, 'Multi-Purpose Court'), 'MTN');
  assert.equal(matchRegular(outside, REGS, TUE, 'Multi-Purpose Court'), null);
});

test('lapsedRegularHours reports a regular hour left open on Ticqet', () => {
  // MTN slot 17,18 expected; only 17 is booked -> 18 is open
  const lapses = lapsedRegularHours(REGS, TUE, 'Multi-Purpose Court', new Set([17]));
  assert.equal(lapses.length, 1);
  assert.equal(lapses[0].client, 'MTN');
  assert.deepEqual(lapses[0].openHours, [18]);
  // fully booked -> no lapse
  assert.deepEqual(lapsedRegularHours(REGS, TUE, 'Multi-Purpose Court', new Set([17, 18])), []);
});

import { buildSessions, regularsOverlapping } from '../src/regulars.js';

test('buildSessions merges a regular block split across records, and adds unblocked regular hours', () => {
  const regs = [
    { client: 'RwandAir', facility: 'Multi-Purpose Court', day: 'Monday', start: '17:00', end: '19:00' },
    { client: 'Oxygen 250', facility: 'Multi-Purpose Court', day: 'Monday', start: '19:00', end: '21:00' },
  ];
  const mon = { y: 2026, m: 10, d: 5 };
  const bookings = [bookingFromDoc({ id: 'a', seats: ['17'] }, mon), bookingFromDoc({ id: 'b', seats: ['18'] }, mon), bookingFromDoc({ id: 'c', seats: ['9', '10'] }, mon)];
  assert.deepEqual(buildSessions(bookings, regs, mon, 'Multi-Purpose Court'), [
    { startHour: 9, endHour: 11, client: null },
    { startHour: 17, endHour: 19, client: 'RwandAir' },
    { startHour: 19, endHour: 21, client: 'Oxygen 250' },
  ]);
});

test('buildSessions with onlyBooked: a regular with none of its hours on Ticqet is left out', () => {
  const regs = [
    { client: 'RwandAir', facility: 'Multi-Purpose Court', day: 'Monday', start: '17:00', end: '19:00' },
    { client: 'Oxygen 250', facility: 'Multi-Purpose Court', day: 'Monday', start: '19:00', end: '21:00' },
  ];
  const mon = { y: 2026, m: 10, d: 5 };
  const bookings = [bookingFromDoc({ id: 'a', seats: ['17'] }, mon)];
  assert.deepEqual(buildSessions(bookings, regs, mon, 'Multi-Purpose Court', { onlyBooked: true }), [
    { startHour: 17, endHour: 19, client: 'RwandAir' }, // part blocked: still shown whole
  ]);
  // Ticqet not read for the date: the list is all there is.
  assert.equal(buildSessions([], regs, mon, 'Multi-Purpose Court').length, 2);
  assert.equal(buildSessions([], regs, mon, 'Multi-Purpose Court', { onlyBooked: true }).length, 0);
});

test('regularsOverlapping finds partial overlaps', () => {
  const b = bookingFromDoc({ id: 'x', seats: ['18', '19'] }, TUE);
  assert.deepEqual(regularsOverlapping(b, REGS, TUE, 'Multi-Purpose Court').map((r) => r.client), ['MTN']);
});

test('teams who book when coming are never listed as open', () => {
  const r = [{ client: 'Horizon', facility: 'Multi-Purpose Court', day: 'Friday', start: '15:00', end: '17:00', kind: 'on-request' }];
  const FRI = { y: 2026, m: 10, d: 9 };
  assert.deepEqual(lapsedRegularHours(r, FRI, 'Multi-Purpose Court', new Set()), []);
  assert.equal(planForDate(r, FRI, 'Multi-Purpose Court').windows[0].kind, 'on-request');
  // Moved for a day, or an extra session at another facility: still books when coming.
  const moved = [{ date: '2026-10-09', client: 'Horizon', kind: 'moved', startHour: 18, endHour: 20, reason: 'Event' }];
  assert.deepEqual(lapsedRegularHours(r, FRI, 'Multi-Purpose Court', new Set(), moved), []);
  const extra = [{ date: '2026-10-09', facility: '5-a-side Pitch A', client: 'Horizon', kind: 'moved', startHour: 18, endHour: 20, reason: 'Event' }];
  assert.equal(planForDate(r, FRI, '5-a-side Pitch A', extra).windows[0].kind, 'on-request');
  assert.deepEqual(lapsedRegularHours(r, FRI, '5-a-side Pitch A', new Set(), extra), []);
  // A row without a kind is read from its Type; Monthly teams are still listed.
  assert.equal(planForDate([{ ...r[0], kind: undefined, type: 'Books when coming' }], FRI, 'Multi-Purpose Court').windows[0].kind, 'on-request');
  assert.equal(lapsedRegularHours([{ ...r[0], kind: undefined, type: 'Monthly' }], FRI, 'Multi-Purpose Court', new Set()).length, 1);
});
