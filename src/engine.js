// The brain of the agent. It is deliberately I/O-light: it is handed a "source"
// (live Ticqet data), a "sender", a "clock" and the config, which makes the whole
// thing testable offline with fakes.
//
// Two entry points are called on timers by src/index.js (and once per run by the
// Google Apps Script version):
//   tick()        every ~15 s : notice booking changes and alert on them
//   minuteTick()  every minute: reminders, morning updates, event notices,
//                 schedule changes, held alerts, silence alarm
//
// Several facilities are watched at once (settings.facilities: the
// Multi-Purpose Court and the two 5-a-side pitches). What the agent has seen is
// kept per facility, and every message names the facility it is about.
//
// Who gets what (agreed with Zaria):
//   team        new / cancelled / changed bookings         (held during quiet hours)
//   attendants  reminders before sessions, last-minute bookings (never held);
//               on an event day ONE "event today" message instead of reminders
//               before every part of the event booking
//   summaries   daily update, or the weekly overview on its day
//   freeSlots   each morning, the hours still free to offer clients (7 days)
//   team+admin  event days (one booking of many hours): the day before, with the
//               teams to call because the facility is not available
//   everyone    schedule changes the admin writes on the sheet (car-free day...)
//   admin       possible double-bookings, car-free day heads-up, technical
//               alarms, anything unusual; each morning ONE "Admin notes" email
//               (held checks, open regular slots, renewals, Umuganda, rows to fix)
//   nobody      bookings the admin asked to ignore (made by mistake on Ticqet)

import { log, mask } from './logger.js';
import * as store from './store.js';
import * as fmt from './formatter.js';
import { bookingFromDoc, diffDay, fingerprint, pairReissues, slotsToRanges } from './bookings.js';
import {
  nowInZone, dateWindow, ticqetLabel, hhmmToMinutes, weekdayOf, WEEKDAYS,
  isoDate, dayFromIso, dayFromLabel, daysBetween, shortDate, clockLabelMinutes,
  compactRange, addDays, isLastSaturday, joinNames, formatRange, spacedRange,
} from './time.js';
import { planForDate, windowHolding, lapsedRegularHours, buildSessions, isBookedEnough, baseRegularsForDate } from './regulars.js';
import { recipients, adminName, channelName } from './config.js';
import { sameName } from './facilities.js';

// Admin messages are never blocked by the daily message cap.
const ADMIN_KINDS = new Set([
  'regular-slot-check', 'mass-removal', 'admin-notes',
  'technical', 'technical-recovered', 'send-cap', 'admin-overnight', 'carfree',
  'weekly-report',
]);
// Booking alerts are the first to pause when the day's messages run low, so
// reminders, updates and event notices still go out.
const ALERT_KINDS = new Set(['new-booking', 'bookings-digest', 'cancelled', 'changed', 'overnight']);
// A reminder may go out up to 5 min late (e.g. after a restart). When the agent
// only runs every few minutes, settings.reminderToleranceMinutes widens this.
const REMINDER_TOLERANCE_MIN = 5;
// With one reminder, attendants are asked to be ready this long before the start
// (with two, by the second reminder).
const READY_GAP_MIN = 15;
const MORNING_GRACE_MIN = 180; // send the morning update up to 3 h late, never in the evening
const MORNING_DATA_WAIT_MIN = 15; // wait this long for fresh Ticqet data before the morning update
const UMUGANDA_NOTICE_DAYS = 3; // the admin hears about sessions during Umuganda up to 3 days before
const CAR_FREE_NOTICE_DAYS = 3; // ... and during a car-free day
const FREE_SLOT_DAYS = 7; // the free slots email covers today and the next 6 days
// The one-time "what changed in the emails" message of this version.
const WHATS_NEW_KEY = 'whatsnew|2026-12';

const dateOf = (d) => ({ y: d.y, m: d.m, d: d.d, label: d.label });
const sameDay = (a, b) => a.y === b.y && a.m === b.m && a.d === b.d;
const sameClient = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const sameSlots = (a, b) => String([...a].sort((x, y) => x - y)) === String([...b].sort((x, y) => x - y));

// State saved before the agent watched several facilities belongs to the one
// court it watched then: date-keyed snapshots, "rem|date|hour|min" reminder
// marks and "open|date|client|hour" marks get that court's id.
function upgradeSnapshot(snap, legacyId) {
  const days = (snap && snap.days) || {};
  const keys = Object.keys(days);
  if (keys.length && keys.every((k) => dayFromLabel(k))) return { days: legacyId ? { [legacyId]: days } : {} };
  return { days };
}

function upgradeReminders(set, legacyId) {
  const out = new Set();
  for (const k of set) {
    const p = k.split('|');
    out.add(p[0] === 'rem' && p.length === 4 && legacyId ? `rem|${p[1]}|${legacyId}|${p[2]}|${p[3]}` : k);
  }
  return out;
}

function upgradeJobs(jobs, legacyId) {
  const out = {};
  for (const [k, v] of Object.entries(jobs || {})) {
    const p = k.split('|');
    if (p[0] === 'open' && p.length === 4 && legacyId) out[`open|${p[1]}|${legacyId}|${p[2]}|${p[3]}`] = v;
    else out[k] = v;
  }
  // The facilities everyone has been told about. Unknown on a new install (the
  // welcome will name them all); just the court for an agent from before.
  if (!Array.isArray(out.watching) && out.watching !== null) {
    out.watching = Object.keys(out).length ? (legacyId ? [legacyId] : []) : null;
  }
  return out;
}

export class Engine {
  // source: { get(label, facilityId) -> [record]|undefined, watch?(labels),
  //           probe?(labels), lastContactAt, oldestErrorAt, failing? }
  // sender: { send({ to, text, kind }) -> { ok } }
  // clock:  { now() -> Date }
  constructor({ cfg, source, sender, clock }) {
    this.cfg = cfg;
    this.source = source;
    this.sender = sender;
    this.clock = clock || { now: () => new Date() };

    const legacyId = this.settings.court?.ticqetEventId || null;
    this.snapshot = upgradeSnapshot(store.loadSnapshot(), legacyId); // bookings seen: { days: { facilityId: { label: [booking] } } }
    this.reminders = upgradeReminders(store.loadReminders(), legacyId); // reminder keys already sent
    this.deferred = store.loadDeferred(); // alerts held during quiet hours
    const jobs = store.loadJobMarks();
    this.jobs = upgradeJobs(jobs, legacyId); // one-off jobs done + daily counters
    // A new install starts with these emails: it gets the welcome, not the
    // "what changed" email. The mark is saved with the first job save.
    if (!jobs || !Object.keys(jobs).length) this.jobs[WHATS_NEW_KEY] = this.stamp();
    this.held = store.loadHeld() || {}; // new bookings waiting to be confirmed: id -> { facilityId, label, slots, since, created }

    this.pending = new Map(); // "facilityId|label" -> { fp, since }: changes waiting to settle
    this.watchedKey = '';
    this.watchedLabels = [];
    this.startedAt = this.nowMs();
    this.silence = { alerted: false, since: null };
    this.probeCursor = 0;
    this.changeStatus = new Map(); // Schedule Changes row -> what the agent did with it
  }

  // ---------- basics ----------
  get settings() { return this.cfg.settings; }
  get regulars() { return this.cfg.regulars; }
  get facilities() { return this.settings.facilities && this.settings.facilities.length ? this.settings.facilities : [this.settings.court]; }
  get changes() { return (this.cfg.changes || []).filter((c) => !c.problem); }
  nowMs() { return this.clock.now().getTime(); }
  now() { return nowInZone(this.settings.timezone, this.clock.now()); }
  today(n = this.now()) { return { y: n.y, m: n.m, d: n.d, label: ticqetLabel(n.y, n.m, n.d) }; }
  minuteOfDay(n = this.now()) { return n.hour * 60 + n.minute; }
  stamp() { return new Date(this.nowMs()).toISOString(); }
  saveJobs() { store.saveJobMarks(this.jobs); }

  inQuietHours(n = this.now()) {
    const q = this.settings.quietHours;
    if (!q || !q.start || !q.end || q.start === q.end) return false;
    const cur = this.minuteOfDay(n);
    const start = hhmmToMinutes(q.start);
    const end = hhmmToMinutes(q.end);
    return start > end ? cur >= start || cur < end : cur >= start && cur < end;
  }

  // The morning message for a date: weekly overview on its day, else daily update.
  morningPlan(today) {
    const weekly = WEEKDAYS[weekdayOf(today.y, today.m, today.d)] === this.settings.weeklyOverviewDay;
    const at = hhmmToMinutes(weekly ? this.settings.weeklyOverviewTime : this.settings.dailyUpdateTime);
    return { weekly, at };
  }

  // Has today's morning update gone out (or is it too late for it now)?
  morningDone(today, n = this.now()) {
    if (this.jobs[`morning|${isoDate(today)}`]) return true;
    return this.minuteOfDay(n) >= this.morningPlan(today).at + MORNING_GRACE_MIN;
  }

  // ---------- what is on at a facility ----------

  bookingsOn(f, date) { return this.snapshot.days[f.ticqetEventId]?.[date.label]; }
  dayKnown(f, date) { return this.bookingsOn(f, date) !== undefined; }
  facilityById(id) { return this.facilities.find((f) => f.ticqetEventId === id) || null; }

  // What is on Ticqet at a facility on a date, minus the bookings the admin
  // asked to ignore. Everything people are told about comes from this.
  liveBookingsOn(f, date) {
    const list = this.bookingsOn(f, date);
    if (!list) return list;
    const ignored = this.ignoredIds(f, date);
    return ignored.size ? list.filter((b) => !ignored.has(b.id)) : list;
  }

