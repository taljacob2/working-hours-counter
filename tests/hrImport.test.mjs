// Rules of the HR office-hours import (src/lib/hrImport.js): what replaces what,
// where a colliding home session moves to, when home time is cut, vacation
// sync, and that applying and reverting an import are exact.
//
// Run: npm test
//
// Everything is built in local time and read back in local time, so the tests
// don't depend on the machine's timezone.

import test from 'node:test'
import assert from 'node:assert/strict'
import { planHrImport, applyHrImport, applyPlanToLogs, revertOverrideChanges } from '../src/lib/hrImport.js'
import { computeNetMs } from '../src/lib/timeUtils.js'

// ── Fixtures ──────────────────────────────────────────────────────────────

const OFFICE = {
  '2026-07-01': ['09:00-17:30'],
  '2026-07-02': ['09:10-18:00'],
  '2026-07-05': ['09:00-17:00'],
  '2026-07-07': ['09:00-17:00'],
  '2026-07-08': ['08:30-17:15'],
  '2026-07-12': ['08:30-12:30', '13:30-17:00'],
  '2026-07-13': ['09:00-17:00'],
  '2026-07-14': ['09:00-23:30'],
  '2026-07-15': ['09:00-17:00'],
  '2026-07-20': ['09:00-17:00'],
  '2026-07-22': ['09:00-17:00'],
}
const VACATIONS = ['2026-07-06', '2026-07-09', '2026-07-21', '2026-07-27', '2026-07-28']

/** A July 2026 sheet in the shape report_core.parse_office_hours returns. */
function sheet(office = OFFICE, { vacations = VACATIONS, printDate = '2026-07-26' } = {}) {
  const days = []
  for (let d = 1; d <= 31; d++) {
    const date = `2026-07-${String(d).padStart(2, '0')}`
    days.push({
      date,
      vacation: vacations.includes(date),
      incomplete: false,
      intervals: (office[date] ?? []).map(range => {
        const [start, end] = range.split('-')
        return { start, end, source: 'hr' }
      }),
    })
  }
  return { year: 2026, month: 7, printDate, days }
}

let seq = 0
const log = (dk, time, platform, action) => ({
  id: `L${++seq}`, user_id: 'u1', platform, action,
  timestamp: new Date(`${dk}T${time}`).toISOString(), date_key: dk, created_at: 'x', note: '',
})
const session = (dk, start, end, platform) => [log(dk, start, platform, 'resume'), log(dk, end, platform, 'pause')]

const hm = ts => {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
/** A day's sessions on one platform as 'HH:MM-HH:MM HH:MM-HH:MM'. */
function sessions(logs, dk, platform) {
  const out = []
  let open = null
  const dayLogs = logs.filter(l => l.date_key === dk && l.platform === platform)
    .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp))
  for (const l of dayLogs) {
    if (l.action === 'resume') open = l
    else if (open) { out.push(`${hm(open.timestamp)}-${hm(l.timestamp)}`); open = null }
  }
  return out.join(' ')
}
const home = (logs, dk) => sessions(logs, dk, 'home')
const office = (logs, dk) => sessions(logs, dk, 'office')
const MIN = 60_000

const LOGS = [
  // 07-01  HR 09:00-17:30. App office differs; a home session on each side sits inside the 45 min commute gap.
  ...session('2026-07-01', '08:52:20', '17:21:10', 'office'),
  ...session('2026-07-01', '06:30:00', '08:30:00', 'home'),
  ...session('2026-07-01', '18:00:00', '19:30:00', 'home'),
  // 07-02  HR 09:10-18:00. App office already matches to the minute.
  ...session('2026-07-02', '09:10:40', '18:00:20', 'office'),
  // 07-05  HR 09:00-17:00. No app office; one home session spans the whole office stay (a forgotten pause).
  ...session('2026-07-05', '08:00:00', '18:00:00', 'home'),
  // 07-07  HR 09:00-17:00. Home session entirely inside office hours.
  ...session('2026-07-07', '12:00:00', '13:00:00', 'home'),
  // 07-08  HR 08:30-17:15. Orphan office clock-in (never clocked out); far-away home session.
  log('2026-07-08', '08:20:00', 'office', 'resume'),
  ...session('2026-07-08', '20:00:00', '21:00:00', 'home'),
  // 07-12  HR 08:30-12:30 and 13:30-17:00. Home session in the break between the two stays.
  ...session('2026-07-12', '12:40:00', '13:20:00', 'home'),
  // 07-13  HR 09:00-17:00. Two back-to-back morning home sessions; only the later one is too close.
  ...session('2026-07-13', '05:30:00', '06:28:00', 'home'),
  ...session('2026-07-13', '06:30:00', '08:30:00', 'home'),
  // 07-14  HR 09:00-23:30. Home session after a late office exit: no room left in the evening.
  ...session('2026-07-14', '23:35:00', '23:55:00', 'home'),
  // 07-06  HR vacation, app has office logs.
  ...session('2026-07-06', '09:00:00', '17:00:00', 'office'),
  // 07-19  covered by the sheet, HR has nothing, app has office logs.
  ...session('2026-07-19', '09:00:00', '17:00:00', 'office'),
  // 07-29  after the print date (26/07): the sheet says nothing about it.
  ...session('2026-07-29', '09:00:00', '17:00:00', 'office'),
  // another month entirely
  ...session('2026-06-30', '09:00:00', '17:00:00', 'office'),
]

