// All the message wording lives here, in one place, so it is easy to review and
// change. Messages use plain characters only (no emoji, no special dashes or
// quotes) so each one stays within a single 160-character SMS where possible.
//
// Every message is several short lines. The first line is always
// "ZARIA COURT: <title>". The WhatsApp sender turns that first line into the
// bold title of the template and joins the other lines with " | "; the email
// sender makes "<title>: <first detail line>" the subject.
//
// Several facilities are watched (the Multi-Purpose Court and the 5-a-side
// pitches), so every booking line starts with the facility's name.

import { shortDate, formatRange, compactRange, spacedRange, clockLabel, clockLabelMinutes, joinNames, dayFromIso, hhmmToMinutes } from './time.js';
import { rangesText } from './bookings.js';
import { carFreeExtra } from './changes.js';

export const HEAD = 'ZARIA COURT';

const plural = (n, one, many) => (n === 1 ? one : many);
const hrsText = (n) => `${n} ${plural(n, 'hr', 'hrs')}`;
const dayText = (date) => shortDate(date.y, date.m, date.d);
const possessive = (name) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);
const noDot = (s) => String(s).replace(/[.\s]+$/, '');

// "8:00-11:00 AM" from minutes since midnight (whole hours read best).
export function minuteSpan(startMin, endMin) {
  if (startMin % 60 === 0 && endMin % 60 === 0) return formatRange(startMin / 60, endMin / 60);
  return `${clockLabelMinutes(startMin)}-${clockLabelMinutes(endMin)}`;
}

// What a schedule change did to a session: " - moved from 8:00-10:00 AM (Car-free day)".
function changeNote(s) {
  const c = s.change;
  if (!c) return '';
  const why = c.reason ? ` (${noDot(c.reason)})` : '';
  if (c.kind === 'moved' && s.off) return ` - moved to ${formatRange(c.to.startHour, c.to.endHour)}${why}`;
  if (c.kind === 'moved') {
    return c.from && c.from.length
      ? ` - moved from ${c.from.map((r) => formatRange(r.startHour, r.endHour)).join(' + ')}${why}`
      : ` - extra session${why}`;
  }
  if (c.kind === 'cancelled') return ` - NOT PLAYING${why}`;
  if (c.kind === 'note' && c.reason) return ` - note: ${noDot(c.reason)}`;
  return '';
}

// Who a session is for, in full ("Inspire Stars (regular client)").
function who(s) {
  if (s.event) return 'event / setup';
  return `${s.client ? `${s.client} (regular client)` : 'Ticqet booking'}${changeNote(s)}`;
}

// " - during Umuganda" / " - during car-free day" for a session inside such hours.
// `marks` = [{ name, start, end }] in minutes.
function duringNote(s, marks) {
  const hit = marks.filter((m) => m && s.startHour * 60 < m.end && s.endHour * 60 > m.start);
  return hit.length ? ` - during ${joinNames(hit.map((m) => m.name))}` : '';
}

// One line of a schedule: "6:00-8:00 PM Inspire Stars (regular)".
function scheduleLine(s, marks = []) {
  const range = formatRange(s.startHour, s.endHour);
  if (s.event) return `${range} Event / setup`;
  if (s.off) return `${range} ${s.client}${changeNote(s)}`;
  return `${range} ${s.client ? `${s.client} (regular)` : 'Ticqet booking'}${changeNote(s)}${duringNote(s, marks)}`;
}

// The same, very short, for the weekly overview: "6-8PM Inspire Stars".
function weekItem(s) {
  const range = compactRange(s.startHour, s.endHour);
  if (s.event) return `${range} Event`;
  if (s.off) return `${range} ${s.client} ${s.change && s.change.kind === 'moved' ? 'moved' : 'not playing'}`;
  return `${range} ${s.client || 'Ticqet'}${s.change && s.change.kind === 'moved' ? ' (moved)' : ''}`;
}

// ---------- team alerts ----------

// "Multi-Purpose Court, tomorrow 9:00-11:00 PM (2 hrs)" for today or tomorrow
// (`when`), else "Multi-Purpose Court, Thu 8 Oct, 9:00-11:00 PM (2 hrs)".
function whereWhen(facility, booking, when) {
  return when
    ? `${facility}, ${when} ${rangesText(booking.ranges)}`
    : `${facility}, ${dayText(booking.date)}, ${rangesText(booking.ranges)}`;
}

// A new online booking on Ticqet. `when` = 'today' / 'tomorrow' / null.
export function newBooking(booking, facility = booking.facility, when = null) {
  return [
    `${HEAD}: Online booking`,
    whereWhen(facility, booking, when),
  ].join('\n');
}

