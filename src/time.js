// Time helpers. Everything here is deterministic and timezone-explicit so the
// agent behaves the same no matter what timezone the server clock is set to.
//
// Ticqet stores each day's bookings under a string like:
//   "Thursday 01 October 2026"   (weekday, zero-padded day, month, year)
// We must reproduce that string EXACTLY, so we build it from fixed English
// name tables rather than the server's locale.

export const WEEKDAYS = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
];
export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

// The calendar weekday of a given Y/M/D (0 = Sunday). Uses a UTC anchor so it
// never shifts with the server timezone.
export function weekdayOf(y, m, d) {
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// The Ticqet date label for a Y/M/D.
export function ticqetLabel(y, m, d) {
  const dd = String(d).padStart(2, '0');
  return `${WEEKDAYS[weekdayOf(y, m, d)]} ${dd} ${MONTHS[m - 1]} ${y}`;
}

// "Thursday 01 October 2026" -> { y: 2026, m: 10, d: 1, label }, or null.
export function dayFromLabel(label) {
  const m = String(label).match(/^[A-Za-z]+ (\d{1,2}) ([A-Za-z]+) (\d{4})$/);
  const month = m ? MONTHS.indexOf(m[2]) + 1 : 0;
  if (!m || !month) return null;
  return { y: Number(m[3]), m: month, d: Number(m[1]), label };
}

// Fixed UTC offsets (minutes), used only if the JavaScript runtime cannot do
// time-zone conversion itself. Rwanda has no daylight saving, so Kigali is
// always UTC+2.
const FIXED_OFFSETS = { 'Africa/Kigali': 120, UTC: 0, 'Etc/UTC': 0 };

export function zoneSupported(timezone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return Object.prototype.hasOwnProperty.call(FIXED_OFFSETS, timezone);
  }
}

// Wall-clock date/time at a fixed offset from UTC.
export function nowAtOffset(offsetMinutes, at = new Date()) {
  const t = new Date(at.getTime() + offsetMinutes * 60000);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), hour: t.getUTCHours(), minute: t.getUTCMinutes() };
}

// The current wall-clock date/time in a given IANA timezone (e.g. Africa/Kigali),
// returned as plain numbers. This is what "today" and "now" mean to the agent.
export function nowInZone(timezone, at = new Date()) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hour12: false,
    }).formatToParts(at);
  } catch (err) {
    if (!Object.prototype.hasOwnProperty.call(FIXED_OFFSETS, timezone)) throw err;
    return nowAtOffset(FIXED_OFFSETS[timezone], at);
  }
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  let hour = get('hour');
  if (hour === 24) hour = 0; // some environments emit 24 for midnight
  return { y: get('year'), m: get('month'), d: get('day'), hour, minute: get('minute') };
}

// Enumerate the next `days` calendar dates starting from a given Y/M/D.
// Returns [{ y, m, d, dow, label }].
export function dateWindow(start, days) {
  const out = [];
  for (let i = 0; i < days; i++) {
    const cur = new Date(Date.UTC(start.y, start.m - 1, start.d + i));
    const y = cur.getUTCFullYear();
    const m = cur.getUTCMonth() + 1;
    const d = cur.getUTCDate();
    out.push({ y, m, d, dow: cur.getUTCDay(), label: ticqetLabel(y, m, d) });
  }
  return out;
}

// The calendar date `n` days after { y, m, d }, with its Ticqet label.
export function addDays(date, n) {
  const t = new Date(Date.UTC(date.y, date.m - 1, date.d + n));
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth() + 1;
  const d = t.getUTCDate();
  return { y, m, d, label: ticqetLabel(y, m, d) };
}

// Is this the last Saturday of its month? In Rwanda that is Umuganda, the
// monthly community work morning.
export function isLastSaturday(y, m, d) {
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return weekdayOf(y, m, d) === 6 && d + 7 > daysInMonth;
}

