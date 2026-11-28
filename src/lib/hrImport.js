// Import of HR's monthly hours sheet as the source of truth for office hours
// and vacation days.
//
// planHrImport() turns the parsed sheet (report_core.parse_office_hours, via
// pyodideBridge.parseXlsOfficeHours) plus the app's current logs into an
// explicit list of deletes/updates/inserts and a per-day description of them,
// without touching anything — so the user reviews exactly what will change
// before applyHrImport() writes it. Neither function reads a store or the
// clock implicitly, which keeps the conflict rules checkable in isolation
// (tests/hrImport.test.mjs).
//
// The rules, per day of the sheet:
//   • HR lists office hours → the app's office logs for that day are replaced
//     by HR's (left alone if they already match to the minute).
//   • Home sessions on such a day must stay clear of HR's office hours, and —
//     if enforced — of the commute gap on either side (otherwise of a single
//     minute). A home session that collides is MOVED, keeping its full length:
//     to the nearest free time of that day that can hold it in one piece, and
//     split across free gaps only when no single one is big enough. A session
//     standing where a moved one lands is pushed along the same way.
//   • Home time is cut only when it cannot be kept: when the day has no free
//     time left for it, or — when asked to cut it rather than move it — for the
//     part that lies inside HR's office hours themselves, which HR already
//     counts as office time (moving it can count the same hours twice).
//   • A session counts toward the day it started (src/lib/sessionDay.js), so a
//     day's home time may run past midnight: a moved session starts on its own
//     day, and may end the next day before anything the next day holds. A
//     session the app once filed under two days (its resume on one day, its
//     pause after midnight on the next) is filed under the day it started again,
//     unless it is longer than the daily maximum and may have been left running
//     by mistake; that one is listed and left for a fix by hand.
//   • HR lists nothing, but the app has office logs → kept by default (HR may
//     simply not have recorded a forgotten badge yet — the Excel merge's
//     backfill exists to report exactly these), removed only on request, and
//     never for days the sheet was printed too early to cover.
//   • HR marks the day as vacation (חופש) → the app's per-date override becomes
//     'off', the same marking the Excel merge writes back as חופש. Off days the
//     app has and HR doesn't are left alone: they are how a vacation gets
//     reported to HR in the first place.
//   • Days that can't be judged safely are skipped and say why: an HR row
//     with a clock-in but no clock-out, or today while a session is running.

import { byTs, dateKey } from './timeUtils.js'
import { previousDayKey, nextDayKey, carriedSession } from './sessionDay.js'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

const pad = n => String(n).padStart(2, '0')