// Several new bookings arrived at once (e.g. the agent was offline for a while,
// or someone booked many dates in one go). One message instead of many.
// Each booking carries its facility's name.
export function bookingsDigest(bookings, maxLines = 6) {
  const lines = [`${HEAD}: ${bookings.length} new bookings`];
  const sorted = [...bookings].sort((a, b) => dateNum(a.date) - dateNum(b.date) || String(a.facility).localeCompare(String(b.facility)) || a.slots[0] - b.slots[0]);
  for (const b of sorted.slice(0, maxLines)) lines.push(`${b.facility}, ${dayText(b.date)}, ${rangesText(b.ranges)}`);
  if (sorted.length > maxLines) lines.push(`+${sorted.length - maxLines} more - see the daily update.`);
  return lines.join('\n');
}

// A booking that disappeared (cancelled / freed up). `regular` is the client's
// name when the freed hours were a regular client's block.
export function cancelledBooking(booking, facility = booking.facility, regular = null, when = null) {
  const whose = regular ? ` (was ${possessive(regular)} regular slot)` : '';
  return [
    `${HEAD}: Booking cancelled`,
    `${whereWhen(facility, booking, when)} is now FREE${whose}.`,
  ].join('\n');
}

// A booking whose hours changed.
export function changedBooking(before, after, facility = after.facility, when = null) {
  return [
    `${HEAD}: Booking changed`,
    `${facility}, ${when || dayText(after.date)}: was ${rangesText(before.ranges)}, now ${rangesText(after.ranges)}.`,
  ].join('\n');
}

// One compact line per alert for the morning update: held by quiet hours, or
// for a date after tomorrow. Always with the date.
export function overnightLine(type, booking, after = null) {
  const at = `${booking.facility}, ${dayText(booking.date)}`;
  if (type === 'new' || type === 'digest') return `Online booking: ${at}, ${rangesText(booking.ranges)}`;
  if (type === 'cancelled') return `Cancelled: ${at}, ${rangesText(booking.ranges)} (now free)`;
  if (type === 'changed') return `Changed: ${at}, now ${rangesText(after.ranges)}`;
  if (type === 'event') return `Event booked: ${at}, ${rangesText(booking.ranges)}`;
  return `${type}: ${at}`;
}

// Stand-alone message for overnight alerts when no morning update is going out.
export function overnightUpdates(lines) {
  return [`${HEAD}: Overnight updates`, ...lines].join('\n');
}

// ---------- events ----------

// A team to call because of an event: "7:00-9:00 PM Oxygen 250 (regular)".
function teamLine(t) {
  const name = t.client ? `${t.client} (regular)` : 'Ticqet booking';
  return `${formatRange(t.startHour, t.endHour)} ${name}${t.displaced ? ' - their usual hours are inside the event booking' : changeNote(t)}`;
}

// The day before (or the morning of) an event or event setup: the facility is
// not available, so the teams booked there that day need a call.
// `ranges` = the event's hours; `teams` = [{ startHour, endHour, client, displaced? }].
export function eventDay({ facility, date, when, ranges, teams }) {
  const lines = [
    `${HEAD}: Event ${when}, ${dayText(date)}`,
    `${facility}: booked ${rangesText(ranges)} for an event or setup.`,
  ];
  if (teams.length) {
    lines.push(`Please call these teams - ${facility} is not available ${when}:`);
    for (const t of teams) lines.push(teamLine(t));
  } else {
    lines.push(`No other team is booked at ${facility} ${when === 'today' ? 'today' : 'that day'}.`);
  }
  return lines.join('\n');
}

// A new Ticqet booking long enough to be an event or setup. `when` is 'today',
// 'tomorrow' or null (later).
export function eventBooked({ booking, facility = booking.facility, when, teams }) {
  const lines = [
    `${HEAD}: ${when ? `Event booked for ${when}` : 'Event booked'}`,
    `${facility}, ${dayText(booking.date)}, ${rangesText(booking.ranges)}: an event or setup.`,
  ];
  if (!teams.length) lines.push(`No other team is booked at ${facility} that day.`);
  else {
    lines.push(when
      ? `Please call these teams - ${facility} is not available ${when}:`
      : `Teams also booked at ${facility} that day (a reminder to call them comes the day before):`);
    for (const t of teams) lines.push(teamLine(t));
  }
  return lines.join('\n');
}

// The morning of an event day, to the people who open the facilities: ONE
// message instead of reminders before every part of the event booking.
// `readyBy` = minutes since midnight; `started` = the event is already on.
export function eventToday({ facility, date, ranges, readyBy, started = false }) {
  const hours = ranges.map((r) => formatRange(r.startHour, r.endHour)).join(' and ');
  return [
    `${HEAD}: Event today, ${dayText(date)}`,
    `${facility} is booked ${hours} for an event or setup.`,
    started ? 'It has started - please make sure it is open.' : `Please open it by ${clockLabelMinutes(readyBy)}.`,
  ].join('\n');
}

// ---------- attendant messages ----------