const BASE = {
  parsed: sheet(), logs: LOGS, dayOverrides: {},
  commuteGapMinutes: 45, minHomeSessionMinutes: 15,
  now: new Date('2026-08-03T12:00:00'),
}
const plan = planHrImport(BASE)
const day = (p, dk) => p.days.find(d => d.date === dk)

// ── Office hours ──────────────────────────────────────────────────────────

test('office logs are replaced by HR, added where missing, left alone where they match', () => {
  const R = plan.resultLogs
  assert.equal(plan.monthKey, '2026-07')
  assert.equal(day(plan, '2026-07-01').office, 'replaced')
  assert.equal(office(R, '2026-07-01'), '09:00-17:30')
  assert.equal(day(plan, '2026-07-05').office, 'added')
  assert.equal(office(R, '2026-07-05'), '09:00-17:00')
  assert.equal(office(R, '2026-07-12'), '08:30-12:30 13:30-17:00')

  assert.equal(day(plan, '2026-07-02'), undefined, 'a matching day is not listed')
  assert.ok(R.filter(l => l.date_key === '2026-07-02').every(l => LOGS.includes(l)), 'and its rows are untouched')
  assert.equal(plan.stats.officeDaysChanged, 10)
  assert.equal(plan.stats.unchangedDays, 1)
  assert.ok(plan.inserts.filter(l => l.platform === 'office').every(l => l.note === 'HR import'))
})

test('an unfinished office entry on a past day is replaced by HR\'s pair', () => {
  const R = plan.resultLogs
  assert.equal(office(R, '2026-07-08'), '08:30-17:15')
  assert.equal(R.filter(l => l.date_key === '2026-07-08' && l.platform === 'office').length, 2)
})

test('office logs HR has no record of are kept unless asked, and never touched past the print date', () => {
  assert.equal(day(plan, '2026-07-19').office, 'unlisted')
  assert.equal(office(plan.resultLogs, '2026-07-19'), '09:00-17:00')
  assert.equal(day(plan, '2026-07-06').office, 'unlisted')
  assert.equal(plan.stats.uncoveredDays, 1)
  assert.equal(office(plan.resultLogs, '2026-07-29'), '09:00-17:00')
  assert.equal(office(plan.resultLogs, '2026-06-30'), '09:00-17:00', 'other months are out of scope')

  const strict = planHrImport({ ...BASE, removeUnlistedOffice: true })
  assert.equal(day(strict, '2026-07-19').office, 'removed')
  assert.equal(office(strict.resultLogs, '2026-07-19'), '')
  assert.equal(office(strict.resultLogs, '2026-07-06'), '')
  assert.equal(office(strict.resultLogs, '2026-07-29'), '09:00-17:00')

  // Without a print date, the sheet vouches only up to the last day it has an entry for (07-22).
  const noPrint = planHrImport({ ...BASE, parsed: sheet(OFFICE, { printDate: '' }), removeUnlistedOffice: true })
  assert.equal(office(noPrint.resultLogs, '2026-07-19'), '')
  assert.equal(office(noPrint.resultLogs, '2026-07-29'), '09:00-17:00')
})

test('HR stays that touch are stored as one continuous stay', () => {
  const p = planHrImport({ ...BASE, parsed: sheet({ '2026-07-13': ['09:00-13:00', '13:00-18:00'] }) })
  assert.equal(office(p.resultLogs, '2026-07-13'), '09:00-18:00')
})

// ── Home sessions: moved, not cut ─────────────────────────────────────────