// "A", "A and B", "A, B and C".
export function joinNames(names) {
  const list = [...names];
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

// "HH:MM" -> minutes since midnight.
export function hhmmToMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

// Minutes since midnight -> "HH:MM" (24h).
export function minutesToHhmm(mins) {
  const h = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// Format a single 24h hour as a 12h clock piece, optionally with the meridiem.
function clock12(hour24, withMeridiem) {
  const mer = hour24 < 12 || hour24 === 24 ? 'AM' : 'PM';
  let h = hour24 % 12;
  if (h === 0) h = 12;
  return withMeridiem ? `${h}:00 ${mer}` : `${h}:00`;
}

// Format a booked range given start hour and (exclusive) end hour, both 24h ints.
// e.g. (17, 19) -> "5:00-7:00 PM";  (11, 13) -> "11:00 AM-1:00 PM".
// Midnight (24) is "AM" but never shares it: (7, 24) -> "7:00 AM-12:00 AM",
// not "7:00-12:00 AM", which reads as a morning booking.
export function formatRange(startHour, endHour) {
  const startMer = startHour < 12 ? 'AM' : 'PM';
  const endMer = endHour < 12 || endHour === 24 ? 'AM' : 'PM';
  if (startMer === endMer && endHour !== 24) {
    return `${clock12(startHour, false)}-${clock12(endHour, true)}`;
  }
  return `${clock12(startHour, true)}-${clock12(endHour, true)}`;
}

// A single clock time, e.g. clockLabel(17) -> "5:00 PM".
export function clockLabel(hour24) {
  const mer = hour24 < 12 || hour24 === 24 ? 'AM' : 'PM';
  let h = hour24 % 12;
  if (h === 0) h = 12;
  return `${h}:00 ${mer}`;
}

// A short weekday+date for message headers, e.g. "Thu 1 Oct".
export function shortDate(y, m, d) {
  const dow = WEEKDAYS[weekdayOf(y, m, d)].slice(0, 3);
  const mon = MONTHS[m - 1].slice(0, 3);
  return `${dow} ${d} ${mon}`;
}

// "YYYY-MM-DD" for a { y, m, d } date. Used for internal keys and log entries.
export function isoDate({ y, m, d }) {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// "YYYY-MM-DD" -> { y, m, d }.
export function dayFromIso(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return { y, m, d };
}

// Whole calendar days from date a to date b (b - a). Both are { y, m, d }.
export function daysBetween(a, b) {
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000);
}

// A clock time from minutes since midnight, e.g. 1005 -> "4:45 PM".
export function clockLabelMinutes(totalMinutes) {
  const mins = ((totalMinutes % 1440) + 1440) % 1440;
  const h24 = Math.floor(mins / 60);
  const mm = String(mins % 60).padStart(2, '0');
  const mer = h24 < 12 ? 'AM' : 'PM';
  let h = h24 % 12;
  if (h === 0) h = 12;
  return `${h}:${mm} ${mer}`;
}

// Very compact range for dense messages, e.g. (17, 19) -> "5-7PM", (10, 12) -> "10AM-12PM".
// "8 AM-5 PM", "8-10 AM", "12 PM-11 PM", "8 AM-12 AM": hours with a space
// before AM/PM (the free slots email). AM/PM is said once only when both ends
// share it, the range reads forward, and it stays within one half of the day
// (so 8 AM to midnight is not "8-12 AM").
export function spacedRange(startHour, endHour) {
  const mer = (h) => (h % 24 < 12 ? 'AM' : 'PM');
  const h12 = (h) => h % 12 || 12;
  const sameHalf = Math.floor(startHour / 12) === Math.floor((endHour - 1) / 12);
  if (mer(startHour) === mer(endHour) && h12(startHour) < h12(endHour) && sameHalf) return `${h12(startHour)}-${h12(endHour)} ${mer(endHour)}`;
  return `${h12(startHour)} ${mer(startHour)}-${h12(endHour)} ${mer(endHour)}`;
}

export function compactRange(startHour, endHour) {
  const mer = (h) => (h < 12 || h === 24 ? 'AM' : 'PM');
  const h12 = (h) => {
    const x = h % 12;
    return x === 0 ? 12 : x;
  };
  if (mer(startHour) === mer(endHour) && endHour !== 24) return `${h12(startHour)}-${h12(endHour)}${mer(endHour)}`;
  return `${h12(startHour)}${mer(startHour)}-${h12(endHour)}${mer(endHour)}`;
}