// Reminder before sessions. `items` = the sessions starting at the same time,
// each { facility, startHour, endHour, client, event?, change? } (one item is
// the usual case). `minutesBefore` is one of the configured reminder times;
// `isFirst` is true for the earliest (e.g. 60 min) reminder. `readyByMinutes`
// is the clock time (minutes since midnight) to be ready by - start time minus
// the last reminder, e.g. 2:45 PM for 3 PM.
export function reminder(items, minutesBefore, isFirst, readyByMinutes) {
  const list = Array.isArray(items) ? items : [items];
  const one = list.length === 1;
  const it = one ? 'it' : 'them';
  const events = list.every((s) => s.event);
  const head = isFirst ? `${HEAD}: Reminder` : `${HEAD}: Starts in ${minutesBefore} min`;
  const lines = [head];
  if (one) {
    const s = list[0];
    lines.push(`${s.facility}, ${isFirst ? 'today ' : ''}${formatRange(s.startHour, s.endHour)}: ${who(s)}.`);
  } else {
    lines.push(`${isFirst ? 'Today ' : ''}${clockLabel(list[0].startHour)}: ${joinNames(list.map((s) => s.facility))}.`);
    for (const s of list) lines.push(`${s.facility}, ${formatRange(s.startHour, s.endHour)}: ${who(s)}.`);
  }
  if (isFirst) {
    const by = clockLabelMinutes(readyByMinutes);
    lines.push(events ? `Please open ${it} by ${by}.` : `Please open ${it} and have balls ready by ${by}.`);
  } else {
    lines.push(events
      ? `The event or setup team is arriving. ${one ? 'It' : 'They'} should be open.`
      : `Players are arriving. ${one ? 'It' : 'They'} should be open, with balls ready.`);
  }
  return lines.join('\n');
}

// A booking made less than an hour before it starts (or after it started).
// Attendants get this one message instead of their usual reminder. A regular
// team's booking names the team (`client`).
export function lastMinute(session, facility, minutesToStart) {
  const range = formatRange(session.startHour, session.endHour);
  const team = session.client ? `: ${session.client} (regular client)` : '';
  const action = minutesToStart <= 0
    ? 'It has already started - please open it now.'
    : `Starts in ${minutesToStart} min. Please open it and have balls ready.`;
  return [
    `${HEAD}: Booking starting soon`,
    `${facility}, today ${range}${team}, just booked on Ticqet.`,
    action,
  ].join('\n');
}

// ---------- summaries ----------

// Today's schedule (daily update). `sections` = one per facility:
// [{ name, sessions: [{ startHour, endHour, client|null, event?, off?, change? }] }].
// With one facility the layout is: name, sessions, total. With several, each
// facility is a heading with its hours.
// `umuganda` = { start, end } in minutes, on Umuganda days; `carFree` the same
// on a car-free day (a section's own `carFree` = only at that facility).
// `notes` = lines from the Schedule Changes tab.
export function dailyUpdate(date, sections, { overnight = [], dataOk = true, notes = [], umuganda = null, carFree = null } = {}) {
  const lines = [`${HEAD}: Today, ${dayText(date)}`];
  if (umuganda) lines.push(`Umuganda today, ${minuteSpan(umuganda.start, umuganda.end)}.`);
  if (carFree) lines.push(`Car-free day today, ${minuteSpan(carFree.start, carFree.end)}.`);
  const single = sections.length === 1;
  let total = 0;
  for (const sec of sections) {
    const hrs = sec.sessions.filter((s) => !s.off).reduce((n, s) => n + (s.endHour - s.startHour), 0);
    total += hrs;
    if (single) {
      lines.push(sec.name);
      if (!sec.sessions.length) lines.push('No bookings yet.');
    } else {
      lines.push(sec.sessions.length ? `${sec.name} (${hrsText(hrs)}):` : `${sec.name}: no bookings yet.`);
    }
    const marks = [
      umuganda && { name: 'Umuganda', ...umuganda },
      (sec.carFree !== undefined ? sec.carFree : carFree) && { name: 'car-free day', ...(sec.carFree !== undefined ? sec.carFree : carFree) },
    ].filter(Boolean);
    for (const s of sec.sessions) lines.push(scheduleLine(s, marks));
  }
  if (single && sections[0].sessions.length) lines.push(`Total booked: ${hrsText(total)}`);
  if (notes.length) lines.push('Notes:', ...notes);
  if (!dataOk) lines.push('(Ticqet could not be read - this list may be incomplete.)');
  if (overnight.length) lines.push('New since yesterday:', ...overnight);
  return lines.join('\n');
}