test('a home session inside the commute gap is moved clear of it, keeping its length', () => {
  assert.equal(home(plan.resultLogs, '2026-07-01'), '06:15-08:15 18:15-19:45')
  assert.deepEqual(
    day(plan, '2026-07-01').home.map(h => [h.kind, h.reason, h.shiftMs / MIN, h.lostMs]),
    [['moved', 'gap', -15, 0], ['moved', 'gap', 15, 0]],
  )
})

test('a session that isn\'t in the way is left exactly where it is', () => {
  assert.equal(home(plan.resultLogs, '2026-07-08'), '20:00-21:00')
  assert.equal(day(plan, '2026-07-08').home.length, 0)
})

test('a session standing where a moved one lands is pushed along, not jumped over', () => {
  assert.equal(home(plan.resultLogs, '2026-07-13'), '05:16-06:14 06:15-08:15')
  const [pushed, moved] = day(plan, '2026-07-13').home.sort((a, b) => a.from.start.localeCompare(b.from.start))
  assert.deepEqual([pushed.kind, pushed.reason, pushed.shiftMs / MIN, pushed.lostMs], ['moved', 'room', -14, 0])
  assert.deepEqual([moved.kind, moved.reason, moved.shiftMs / MIN, moved.lostMs], ['moved', 'gap', -15, 0])
})

test('with no room on its own side of the office stay, a session moves to the nearest free time', () => {
  // Between two stays: the evening is nearer than the early morning.
  assert.equal(home(plan.resultLogs, '2026-07-12'), '17:45-18:25')
  assert.equal(day(plan, '2026-07-12').home[0].lostMs, 0)
  // After an exit at 23:30 there is no evening left — it goes right before the commute in.
  assert.equal(home(plan.resultLogs, '2026-07-14'), '07:55-08:15')
  assert.equal(day(plan, '2026-07-14').home[0].lostMs, 0)
})

test('a session shorter than the minimum length still moves whole', () => {
  const logs = session('2026-07-15', '08:20:00', '08:30:00', 'home')
  const p = planHrImport({ ...BASE, logs })
  assert.equal(home(p.resultLogs, '2026-07-15'), '08:05-08:15')
})

test('moved time never lands in the future', () => {
  const now = new Date('2026-07-22T18:00:00')
  const logs = session('2026-07-22', '17:10:00', '17:50:00', 'home')
  const p = planHrImport({ ...BASE, logs, now })
  assert.equal(home(p.resultLogs, '2026-07-22'), '07:35-08:15')
  assert.ok(p.resultLogs.every(l => new Date(l.timestamp) <= now))
})

test('when no single gap is big enough the session is split, without stranding a sliver', () => {
  // Office 02:00-22:30 leaves 00:00-01:15 (75 min) free, and 23:15 up to the
  // next day's first log at 00:10, less a minute (54 min).
  const parsed = sheet({ '2026-07-15': ['02:00-22:30'] })
  const nextDay = session('2026-07-16', '00:10:00', '00:40:00', 'home')
  const fits = planHrImport({ ...BASE, parsed, logs: [...session('2026-07-15', '00:20:00', '01:55:00', 'home'), ...nextDay] })
  assert.equal(home(fits.resultLogs, '2026-07-15'), '00:00-01:15 23:15-23:35')
  assert.deepEqual([day(fits, '2026-07-15').home[0].kind, day(fits, '2026-07-15').home[0].lostMs], ['split', 0])

  // 85 min: filling the first gap would leave 10 min, too short to stand alone — so it gives up 5.
  const sliver = planHrImport({ ...BASE, parsed, logs: [...session('2026-07-15', '00:20:00', '01:45:00', 'home'), ...nextDay] })
  assert.equal(home(sliver.resultLogs, '2026-07-15'), '00:05-01:15 23:15-23:30')
  assert.equal(day(sliver, '2026-07-15').home[0].lostMs, 0)
})

// ── Sessions that cross midnight ──────────────────────────────────────────
// A session counts toward the day it started (src/lib/sessionDay.js).

test('a session moved late in the evening runs past midnight, staying filed under its own day', () => {
  // The same day as above with nothing on the next day: the evening gap now holds all 95 minutes.
  const p = planHrImport({ ...BASE, parsed: sheet({ '2026-07-15': ['02:00-22:30'] }), logs: session('2026-07-15', '00:20:00', '01:55:00', 'home') })
  assert.equal(home(p.resultLogs, '2026-07-15'), '23:15-00:50')
  assert.equal(home(p.resultLogs, '2026-07-16'), '', 'its pause stays filed under the day it started')
  const h = day(p, '2026-07-15').home[0]
  assert.deepEqual([h.kind, h.to], ['moved', [{ start: '23:15', end: '00:50', endsNextDay: true }]])
})