  // ---------- bookings to ignore (Schedule Changes rows with "Ignore") ----------
  // A row ignores the bookings inside its hours that were on Ticqet when the
  // agent first saw the row - so a real booking made later in the same hours
  // (after Ticqet deleted the mistaken one) is alerted as usual. Deleting the
  // row stops the ignoring.

  ignoreKey(c, f) { return `ign|${c.date}|${f.ticqetEventId}|${c.key}`; }

  ignoreRowsFor(f, iso) {
    return this.changes.filter((c) => c.kind === 'ignore' && c.date === iso && sameName(c.facility, f.name));
  }

  ignoredIds(f, date) {
    const out = new Set();
    for (const c of this.ignoreRowsFor(f, isoDate(date))) {
      const pin = this.jobs[this.ignoreKey(c, f)];
      if (pin && pin.ids) for (const id of pin.ids) out.add(id);
    }
    return out;
  }

  isIgnored(b) {
    const f = this.facilityById(b.facilityId);
    return !!f && this.ignoredIds(f, b.date).has(b.id);
  }

  // Note which bookings each new "Ignore" row covers, once its date has been read.
  pinIgnored() {
    let dirty = false;
    for (const c of this.changes) {
      if (c.kind !== 'ignore') continue;
      const f = this.facilities.find((x) => sameName(x.name, c.facility));
      if (!f || this.jobs[this.ignoreKey(c, f)]) continue;
      const d = dayFromIso(c.date);
      const label = ticqetLabel(d.y, d.m, d.d);
      const seen = this.bookingsOn(f, { label });
      if (seen === undefined) continue; // not read yet (or not in the watched days)
      const list = [...seen, ...this.heldOn(f, label)]; // a mistake still waiting to be confirmed counts too
      const ids = list.filter((b) => b.slots.length && b.slots.every((h) => h >= c.startHour && h < c.endHour)).map((b) => b.id);
      this.jobs[this.ignoreKey(c, f)] = { at: this.stamp(), ids };
      dirty = true;
      log.info(`[engine] ${f.name}, ${c.date}: ignoring ${ids.length} booking(s) in ${c.startHour}:00-${c.endHour}:00 (Schedule Changes row ${c.row})`);
    }
    if (dirty) this.saveJobs();
  }

  // Ticqet re-issued an ignored record (new id, same hours): keep ignoring it.
  carryIgnore(f, date, beforeId, afterId) {
    for (const c of this.ignoreRowsFor(f, isoDate(date))) {
      const pin = this.jobs[this.ignoreKey(c, f)];
      if (pin && pin.ids && pin.ids.includes(beforeId) && !pin.ids.includes(afterId)) {
        pin.ids.push(afterId);
        this.saveJobs();
      }
    }
  }

  // What the "Agent status" column says about an "Ignore" row.
  ignoreStatus(c) {
    const f = this.facilities.find((x) => sameName(x.name, c.facility));
    if (!f) return `Problem: ${c.facility} is not watched.`;
    const range = formatRange(c.startHour, c.endHour);
    const pin = this.jobs[this.ignoreKey(c, f)];
    if (!pin) return `OK: Will ignore the ${range} booking at ${f.name} once the agent has read that date on Ticqet.`;
    if (!pin.ids.length) return `OK: There was no ${range} booking at ${f.name} on Ticqet when this row was added - nothing to ignore. New bookings are alerted as usual.`;
    const d = dayFromIso(c.date);
    const still = (this.bookingsOn(f, { label: ticqetLabel(d.y, d.m, d.d) }) || []).filter((b) => pin.ids.includes(b.id));
    if (!still.length) return `OK: The ignored ${range} booking at ${f.name} has been removed from Ticqet. Nothing more to do - you can delete this row.`;
    const hours = slotsToRanges(still.flatMap((b) => b.slots)).map((r) => formatRange(r.startHour, r.endHour)).join(' + ');
    return `OK: Ignoring the ${hours} booking at ${f.name}: no alerts, no reminders, not in the daily update, and no message when Ticqet removes it. Never emailed.`;
  }
  plan(facilityName, date) { return planForDate(this.regulars, date, facilityName, this.changes); }
  isEventBooking(b) { return this.settings.eventMinHours > 0 && b.hours >= this.settings.eventMinHours; }