// The week ahead (weekly overview). `sections` = one per facility:
// [{ name, days: [{ label: "Mon", sessions: [...], umuganda?, carFree? }] }].
export function weeklyOverview(rangeText, sections, { overnight = [], dataOk = true } = {}) {
  const lines = [`${HEAD}: Week of ${rangeText}`];
  const single = sections.length === 1;
  let grand = 0;
  let anything = false;
  for (const sec of sections) {
    let total = 0;
    const empty = [];
    const body = [];
    for (const day of sec.days) {
      if (!day.sessions.length) {
        empty.push(day.label);
        continue;
      }
      for (const s of day.sessions) if (!s.off) total += s.endHour - s.startHour;
      const marks = [
        day.umuganda && `Umuganda ${minuteSpan(day.umuganda.start, day.umuganda.end)}`,
        day.carFree && `Car-free day ${minuteSpan(day.carFree.start, day.carFree.end)}`,
      ].filter(Boolean);
      const label = marks.length ? `${day.label} (${marks.join(', ')})` : day.label;
      body.push(`${label} ${day.sessions.map(weekItem).join(', ')}`);
    }
    grand += total;
    if (body.length) anything = true;
    if (single) {
      lines.push(sec.name);
      if (!body.length) {
        lines.push('No bookings yet.');
        continue;
      }
    } else {
      lines.push(body.length ? `${sec.name} (${hrsText(total)}):` : `${sec.name}: no bookings yet.`);
      if (!body.length) continue;
    }
    lines.push(...body);
    if (empty.length) lines.push(`${empty.join(', ')}: none yet`);
  }
  if (single && anything) lines.push(`Total: ${hrsText(grand)}`);
  if (!dataOk) lines.push('(Ticqet could not be read - this list may be incomplete.)');
  if (overnight.length) lines.push('New since yesterday:', ...overnight);
  return lines.join('\n');
}

// "Court" for "Multi-Purpose Court", "Pitch A" for "5-a-side Pitch A".
const shortName = (name) => String(name).replace(/^(5-a-side|Multi-Purpose)\s+/i, '');

// "7-10 AM" from minutes since midnight; "7:30 AM-10:00 AM" when not whole hours.
function spacedSpan(startMin, endMin) {
  if (startMin % 60 === 0 && endMin % 60 === 0) return spacedRange(startMin / 60, endMin / 60);
  return `${clockLabelMinutes(startMin)}-${clockLabelMinutes(endMin)}`;
}

// "Wed 2 - Tue 8 Dec", or "Mon 28 Dec - Sun 3 Jan" across months.
function weekRange(a, b) {
  const first = dayText(a);
  return a.y === b.y && a.m === b.m ? `${first.split(' ').slice(0, 2).join(' ')} - ${dayText(b)}` : `${first} - ${dayText(b)}`;
}

const hourLabel = (h) => `${h % 12 || 12} ${h % 24 < 12 ? 'AM' : 'PM'}`;
const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Hours still free to offer clients (for the people who take their calls), for
// the week ahead. `sections` = one per facility: [{ name, days: [{ date, free,
// carFree?, umuganda? }] }], `free` = [{ startHour, endHour }] or null (Ticqet
// not read for that date). `open`/`close` = the opening hours; `asOf` = the
// time it was made. Returns { text, html }: the text day by day (the email's
// text part, the Preview tab), and the timetable for the email - one grid per
// facility, hours down the side, days across, "Free" in every free hour.
export function freeSlots(sections, { open, close, asOf }) {
  const days = sections[0].days;
  const range = weekRange(days[0].date, days[days.length - 1].date);
  const hours = spacedRange(open, close);
  const freeText = (free) => {
    if (!free) return 'not read - check Ticqet';
    return free.length ? free.map((r) => spacedRange(r.startHour, r.endHour)).join(', ') : 'full';
  };

  const notes = [];
  days.forEach((d, i) => {
    const label = dayText(d.date);
    const carFree = [...new Set(sections.map((s) => s.days[i].carFree).filter(Boolean).map((c) => spacedSpan(c.start, c.end)))];
    for (const span of carFree) notes.push(`${label}: car-free day ${span}.`);
    const u = sections.map((s) => s.days[i].umuganda).find(Boolean);
    if (u) notes.push(`${label}: Umuganda ${spacedSpan(u.start, u.end)}.`);
    if (sections.some((s) => !s.days[i].free)) notes.push(`${label}: not read from Ticqet - check Ticqet.`);
  });
  const asOfLine = `As of ${asOf}. Check Ticqet before you confirm a time: it may have been booked since.`;

  const text = [`${HEAD}: Free slots this week`, `${range}, open ${hours}`];
  days.forEach((d, i) => {
    text.push(i === 0 ? `Today, ${dayText(d.date)}` : dayText(d.date));
    for (const sec of sections) text.push(`${shortName(sec.name)}: ${freeText(sec.days[i].free)}`);
  });
  text.push(...notes, asOfLine);

  // Inline styles only (email apps drop style sheets).
  const NAVY = '#093254';
  const GREY = '#5b6475';
  const cell = 'height:17px;padding:0;border:1px solid #ffffff;text-align:center;font-size:10px;';
  const html = [
    '<div style="max-width:400px">',
    `<p style="margin:0 0 4px;font-size:14px;color:${GREY}">${escHtml(range)} &middot; open ${escHtml(hours)}</p>`,
    `<p style="margin:0 0 8px;font-size:13px;color:${GREY}">Free = you can offer it. Grey = booked, a regular team's hours, or Umuganda.</p>`,
  ];
  for (const sec of sections) {
    html.push(`<p style="margin:14px 0 4px;font-size:15px;font-weight:bold;color:${NAVY}">${escHtml(sec.name)}</p>`);
    html.push('<table style="border-collapse:collapse;width:100%;table-layout:fixed">');
    const head = sec.days.map((d, i) => `<th style="padding:2px 0;font-size:10.5px;font-weight:bold;color:${NAVY};text-align:center">${i === 0 ? 'Today' : dayText(d.date).split(' ')[0]}<br><span style="color:${GREY}">${d.date.d}</span></th>`);
    html.push(`<tr><th style="width:40px"></th>${head.join('')}</tr>`);
    for (let h = open; h < close; h++) {
      const cells = sec.days.map((d) => {
        if (!d.free) return `<td style="${cell}background:#e3e6eb;color:${GREY}">?</td>`;
        return d.free.some((r) => h >= r.startHour && h < r.endHour)
          ? `<td style="${cell}background:#c8e6c9;color:#1b5e20;font-weight:bold">Free</td>`
          : `<td style="${cell}background:#e3e6eb"></td>`;
      });
      html.push(`<tr><td style="width:40px;padding:0 4px 0 0;font-size:10px;color:${GREY};text-align:right;white-space:nowrap">${hourLabel(h)}</td>${cells.join('')}</tr>`);
    }
    html.push('</table>');
  }
  for (const line of [...notes, asOfLine]) html.push(`<p style="margin:8px 0 0;font-size:13px;color:${GREY}">${escHtml(line)}</p>`);
  html.push('</div>');
  return { text: text.join('\n'), html: html.join('\n') };
}