test('moved time never starts after midnight', () => {
  // HR 05:00-23:30 with its commute gap leaves room after 00:15 on the next day, but a
  // session may only end there, not start, so it goes before the office stay instead.
  const p = planHrImport({ ...BASE, parsed: sheet({ '2026-07-15': ['05:00-23:30'] }), logs: session('2026-07-15', '22:00:00', '23:00:00', 'home') })
  assert.equal(home(p.resultLogs, '2026-07-15'), '03:15-04:15')
  const startsAfterMidnight = p.resultLogs.some(l => l.date_key === '2026-07-15' && l.action === 'resume' && new Date(l.timestamp) >= new Date('2026-07-16T00:00:00'))
  assert.equal(startsAfterMidnight, false)
})

test('a session the app once filed under two days is filed under the day it started again', () => {
  const logs = [log('2026-07-15', '23:10:00', 'home', 'resume'), log('2026-07-16', '00:40:00', 'home', 'pause')]
  const p = planHrImport({ ...BASE, parsed: sheet({}), logs })
  assert.deepEqual(p.rejoined.map(r => [r.date, r.platform, r.start, r.end, r.endsOn]), [['2026-07-15', 'home', '23:10', '00:40', '2026-07-16']])
  assert.equal(home(p.resultLogs, '2026-07-15'), '23:10-00:40')
  // The update names the app's own row, so the journal records the day it was filed under before.
  const u = p.updates.find(x => x.log.id === logs[1].id)
  assert.deepEqual([u.log.date_key, u.newDateKey, u.newTs], ['2026-07-16', '2026-07-15', logs[1].timestamp])
  assert.ok(p.hasChanges)
})

test('a session filed under two days that is longer than the daily maximum is left for a hand fix', () => {
  const logs = [log('2026-07-15', '09:00:00', 'home', 'resume'), log('2026-07-16', '00:40:00', 'home', 'pause')]
  const p = planHrImport({ ...BASE, parsed: sheet({}), logs, maximumDailyHours: 12 })
  assert.equal(p.rejoined.length, 0)
  assert.deepEqual(p.leftSplit.map(r => [r.date, r.start, r.end]), [['2026-07-15', '09:00', '00:40']])
  assert.equal(p.updates.length, 0)
})

test('a rejoined session that collides with HR\'s office hours is moved like any other, its pause refiled too', () => {
  const logs = [log('2026-07-15', '23:00:00', 'home', 'resume'), log('2026-07-16', '01:00:00', 'home', 'pause')]
  const p = planHrImport({ ...BASE, parsed: sheet({ '2026-07-15': ['18:00-23:30'] }), logs })
  assert.equal(home(p.resultLogs, '2026-07-15'), '15:15-17:15')
  const u = p.updates.find(x => x.log.id === logs[1].id)
  assert.deepEqual([u.log.date_key, u.newDateKey], ['2026-07-16', '2026-07-15'])
  assert.equal(p.updates.filter(x => x.log.id === logs[1].id).length, 1, 'one update per row')
})

test('time the previous day\'s session runs into after midnight is taken', () => {
  // 07-15's session runs to 01:30 on 07-16. On 07-16, HR 01:45-12:00 and its
  // commute gap leave 00:00-01:00 free but for that session, so 07-16's own
  // colliding session goes after the office stay instead.
  const logs = [...session('2026-07-15', '23:00:00', '01:30:00', 'home'), ...session('2026-07-16', '00:40:00', '01:10:00', 'home')]
  logs[1].timestamp = new Date('2026-07-16T01:30:00').toISOString()  // filed under 07-15, ends on 07-16
  const p = planHrImport({ ...BASE, parsed: sheet({ '2026-07-16': ['01:45-12:00'] }), logs })
  assert.equal(home(p.resultLogs, '2026-07-16'), '12:45-13:15')
})

test('a day whose session started that day and still runs past midnight is left until it ends', () => {
  const logs = [log('2026-07-15', '23:00:00', 'home', 'resume')]
  const p = planHrImport({ ...BASE, parsed: sheet({ '2026-07-15': ['09:00-17:00'] }), logs, now: new Date('2026-07-16T00:30:00') })
  const d = day(p, '2026-07-15')
  assert.deepEqual([d.office, d.note], ['skipped', 'A session started this day is still running'])
})