/** Local wall-clock 'HH:MM' of a timestamp (ISO string or epoch ms). */
function hm(ts) {
  const d = new Date(ts)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Epoch ms of a local 'HH:MM' on a 'YYYY-MM-DD' day. */
function atLocal(dk, hhmm) {
  return new Date(`${dk}T${hhmm}:00`).getTime()
}

/** Pair one platform's (sorted) resume/pause logs into sessions — same pairing
 * rule as reportIntervals.buildIntervalsForPlatform, but keeping the log rows. */
function pairSessions(platformLogs) {
  const sessions = []
  let open = null
  for (const log of platformLogs) {
    if (log.action === 'resume') {
      open = log
    } else if (log.action === 'pause' && open) {
      sessions.push({
        resume: open,
        pause: log,
        startMs: new Date(open.timestamp).getTime(),
        endMs: new Date(log.timestamp).getTime(),
      })
      open = null
    }
  }
  return sessions
}

/** The [startMs, endMs] spans of the sessions among one day's logs, both platforms. */
function sessionSpans(dayLogs) {
  return ['office', 'home'].flatMap(platform =>
    pairSessions(dayLogs.filter(l => l.platform === platform).sort(byTs)).map(s => [s.startMs, s.endMs]))
}

/**
 * Sessions filed under two days, for each day in `days`: the last log of a
 * platform on that day is a resume, and the first log of the same platform on
 * the next day is a pause. Before a session counted toward the day it started,
 * a pause pressed after midnight was filed like that, and neither day counted
 * the session.
 */
function findSplitSessions(logs, days) {
  const found = []
  for (const dk of days) {
    const next = nextDayKey(dk)
    for (const platform of ['office', 'home']) {
      const last = logs.filter(l => l.platform === platform && l.date_key === dk).sort(byTs).at(-1)
      const first = logs.filter(l => l.platform === platform && l.date_key === next).sort(byTs)[0]
      if (last?.action === 'resume' && first?.action === 'pause' && byTs(last, first) < 0) {
        found.push({ date: dk, platform, resume: last, pause: first })
      }
    }
  }
  return found
}

/** [startMs, endMs] minus every [zoneStart, zoneEnd] → the surviving pieces, in order. */
function subtractZones(startMs, endMs, zones) {
  let pieces = [[startMs, endMs]]
  for (const [zs, ze] of zones) {
    pieces = pieces.flatMap(([s, e]) => {
      if (ze <= s || zs >= e) return [[s, e]]
      const out = []
      if (zs > s) out.push([s, zs])
      if (ze < e) out.push([ze, e])
      return out
    })
  }
  return pieces
}

const overlapsAny = (startMs, endMs, ranges) => ranges.some(([r0, r1]) => r0 < endMs && r1 > startMs)

/**
 * Find room for a block of home time ({ startMs, endMs } = where it was) in the
 * day's free gaps, keeping its length. In one piece if any gap can hold it —
 * the gap that moves it least. Otherwise split, nearest gaps first, into pieces
 * no shorter than `minPieceMs`; a gap is never emptied in a way that strands a
 * remainder too short to stand on its own while another gap could take a
 * full-size piece. Whatever still finds no room is simply not returned.
 */
function placeBlock(block, free, minPieceMs) {
  const wanted = block.endMs - block.startMs
  const startIn = ([g0, g1], len) => Math.min(Math.max(block.startMs, g0), g1 - len)

  let best = null
  for (const gap of free) {
    if (gap[1] - gap[0] < wanted) continue
    const start = startIn(gap, wanted)
    const moved = Math.abs(start - block.startMs)
    if (!best || moved < best.moved) best = { start, moved }
  }
  if (best) return [[best.start, best.start + wanted]]

  // A session that is itself shorter than the minimum moves whole or not at all.
  if (wanted < minPieceMs) return []

  const gaps = free
    .filter(([g0, g1]) => g1 - g0 >= minPieceMs)
    .map(gap => ({ gap, dist: gap[1] <= block.startMs ? block.startMs - gap[1] : gap[0] >= block.endMs ? gap[0] - block.endMs : 0 }))
    .sort((a, b) => a.dist - b.dist || a.gap[0] - b.gap[0])
  const pieces = []
  let remaining = wanted
  for (let i = 0; i < gaps.length && remaining >= minPieceMs; i++) {
    const { gap } = gaps[i]
    let len = Math.min(gap[1] - gap[0], remaining)
    const rest = remaining - len
    if (rest > 0 && rest < minPieceMs && i < gaps.length - 1 && len - (minPieceMs - rest) >= minPieceMs) len -= minPieceMs - rest
    const start = startIn(gap, len)
    pieces.push([start, start + len])
    remaining -= len
  }
  return pieces
}

/**
 * Where each home session of a day ends up once HR's office hours are in place.
 * Returns one { session, pieces, overlapMs, hitZone } per session; `pieces`
 * ([[startMs, endMs]], sorted) equal to the session's own span means untouched.
 */
function resolveHomeSessions({ homeSessions, orphanTimes, blocked = [], office, gapMs, minSessionMs, moveOfficeOverlap, dayStartMs, dayEndMs, latestStartMs = dayEndMs }) {
  const zones = office.map(([a, b]) => [a - gapMs, b + gapMs])
  const officeDistance = (a, b) => Math.min(...office.map(([o0, o1]) => b <= o0 ? o0 - b : a >= o1 ? a - o1 : 0))

  const states = []
  const blocks = []
  for (const session of homeSessions) {
    const { startMs, endMs } = session
    const overlapMs = office.reduce((sum, [o0, o1]) => sum + Math.max(0, Math.min(endMs, o1) - Math.max(startMs, o0)), 0)
    const state = { session, pieces: [], overlapMs, hitZone: false }
    states.push(state)

    // Time inside the office stay itself is dropped here unless it is to be
    // moved too; what remains on either side is placed as a block of its own.
    const parts = overlapMs > 0 && !moveOfficeOverlap ? subtractZones(startMs, endMs, office) : [[startMs, endMs]]
    for (const [a, b] of parts) {
      // A leftover of a cut session is a new, shorter session — one below the minimum isn't kept.
      if (b - a < endMs - startMs && b - a < minSessionMs) continue
      blocks.push({ state, startMs: a, endMs: b, dist: officeDistance(a, b) })
    }
  }

  // Nearest the office first: the block right next to an office stay claims its
  // spot before the ones behind it, so a chain of sessions is pushed outward in
  // order instead of leapfrogging each other.
  blocks.sort((x, y) => x.dist - y.dist || x.startMs - y.startMs)

  // `blocked` is the previous day's time that runs past midnight into this day.
  const never = [...zones, ...orphanTimes.map(t => [t - MINUTE_MS, t + MINUTE_MS]), ...blocked.map(([a, b]) => [a - MINUTE_MS, b + MINUTE_MS])]
  const takenByMoved = []  // spans (padded a minute) of pieces that had to move
  const taken = []         // spans of everything placed so far
  for (const block of blocks) {
    const inZone = overlapsAny(block.startMs, block.endMs, zones)
    if (!inZone && !overlapsAny(block.startMs, block.endMs, takenByMoved)) {
      block.state.pieces.push([block.startMs, block.endMs])
      taken.push([block.startMs - MINUTE_MS, block.endMs + MINUTE_MS])
      continue
    }
    if (inZone) block.state.hitZone = true
    // Moved time starts on its own day: a free gap that begins after midnight is
    // not offered, while one that spans midnight may hold a session ending after it.
    const free = subtractZones(dayStartMs, dayEndMs, [...never, ...taken]).filter(([g0]) => g0 < latestStartMs)
    for (const [a, b] of placeBlock(block, free, minSessionMs)) {
      block.state.pieces.push([a, b])
      const span = [a - MINUTE_MS, b + MINUTE_MS]
      takenByMoved.push(span)
      taken.push(span)
    }
  }

  for (const state of states) state.pieces.sort((x, y) => x[0] - y[0])
  return states
}

/**
 * @param {object}  args
 * @param {object}  args.parsed  { year, month, printDate, days: [{ date, vacation, incomplete, intervals: [{ start, end, source }] }] }
 * @param {Array}   args.logs    all work_logs rows currently in the app
 * @param {object}  args.dayOverrides  the app's per-date overrides, { 'YYYY-MM-DD': 'work' | 'off' }
 * @param {number}  args.commuteGapMinutes
 * @param {number}  args.minHomeSessionMinutes
 * @param {boolean} args.enforceCommuteGap     false → only true overlaps with office hours count as a conflict
 * @param {boolean} args.moveOfficeOverlap     true, the default → home time inside HR's office hours is moved too;
 *                                             false → that part is cut, since HR already counts it as office time
 * @param {boolean} args.removeUnlistedOffice  true → also delete office logs on covered days HR has no record of
 * @param {number}  args.maximumDailyHours     a session filed under two days that is longer than this is left alone
 * @param {Date}    args.now
 */
export function planHrImport({
  parsed, logs: givenLogs, dayOverrides = {},
  commuteGapMinutes = 0, minHomeSessionMinutes = 0,
  enforceCommuteGap = true, moveOfficeOverlap = true, removeUnlistedOffice = false,
  maximumDailyHours = 12,
  now = new Date(),
}) {
  // Sessions the app once filed under two days are filed under the day they
  // started again, before anything else, so that the rest of the plan sees
  // each of them as one session of that day. The day before the sheet's first
  // day is looked at too, since its session may end on the sheet's first day.
  // `logs` is the app's logs with those pauses refiled; the plan's operations
  // name the app's own rows (`original`), so that undoing it restores them.
  const sheetDays = parsed.days.map(d => d.date).sort()
  const splitSessions = sheetDays.length
    ? findSplitSessions(givenLogs, [previousDayKey(sheetDays[0]), ...sheetDays])
    : []
  const rejoined = []      // { date, platform, resume, pause }, filed under one day again
  const leftSplit = []     // the same, longer than the daily maximum and left alone
  for (const split of splitSessions) {
    const lengthMs = new Date(split.pause.timestamp) - new Date(split.resume.timestamp)
    ;(lengthMs > maximumDailyHours * HOUR_MS ? leftSplit : rejoined).push(split)
  }
  const refiledDay = new Map(rejoined.map(r => [r.pause.id, r.date]))
  const original = new Map(givenLogs.map(l => [l.id, l]))
  const logs = givenLogs.map(l => refiledDay.has(l.id) ? { ...l, date_key: refiledDay.get(l.id) } : l)

  // Never less than a minute, even with the gap switched off or set to 0: a home
  // log landing on the very same timestamp as an office log makes the day's net
  // time depend on which of the two happens to sort first (computeNetMs pairs
  // resume/pause across platforms in timestamp order).
  const gapMs = Math.max(MINUTE_MS, enforceCommuteGap ? commuteGapMinutes * MINUTE_MS : 0)
  const minSessionMs = Math.max(MINUTE_MS, minHomeSessionMinutes * MINUTE_MS)
  const todayKey = dateKey(now)
  const yesterdayKey = previousDayKey(todayKey)
  const nowMs = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS
  const printDate = parsed.printDate || null

  // Where the next day's own time begins, for each day of the sheet: a day's
  // home time may run past midnight, but only up to the next day's first log or
  // the start of HR's first office stay that day, less the commute gap.
  const hrStartsByDay = new Map(parsed.days.map(d => [d.date,
    d.intervals.filter(iv => iv.source === 'hr').map(iv => atLocal(d.date, iv.start))]))
  const nextDayBeginsMs = dk => {
    const next = nextDayKey(dk)
    return Math.min(
      atLocal(next, '23:59'),
      ...logs.filter(l => l.date_key === next).map(l => new Date(l.timestamp).getTime() - MINUTE_MS),
      ...(hrStartsByDay.get(next) || []).map(ms => ms - gapMs),
    )
  }
  // The spans of each day's sessions as this plan leaves them, for the day
  // after: what runs past midnight is taken time there. A day the plan does not
  // rearrange is read from its logs instead.
  const finalSpans = new Map()
  const spansRunningInto = dk => {
    const prev = previousDayKey(dk)
    const spans = finalSpans.get(prev) ?? sessionSpans(logs.filter(l => l.date_key === prev))
    const startMs = atLocal(dk, '00:00')
    return spans.filter(([, b]) => b > startMs).map(([a, b]) => [Math.max(a, startMs), b])
  }

  // Which days the sheet can vouch for having NO office hours. Printed on the
  // 26th, it knows nothing yet about the 26th onward; without a print date,
  // fall back to the last day it holds any entry for.
  const lastHrDate = parsed.days.reduce((last, d) => d.intervals.length ? d.date : last, null)
  const isCovered = dk => printDate ? dk < printDate : (lastHrDate !== null && dk <= lastHrDate)

  const deletes = []          // full log rows
  const updates = []          // { log, newTs }
  const inserts = []          // new log rows (ids pre-assigned)
  const overrideChanges = []  // { date, old, new } per-date override changes
  const days = []             // per-day description, only days worth showing
  let unchangedDays = 0
  let uncoveredDays = 0
  let ignoredOwnEntries = 0
  let lostHomeMs = 0
  let overlapHomeMs = 0

  const newLog = (dk, platform, action, ms) => ({
    id: crypto.randomUUID(),
    platform,
    action,
    timestamp: new Date(ms).toISOString(),
    date_key: dk,
    note: platform === 'office' ? 'HR import' : '',
  })

  for (const day of parsed.days) {
    const dk = day.date
    const dayLogs = logs.filter(l => l.date_key === dk).sort(byTs)
    const officeLogs = dayLogs.filter(l => l.platform === 'office')
    const homeLogs = dayLogs.filter(l => l.platform === 'home')
    const officeSessions = pairSessions(officeLogs)
    const homeSessions = pairSessions(homeLogs)
    const appOffice = officeSessions.map(s => ({ start: hm(s.startMs), end: hm(s.endMs) }))

    // Entries this app wrote into the sheet during an earlier merge are not HR's
    // word: coloured ones are tagged by the parser, uncoloured home hours are
    // recognised by matching one of our own home sessions to the minute.
    const ownHomeKeys = new Set(homeSessions.map(s => `${hm(s.startMs)}-${hm(s.endMs)}`))
    const listed = []
    for (const iv of day.intervals) {
      if (iv.source !== 'hr' || ownHomeKeys.has(`${iv.start}-${iv.end}`)) { ignoredOwnEntries++; continue }
      listed.push({ start: iv.start, end: iv.end, startMs: atLocal(dk, iv.start), endMs: atLocal(dk, iv.end) })
    }
    listed.sort((a, b) => a.startMs - b.startMs)
    // A stay that ends the same minute the next one starts is one continuous
    // stay — and must be stored as one, for the same-timestamp reason as above.
    const hr = []
    for (const iv of listed) {
      const prev = hr.at(-1)
      if (prev && iv.startMs === prev.endMs && iv.endMs > iv.startMs) { prev.end = iv.end; prev.endMs = iv.endMs }
      else hr.push(iv)
    }

    const entry = {
      date: dk,
      vacation: !!day.vacation,
      vacationSynced: false,
      hr: hr.map(({ start, end }) => ({ start, end })),
      appOffice,
      office: 'same',   // 'same' | 'added' | 'replaced' | 'unlisted' | 'removed' | 'skipped'
      home: [],         // [{ kind, reason, from, to, shiftMs, lostMs, overlapCutMs }]
      note: null,
    }

    if (day.vacation && dayOverrides[dk] !== 'off') {
      overrideChanges.push({ date: dk, old: dayOverrides[dk] ?? null, new: 'off' })
      entry.vacationSynced = true
    }

    let matchesAlready = false
    const malformed = hr.some((iv, i) => iv.endMs <= iv.startMs || (i > 0 && iv.startMs < hr[i - 1].endMs))
    // A running timer would be cut off mid-session — let the day settle first.
    // That is today while a session runs, and yesterday while a session started
    // yesterday still runs past midnight.
    const liveToday = dk === todayKey &&
      (officeLogs.at(-1)?.action === 'resume' || homeLogs.at(-1)?.action === 'resume')
    const liveYesterday = dk === yesterdayKey &&
      ['office', 'home'].some(platform => carriedSession(logs, platform, now)?.date_key === dk)

    if (day.incomplete || malformed) {
      entry.office = 'skipped'
      entry.note = day.incomplete
        ? "HR's row has a clock-in without a clock-out (or the reverse)"
        : "HR's entries overlap or end before they start"
    } else if (hr.length === 0) {
      if (officeLogs.length && !isCovered(dk)) {
        uncoveredDays++
      } else if (officeLogs.length && removeUnlistedOffice) {
        deletes.push(...officeLogs)
        entry.office = 'removed'
      } else if (officeLogs.length) {
        entry.office = 'unlisted'
      }
    } else if (liveToday || liveYesterday) {
      entry.office = 'skipped'
      entry.note = liveToday ? 'A session is still running today' : 'A session started this day is still running'
    } else {
      const officeMatches = officeLogs.length === hr.length * 2 &&
        appOffice.length === hr.length &&
        appOffice.every((s, i) => s.start === hr[i].start && s.end === hr[i].end)
      if (!officeMatches) {
        deletes.push(...officeLogs)
        for (const iv of hr) {
          inserts.push(newLog(dk, 'office', 'resume', iv.startMs))
          inserts.push(newLog(dk, 'office', 'pause', iv.endMs))
        }
        entry.office = officeLogs.length ? 'replaced' : 'added'
      }

      // Moved home time stays filed under its own day (date_key) and starts on
      // it, but may run past midnight up to where the next day's own time
      // begins; it never lands in the future, nor on time the previous day's
      // sessions run into.
      const dayStartMs = atLocal(dk, '00:00')
      const midnightMs = atLocal(nextDayKey(dk), '00:00')
      const dayEndMs = Math.min(nextDayBeginsMs(dk), nowMs)
      const paired = new Set(homeSessions.flatMap(s => [s.resume.id, s.pause.id]))

      const resolved = resolveHomeSessions({
        homeSessions,
        orphanTimes: homeLogs.filter(l => !paired.has(l.id)).map(l => new Date(l.timestamp).getTime()),
        blocked: spansRunningInto(dk),
        office: hr.map(iv => [iv.startMs, iv.endMs]),
        gapMs, minSessionMs, moveOfficeOverlap, dayStartMs, dayEndMs, latestStartMs: midnightMs,
      })
      finalSpans.set(dk, [
        ...hr.map(iv => [iv.startMs, iv.endMs]),
        ...resolved.flatMap(({ pieces }) => pieces),
      ])
      const span = ([a, b]) => ({ start: hm(a), end: hm(b), endsNextDay: b >= midnightMs })

      for (const { session: s, pieces: kept, overlapMs, hitZone } of resolved) {
        overlapHomeMs += overlapMs
        if (kept.length === 1 && kept[0][0] === s.startMs && kept[0][1] === s.endMs) continue

        if (kept.length === 0) {
          deletes.push(s.resume, s.pause)
        } else {
          // The original resume/pause rows keep the outer edges; a split adds a
          // pause + resume pair for each break in between.
          if (kept[0][0] !== s.startMs) updates.push({ log: s.resume, newTs: new Date(kept[0][0]).toISOString() })
          if (kept.at(-1)[1] !== s.endMs) updates.push({ log: s.pause, newTs: new Date(kept.at(-1)[1]).toISOString() })
          for (let i = 0; i < kept.length - 1; i++) {
            inserts.push(newLog(dk, 'home', 'pause', kept[i][1]))
            inserts.push(newLog(dk, 'home', 'resume', kept[i + 1][0]))
          }
        }

        const lostMs = (s.endMs - s.startMs) - kept.reduce((sum, [a, b]) => sum + (b - a), 0)
        lostHomeMs += lostMs
        entry.home.push({
          kind: kept.length === 0 ? 'removed' : lostMs > 0 ? 'shortened' : kept.length > 1 ? 'split' : 'moved',
          // 'overlap': sat inside HR's office hours · 'gap': too close to them · 'room': pushed by a session that moved
          reason: overlapMs > 0 ? 'overlap' : hitZone ? 'gap' : 'room',
          from: span([s.startMs, s.endMs]),
          to: kept.map(span),
          shiftMs: kept.length === 1 ? kept[0][0] - s.startMs : 0,
          lostMs,
          overlapCutMs: moveOfficeOverlap ? 0 : Math.min(lostMs, overlapMs),
        })
      }

      matchesAlready = entry.office === 'same' && entry.home.length === 0
    }

    if (entry.office !== 'same' || entry.home.length || entry.vacationSynced) days.push(entry)
    else if (matchesAlready) unchangedDays++
  }

  const resultDayOverrides = { ...dayOverrides }
  for (const change of overrideChanges) resultDayOverrides[change.date] = change.new

  // The operations name the app's own rows, so that the journal records each
  // one as it was and undoing the import restores it. A refiled pause carries
  // its new day in its update, and gets an update of its own when nothing else
  // changes it.
  const appDeletes = deletes.map(l => original.get(l.id) ?? l)
  const deletedIds = new Set(appDeletes.map(l => l.id))
  const appUpdates = updates.map(u => ({
    ...u,
    log: original.get(u.log.id) ?? u.log,
    ...(refiledDay.has(u.log.id) ? { newDateKey: refiledDay.get(u.log.id) } : {}),
  }))
  const updatedIds = new Set(appUpdates.map(u => u.log.id))
  for (const { pause, date } of rejoined) {
    if (!deletedIds.has(pause.id) && !updatedIds.has(pause.id)) appUpdates.push({ log: pause, newTs: pause.timestamp, newDateKey: date })
  }
  const describe = ({ date, platform, resume, pause }) => ({
    date, platform, start: hm(resume.timestamp), end: hm(pause.timestamp),
    endsOn: pause.date_key, lengthMs: new Date(pause.timestamp) - new Date(resume.timestamp),
  })
  const changeCount = appDeletes.length + appUpdates.length + inserts.length + overrideChanges.length

  return {
    year: parsed.year,
    month: parsed.month,
    monthKey: `${parsed.year}-${pad(parsed.month)}`,
    printDate,
    days,
    rejoined: rejoined.map(describe),
    leftSplit: leftSplit.map(describe),
    deletes: appDeletes, updates: appUpdates, inserts,
    overrideChanges,
    dayOverrides,
    resultDayOverrides,
    changeCount,
    hasChanges: changeCount > 0,
    resultLogs: applyPlanToLogs(givenLogs, { deletes: appDeletes, updates: appUpdates, inserts }),
    stats: {
      rejoinedSessions: rejoined.length,
      leftSplitSessions: leftSplit.length,
      officeDaysChanged: days.filter(d => d.office === 'added' || d.office === 'replaced').length,
      homeSessionsChanged: days.reduce((n, d) => n + d.home.length, 0),
      unlistedDays: days.filter(d => d.office === 'unlisted' || d.office === 'removed').length,
      skippedDays: days.filter(d => d.office === 'skipped').length,
      vacationDaysSynced: overrideChanges.length,
      unchangedDays,
      uncoveredDays,
      ignoredOwnEntries,
      lostHomeMs,
      overlapHomeMs,
    },
  }
}

/** The log list as it stands once a plan's operations are applied. `insertedRows`
 * (the rows as the server returned them) stand in for the plan's own inserts when given. */
export function applyPlanToLogs(logs, { deletes, updates, inserts }, insertedRows = null) {
  const deletedIds = new Set(deletes.map(l => l.id))
  const updateById = new Map(updates.map(u => [u.log.id, u]))
  return [
    ...logs
      .filter(l => !deletedIds.has(l.id))
      .map(l => {
        const u = updateById.get(l.id)
        if (!u) return l
        return { ...l, timestamp: u.newTs, ...(u.newDateKey ? { date_key: u.newDateKey } : {}) }
      }),
    ...(insertedRows ?? inserts),
  ]
}

/** Undo a recorded batch of per-date override changes on `current`, leaving
 * alone any date whose override has been changed again since. Used by the Logs
 * screen when an import is reverted. */
export function revertOverrideChanges(current, changes = []) {
  const restored = { ...current }
  for (const { date, old, new: applied } of changes) {
    if (restored[date] !== applied) continue
    if (old == null) delete restored[date]
    else restored[date] = old
  }
  return restored
}

const saveDayOverrides = (sb, overrides) =>
  sb.from('work_settings').upsert([{ key: 'dayOverrides', value: JSON.stringify(overrides) }])

/**
 * Write a plan to Supabase and record it in rebalance_history, whose delta
 * format (inserted ids / old timestamps / deleted rows) is exactly what undoing
 * an import needs — so the Logs screen's existing history view and Revert work
 * on it (LogsScreen.revertLatestRebalance), with the vacation-day overrides
 * riding along as `day_overrides`.
 *
 * There is no transaction to lean on, so the history entry is written FIRST, as
 * a journal of what is about to change, and the writes follow in an order that
 * can only ever leave extra or re-timed rows behind, never missing ones
 * (overrides, inserts, updates, deletes last). On the first failed write the
 * steps already made are rolled back, the journal entry is removed, and the
 * error is thrown with `rolledBack` true. If the rollback itself fails (e.g.
 * the connection is gone) the journal entry stays, `rolledBack` is false, and
 * Revert on the Logs screen restores everything from it — each of its steps is
 * safe to repeat on a half-applied import.
 *
 * @returns {{ insertedRows: Array }}
 */
export async function applyHrImport(sb, plan, { userId, otBefore, otAfter }) {
  const { deletes, updates, inserts, overrideChanges } = plan

  const { data: journal, error: journalErr } = await sb.from('rebalance_history').insert({
    user_id: userId,
    month_key: plan.monthKey,
    delta: {
      inserted_ids: inserts.map(l => l.id),
      updated: updates.map(({ log }) => ({ id: log.id, old_timestamp: log.timestamp, old_date_key: log.date_key })),
      deleted_logs: deletes,
      day_overrides: overrideChanges,
    },
    summary: {
      kind: 'hr_import',
      updates: updates.length,
      inserts: inserts.length,
      deletes: deletes.length,
      vacationDays: overrideChanges.length,
      otBefore,
      otAfter,
      dateKeys: [...new Set([
        ...plan.days.filter(d => d.office !== 'unlisted' && d.office !== 'skipped' || d.vacationSynced).map(d => d.date),
        ...(plan.rejoined || []).map(r => r.date),
      ])].sort(),
    },
  }).select().single()
  if (journalErr) {
    // Without an undo record nothing is written at all.
    const err = new Error(journalErr.message)
    err.rolledBack = true
    throw err
  }

  let insertedRows = []
  let overridesSaved = false
  const appliedUpdates = []
  try {
    if (overrideChanges.length) {
      const { error } = await saveDayOverrides(sb, plan.resultDayOverrides)
      if (error) throw error
      overridesSaved = true
    }

    if (inserts.length) {
      const { data, error } = await sb.from('work_logs').insert(inserts).select()
      if (error) throw error
      insertedRows = data || []
    }

    // A moved home session stays filed under its own day; only the pause of a
    // session once filed under two days changes its date_key.
    for (const update of updates) {
      const change = { timestamp: update.newTs, ...(update.newDateKey ? { date_key: update.newDateKey } : {}) }
      const { error } = await sb.from('work_logs').update(change).eq('id', update.log.id)
      if (error) throw error
      appliedUpdates.push(update)
    }

    if (deletes.length) {
      const { error } = await sb.from('work_logs').delete().in('id', deletes.map(l => l.id))
      if (error) throw error
    }
  } catch (cause) {
    let rolledBack = true
    for (const { log } of appliedUpdates) {
      const { error } = await sb.from('work_logs').update({ timestamp: log.timestamp, date_key: log.date_key }).eq('id', log.id)
      if (error) rolledBack = false
    }
    if (insertedRows.length) {
      const { error } = await sb.from('work_logs').delete().in('id', insertedRows.map(r => r.id))
      if (error) rolledBack = false
    }
    if (overridesSaved) {
      const { error } = await saveDayOverrides(sb, plan.dayOverrides)
      if (error) rolledBack = false
    }
    if (rolledBack) {
      const { error } = await sb.from('rebalance_history').delete().eq('id', journal.id)
      if (error) rolledBack = false
    }
    const err = new Error(cause?.message || String(cause))
    err.rolledBack = rolledBack
    throw err
  }

  return { insertedRows }
}
