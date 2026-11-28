// Which day a log is filed under. Every log carries the day it belongs to, its
// date_key, and the app counts each day from its own logs only.
//
// The rule (docs/design.md, "Which day a session belongs to"): a session counts
// toward the day it started. Its end is filed under the same date_key as its
// start, even when it falls after midnight, so a session from 23:00 to 01:00
// counts two hours toward the first day. Until this rule, the end was filed
// under the day it was pressed, and neither day counted the session.
//
// Only a session started yesterday carries over like this. One left open since
// an earlier day stays as it is, counted nowhere, as before; it can be fixed by
// hand in the Logs screen.
//
// Nothing here reads a store or the clock on its own, so the tests can run it
// (tests/sessionDay.test.mjs).

import { byTs, dateKey } from './timeUtils.js'

const HOUR_MS = 3_600_000

/** The key of the day before a 'YYYY-MM-DD' key. */
export function previousDayKey(dk) {
  const d = new Date(`${dk}T12:00:00`)
  d.setDate(d.getDate() - 1)
  return dateKey(d)
}

/** The key of the day after a 'YYYY-MM-DD' key. */
export function nextDayKey(dk) {
  const d = new Date(`${dk}T12:00:00`)
  d.setDate(d.getDate() + 1)
  return dateKey(d)
}

/**
 * The resume log that opened a session of `platform` yesterday which is still
 * open at `now`: the platform's last log filed under yesterday is a resume, and
 * nothing of that platform has been filed under today yet. Null when there is
 * none.
 */
export function carriedSession(logs, platform, now) {
  const today = dateKey(now)
  const yesterday = previousDayKey(today)
  let last = null
  for (const log of logs) {
    if (log.platform !== platform) continue
    if (log.date_key === today) return null
    if (log.date_key === yesterday && (!last || byTs(last, log) < 0)) last = log
  }
  return last?.action === 'resume' ? last : null
}

/**
 * The date_key a press of `action` on `platform` at `now` is filed under:
 * yesterday's when the press ends a session carried over from yesterday,
 * today's otherwise.
 */
export function pressDateKey(logs, platform, action, now) {
  if (action === 'pause') {
    const open = carriedSession(logs, platform, now)
    if (open) return open.date_key
  }
  return dateKey(now)
}

/**
 * The date_key a log saved by hand at `timestamp` is filed under: a pause that
 * closes a session started the day before is filed under that day, as a press
 * would be; every other log under the day of its own time. `log` is the log as
 * it will be saved ({ id, platform, action }); its id is null for a new one.
 */
export function editDateKey(logs, log, timestamp) {
  const dk = dateKey(timestamp)
  if (log.action !== 'pause') return dk
  const before = logs
    .filter(l => l.id !== log.id && l.platform === log.platform && new Date(l.timestamp) < timestamp)
    .sort(byTs).at(-1)
  return before?.action === 'resume' && before.date_key === previousDayKey(dk) ? before.date_key : dk
}

/**
 * True once a session has run longer than the daily maximum by `now`. For a
 * session carried over from yesterday, the main screen then asks when it really
 * ended instead of closing it at the time of the press, because a session left
 * running by mistake would otherwise be credited with every hour since.
 */
export function runsPastMaximum(resume, now, maximumDailyHours) {
  return now.getTime() - new Date(resume.timestamp).getTime() > maximumDailyHours * HOUR_MS
}

/** Why `end` cannot close the session `resume` opened, or null when it can. */
export function endTimeProblem(resume, end, now) {
  if (!(end instanceof Date) || Number.isNaN(end.getTime())) return 'Enter the date and time the session ended.'
  if (end.getTime() <= new Date(resume.timestamp).getTime()) return 'The end has to be after the session started.'
  if (end.getTime() > now.getTime()) return 'The end cannot be in the future.'
  return null
}