// ── Home sessions: the two cases where time is cut ────────────────────────

test('home time inside HR\'s office hours is moved with the rest by default', () => {
  // The owner chose this default on 2026-11-28 (docs/design.md). The whole ten
  // hours fit in one piece after the office stay, running past midnight to 03:45
  // (the next day's first log is at 09:00), and one piece wins over a split.
  assert.equal(home(plan.resultLogs, '2026-07-05'), '17:45-03:45')
  assert.equal(day(plan, '2026-07-05').home[0].kind, 'moved')
  assert.equal(home(plan.resultLogs, '2026-07-07'), '07:15-08:15')
  assert.equal(plan.stats.lostHomeMs, 0)
  assert.equal(plan.stats.overlapHomeMs / MIN, 540, 'still reported, so the preview can say so and offer to cut it')
})

test('…and cut when asked, the rest of the session still moved', () => {
  const p = planHrImport({ ...BASE, moveOfficeOverlap: false })
  // 08:00-18:00 around an office stay of 09:00-17:00: 8h are office time, an hour on each side survives.
  assert.equal(home(p.resultLogs, '2026-07-05'), '07:15-08:15 17:45-18:45')
  const spanning = day(p, '2026-07-05').home[0]
  assert.deepEqual([spanning.kind, spanning.reason, spanning.lostMs / MIN, spanning.overlapCutMs / MIN], ['shortened', 'overlap', 480, 480])

  assert.equal(home(p.resultLogs, '2026-07-07'), '')
  const inside = day(p, '2026-07-07').home[0]
  assert.deepEqual([inside.kind, inside.lostMs / MIN, inside.overlapCutMs / MIN], ['removed', 60, 60])

  assert.equal(p.stats.lostHomeMs / MIN, 540, 'nothing is cut except time inside office hours')
  assert.equal(p.stats.overlapHomeMs / MIN, 540)
})

test('a day with no free time left is the only other reason to cut', () => {
  const p = planHrImport({ ...BASE, parsed: sheet({ '2026-07-15': ['00:30-23:30'] }), logs: session('2026-07-15', '00:05:00', '00:25:00', 'home') })
  assert.equal(home(p.resultLogs, '2026-07-15'), '')
  const h = day(p, '2026-07-15').home[0]
  assert.deepEqual([h.kind, h.reason, h.lostMs / MIN, h.overlapCutMs], ['removed', 'gap', 20, 0])
})

// ── Options ───────────────────────────────────────────────────────────────

test('with the commute gap off, only sessions that truly overlap office hours are touched', () => {
  // With the overlap cut, so that the last line can check what is left of it.
  const p = planHrImport({ ...BASE, enforceCommuteGap: false, moveOfficeOverlap: false })
  assert.equal(home(p.resultLogs, '2026-07-01'), '06:30-08:30 18:00-19:30')
  assert.equal(home(p.resultLogs, '2026-07-12'), '12:40-13:20')
  assert.equal(home(p.resultLogs, '2026-07-13'), '05:30-06:28 06:30-08:30')
  assert.equal(home(p.resultLogs, '2026-07-14'), '23:35-23:55')
  assert.equal(home(p.resultLogs, '2026-07-07'), '')
  // …and what's left of an overlapping one keeps a minute clear of the office stay.
  assert.equal(home(p.resultLogs, '2026-07-05'), '07:59-08:59 17:01-18:01')
})

test('no two logs of a day ever share a timestamp', () => {
  // computeNetMs pairs resume/pause across platforms in timestamp order, so a
  // tie would make the day's total depend on how the tie happens to sort.
  const clash = ls => {
    const seen = new Set()
    return ls.some(l => seen.has(l.date_key + l.timestamp) || !seen.add(l.date_key + l.timestamp))
  }
  // The overlap is cut here, which leaves home time right up against the office stay.
  const noGap = planHrImport({ ...BASE, enforceCommuteGap: false, moveOfficeOverlap: false })
  assert.ok(!clash(plan.resultLogs))
  assert.ok(!clash(noGap.resultLogs))
  assert.ok(!clash(planHrImport({ ...BASE, commuteGapMinutes: 0 }).resultLogs))
  assert.ok(!clash(planHrImport({ ...BASE, moveOfficeOverlap: false }).resultLogs))

  const net = (ls, dk, dir) => computeNetMs(ls.filter(l => l.date_key === dk)
    .sort((a, b) => (new Date(a.timestamp) - new Date(b.timestamp)) || dir * a.id.localeCompare(b.id)))
  assert.equal(net(noGap.resultLogs, '2026-07-05', 1) / MIN, 60 + 480 + 60)
  assert.equal(net(noGap.resultLogs, '2026-07-05', -1) / MIN, 60 + 480 + 60)
})