// ---------- the weekly report for finance ----------

const sameText = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const byName = (a, b) => String(a).toLowerCase().localeCompare(String(b).toLowerCase());
// "Tue 8": the day of a date in the report's week (the heading gives the month).
const weekDay = (d) => dayText(d).split(' ').slice(0, 2).join(' ');

// Where a Played time ("7-9 PM", "10 AM-12 PM") starts, in minutes, for
// sorting; a time typed some other way sorts last.
function startOfTime(t) {
  const s = String(t);
  const m = s.match(/^\s*(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?/i);
  if (!m) return Infinity;
  const mer = (m[3] || (s.match(/AM|PM/i) || ['AM'])[0]).toUpperCase();
  return ((Number(m[1]) % 12) + (mer === 'PM' ? 12 : 0)) * 60 + Number(m[2] || 0);
}

// The Monday report of the regular teams who played, from the Played rows
// (`rows`: the Yes rows of the week). `quiet`: teams with a usual session that
// week and no Yes row. `unrecorded`: dates with no Played row, each with the
// `teams` who usually play then. `facilities`: the watched names, in the order
// the lines go.
export function weeklyReport({ from, to, rows, quiet = [], unrecorded = [], facilities = [] }) {
  const lines = [`${HEAD}: Regular teams who played: ${weekRange(from, to)}`];
  const teams = new Map(); // name in lower case -> { name, rows }
  for (const r of [...rows].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const k = String(r.client).trim().toLowerCase();
    if (!teams.has(k)) teams.set(k, { name: String(r.client).trim(), rows: [] });
    teams.get(k).rows.push(r);
  }
  const order = (name) => {
    const i = facilities.findIndex((f) => sameText(f, name));
    return i < 0 ? facilities.length : i;
  };
  const round = (n) => Math.round(n * 100) / 100;
  let sessions = 0;
  let hours = 0;
  for (const t of [...teams.values()].sort((a, b) => byName(a.name, b.name))) {
    const h = t.rows.reduce((sum, r) => sum + (Number(r.hours) || 0), 0);
    sessions += t.rows.length;
    hours += h;
    lines.push(`${t.name}: ${t.rows.length} ${plural(t.rows.length, 'session', 'sessions')}, ${hrsText(round(h))}`);
    const groups = new Map(); // facility|time -> { facility, time, dates }
    for (const r of t.rows) {
      const k = `${String(r.facility).trim().toLowerCase()}|${r.time}`;
      if (!groups.has(k)) groups.set(k, { facility: String(r.facility).trim(), time: String(r.time).trim(), dates: [] });
      groups.get(k).dates.push(r.date);
    }
    const sorted = [...groups.values()].sort((a, b) => order(a.facility) - order(b.facility) || byName(a.facility, b.facility)
      || startOfTime(a.time) - startOfTime(b.time) || byName(a.time, b.time));
    for (const g of sorted) lines.push(`${g.facility}  ${g.dates.map((d) => weekDay(dayFromIso(d))).join(', ')}  ${g.time}`);
  }
  if (quiet.length) lines.push(`No sessions booked this week: ${[...quiet].sort(byName).join(', ')}`);
  const withTeams = (d) => {
    const teams = (d.teams || []).filter((t, i, all) => all.findIndex((x) => sameText(x, t)) === i).sort(byName);
    return teams.length ? `${weekDay(d)} (${teams.join(', ')})` : weekDay(d);
  };
  if (unrecorded.length) lines.push(`Not recorded: ${[...unrecorded].sort((a, b) => dateNum(a) - dateNum(b)).map(withTeams).join(', ')}`);
  lines.push(`Total: ${teams.size} ${plural(teams.size, 'team', 'teams')}, ${sessions} ${plural(sessions, 'session', 'sessions')}, ${hrsText(round(hours))}`);
  lines.push('From the Played tab. To correct it, change the tab and use Zaria Agent > Send the weekly report again.');
  return lines.join('\n');
}

// ---------- the Regular Clients tab ----------

// The Agent status of a Regular Clients row (convertSheets' regularRows):
// whether the agent uses it, and how. `todayIso` = "YYYY-MM-DD"; `inUse`
// false = the agent is on its last good settings, which do not have this row
// as typed.
export function regularStatus(row, { todayIso, inUse = true }) {
  if (row.problem) return `Problem: ${row.problem} This row is not used until it is fixed.`;
  let text;
  if (!inUse) {
    text = 'Not used yet: a mistake on the Settings, Contacts or Facilities tab (see the Status tab) keeps the agent on its last good settings.';
  } else if (row.until && row.until < todayIso) {
    text = `Ended ${row.until.slice(8, 10)}/${row.until.slice(5, 7)}/${row.until.slice(0, 4)}, so not used. Clear Until to bring them back.`;
  } else if (row.from && row.from > todayIso) {
    const d = dayFromIso(row.from);
    text = `Starts ${dayText(d)} ${d.y}.`;
  } else {
    const when = `${row.day}s ${minuteSpan(hhmmToMinutes(row.start), hhmmToMinutes(row.end))} at ${row.facility}`;
    text = row.kind === 'on-request'
      ? `OK: books when coming - ${when}. Named in the reminders when you book them on Ticqet.`
      : `OK: plays ${when}. Counted in the weekly report.`;
  }
  return text + (row.overlaps || []).map((o) => ` Note: overlaps ${o.client} (${o.day} ${o.start}-${o.end}).`).join('');
}

// ---------- schedule changes (from the admin, via the sheet) ----------

// One row of the Schedule Changes tab, as it is emailed to everyone.
// `c` comes from changes.js (kind, date, client, facility, reason, summary);
// a car-free day also carries `span` ({ start, end } in minutes, from the engine).
export function scheduleChange(c, { updated = false } = {}) {
  const d = dayFromIso(c.date);
  const day = dayText(d);
  const pre = updated ? 'Updated: ' : '';
  if (c.kind === 'notice') return [`${HEAD}: ${pre}Notice for ${day}`, `${c.facility ? `${c.facility}: ` : ''}${c.reason}`].join('\n');
  if (c.kind === 'carfree') {
    const span = c.span || { start: 7 * 60, end: 10 * 60 };
    const extra = carFreeExtra(c.reason);
    return [
      `${HEAD}: ${pre}Car-free day on ${day}`,
      `Kigali car-free day, ${minuteSpan(span.start, span.end)}${c.facility ? ` (${c.facility})` : ''}.`,
      ...(extra ? [`${extra.charAt(0).toUpperCase()}${extra.slice(1)}${/[.!?]$/.test(extra) ? '' : '.'}`] : []),
    ].join('\n');
  }
  if (c.kind === 'note') return [`${HEAD}: ${pre}Note for ${day}`, `${c.client}${c.facility ? ` (${c.facility})` : ''}: ${c.reason}`].join('\n');
  const lines = [`${HEAD}: ${pre}Schedule change, ${day}`, c.summary];
  if (c.reason) lines.push(`Reason: ${noDot(c.reason)}.`);
  return lines.join('\n');
}

// A car-free day is coming (the admin wrote it on the Schedule Changes tab):
// sessions booked during its hours. Same shape as the Umuganda heads-up.
export function carFreeHeadsUp(date, span, items) {
  return [
    `${HEAD}: Car-free day on ${dayText(date)}`,
    `Car-free day is ${minuteSpan(span.start, span.end)}. Booked during it:`,
    ...items.map(headsUpLine),
    'If they move or will not play, add a row on the Schedule Changes tab and tick Email everyone.',
  ].join('\n');
}

function headsUpLine(s) {
  return `${s.facility}: ${formatRange(s.startHour, s.endHour)} ${s.client ? `${s.client} (regular)` : 'Ticqet booking'}`;
}

// ---------- admin messages ----------

// A Ticqet booking landed in a regular client's usual slot. Either Zaria blocked
// it for the regular (fine) or an online customer booked it (double-booking).
// `items` = [{ booking, client, inside }], each booking with its facility.
export function regularSlotCheck(items, maxLines = 5) {
  if (items.length === 1) {
    const { booking, client, inside } = items[0];
    const where = inside ? `in ${possessive(client)} usual slot` : `overlapping ${possessive(client)} usual slot`;
    return [
      `${HEAD}: Check booking`,
      `${booking.facility}: Ticqet booking ${where}, ${dayText(booking.date)} ${rangesText(booking.ranges)}.`,
      `If Zaria blocked it for ${client}, ignore this. If not, it may be double-booked.`,
    ].join('\n');
  }
  const sorted = [...items].sort((a, b) => dateNum(a.booking.date) - dateNum(b.booking.date));
  const lines = [
    `${HEAD}: Check bookings`,
    `${items.length} Ticqet bookings in regular clients' usual slots:`,
  ];
  for (const { booking, client } of sorted.slice(0, maxLines)) {
    const r = booking.ranges[0];
    lines.push(`${dayText(booking.date)} ${compactRange(r.startHour, booking.ranges[booking.ranges.length - 1].endHour)} ${booking.facility} (${client})`);
  }
  if (sorted.length > maxLines) lines.push(`+${sorted.length - maxLines} more.`);
  lines.push('If Zaria blocked these for the regulars, ignore this. If not, they may be double-booked.');
  return lines.join('\n');
}

// Many bookings vanished at once - more likely a Ticqet glitch or change than
// real cancellations, so the team is not alerted.
export function massRemoval(bookings) {
  const dates = [...bookings].sort((a, b) => dateNum(a.date) - dateNum(b.date));
  const first = dayText(dates[0].date);
  const last = dayText(dates[dates.length - 1].date);
  const span = first === last ? first : `${first} - ${last}`;
  const places = joinNames([...new Set(bookings.map((b) => b.facility))]);
  return [
    `${HEAD}: Agent check`,
    `${bookings.length} bookings disappeared from Ticqet at once (${span}), at ${places}.`,
    'Team NOT alerted. Please check Ticqet. If Zaria removed them, nothing to do.',
  ].join('\n');
}

// The agent could not read Ticqet for a while. `what` names the facilities
// that failed, when only some did.
export function technicalAlert(minutes, what = '') {
  return [
    `${HEAD}: Agent alert`,
    `Could not read Ticqet bookings${what ? ` (${what})` : ''} for ${minutes} min.`,
    'Alerts may be delayed. Please check the agent (Status tab).',
  ].join('\n');
}

// Ticqet is readable again after a technical alert.
export function technicalRecovered(minutesDown) {
  return [
    `${HEAD}: Agent back to normal`,
    `Ticqet can be read again (after about ${minutesDown} min).`,
    'Any bookings made meanwhile are being alerted now.',
  ].join('\n');
}

// The daily message limit was reached - a safety stop against runaway costs.
export function sendCapReached(cap) {
  return [
    `${HEAD}: Agent paused`,
    `Daily message limit of ${cap} reached. Team messages are paused until tomorrow.`,
    'Please check the agent log for what caused it.',
  ].join('\n');
}

// Booking alerts stop early, so the rest of the day's messages stay free for
// reminders and updates.
export function alertsPaused(sent, cap) {
  return [
    `${HEAD}: Booking alerts paused`,
    `${sent} messages sent today. New-booking alerts are paused until tomorrow, so the rest of today's limit (${cap}) stays free for reminders and updates.`,
    'Every booking is still logged and shows in the daily update.',
  ].join('\n');
}

// Held admin notes from the night, as one morning message.
export function adminOvernight(lines) {
  return [`${HEAD}: Overnight checks`, ...lines].join('\n');
}

// The admin's one email each morning, after the morning update. Only the
// sections with something in them; null when there is nothing to say.
//   overnight   lines held by quiet hours (checks, mass removal, Ticqet back)
//   blocks      [{ facility, date: iso, startHour, endHour, client }]: exact
//               blocks, for later dates, of slots listed as open
//   open        [{ day, facility, client, range, hidden }]: regular hours not
//               booked on Ticqet (hidden = nothing booked, left out for the team)
//   renewals    [{ client, until, daysLeft, hours }]
//   umuganda    { date, span: { start, end }, items: [session] } or null
//   rowProblems [{ row, client, problem }]: Regular Clients rows to fix
export function adminNotes({ overnight = [], blocks = [], open = [], renewals = [], umuganda = null, rowProblems = [] } = {}) {
  const lines = [`${HEAD}: Admin notes`];
  if (overnight.length) lines.push('Overnight:', ...overnight);
  if (blocks.length) {
    lines.push('Check these were your blocks:');
    for (const b of blocks) lines.push(`${b.facility}, ${dayText(dayFromIso(b.date))}, ${formatRange(b.startHour, b.endHour)}: ${b.client}`);
  }
  if (open.length) {
    lines.push('Regular hours not booked on Ticqet:');
    const byDay = new Map();
    for (const it of open) {
      const k = dateNum(it.day);
      if (!byDay.has(k)) byDay.set(k, { day: it.day, parts: [] });
      byDay.get(k).parts.push(`${it.facility} ${compactRange(it.range.startHour, it.range.endHour)} ${it.client}${it.hidden ? '' : ' (rest booked)'}`);
    }
    for (const [, v] of [...byDay].sort((a, b) => a[0] - b[0])) lines.push(`${dayText(v.day)}: ${v.parts.join('; ')}`);
  }
  if (renewals.length) {
    lines.push('Renewals due:');
    const when = (n) => (n === 0 ? 'today' : `in ${n} ${plural(n, 'day', 'days')}`);
    const byDate = new Map();
    for (const it of [...renewals].sort((a, b) => dateNum(a.until) - dateNum(b.until) || a.client.localeCompare(b.client))) {
      const k = dateNum(it.until);
      if (!byDate.has(k)) byDate.set(k, { it, list: [] });
      byDate.get(k).list.push(it);
    }
    for (const { it, list } of byDate.values()) {
      lines.push(`Ending ${dayText(it.until)} (${when(it.daysLeft)}):`);
      for (const x of list) lines.push(`${x.client} - ${x.hours}`);
    }
  }
  if (umuganda && umuganda.items.length) {
    lines.push(`Umuganda on ${dayText(umuganda.date)}, ${minuteSpan(umuganda.span.start, umuganda.span.end)}:`);
    lines.push(...umuganda.items.map(headsUpLine));
  }
  if (rowProblems.length) {
    lines.push('Regular Clients rows to fix:');
    for (const p of rowProblems) lines.push(`Row ${p.row}${p.client ? ` (${p.client})` : ''}: ${p.problem}`);
  }
  return lines.length > 1 ? lines.join('\n') : null;
}

// The setup sheet has a mistake. The agent keeps the last good settings.
export function configProblem(errors, maxLines = 5) {
  return [
    `${HEAD}: Settings problem`,
    ...errors.slice(0, maxLines),
    ...(errors.length > maxLines ? [`+${errors.length - maxLines} more.`] : []),
    'Alerts continue with the last good settings until this is fixed in the sheet.',
  ].join('\n');
}

// ---------- setup ----------

// " on WhatsApp", " on SMS", " by email" - and nothing in preview.
const via = (channelName) => {
  if (channelName === 'email') return ' by email';
  return channelName && channelName !== 'preview' ? ` on ${channelName}` : '';
};

// Sent once to everyone when the agent first goes live on a channel.
// `facilities` = the watched facilities' names (or one name).
export function welcome({ channelName, facilities, courtName, dailyTime, adminName }) {
  const names = joinNames([].concat(facilities || courtName || []));
  return [
    `${HEAD}: Booking alerts are on`,
    `You will now get ${names} alerts${via(channelName)}: new Ticqet bookings, a daily update at ${dailyTime}, and reminders for attendants.`,
    `This is a trial. Tell ${adminName} if anything is wrong or missing.`,
  ].join('\n');
}

// Once, to everyone, when this version starts: what changed in the emails.
export function whatsNew({ confirmMinutes = 5, instantAlertDays = 2, reminderMinutes = [60], adminName = 'the admin' } = {}) {
  const lines = [`${HEAD}: Booking emails have changed`];
  if (confirmMinutes > 0) {
    lines.push(`A new booking is now emailed only after it has stayed on Ticqet for ${confirmMinutes} ${plural(confirmMinutes, 'minute', 'minutes')}, so you will no longer get "new booking" and then "cancelled".`);
  }
  const which = instantAlertDays <= 1 ? 'today' : instantAlertDays === 2 ? 'today and tomorrow' : `the next ${instantAlertDays} days`;
  lines.push(`Only bookings for ${which} are emailed straight away; later ones are in the morning update.`);
  const mins = [...reminderMinutes];
  if (!mins.length) lines.push('Regular teams are named in the daily update.');
  else if (mins.length === 1) lines.push(`Regular teams are named in the daily update and the reminders, and attendants get one reminder, ${mins[0]} minutes before.`);
  else lines.push(`Regular teams are named in the daily update and the reminders, and attendants get reminders ${joinNames(mins.map(String))} minutes before.`);
  lines.push('The free slots email is now a timetable.');
  lines.push(`Tell ${adminName} if anything looks wrong.`);
  return lines.join('\n');
}

// Sent once to everyone when facilities are added to an agent already running.
export function facilitiesAdded(names) {
  const list = joinNames(names);
  return [
    `${HEAD}: Now also watching ${list}`,
    `From now on, the booking alerts also cover ${list}: new Ticqet bookings, the daily update and reminders before sessions.`,
    `Bookings already on Ticqet for ${names.length === 1 ? 'it' : 'them'} were noted quietly, not announced one by one.`,
  ].join('\n');
}

// Used by `npm run send-test` to check that a phone can be reached.
export function testMessage(channelName) {
  return [
    `${HEAD}: Test message`,
    `If you can read this, the booking agent can reach you${via(channelName)}.`,
  ].join('\n');
}

// ---------- helpers ----------

function dateNum(d) {
  return d.y * 10000 + d.m * 100 + d.d;
}