  // Bookings made in hours a regular gave up that date (after the change):
  // real bookings, so they keep their reminders.
  lateIds(f, date) {
    const prefix = `late|${isoDate(date)}|${f.ticqetEventId}|`;
    return new Set(Object.keys(this.jobs).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)));
  }

  // Once Ticqet has been read for the date, a regular whose usual hours are not
  // booked there at all is left out (the admin's morning note lists it).
  sessionsFor(f, date) {
    const live = this.liveBookingsOn(f, date);
    return buildSessions(live || [], this.regulars, date, f.name, {
      changes: this.changes,
      eventMinHours: this.settings.eventMinHours,
      exempt: this.lateIds(f, date),
      onlyBooked: live !== undefined,
    });
  }

  // An event or setup at a facility on a date: its hours, and the teams that
  // need a call - everyone else booked there that day, plus regulars whose
  // usual hours the event booking took.
  eventInfo(f, date) {
    const events = (this.liveBookingsOn(f, date) || []).filter((b) => this.isEventBooking(b));
    if (!events.length) return null;
    const eventSlots = new Set(events.flatMap((b) => b.slots));
    const ranges = slotsToRanges([...eventSlots]);
    const others = this.sessionsFor(f, date).filter((s) => !s.event && !s.off);
    const displaced = this.plan(f.name, date).windows
      .filter((w) => {
        for (let h = w.startHour; h < w.endHour; h++) if (eventSlots.has(h)) return true;
        return false;
      })
      .filter((w) => !others.some((s) => s.client && sameClient(s.client, w.client) && s.startHour < w.endHour && s.endHour > w.startHour))
      .map((w) => ({ startHour: w.startHour, endHour: w.endHour, client: w.client, displaced: true }));
    const teams = [...others, ...displaced].sort((a, b) => a.startHour - b.startHour || a.endHour - b.endHour);
    return { ranges, teams };
  }

  umugandaOn(date) {
    const u = this.settings.umuganda;
    if (!u || !isLastSaturday(date.y, date.m, date.d)) return null;
    return { start: hhmmToMinutes(u.start), end: hhmmToMinutes(u.end) };
  }

  // A car-free day row's hours: its New time, else the usual hours (Settings).
  carFreeSpan(c) {
    if (c.startHour !== undefined) return { start: c.startHour * 60, end: c.endHour * 60 };
    const u = this.settings.carFreeDay || { start: '07:00', end: '10:00' };
    return { start: hhmmToMinutes(u.start), end: hhmmToMinutes(u.end) };
  }

  // Car-free day on a date (written on the Schedule Changes tab): { start, end }
  // in minutes, or null. With a facility: only rows for every facility or that one.
  carFreeOn(date, facilityName = null) {
    const iso = isoDate(date);
    const c = this.changes.find((x) => x.kind === 'carfree' && x.date === iso
      && (!x.facility || !facilityName || sameName(x.facility, facilityName)));
    return c ? this.carFreeSpan(c) : null;
  }

  eventRecipients() {
    return [...new Set([...recipients(this.cfg, 'team'), ...recipients(this.cfg, 'admin')])];
  }

  // ======================================================================
  // 1) Booking changes
  // ======================================================================

  async tick() {
    const n = this.now();
    const window = dateWindow(this.today(n), this.settings.watch.windowDays);
    const labels = window.map((d) => d.label);
    const ids = this.facilities.map((f) => f.ticqetEventId);

    // Keep the watched dates in step with the calendar (rolls over at midnight)
    // and the watched facilities in step with the settings.
    const key = `${ids.join(',')}|${labels.join('|')}`;
    let heldDirty = false;
    if (key !== this.watchedKey) {
      this.watchedKey = key;
      this.watchedLabels = labels;
      if (this.source.watch) this.source.watch(labels);
      const keepIds = new Set(ids);
      const keepLabels = new Set(labels);
      this.recordPlayed(keepLabels); // past days, before they leave the snapshot
      for (const fid of Object.keys(this.snapshot.days)) {
        if (!keepIds.has(fid)) {
          delete this.snapshot.days[fid];
          continue;
        }
        for (const label of Object.keys(this.snapshot.days[fid])) if (!keepLabels.has(label)) delete this.snapshot.days[fid][label];
      }
      for (const k of [...this.pending.keys()]) {
        const [fid, label] = k.split('|');
        if (!keepIds.has(fid) || !keepLabels.has(label)) this.pending.delete(k);
      }
      for (const [id, h] of Object.entries(this.held)) {
        if (!keepIds.has(h.facilityId) || !keepLabels.has(h.label)) {
          delete this.held[id];
          heldDirty = true;
        }
      }
      store.saveSnapshot(this.snapshot);
    }

    // Bookings to ignore are noted from what was already seen, before any change
    // is looked at - so Ticqet deleting one is not announced as a cancellation.
    this.pinIgnored();

    const settleMs = (this.settings.watch.settleSeconds ?? 60) * 1000;
    // A new booking is announced only once it has been on Ticqet this long
    // (from Ticqet's creation time if known, else from when it was first seen).
    const confirmMs = Number(this.settings.confirmMinutes ?? 5) * 60000;
    const nowMs = this.nowMs();
    const events = [];
    let dirty = false;

    for (const f of this.facilities) {
      const fid = f.ticqetEventId;
      const seen = this.snapshot.days[fid] || (this.snapshot.days[fid] = {});
      const tag = (b) => ({ ...b, facility: f.name, facilityId: fid });
      for (const day of window) {
        const raw = this.source.get(day.label, fid);
        if (raw === undefined) continue; // not read from Ticqet yet
        const date = dateOf(day);
        const current = raw.map((r) => bookingFromDoc(r, date));
        const known = seen[day.label];
        const pkey = `${fid}|${day.label}`;

        // First time we see this date (first run, a new facility, or the date
        // just entered the watch window): record what is there silently. These
        // bookings already existed before we were watching, so they are not "new".
        if (known === undefined) {
          seen[day.label] = current;
          dirty = true;
          for (const b of current) {
            store.appendBookingLog({ event: 'first-seen', at: this.stamp(), facility: f.name, facilityId: fid, date: day.label, id: b.id, slots: b.slots });
          }
          continue;
        }

        // Held bookings no longer on Ticqet: looked at before the "nothing
        // changed" short-cut, because the snapshot never had them.
        if (this.dropVanishedHolds(f, day.label, current, known)) heldDirty = true;

        const fpNow = fingerprint(current);
        if (fpNow === fingerprint(known)) {
          this.pending.delete(pkey);
          continue;
        }
        // Something changed. Wait until it has been stable for `settleSeconds`
        // so a record that Ticqet rewrites (delete + create) causes no alert.
        const p = this.pending.get(pkey);
        if (!p || p.fp !== fpNow) {
          this.pending.set(pkey, { fp: fpNow, since: nowMs });
          if (settleMs > 0) continue;
        } else if (nowMs - p.since < settleMs) {
          continue;
        }
        this.pending.delete(pkey);

        const diff = diffDay(known, current);
        const { added, removed, reissued } = pairReissues(diff.added, diff.removed);
        for (const r of reissued) {
          log.info(`[engine] ${f.name}, ${day.label}: record re-issued (${r.before.id} -> ${r.after.id}) with the same hours - not alerted`);
          this.carryIgnore(f, date, r.before.id, r.after.id);
        }
        // New bookings younger than the wait are held: not in the snapshot (so
        // in no message) and not announced. The next run looks at them again.
        const holding = new Set();
        for (const b of added) {
          const prev = this.held[b.id];
          const since = prev ? prev.since : this.createdMs(b.id) ?? nowMs;
          if (confirmMs > 0 && nowMs - since < confirmMs) {
            const created = prev ? prev.created : (this.source.createTimes && this.source.createTimes.get(b.id)) || null;
            this.held[b.id] = { facilityId: fid, label: day.label, slots: b.slots, since, created };
            holding.add(b.id);
            heldDirty = true;
            continue;
          }
          if (prev) {
            delete this.held[b.id];
            heldDirty = true;
          }
          events.push({ type: 'added', booking: tag(b) });
        }
        for (const b of removed) events.push({ type: 'removed', booking: tag(b) });
        for (const c of diff.changed) events.push({ type: 'changed', before: tag(c.before), after: tag(c.after) });
        seen[day.label] = holding.size ? current.filter((b) => !holding.has(b.id)) : current;
        dirty = true;
      }
    }

    if (dirty) store.saveSnapshot(this.snapshot);
    if (heldDirty) store.saveHeld(this.held);
    this.pinIgnored(); // rows for dates read for the first time just now
    if (events.length) await this.dispatch(events);
    await this.maybeWelcome();
    await this.maybeAnnounceFacilities();
    await this.maybeWhatsNew();
  }

  // Decide who hears about a batch of changes, and how.
  async dispatch(events) {
    const n = this.now();
    const teamAdds = [];
    const eventAdds = [];
    const removals = [];
    const changes = [];
    const checks = []; // for the admin: bookings in a regular client's slot
    const regularsNow = []; // a regular team's booking starting within the hour: the attendants hear

    for (const ev of events) {
      // A booking the admin asked to ignore: logged, nobody told.
      const subject = ev.booking || ev.after;
      if (this.isIgnored(subject)) {
        store.appendBookingLog({
          event: ev.type, at: this.stamp(), facility: subject.facility, facilityId: subject.facilityId, date: subject.date.label, id: subject.id,
          ...(ev.type === 'changed' ? { from: ev.before.slots, to: subject.slots } : { slots: subject.slots }),
          ignored: true,
        });
        log.info(`[engine] ${ev.type} on ${subject.facility}, ${subject.date.label}: an ignored booking (Schedule Changes) - not alerted`);
        continue;
      }
      if (ev.type === 'changed') {
        const a = ev.after;
        store.appendBookingLog({ event: 'changed', at: this.stamp(), facility: a.facility, facilityId: a.facilityId, date: a.date.label, id: a.id, from: ev.before.slots, to: a.slots });
        if (this.isPast(a, n)) continue;
        if (this.rewriteUntold(a)) continue; // nobody was told yet: its waiting line shows the new hours
        changes.push(ev);
        continue;
      }
      const b = ev.booking;
      const isEvent = this.isEventBooking(b);
      const plan = this.plan(b.facility, b.date);
      const win = isEvent ? null : windowHolding(b, plan.windows);
      const offWin = isEvent || win ? null : windowHolding(b, plan.off);
      const regular = win ? win.client : null;
      store.appendBookingLog({ event: ev.type, at: this.stamp(), facility: b.facility, facilityId: b.facilityId, date: b.date.label, id: b.id, slots: b.slots, regular });
      if (this.isPast(b, n)) {
        log.info(`[engine] ${ev.type} on ${b.facility}, ${b.date.label} is for a time already past - not alerted`);
        continue;
      }
      if (ev.type === 'removed') {
        if (this.dropUntold(b)) continue; // nobody was told it was booked: nobody is told it is gone
        removals.push({ booking: b, regular: regular || (offWin ? offWin.client : null) });
      } else if (isEvent) {
        eventAdds.push(b);
      } else if (win) {
        // Fully inside a regular's hours. Exactly their block: Zaria blocking the
        // slot for them - nothing to report, unless the admin was told these
        // hours were open on Ticqet (then a customer may have booked them).
        // Only part of it: could be a customer booking a regular's hour that
        // was left open - the admin checks it.
        if (b.slots.length === win.endHour - win.startHour) {
          if (this.jobs[`open|${isoDate(b.date)}|${b.facilityId}|${regular}|${win.startHour}`]) {
            if (this.isSoon(b.date, n)) {
              log.info(`[engine] ${regular}'s open slot booked on ${b.facility}, ${b.date.label} - asking admin to check`);
              checks.push({ booking: b, client: regular, inside: true });
            } else {
              // A later date: one line in the next Admin notes.
              log.info(`[engine] ${regular}'s open slot booked on ${b.facility}, ${b.date.label} - in the next Admin notes`);
              this.deferred.push({
                audience: 'admin', kind: 'block-check', wait: 'morning', at: this.stamp(),
                block: { facility: b.facility, date: isoDate(b.date), startHour: win.startHour, endHour: win.endHour, client: regular },
              });
              store.saveDeferred(this.deferred);
            }
          } else {
            log.info(`[engine] ${regular}'s slot blocked on ${b.facility}, ${b.date.label} - no alert`);
          }
        } else {
          log.info(`[engine] booking inside ${regular}'s usual slot on ${b.facility}, ${b.date.label} - asking admin to check`);
          checks.push({ booking: b, client: regular, inside: true });
        }
        // No team alert either way. Booked so late that its reminder time has
        // passed with no reminder sent: the attendants hear now, by name.
        if (this.isLastMinute(b, n) && !this.reminderSent(b, n)) regularsNow.push({ booking: b, client: regular });
      } else {
        if (offWin) {
          // Booked in hours a regular gave up that date (schedule change): a
          // real booking, so it keeps its reminders.
          this.jobs[`late|${isoDate(b.date)}|${b.facilityId}|${b.id}`] = true;
          this.saveJobs();
        }
        teamAdds.push(b);
        const overlap = plan.windows.filter((w) => b.slots.some((h) => h >= w.startHour && h < w.endHour));
        if (overlap.length) checks.push({ booking: b, client: overlap[0].client, inside: false });
      }
    }

    const max = this.settings.maxAlertsAtOnce ?? 5;
    const newRef = (b) => ({ line: fmt.overnightLine('new', b), id: b.id, type: 'new' });

    // New bookings for today and tomorrow: one message each, or one summary if
    // many arrive together. Later dates: a line in the next morning update.
    const soonAdds = teamAdds.filter((b) => this.isSoon(b.date, n));
    const laterAdds = teamAdds.filter((b) => !this.isSoon(b.date, n));
    if (soonAdds.length > max) {
      log.warn(`[engine] ${soonAdds.length} new bookings at once - sending one summary`);
      await this.teamAlert('bookings-digest', fmt.bookingsDigest(soonAdds), soonAdds.map(newRef));
      for (const b of soonAdds) if (this.isLastMinute(b, n)) await this.lastMinuteToAttendants(b, n);
    } else {
      for (const b of soonAdds) await this.announceNew(b, n);
    }
    if (laterAdds.length) this.waitForMorning('new-booking', laterAdds.map(newRef));
    for (const { booking, client } of regularsNow) await this.lastMinuteToAttendants(booking, n, client);

    // Events: the team and the admin, with the teams to call.
    for (const b of eventAdds) {
      if (this.isSoon(b.date, n)) await this.announceEvent(b, n);
      else this.waitForMorning('event-booked', [{ line: fmt.overnightLine('event', b), id: b.id, type: 'event' }]);
    }

    // Cancellations: many vanishing at once is far more likely a Ticqet glitch
    // or data change than real cancellations - tell the admin, not the team.
    if (removals.length > max) {
      log.warn(`[engine] ${removals.length} bookings vanished at once - admin only`);
      await this.adminAlert('mass-removal', fmt.massRemoval(removals.map((r) => r.booking)));
    } else {
      for (const { booking, regular } of removals) {
        const ref = { line: fmt.overnightLine('cancelled', booking), id: booking.id, type: 'cancelled' };
        if (this.isSoon(booking.date, n)) await this.teamAlert('cancelled', fmt.cancelledBooking(booking, booking.facility, regular, this.whenWord(booking.date, n)), [ref]);
        else this.waitForMorning('cancelled', [ref]);
      }
    }

    for (const c of changes) {
      const ref = { line: fmt.overnightLine('changed', c.before, c.after), id: c.after.id, type: 'changed' };
      if (this.isSoon(c.after.date, n)) await this.teamAlert('changed', fmt.changedBooking(c.before, c.after, c.after.facility, this.whenWord(c.after.date, n)), [ref]);
      else this.waitForMorning('changed', [ref]);
    }

    if (checks.length) await this.adminAlert('regular-slot-check', fmt.regularSlotCheck(checks));
  }

  async announceNew(b, n) {
    const text = fmt.newBooking(b, b.facility, this.whenWord(b.date, n));
    const ref = { line: fmt.overnightLine('new', b), id: b.id, type: 'new' };
    if (this.isLastMinute(b, n)) {
      // Attendants get ONE immediate "starting soon" message instead of their
      // reminders; the rest of the team gets the normal new-booking alert.
      await this.lastMinuteToAttendants(b, n);
      const attendants = new Set(recipients(this.cfg, 'attendants'));
      await this.teamAlert('new-booking', text, [ref], recipients(this.cfg, 'team').filter((p) => !attendants.has(p)));
    } else {
      await this.teamAlert('new-booking', text, [ref]);
    }
  }

  // A booking long enough to be an event or setup. For today or tomorrow this
  // also counts as the day-before event notice.
  async announceEvent(b, n) {
    const when = this.whenWord(b.date, n);
    const f = this.facilities.find((x) => x.ticqetEventId === b.facilityId);
    const info = f ? this.eventInfo(f, b.date) : null;
    const teams = (info ? info.teams : []).filter((t) => when !== 'today' || t.startHour * 60 > this.minuteOfDay(n));
    const held = this.inQuietHours(n);
    await this.teamAlert('event-booked', fmt.eventBooked({ booking: b, facility: b.facility, when, teams }), [{ line: fmt.overnightLine('event', b), id: b.id, type: 'event' }], this.eventRecipients());
    if (when && !held) {
      this.jobs[`event|${isoDate(b.date)}|${b.facilityId}`] = this.stamp();
      this.saveJobs();
    }
  }

  // Close enough to be emailed straight away (instantAlertDays 2 = today and
  // tomorrow, by the facility's calendar). Later dates wait for the morning update.
  isSoon(date, n = this.now()) {
    return daysBetween(this.today(n), date) < (this.settings.instantAlertDays ?? 2);
  }

  // 'today' / 'tomorrow' for a date, else null (the message gives the date).
  whenWord(date, n = this.now()) {
    const d = daysBetween(this.today(n), date);
    return d === 0 ? 'today' : d === 1 ? 'tomorrow' : null;
  }

  // Today, and starting within the first-reminder lead time (or already running).
  isLastMinute(b, n) {
    if (!sameDay(b.date, this.today(n)) || !b.ranges.length) return false;
    const first = b.ranges[0];
    const cur = this.minuteOfDay(n);
    const lead = Math.max(0, ...this.settings.attendantReminderMinutes);
    return first.startHour * 60 - cur < lead && first.endHour * 60 > cur;
  }

  // When Ticqet created a record (ms since 1970), if the source knows it.
  createdMs(id) {
    const t = this.source.createTimes && this.source.createTimes.get(id);
    const ms = t ? Date.parse(t) : NaN;
    return Number.isFinite(ms) ? ms : null;
  }

  // Held bookings of one facility and date, as { id, slots }.
  heldOn(f, label) {
    return Object.entries(this.held)
      .filter(([, h]) => h.facilityId === f.ticqetEventId && h.label === label)
      .map(([id, h]) => ({ id, slots: h.slots }));
  }

  // Held bookings of one facility and date that are no longer on Ticqet.
  // Re-written by Ticqet (a new record with the same hours): the wait carries
  // over to the new record. Gone: an unpaid hold that lapsed - logged, nobody
  // is told. Returns true if the held list changed.
  dropVanishedHolds(f, label, current, known) {
    const fid = f.ticqetEventId;
    const onTicqet = new Set(current.map((b) => b.id));
    const knownIds = new Set(known.map((b) => b.id));
    let changed = false;
    for (const [id, h] of Object.entries(this.held)) {
      if (h.facilityId !== fid || h.label !== label || onTicqet.has(id)) continue;
      delete this.held[id];
      changed = true;
      const twin = current.find((b) => !knownIds.has(b.id) && !this.held[b.id] && sameSlots(b.slots, h.slots));
      if (twin) {
        this.held[twin.id] = { ...h };
        log.info(`[engine] ${f.name}, ${label}: held record re-issued (${id} -> ${twin.id}) - still waiting to be confirmed`);
        continue;
      }
      store.appendBookingLog({ event: 'gone-unconfirmed', at: this.stamp(), facility: f.name, facilityId: fid, date: label, id, slots: h.slots, created: h.created || null });
      log.info(`[engine] ${f.name}, ${label}: ${id} was gone before it was confirmed - nobody told`);
    }
    return changed;
  }

  // A booking for today whose hours have entirely passed.
  isPast(b, n) {
    if (!sameDay(b.date, this.today(n)) || !b.ranges.length) return false;
    return b.ranges[b.ranges.length - 1].endHour * 60 <= this.minuteOfDay(n);
  }

  // Has a reminder already gone out today for the session this booking starts?
  reminderSent(b, n) {
    const iso = isoDate(this.today(n));
    const start = b.ranges[0].startHour;
    return this.settings.attendantReminderMinutes.some((m) => this.reminders.has(`rem|${iso}|${b.facilityId}|${start}|${m}`));
  }

  async lastMinuteToAttendants(b, n, client = null) {
    const r = b.ranges[0];
    const minutesToStart = r.startHour * 60 - this.minuteOfDay(n);
    await this.send('last-minute', fmt.lastMinute({ startHour: r.startHour, endHour: r.endHour, client }, b.facility, minutesToStart), recipients(this.cfg, 'attendants'));
    const iso = isoDate(this.today(n));
    for (const mb of this.settings.attendantReminderMinutes) this.reminders.add(`rem|${iso}|${b.facilityId}|${r.startHour}|${mb}`);
    store.saveReminders(this.reminders);
  }

  // ======================================================================
  // 2) Sending
  // ======================================================================

  // Team alerts wait for the morning update during quiet hours: one line per
  // booking (refs = [{ line, id, type }], type new / cancelled / changed / event).
  async teamAlert(kind, text, refs, to = recipients(this.cfg, 'team')) {
    if (this.inQuietHours()) {
      this.keepLines(kind, refs, null);
      log.info(`[engine] quiet hours - ${kind} held for the morning update`);
      return;
    }
    await this.send(kind, text, to);
  }

  // A booking for a date after tomorrow: a line in the next morning update,
  // never sent on its own.
  waitForMorning(kind, refs) {
    this.keepLines(kind, refs, 'morning');
    log.info(`[engine] ${kind} for a later date - kept for the next morning update`);
  }

  keepLines(kind, refs, wait) {
    for (const r of refs) {
      this.deferred.push({ audience: 'team', kind, lines: [r.line], id: r.id, type: r.type, at: this.stamp(), ...(wait ? { wait } : {}) });
    }
    store.saveDeferred(this.deferred);
  }

  // The waiting line of a booking nobody has been told about yet (held by
  // quiet hours or waiting for the morning), if there is one.
  untold(id) {
    return this.deferred.find((d) => d.audience === 'team' && d.id === id && (d.type === 'new' || d.type === 'event')) || null;
  }

  // An untold booking was cancelled: drop its lines, tell nobody.
  dropUntold(b) {
    if (!this.untold(b.id)) return false;
    this.deferred = this.deferred.filter((d) => !(d.audience === 'team' && d.id === b.id && ['new', 'event', 'changed'].includes(d.type)));
    store.saveDeferred(this.deferred);
    log.info(`[engine] ${b.facility}, ${b.date.label}: ${b.id} cancelled before anyone was told - nothing sent`);
    return true;
  }

  // An untold booking's hours changed: its waiting line shows the new hours.
  rewriteUntold(after) {
    const d = this.untold(after.id);
    if (!d) return false;
    d.lines = [fmt.overnightLine(d.type, after)];
    store.saveDeferred(this.deferred);
    log.info(`[engine] ${after.facility}, ${after.date.label}: ${after.id} changed before anyone was told - its waiting line updated`);
    return true;
  }

  // Admin notes also wait for the morning during quiet hours.
  async adminAlert(kind, text) {
    if (this.inQuietHours()) {
      this.deferred.push({ audience: 'admin', kind, text, at: this.stamp() });
      store.saveDeferred(this.deferred);
      log.info(`[engine] quiet hours - ${kind} held for the morning`);
      return;
    }
    await this.send(kind, text, recipients(this.cfg, 'admin'));
  }

  // Send one text to several people. A failure for one person never stops the
  // others. A daily cap protects against runaway costs if something goes wrong;
  // booking alerts stop a little earlier so reminders and updates still go out.
  async send(kind, text, to, extra = {}) {
    if (!to.length) {
      log.warn(`[engine] nobody is set to receive "${kind}" messages`);
      return 0;
    }
    const day = isoDate(this.today());
    const countKey = `sent|${day}`;
    const cap = this.settings.maxMessagesPerDay ?? 300;
    const alertCap = cap - Math.min(30, Math.floor(cap / 3));
    let ok = 0;
    for (const addr of to) {
      const count = this.jobs[countKey] || 0;
      if (!ADMIN_KINDS.has(kind)) {
        if (count >= cap) {
          await this.capReached(day, cap);
          break;
        }
        if (ALERT_KINDS.has(kind) && count >= alertCap) {
          await this.alertsPaused(day, count, cap);
          break;
        }
      }
      this.jobs[countKey] = count + 1;
      try {
        const res = await this.sender.send({ to: addr, text, kind, ...extra });
        if (res && res.ok === false) log.warn(`[send] ${kind} to ${mask(addr)} failed${res.error ? `: ${res.error}` : ''}`);
        else ok += 1;
      } catch (err) {
        log.error(`[send] ${kind} to ${mask(addr)} failed: ${err.message}`);
      }
    }
    this.saveJobs();
    return ok;
  }

  async capReached(day, cap) {
    const key = `capNotice|${day}`;
    if (this.jobs[key]) return;
    this.jobs[key] = true;
    this.saveJobs();
    log.error(`[engine] daily message limit (${cap}) reached - team messages paused until tomorrow`);
    await this.send('send-cap', fmt.sendCapReached(cap), recipients(this.cfg, 'admin'));
  }

  async alertsPaused(day, sent, cap) {
    const key = `alertsPaused|${day}`;
    if (this.jobs[key]) return;
    this.jobs[key] = true;
    this.saveJobs();
    log.warn(`[engine] ${sent} messages sent today - booking alerts paused until tomorrow, the rest is kept for reminders`);
    await this.send('send-cap', fmt.alertsPaused(sent, cap), recipients(this.cfg, 'admin'));
  }

  takeDeferred(audience, keep = () => true) {
    const taken = this.deferred.filter((d) => d.audience === audience && keep(d));
    if (taken.length) {
      this.deferred = this.deferred.filter((d) => !taken.includes(d));
      store.saveDeferred(this.deferred);
    }
    return taken;
  }

  // Admin items held by quiet hours, on their own (the morning update is done
  // or was missed). Lines waiting for the Admin notes stay.
  async flushAdminDeferred() {
    const items = this.takeDeferred('admin', (d) => !d.wait);
    if (!items.length) return;
    const text = items.length === 1
      ? items[0].text
      : fmt.adminOvernight(items.map((it) => it.text.split('\n').slice(1).join(' ')));
    await this.send('admin-overnight', text, recipients(this.cfg, 'admin'));
  }

  // ======================================================================
  // 3) Every minute: reminders, morning jobs, event notices, schedule
  //    changes, held alerts, silence alarm
  // ======================================================================

  async minuteTick() {
    this.pinIgnored();
    await this.tickReminders();
    await this.eventTodayNotices();
    await this.morningJobs();
    await this.weeklyReportDue();
    await this.eventNotices();
    await this.carFreeHeadsUp();
    await this.announceChanges();
    await this.flushDeferredIfDue();
    await this.checkSilence();
    this.prune();
  }

  // Reminders before every session today, at every facility (Ticqet and
  // regular). The first one (e.g. 60 min) goes to the "Reminder 1" people,
  // later ones to "Reminder 2". Sessions starting at the same time share one
  // message. No reminder for a regular who is not playing (schedule change),
  // nor for an event or setup (eventTodayNotices sends one message instead).
  async tickReminders() {
    const mins = this.settings.attendantReminderMinutes;
    if (!mins.length) return;
    const n = this.now();
    const today = this.today(n);
    const iso = isoDate(today);
    const cur = this.minuteOfDay(n);
    const readyGap = mins.length > 1 ? mins[mins.length - 1] : READY_GAP_MIN; // ready by the last reminder
    const tolerance = this.settings.reminderToleranceMinutes ?? REMINDER_TOLERANCE_MIN;
    const due = mins.map(() => new Map()); // per reminder: start hour -> sessions

    for (const f of this.facilities) {
      for (const s of this.sessionsFor(f, today)) {
        if (s.off || s.event) continue;
        const start = s.startHour * 60;
        if (cur >= start) continue;
        for (let i = 0; i < mins.length; i++) {
          const fireAt = start - mins[i];
          const until = Math.min(fireAt + tolerance, i + 1 < mins.length ? start - mins[i + 1] : start);
          const key = `rem|${iso}|${f.ticqetEventId}|${s.startHour}|${mins[i]}`;
          if (this.reminders.has(key) || cur < fireAt || cur >= until) continue;
          this.reminders.add(key);
          if (!due[i].has(s.startHour)) due[i].set(s.startHour, []);
          due[i].get(s.startHour).push({ ...s, facility: f.name });
        }
      }
    }
    if (!due.some((m) => m.size)) return;
    store.saveReminders(this.reminders);
    for (let i = 0; i < mins.length; i++) {
      for (const [startHour, items] of [...due[i]].sort((a, b) => a[0] - b[0])) {
        // One reminder: everyone ticked for Reminder 1 or Reminder 2 gets it.
        const group = mins.length === 1 ? 'attendants' : i === 0 ? 'reminder1' : 'reminder2';
        await this.send('reminder', fmt.reminder(items, mins[i], i === 0, startHour * 60 - readyGap), recipients(this.cfg, group));
      }
    }
  }

  // Event days: the people who get reminders hear ONCE that a facility is booked
  // for an event or setup today - when the first reminder would be due before
  // its first hour - instead of two reminders before every part of the booking.
  async eventTodayNotices() {
    const mins = this.settings.attendantReminderMinutes;
    if (!(this.settings.eventMinHours > 0) || !mins.length) return;
    const n = this.now();
    const today = this.today(n);
    const iso = isoDate(today);
    const cur = this.minuteOfDay(n);
    const readyGap = mins.length > 1 ? mins[mins.length - 1] : READY_GAP_MIN;
    for (const f of this.facilities) {
      const events = (this.liveBookingsOn(f, today) || []).filter((b) => this.isEventBooking(b));
      if (!events.length) continue;
      const key = `evt|${iso}|${f.ticqetEventId}`;
      if (this.reminders.has(key)) continue;
      const ranges = slotsToRanges(events.flatMap((b) => b.slots));
      const start = ranges[0].startHour * 60;
      if (cur < start - mins[0] || cur >= ranges[ranges.length - 1].endHour * 60) continue;
      this.reminders.add(key);
      store.saveReminders(this.reminders);
      // Already reminded about it today (by an earlier version of the agent).
      if (ranges.some((r) => mins.some((m) => this.reminders.has(`rem|${iso}|${f.ticqetEventId}|${r.startHour}|${m}`)))) continue;
      await this.send('event-today', fmt.eventToday({ facility: f.name, date: today, ranges, readyBy: start - readyGap, started: cur >= start }), recipients(this.cfg, 'attendants'));
    }
  }

  // The morning message (daily update, or weekly overview on its day), then the
  // admin's morning notes: held checks, open regular slots, renewals, Umuganda.
  async morningJobs() {
    const n = this.now();
    const today = this.today(n);
    const key = `morning|${isoDate(today)}`;
    if (this.jobs[key]) return;
    const { weekly, at } = this.morningPlan(today);
    const cur = this.minuteOfDay(n);
    if (cur < at || cur >= at + MORNING_GRACE_MIN) return;
    // Just restarted? Give the live connection a few minutes to load today.
    if (this.facilities.some((f) => !this.dayKnown(f, today)) && cur < at + MORNING_DATA_WAIT_MIN) return;

    this.jobs[key] = true;
    this.saveJobs();
    const overnight = this.takeDeferred('team').flatMap((d) => d.lines);
    if (weekly) await this.sendWeekly(today, overnight);
    else await this.sendDaily(today, overnight);
    await this.sendFreeSlots(today);
    await this.sendAdminNotes(today);
  }

  // ---------- the weekly report for finance ----------

  isReportDay(d) { return WEEKDAYS[weekdayOf(d.y, d.m, d.d)] === this.settings.weeklyReportDay; }

  // The latest report day on or before `today`, and the week it covers: the 7
  // days before it.
  reportWeek(today) {
    let day = today;
    while (!this.isReportDay(day)) day = addDays(day, -1);
    return { day, from: addDays(day, -7), to: addDays(day, -1) };
  }

  // On the report day, from the report time until 3 hours after: the report,
  // once (report|<iso>). Never blocked by the daily message cap.
  async weeklyReportDue() {
    if (!(this.settings.weeklyReportTo || []).length) return;
    const n = this.now();
    const today = this.today(n);
    if (!this.isReportDay(today) || this.jobs[`report|${isoDate(today)}`]) return;
    const at = hhmmToMinutes(this.settings.weeklyReportTime);
    const cur = this.minuteOfDay(n);
    if (cur < at || cur >= at + MORNING_GRACE_MIN) return;
    await this.sendWeeklyReport();
  }

  // The regular teams who played in the report's week, from the Played rows,
  // to settings.weeklyReportTo (email addresses: Email or Preview only).
  // `force` (the menu's "Send the weekly report again") sends it again.
  async sendWeeklyReport({ force = false } = {}) {
    const to = this.settings.weeklyReportTo || [];
    if (!to.length) return { sent: 0, to: [] };
    const { day, from, to: last } = this.reportWeek(this.today());
    const key = `report|${isoDate(day)}`;
    if (this.jobs[key] && !force) return { sent: 0, to: [] };
    this.jobs[key] = true;
    this.saveJobs();
    const channel = this.settings.channel;
    if (channel !== 'email' && channel !== 'preview') {
      log.warn(`[engine] the weekly report goes by email - not sent on ${channelName(channel)}`);
      return { sent: 0, to: [] };
    }
    const dates = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(from, i));
    const isos = new Set(dates.map(isoDate));
    const week = store.loadPlayed().filter((r) => isos.has(r.date));
    const rows = week.filter((r) => r.played === 'Yes');
    // The teams with a Regular Clients row each day, at the watched facilities.
    const usual = new Map(dates.map((d) => [isoDate(d), this.facilities.flatMap((f) => baseRegularsForDate(this.cfg.regulars, d, f.name).map((w) => w.client))]));
    // A day with usual sessions and no Played row at all was never recorded:
    // it is listed with its teams, who may have played, so none of them is
    // said to have had no session.
    const unrecorded = dates.filter((d) => usual.get(isoDate(d)).length && !week.some((r) => r.date === isoDate(d)))
      .map((d) => ({ ...d, teams: usual.get(isoDate(d)) }));
    const unsure = unrecorded.flatMap((d) => d.teams);
    const quiet = [];
    for (const c of [...usual.values()].flat()) {
      if ([...quiet, ...unsure].some((q) => sameClient(q, c)) || rows.some((r) => sameClient(r.client, c))) continue;
      quiet.push(c);
    }
    const text = fmt.weeklyReport({ from, to: last, rows, quiet, unrecorded, facilities: this.facilities.map((f) => f.name) });
    const sent = await this.send('weekly-report', text, to);
    if (sent) this.jobs.lastReport = this.nowMs();
    this.saveJobs();
    return { sent, to };
  }

  // For the Status tab: when the report last went out and when it is next due.
  reportStatus() {
    if (!(this.settings.weeklyReportTo || []).length) return 'Off (no address)';
    const at = hhmmToMinutes(this.settings.weeklyReportTime);
    const n = this.now();
    let next = this.today(n);
    if (!this.isReportDay(next) || this.jobs[`report|${isoDate(next)}`] || this.minuteOfDay(n) >= at + MORNING_GRACE_MIN) {
      do next = addDays(next, 1); while (!this.isReportDay(next));
    }
    const when = (d, minutes) => `${shortDate(d.y, d.m, d.d)}, ${clockLabelMinutes(minutes)}`;
    const nextText = `Next: ${when(next, at)}`;
    if (!this.jobs.lastReport) return `Not sent yet. ${nextText}`;
    const l = nowInZone(this.settings.timezone, new Date(this.jobs.lastReport));
    return `Last sent ${when(l, l.hour * 60 + l.minute)}. ${nextText}`;
  }

  // The admin's one email of the morning: everything held for them, regular
  // hours open on Ticqet, renewals, Umuganda, Regular Clients rows to fix.
  async sendAdminNotes(today) {
    const held = this.takeDeferred('admin');
    const text = fmt.adminNotes({
      overnight: held.filter((d) => d.text).map((d) => d.text.split('\n').slice(1).join(' ')),
      blocks: held.filter((d) => d.block).map((d) => d.block),
      open: this.openSlotItems(today),
      renewals: this.renewalItems(today),
      umuganda: this.umugandaItems(today),
      rowProblems: this.cfg.regularProblems || [],
    });
    if (text) await this.send('admin-notes', text, recipients(this.cfg, 'admin'));
  }

  // Lines for the daily update's "Notes:" - notices from the Schedule Changes
  // tab, and notes about clients who have no session shown that day.
  notesFor(date, sections) {
    const iso = isoDate(date);
    const lines = [];
    for (const c of this.changes) {
      if (c.date !== iso) continue;
      if (c.kind === 'notice') lines.push(`${c.facility ? `${c.facility}: ` : ''}${c.reason}`);
      if (c.kind === 'note') {
        const shown = sections.some((sec) => sec.sessions.some((s) => s.client && sameClient(s.client, c.client) && s.change && s.change.kind === 'note'));
        if (!shown) lines.push(`${c.client}: ${c.reason}`);
      }
    }
    return lines;
  }

  async sendDaily(today, overnight = []) {
    const sections = this.facilities.map((f) => ({ name: f.name, sessions: this.sessionsFor(f, today), carFree: this.carFreeOn(today, f.name) }));
    const dataOk = this.facilities.every((f) => this.dayKnown(f, today)) && this.healthy();
    const text = fmt.dailyUpdate(today, sections, { overnight, dataOk, notes: this.notesFor(today, sections), umuganda: this.umugandaOn(today), carFree: this.carFreeOn(today) });
    await this.send('daily', text, recipients(this.cfg, 'summaries'));
  }

  async sendWeekly(today, overnight = []) {
    const days = dateWindow(today, 7);
    let dataOk = this.healthy();
    const sections = this.facilities.map((f) => ({
      name: f.name,
      days: days.map((d) => {
        if (!this.dayKnown(f, d)) dataOk = false;
        return { label: WEEKDAYS[d.dow].slice(0, 3), sessions: this.sessionsFor(f, dateOf(d)), umuganda: this.umugandaOn(d), carFree: this.carFreeOn(d, f.name) };
      }),
    }));
    const range = `${shortDate(days[0].y, days[0].m, days[0].d)} - ${shortDate(days[6].y, days[6].m, days[6].d)}`;
    await this.send('weekly', fmt.weeklyOverview(range, sections, { overnight, dataOk }), recipients(this.cfg, 'summaries'));
  }

  // Hours a facility can still be offered on a date, within the opening hours
  // (Settings): not booked on Ticqet, not a regular client's usual hours (even
  // when not blocked on Ticqet, so nobody is offered a regular's slot), not
  // during Umuganda, and not started yet. null if Ticqet has not been read.
  freeHoursOn(f, date, n = this.now()) {
    const list = this.bookingsOn(f, date); // with bookings to ignore: Ticqet still holds them
    if (list === undefined) return null;
    const { open, close } = this.openingHours();
    const taken = new Set(list.flatMap((b) => b.slots));
    for (const w of this.plan(f.name, date).windows) for (let h = w.startHour; h < w.endHour; h++) taken.add(h);
    const u = this.umugandaOn(date);
    const cur = sameDay(date, this.today(n)) ? this.minuteOfDay(n) : -1;
    const free = [];
    for (let h = open; h < close; h++) {
      if (taken.has(h) || h * 60 < cur) continue;
      if (u && h * 60 < u.end && (h + 1) * 60 > u.start) continue;
      free.push(h);
    }
    return slotsToRanges(free);
  }

  // Opening hours as whole hours; a closing time of 00:00 means midnight.
  openingHours() {
    const o = this.settings.openingHours;
    const close = Math.ceil(hhmmToMinutes(o.end) / 60);
    return { open: Math.floor(hhmmToMinutes(o.start) / 60), close: close === 0 ? 24 : close };
  }

  // Each morning, to the people who offer clients playing time: the hours
  // still free at every facility, today and the next 6 days.
  async sendFreeSlots(today) {
    const to = recipients(this.cfg, 'freeSlots');
    if (!to.length) return;
    const n = this.now();
    const days = dateWindow(today, FREE_SLOT_DAYS);
    const sections = this.facilities.map((f) => ({
      name: f.name,
      days: days.map((d) => ({ date: dateOf(d), free: this.freeHoursOn(f, dateOf(d), n), carFree: this.carFreeOn(d, f.name), umuganda: this.umugandaOn(d) })),
    }));
    const { open, close } = this.openingHours();
    const { text, html } = fmt.freeSlots(sections, { open, close, asOf: clockLabelMinutes(this.minuteOfDay(n)) });
    await this.send('free-slots', text, to, { html }); // the timetable, for senders that do HTML
  }

  // Alerts held overnight normally ride along with the morning update. If that
  // update is already done (or was missed), send them on their own. Lines for
  // later dates (wait: 'morning') are never sent on their own.
  async flushDeferredIfDue() {
    if (!this.deferred.length) return;
    const n = this.now();
    if (this.inQuietHours(n)) return;
    const today = this.today(n);
    if (!this.morningDone(today, n)) return; // the morning update will carry them
    const team = this.takeDeferred('team', (d) => !d.wait);
    if (team.length) await this.send('overnight', fmt.overnightUpdates(team.flatMap((d) => d.lines)), recipients(this.cfg, 'team'));
    await this.flushAdminDeferred();
  }

  // Event days: after the morning update, the team and the admin hear about
  // tomorrow's events, with the teams to call. An event today that nobody was
  // told about (booked overnight, or the agent was off) is sent too, if some
  // team booked later that day still needs a call.
  async eventNotices() {
    if (!(this.settings.eventMinHours > 0)) return;
    const n = this.now();
    if (this.inQuietHours(n)) return;
    const today = this.today(n);
    if (!this.morningDone(today, n)) return;
    const cur = this.minuteOfDay(n);
    for (const [when, date] of [['today', today], ['tomorrow', addDays(today, 1)]]) {
      for (const f of this.facilities) {
        const key = `event|${isoDate(date)}|${f.ticqetEventId}`;
        if (this.jobs[key] || !this.dayKnown(f, date)) continue;
        const info = this.eventInfo(f, date);
        if (!info) continue;
        const teams = when === 'today' ? info.teams.filter((t) => t.startHour * 60 > cur) : info.teams;
        this.jobs[key] = this.stamp();
        this.saveJobs();
        if (when === 'today' && !teams.length) continue;
        await this.send('event-day', fmt.eventDay({ facility: f.name, date, when, ranges: info.ranges, teams }), this.eventRecipients());
      }
    }
  }

  // The Schedule Changes tab: email each ticked row to everyone once (again if
  // it is edited), and note on each row what the agent made of it.
  async announceChanges() {
    const status = new Map();
    const rows = this.cfg.changes || [];
    const n = this.now();
    const todayIso = isoDate(this.today(n));
    const channel = this.settings.channel;
    for (let c of rows) {
      if (c.problem) {
        status.set(c.row, `Problem: ${c.problem}`);
        continue;
      }
      if (c.date < todayIso) {
        status.set(c.row, 'Date has passed - no longer used.');
        continue;
      }
      if (c.kind === 'ignore') {
        status.set(c.row, this.ignoreStatus(c));
        continue;
      }
      if (c.date === todayIso && c.kind === 'moved' && c.endHour * 60 <= this.minuteOfDay(n)) {
        status.set(c.row, `Over: ${c.summary} That time has passed, so it is not emailed.`);
        continue;
      }
      if (c.kind === 'carfree') {
        const span = this.carFreeSpan(c);
        const where = c.facility ? ` at ${c.facility}` : '';
        if (c.date === todayIso && span.end <= this.minuteOfDay(n)) {
          status.set(c.row, `Over: Car-free day${where} ${fmt.minuteSpan(span.start, span.end)} has passed.`);
          continue;
        }
        c = { ...c, span, summary: `Car-free day${where}, ${fmt.minuteSpan(span.start, span.end)}: shown in the daily update; the admin hears up to 3 days before about sessions booked during it.` };
      }
      let text = `OK: ${c.summary}`;
      if (!c.email) {
        text += ' Not emailed (tick Email everyone to send it).';
      } else {
        const sentKey = `chg|${c.date}|${c.key}|${channel}`;
        const idKey = `chgid|${c.date}|${c.id}|${channel}`;
        if (this.jobs[sentKey]) {
          text += ` ${this.jobs[sentKey].note}`;
        } else if (this.inQuietHours(n)) {
          text += ` Will be emailed at ${clockLabelMinutes(hhmmToMinutes(this.settings.quietHours.end))}, when quiet hours end.`;
        } else {
          const to = recipients(this.cfg, 'everyone');
          const updated = !!this.jobs[idKey] && this.jobs[idKey] !== c.key;
          const ok = to.length ? await this.send('schedule-change', fmt.scheduleChange(c, { updated }), to) : 0;
          if (!ok) {
            text += to.length ? ' Could not be sent - see the Status tab.' : ' Nobody to send it to yet - add emails on the Contacts tab.';
          } else {
            const at = new Date(this.nowMs());
            const when = `${shortDate(n.y, n.m, n.d)}, ${clockLabelMinutes(this.minuteOfDay(n))}`;
            const note = channel === 'preview'
              ? `Written to the Preview tab ${when} (Channel is Preview, so not really sent).`
              : `${channel === 'email' ? 'Emailed' : 'Sent'} to ${ok} ${ok === 1 ? 'person' : 'people'} on ${when}.`;
            this.jobs[sentKey] = { at: at.toISOString(), note };
            this.jobs[idKey] = c.key;
            this.saveJobs();
            text += ` ${note}`;
          }
        }
      }
      status.set(c.row, text);
    }
    this.changeStatus = status;
  }

  // Regular clients' usual hours that are OPEN on Ticqet in the coming days.
  // Each open slot is reported once.
  openSlotItems(today) {
    const ahead = this.settings.openSlotCheckDaysAhead ?? 7;
    if (ahead <= 0) return [];
    const items = [];
    for (const d of dateWindow(today, ahead)) {
      const date = dateOf(d);
      for (const f of this.facilities) {
        const known = this.bookingsOn(f, d);
        if (known === undefined) continue; // not read: do not guess
        const booked = new Set(known.flatMap((b) => b.slots));
        for (const lr of lapsedRegularHours(this.regulars, date, f.name, booked, this.changes)) {
          const hidden = !isBookedEnough(lr, lr.openHours); // left out of the team's messages
          for (const r of slotsToRanges(lr.openHours)) {
            const key = `open|${isoDate(date)}|${f.ticqetEventId}|${lr.client}|${r.startHour}`;
            if (this.jobs[key]) continue;
            this.jobs[key] = true;
            items.push({ day: date, facility: f.name, client: lr.client, range: r, hidden });
          }
        }
      }
    }
    if (items.length) this.saveJobs();
    return items;
  }

  // Regular arrangements whose Until date is close - each told once.
  renewalItems(today) {
    const before = this.settings.renewalReminderDaysBefore ?? 3;
    const groups = new Map(); // client + until -> rows
    for (const r of this.regulars) {
      if (!r.until) continue;
      const until = dayFromIso(r.until);
      const left = daysBetween(today, until);
      const key = `renewal|${r.client}|${r.until}`;
      if (left < 0 || left > before || this.jobs[key]) continue;
      if (!groups.has(key)) groups.set(key, { client: r.client, until, daysLeft: left, rows: [] });
      groups.get(key).rows.push(r);
    }
    if (!groups.size) return [];
    const items = [];
    for (const [key, g] of groups) {
      this.jobs[key] = true;
      const places = new Map();
      for (const r of g.rows) {
        const range = compactRange(Math.floor(hhmmToMinutes(r.start) / 60), Math.floor(hhmmToMinutes(r.end) / 60));
        if (!places.has(r.facility)) places.set(r.facility, []);
        places.get(r.facility).push(`${r.day.slice(0, 3)} ${range}`);
      }
      const hours = [...places].map(([fac, list]) => `${fac || 'Facility'}: ${list.join(', ')}`).join('; ');
      items.push({ client: g.client, until: g.until, daysLeft: g.daysLeft, hours });
    }
    this.saveJobs();
    return items;
  }

  // Umuganda (last Saturday of the month): up to 3 days before, the sessions
  // booked during it, once. null if none.
  umugandaItems(today) {
    for (let i = 1; i <= UMUGANDA_NOTICE_DAYS; i++) {
      const date = addDays(today, i);
      const u = this.umugandaOn(date);
      if (!u) continue;
      const key = `umuganda|${isoDate(date)}`;
      if (this.jobs[key]) continue;
      const items = [];
      for (const f of this.facilities) {
        for (const s of this.sessionsFor(f, date)) {
          if (!s.off && !s.event && s.startHour * 60 < u.end && s.endHour * 60 > u.start) items.push({ ...s, facility: f.name });
        }
      }
      if (!items.length) continue;
      this.jobs[key] = this.stamp();
      this.saveJobs();
      return { date, span: u, items };
    }
    return null;
  }

  // Car-free days (from the Schedule Changes tab): after the morning update, up
  // to 3 days before, tell the admin about sessions booked during it, once. Not
  // only in the morning, because the City announces the date only a few days
  // ahead and the row may be added late.
  async carFreeHeadsUp() {
    const n = this.now();
    if (this.inQuietHours(n)) return;
    const today = this.today(n);
    if (!this.morningDone(today, n)) return;
    for (let i = 1; i <= CAR_FREE_NOTICE_DAYS; i++) {
      const date = addDays(today, i);
      const iso = isoDate(date);
      if (!this.changes.some((c) => c.kind === 'carfree' && c.date === iso)) continue;
      const key = `carfree|${iso}`;
      if (this.jobs[key]) continue;
      const items = [];
      for (const f of this.facilities) {
        const span = this.carFreeOn(date, f.name);
        if (!span) continue;
        if (!this.dayKnown(f, date)) return; // wait until Ticqet has been read
        for (const s of this.sessionsFor(f, date)) {
          if (!s.off && !s.event && s.startHour * 60 < span.end && s.endHour * 60 > span.start) items.push({ ...s, facility: f.name });
        }
      }
      this.jobs[key] = this.stamp();
      this.saveJobs();
      if (!items.length) continue; // nothing booked during it: no message needed
      await this.adminAlert('carfree', fmt.carFreeHeadsUp(date, this.carFreeOn(date), items));
    }
  }

  // Is Ticqet being read right now?
  healthy() {
    const thr = (this.settings.technicalAlertAfterMinutes ?? 15) * 60000;
    const now = this.nowMs();
    const last = this.source.lastContactAt ?? this.startedAt;
    const errAt = this.source.oldestErrorAt ?? null;
    return now - last <= thr && !(errAt && now - errAt > thr);
  }

  // Silence alarm: tell the admin if Ticqet cannot be read, so nobody mistakes
  // "no alerts" for "no bookings". And say when it is back.
  async checkSilence() {
    const ok = this.healthy();
    const now = this.nowMs();
    if (!ok && !this.silence.alerted) {
      if (this.inQuietHours()) return; // re-checked when quiet hours end
      const last = this.source.lastContactAt ?? this.startedAt;
      const errAt = this.source.oldestErrorAt ?? now;
      const mins = Math.max(1, Math.round((now - Math.min(last, errAt)) / 60000));
      this.silence = { alerted: true, since: Math.min(last, errAt) };
      const failing = this.source.failing || [];
      const what = failing.length && failing.length < this.facilities.length ? joinNames(failing) : '';
      log.error(`[engine] Ticqet unreadable for ${mins} min - alerting admin`);
      await this.send('technical', fmt.technicalAlert(mins, what), recipients(this.cfg, 'admin'));
    } else if (ok && this.silence.alerted) {
      const mins = Math.max(1, Math.round((now - this.silence.since) / 60000));
      this.silence = { alerted: false, since: null };
      log.info('[engine] Ticqet readable again');
      await this.adminAlert('technical-recovered', fmt.technicalRecovered(mins));
    }
  }

  // One welcome per channel, once the agent has actually read Ticqet and there
  // is someone to welcome (contacts may be added after the agent starts).
  async maybeWelcome() {
    const channel = this.settings.channel;
    const key = `welcome|${channel}`;
    if (this.jobs[key] || this.settings.sendWelcome === false) return;
    if (!this.dayKnown(this.facilities[0], this.today())) return;
    if (this.inQuietHours()) return;
    const everyone = recipients(this.cfg, 'everyone');
    if (!everyone.length) return;
    this.jobs[key] = this.stamp();
    this.jobs.watching = this.facilities.map((f) => f.ticqetEventId);
    this.saveJobs();
    await this.send('welcome', fmt.welcome({
      channelName: channelName(channel),
      facilities: this.facilities.map((f) => f.name),
      dailyTime: clockLabelMinutes(hhmmToMinutes(this.settings.dailyUpdateTime)),
      adminName: adminName(this.cfg),
    }), everyone);
  }

  // Once, to everyone: what changed in the emails with this version. Outside
  // quiet hours, once Ticqet has been read.
  async maybeWhatsNew() {
    if (this.jobs[WHATS_NEW_KEY]) return;
    if (this.inQuietHours()) return;
    if (!this.dayKnown(this.facilities[0], this.today())) return;
    const everyone = recipients(this.cfg, 'everyone');
    if (!everyone.length) return;
    this.jobs[WHATS_NEW_KEY] = this.stamp();
    this.saveJobs();
    await this.send('whats-new', fmt.whatsNew({
      confirmMinutes: this.settings.confirmMinutes,
      instantAlertDays: this.settings.instantAlertDays,
      reminderMinutes: this.settings.attendantReminderMinutes,
      adminName: adminName(this.cfg),
    }), everyone);
  }

  // Facilities added to an agent that is already running: tell everyone once,
  // after their bookings are read (and noted quietly, not announced).
  async maybeAnnounceFacilities() {
    const ids = this.facilities.map((f) => f.ticqetEventId);
    if (this.jobs.watching === null || this.jobs.watching === undefined) {
      this.jobs.watching = ids; // a new install: the welcome names them all
      this.saveJobs();
      return;
    }
    const kept = this.jobs.watching.filter((id) => ids.includes(id));
    if (kept.length !== this.jobs.watching.length) {
      this.jobs.watching = kept;
      this.saveJobs();
    }
    const added = this.facilities.filter((f) => !kept.includes(f.ticqetEventId));
    if (!added.length) return;
    if (!this.jobs[`welcome|${this.settings.channel}`] && this.settings.sendWelcome !== false) return; // the welcome will name them
    const today = this.today();
    if (added.some((f) => !this.dayKnown(f, today)) || this.inQuietHours()) return;
    const everyone = recipients(this.cfg, 'everyone');
    if (!everyone.length) return;
    this.jobs.watching = [...kept, ...added.map((f) => f.ticqetEventId)];
    this.saveJobs();
    await this.send('facilities-added', fmt.facilitiesAdded(added.map((f) => f.name)), everyone);
  }

  // Server double-check of today plus one other date, rotating through the window.
  async probe() {
    if (!this.source.probe || !this.watchedLabels.length) return;
    const labels = this.watchedLabels;
    this.probeCursor = labels.length > 1 ? (this.probeCursor % (labels.length - 1)) + 1 : 0;
    await this.source.probe([...new Set([labels[0], labels[this.probeCursor]])]);
  }

  // Events in the coming days, for the Status tab: "Sat 10 Oct: Multi-Purpose Court 7AM-12AM".
  upcomingEvents(days = 14) {
    const out = [];
    if (!(this.settings.eventMinHours > 0)) return out;
    for (const d of dateWindow(this.today(), days)) {
      for (const f of this.facilities) {
        const list = (this.liveBookingsOn(f, d) || []).filter((b) => this.isEventBooking(b));
        if (!list.length) continue;
        const ranges = slotsToRanges(list.flatMap((b) => b.slots));
        out.push(`${shortDate(d.y, d.m, d.d)}: ${f.name} ${ranges.map((r) => compactRange(r.startHour, r.endHour)).join(' + ')}`);
      }
    }
    return out;
  }

  // Once a day, forget reminder flags and job marks older than two weeks.
  prune() {
    const today = this.today();
    const iso = isoDate(today);
    if (this.jobs.lastPrune === iso) return;
    const cutoff = (days) => new Date(Date.UTC(today.y, today.m - 1, today.d - days)).toISOString().slice(0, 10);
    const remCut = cutoff(7);
    for (const k of [...this.reminders]) if ((k.split('|')[1] || '') < remCut) this.reminders.delete(k);
    const jobCut = cutoff(14);
    for (const k of Object.keys(this.jobs)) {
      const m = k.match(/^(?:morning|sent|capNotice|alertsPaused|open|late|event|chg|chgid|umuganda|carfree|ign|played|report)\|(\d{4}-\d{2}-\d{2})/);
      if (m && m[1] < jobCut) delete this.jobs[k];
    }
    this.jobs.lastPrune = iso;
    store.saveReminders(this.reminders);
    this.saveJobs();
  }

  // ---------- the Played tab ----------

  // Each past date still in the snapshot is recorded once (job mark
  // played|<iso>) before it leaves the snapshot: at the first run after
  // midnight, and the dates missed while the agent was off. Dates never read
  // are not recorded.
  recordPlayed(keepLabels) {
    const todayIso = isoDate(this.today());
    const dates = new Map(); // iso -> [[facility, date]]
    for (const f of this.facilities) {
      for (const label of Object.keys(this.snapshot.days[f.ticqetEventId] || {})) {
        const date = keepLabels.has(label) ? null : dayFromLabel(label);
        if (!date) continue;
        const iso = isoDate(date);
        if (iso >= todayIso || this.jobs[`played|${iso}`]) continue;
        if (!dates.has(iso)) dates.set(iso, []);
        dates.get(iso).push([f, date]);
      }
    }
    if (!dates.size) return;
    // A row already written (its mark was lost, say the memory could not be
    // saved after the rows went to the tab) is never written twice.
    const written = store.loadPlayed();
    const isWritten = (r) => written.some((w) => w.date === r.date && sameName(w.facility, r.facility) && sameClient(w.client, r.client));
    for (const iso of [...dates.keys()].sort()) {
      const rows = dates.get(iso).flatMap(([f, date]) => this.playedRows(f, date)).filter((r) => !isWritten(r));
      if (rows.length) store.appendPlayed(rows);
      this.jobs[`played|${iso}`] = true;
    }
    this.saveJobs();
  }

  // One Played row per regular team's usual session at a facility on a date
  // (both Types), in time order:
  //   moved by Schedule Changes      -> Yes, the new hours
  //   booked inside their hours      -> Yes, the hours booked (not events, not ignored)
  //   otherwise                      -> No, the usual hours: "Event booked" or "Not booked on Ticqet"
  //   cancelled by Schedule Changes  -> No, the usual hours
  playedRows(f, date) {
    const base = { date: isoDate(date), day: WEEKDAYS[weekdayOf(date.y, date.m, date.d)].slice(0, 3), facility: f.name };
    const list = this.liveBookingsOn(f, date) || [];
    const why = (what, c) => {
      const reason = String(c.reason || '').trim().replace(/[.\s]+$/, '');
      return reason ? `${what}: ${reason}` : what;
    };
    const plan = this.plan(f.name, date);
    const rows = [];
    for (const w of plan.windows) {
      const usual = { time: spacedRange(w.startHour, w.endHour), hours: w.endHour - w.startHour };
      const inside = (h) => h >= w.startHour && h < w.endHour;
      let row;
      if (w.change && w.change.kind === 'moved') {
        row = { ...usual, played: 'Yes', note: why('Moved (Schedule Changes)', w.change) };
      } else {
        const booked = [...new Set(list
          .filter((b) => !this.isEventBooking(b) && b.slots.length && b.slots.every(inside))
          .flatMap((b) => b.slots))];
        if (booked.length) {
          row = {
            time: slotsToRanges(booked).map((r) => spacedRange(r.startHour, r.endHour)).join(' + '),
            hours: booked.length,
            played: 'Yes',
            note: booked.length < usual.hours ? 'Part of their usual hours' : '',
          };
        } else {
          const event = list.some((b) => this.isEventBooking(b) && b.slots.some(inside));
          row = { ...usual, played: 'No', note: event ? 'Event booked' : 'Not booked on Ticqet' };
        }
      }
      rows.push([w.startHour, { ...base, client: w.client, ...row }]);
    }
    for (const o of plan.off) {
      if (!o.change || o.change.kind !== 'cancelled') continue;
      rows.push([o.startHour, {
        ...base, client: o.client, time: spacedRange(o.startHour, o.endHour), hours: o.endHour - o.startHour,
        played: 'No', note: why('Cancelled (Schedule Changes)', o.change),
      }]);
    }
    return rows.sort((a, b) => a[0] - b[0]).map(([, r]) => r);
  }

  // A one-line status for the log.
  status() {
    const last = this.source.lastContactAt;
    const known = this.facilities.reduce((n, f) => n + Object.keys(this.snapshot.days[f.ticqetEventId] || {}).length, 0);
    const sent = this.jobs[`sent|${isoDate(this.today())}`] || 0;
    const ago = last ? `${Math.round((this.nowMs() - last) / 1000)}s ago` : 'never';
    return `watching ${this.facilities.length} facilities x ${this.watchedLabels.length} days (${known} loaded), Ticqet last answered ${ago}, ${sent} messages sent today, ${this.deferred.length} held`;
  }
}