// ── Vacation days ─────────────────────────────────────────────────────────

test('HR\'s vacation days become off days in the app', () => {
  assert.deepEqual(plan.overrideChanges.map(c => c.date), VACATIONS)
  assert.ok(plan.overrideChanges.every(c => c.old === null && c.new === 'off'))
  assert.deepEqual(plan.resultDayOverrides, Object.fromEntries(VACATIONS.map(d => [d, 'off'])))
  assert.equal(plan.stats.vacationDaysSynced, 5)
  assert.ok(day(plan, '2026-07-09').vacationSynced, 'a vacation-only day is listed in the preview')
  assert.ok(day(plan, '2026-07-27').vacationSynced, 'including one booked for after the print date')
})

test('existing overrides: an off day stays, a work day gives way to HR, app-only off days are left alone', () => {
  const dayOverrides = { '2026-07-21': 'off', '2026-07-09': 'work', '2026-07-23': 'off' }
  const p = planHrImport({ ...BASE, dayOverrides })
  assert.deepEqual(p.overrideChanges.find(c => c.date === '2026-07-09'), { date: '2026-07-09', old: 'work', new: 'off' })
  assert.equal(p.overrideChanges.some(c => c.date === '2026-07-21'), false)
  assert.equal(p.resultDayOverrides['2026-07-23'], 'off', 'an off day HR has no vacation for is how one gets reported to HR')
  assert.deepEqual(dayOverrides, { '2026-07-21': 'off', '2026-07-09': 'work', '2026-07-23': 'off' }, 'the input is not mutated')
})

test('a vacation-only sheet is still an import worth applying', () => {
  const p = planHrImport({ ...BASE, parsed: sheet({}), logs: [] })
  assert.ok(p.hasChanges)
  assert.equal(p.changeCount, 5)
  assert.equal(p.deletes.length + p.updates.length + p.inserts.length, 0)
})

test('reverting override changes restores the old values but respects later edits', () => {
  const changes = [{ date: 'a', old: null, new: 'off' }, { date: 'b', old: 'work', new: 'off' }, { date: 'c', old: null, new: 'off' }]
  const current = { a: 'off', b: 'off', c: 'work', d: 'off' }
  assert.deepEqual(revertOverrideChanges(current, changes), { b: 'work', c: 'work', d: 'off' })
  assert.deepEqual(revertOverrideChanges(current, undefined), current)
})

// ── Days that must be skipped ─────────────────────────────────────────────

test('today is skipped while a session is running, but the same open entry on a past day is replaced', () => {
  const logs = [log('2026-07-22', '09:05:00', 'office', 'resume')]
  const live = planHrImport({ ...BASE, logs, now: new Date('2026-07-22T15:00:00') })
  assert.equal(day(live, '2026-07-22').office, 'skipped')
  assert.ok(live.resultLogs.includes(logs[0]))
  assert.equal(day(planHrImport({ ...BASE, logs }), '2026-07-22').office, 'replaced')
})

test('an HR row that is incomplete or runs backwards is skipped untouched', () => {
  const incomplete = sheet()
  incomplete.days.find(d => d.date === '2026-07-01').incomplete = true
  const p = planHrImport({ ...BASE, parsed: incomplete })
  assert.equal(day(p, '2026-07-01').office, 'skipped')
  assert.equal(office(p.resultLogs, '2026-07-01'), '08:52-17:21')
  assert.equal(home(p.resultLogs, '2026-07-01'), '06:30-08:30 18:00-19:30')

  const backwards = planHrImport({ ...BASE, parsed: sheet({ '2026-07-01': ['20:00-08:00'] }) })
  assert.equal(day(backwards, '2026-07-01').office, 'skipped')
})

// ── A sheet this app already merged into ──────────────────────────────────

for (const coloured of [false, true]) {
  test(`entries the app's own merge wrote are not imported as HR's (${coloured ? 'coloured' : 'plain'} home hours)`, () => {
    const parsed = sheet({ '2026-07-01': ['09:00-17:30', '06:15-08:15', '18:15-19:45'], '2026-07-19': ['09:00-17:00'] }, { vacations: [] })
    const d1 = parsed.days.find(d => d.date === '2026-07-01')
    if (coloured) { d1.intervals[1].source = 'home'; d1.intervals[2].source = 'home' }
    parsed.days.find(d => d.date === '2026-07-19').intervals[0].source = 'office_backfill'
    const logs = [
      ...session('2026-07-01', '09:00:10', '17:30:30', 'office'),
      ...session('2026-07-01', '06:15:15', '08:15:00', 'home'),
      ...session('2026-07-01', '18:15:00', '19:45:40', 'home'),
      ...session('2026-07-19', '09:00:00', '17:00:00', 'office'),
    ]
    const p = planHrImport({ ...BASE, parsed, logs })
    assert.equal(office(p.resultLogs, '2026-07-01'), '09:00-17:30')
    assert.equal(home(p.resultLogs, '2026-07-01'), '06:15-08:15 18:15-19:45')
    assert.equal(p.stats.ignoredOwnEntries, 3)
    assert.equal(day(p, '2026-07-19').office, 'unlisted', 'a backfilled day is not HR-confirmed')
    assert.equal(p.hasChanges, false)
  })
}

// ── Applying, re-applying and undoing ─────────────────────────────────────

test('importing the same sheet again changes nothing', () => {
  const again = planHrImport({ ...BASE, logs: plan.resultLogs, dayOverrides: plan.resultDayOverrides })
  assert.equal(again.hasChanges, false)
  assert.ok(again.days.every(d => d.office === 'unlisted'))
})

/** Thenable, chainable stand-in for the Supabase query builder. `failOn` names the
 * call to fail ('table.op'), `failTimes` how often (Infinity = always). */
function fakeSb(rows, { overrides = {}, failOn = null, failTimes = Infinity } = {}) {
  const db = {
    work_logs: rows.map(r => ({ ...r })),
    rebalance_history: [],
    work_settings: [{ key: 'dayOverrides', value: JSON.stringify(overrides) }],
  }
  const calls = []
  const done = (data, error = null) => ({ data, error })
  const run = (name, fn) => {
    calls.push(name)
    if (name === failOn && failTimes > 0) { failTimes--; return done(null, new Error(`${name} failed`)) }
    return fn()
  }
  return {
    db, calls,
    from(table) {
      return {
        insert(payload) {
          const arr = Array.isArray(payload) ? payload : [payload]
          const res = run(`${table}.insert`, () => {
            if (arr.some(r => r.id && db[table].some(x => x.id === r.id))) return done(null, new Error('duplicate key'))
            const stored = arr.map(r => ({ id: `row${db[table].length + 1}`, user_id: 'u1', created_at: 'server', ...r }))
            db[table].push(...stored)
            return done(stored)
          })
          const rows = Promise.resolve(res)
          rows.single = () => Promise.resolve(done(res.data?.[0] ?? null, res.error))
          return { select: () => rows, then: (a, b) => rows.then(a, b) }
        },
        upsert: payload => Promise.resolve(run(`${table}.upsert`, () => {
          for (const row of payload) db[table] = [...db[table].filter(r => r.key !== row.key), row]
          return done(null)
        })),
        update: patch => ({
          eq: (col, val) => Promise.resolve(run(`${table}.update`, () => {
            db[table] = db[table].map(r => r[col] === val ? { ...r, ...patch } : r)
            return done(null)
          })),
        }),
        delete: () => {
          const remove = keep => Promise.resolve(run(`${table}.delete`, () => {
            db[table] = db[table].filter(keep)
            return done(null)
          }))
          return { in: (col, vals) => remove(r => !vals.includes(r[col])), eq: (col, val) => remove(r => r[col] !== val) }
        },
      }
    },
  }
}
const view = ls => JSON.stringify(ls.map(l => [l.date_key, l.platform, l.action, l.timestamp]).sort())
const exact = ls => JSON.stringify([...ls].sort((a, b) => a.id.localeCompare(b.id)))
const storedOverrides = sb => JSON.parse(sb.db.work_settings.find(r => r.key === 'dayOverrides').value)
const OT = { userId: 'u1', otBefore: 1, otAfter: 2 }

/** The steps LogsScreen.revertLatestRebalance takes with a history entry. Each
 * is safe to repeat, which is what lets it clean up a half-applied import. */
function revert(sb) {
  const { inserted_ids, updated, deleted_logs, day_overrides } = sb.db.rebalance_history.at(-1).delta
  let undone = sb.db.work_logs.filter(l => !inserted_ids.includes(l.id))
  for (const u of updated) undone = undone.map(l => l.id === u.id ? { ...l, timestamp: u.old_timestamp, date_key: u.old_date_key } : l)
  const restoredIds = new Set(deleted_logs.map(l => l.id))
  return {
    logs: [...undone.filter(l => !restoredIds.has(l.id)), ...deleted_logs],
    overrides: revertOverrideChanges(storedOverrides(sb), day_overrides),
  }
}

test('applying writes exactly what the preview showed, journal first and deletes last', async () => {
  const sb = fakeSb(LOGS)
  const res = await applyHrImport(sb, plan, OT)
  assert.equal(view(sb.db.work_logs), view(plan.resultLogs))
  assert.deepEqual(storedOverrides(sb), plan.resultDayOverrides)
  assert.equal(
    sb.calls.join(',').replace(/(work_logs\.update,)+/, 'work_logs.update,'),
    'rebalance_history.insert,work_settings.upsert,work_logs.insert,work_logs.update,work_logs.delete',
  )
  assert.equal(applyPlanToLogs(LOGS, plan, res.insertedRows).filter(l => l.created_at === 'server').length, plan.inserts.length)

  const h = sb.db.rebalance_history[0]
  assert.deepEqual([h.summary.kind, h.month_key, h.user_id, h.summary.vacationDays], ['hr_import', '2026-07', 'u1', 5])
  assert.ok(h.summary.dateKeys.includes('2026-07-01') && h.summary.dateKeys.includes('2026-07-09'))
  assert.ok(!h.summary.dateKeys.includes('2026-07-19'), 'a day that was only flagged is not listed as changed')
})

test('reverting the recorded entry restores logs and off days exactly', async () => {
  const sb = fakeSb(LOGS)
  await applyHrImport(sb, plan, OT)
  const undone = revert(sb)
  assert.equal(exact(undone.logs), exact(LOGS))
  assert.deepEqual(undone.overrides, {})
})

test('with no undo record, nothing is written at all', async () => {
  const sb = fakeSb(LOGS, { failOn: 'rebalance_history.insert' })
  await assert.rejects(applyHrImport(sb, plan, OT), err => err.rolledBack === true)
  assert.deepEqual(sb.calls, ['rebalance_history.insert'])
  assert.equal(exact(sb.db.work_logs), exact(LOGS))
})

for (const [what, failOn] of [['the delete', 'work_logs.delete'], ['an update', 'work_logs.update'], ['the insert', 'work_logs.insert'], ['saving the off days', 'work_settings.upsert']]) {
  test(`if ${what} fails, everything is rolled back and the journal entry removed`, async () => {
    const sb = fakeSb(LOGS, { failOn, failTimes: 1 })
    await assert.rejects(applyHrImport(sb, plan, OT), err => err.rolledBack === true)
    assert.equal(exact(sb.db.work_logs), exact(LOGS))
    assert.deepEqual(storedOverrides(sb), {})
    assert.equal(sb.db.rebalance_history.length, 0)
  })
}

test('a session filed under one day again is written, rolled back and reverted with its date_key', async () => {
  const split = [log('2026-07-15', '23:10:00', 'home', 'resume'), log('2026-07-16', '00:40:00', 'home', 'pause')]
  const p = planHrImport({ ...BASE, parsed: sheet({}), logs: split })

  const sb = fakeSb(split)
  await applyHrImport(sb, p, OT)
  assert.equal(sb.db.work_logs.find(l => l.id === split[1].id).date_key, '2026-07-15')
  assert.equal(exact(revert(sb).logs), exact(split))

  const failing = fakeSb(split, { failOn: 'work_logs.delete', failTimes: 1 })
  const withDelete = { ...p, deletes: [{ id: 'nothing' }] }
  await assert.rejects(applyHrImport(failing, withDelete, OT), err => err.rolledBack === true)
  assert.equal(exact(failing.db.work_logs), exact(split), 'the rollback puts the pause back under the next day')
})

test('if even the rollback fails, the journal entry is kept and Revert restores everything from it', async () => {
  // Deletes keep failing, so the rollback — which deletes the inserted rows — fails too.
  const sb = fakeSb(LOGS, { failOn: 'work_logs.delete' })
  await assert.rejects(applyHrImport(sb, plan, OT), err => err.rolledBack === false)
  assert.equal(sb.db.rebalance_history.length, 1)
  assert.notEqual(exact(sb.db.work_logs), exact(LOGS), 'the import is half-applied')

  const undone = revert(sb)
  assert.equal(exact(undone.logs), exact(LOGS))
  assert.deepEqual(undone.overrides, {})
})
