// One day of Rebalance (src/lib/rebalanceDay.js): the times it picks stay inside
// the hours the user allows, on the day a session is filed under, and never
// cross midnight.
//
// Run: npm test
//
// The clock runs on Israel time here, whatever the machine's timezone: the bug
// these tests were written for only shows where local time is ahead of UTC.
// There, 00:30 is 22:30 UTC the day before, and Rebalance used to take a log's
// day from its UTC time.
process.env.TZ = 'Asia/Jerusalem'

import test from 'node:test'
import assert from 'node:assert/strict'
import { dayFrame, computeDaySuggestion, excessOtSlotCapacity } from '../src/lib/rebalanceDay.js'
import { computeNetMs, byTs } from '../src/lib/timeUtils.js'

const MIN = 60_000
const HOUR = 60 * MIN
const D = '2026-11-25'           // a Wednesday in winter, UTC+2
const PREV = '2026-11-24'
const NEXT = '2026-11-26'
const NIGHT_HOURS = { earliest: '00:00', latest: '23:59' }

let seq = 0
const log = (dk, local, platform, action) => ({
  id: `L${++seq}`, platform, action, timestamp: new Date(local).toISOString(), date_key: dk,
})
const session = (dk, from, to, platform) => [log(dk, from, platform, 'resume'), log(dk, to, platform, 'pause')]
const stamp = ts => {
  const d = new Date(ts)
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const NORMAL = { stillAboveMax: [], excessOtRecipients: new Set() }
const EXCESS = { stillAboveMax: [], excessOtRecipients: new Set([D]) }

/** The suggestion for day D when it should gain `ms`, as Rebalance computes it. */
function suggest(dayLogs, ms, { rebalancing = NORMAL, hours, allLogs = dayLogs } = {}) {
  const sorted = [...dayLogs].sort(byTs)
  return computeDaySuggestion(sorted, D, rebalancing, { [D]: ms }, 12 * HOUR, 45, computeNetMs(sorted), 0, dayFrame(D, hours, allLogs))
}

test('the machine runs these tests on Israel time', () => {
  assert.equal(new Date(`${D}T00:30:00`).toISOString(), '2026-11-24T22:30:00.000Z')
})

test('a night session that starts after midnight is never stretched back across it', () => {
  // The owner's day: night work 00:30-10:30, then the office from 11:24. The
  // day needed 1h53m more, and Rebalance moved the start to 22:37 the evening before.
  const day = [...session(D, `${D}T00:30:00`, `${D}T10:30:00`, 'home'), ...session(D, `${D}T11:24:00`, `${D}T17:00:00`, 'office')]
  const s = suggest(day, 113 * MIN)
  assert.equal(s.logId, day[1].id, 'it moves the pause, not the resume')
  assert.equal(stamp(s.newTs), `${D} 10:39`, 'up to the commute gap before the office stay')
  assert.equal(s.isPartial, true)
})

test('with the night allowed, the start moves back no further than midnight', () => {
  const day = [...session(D, `${D}T00:30:00`, `${D}T10:30:00`, 'home'), ...session(D, `${D}T11:24:00`, `${D}T17:00:00`, 'office')]
  const s = suggest(day, 113 * MIN, { hours: NIGHT_HOURS })
  assert.equal(s.logId, day[0].id)
  assert.equal(stamp(s.newTs), `${D} 00:00`)
})

test('the latest time is the limit, 22:00 by default', () => {
  const day = session(D, `${D}T08:00:00`, `${D}T12:00:00`, 'home')
  assert.equal(stamp(suggest(day, 12 * HOUR).newTs), `${D} 22:00`)
  assert.equal(stamp(suggest(day, 12 * HOUR, { hours: NIGHT_HOURS }).newTs), `${D} 23:59`)
})

test('a session that already runs past midnight is not extended further', () => {
  const day = [log(D, `${D}T21:00:00`, 'home', 'resume'), log(D, `${NEXT}T02:00:00`, 'home', 'pause')]
  const s = suggest(day, 2 * HOUR)
  assert.equal(s.logId, day[0].id, 'it moves the start earlier instead')
  assert.equal(stamp(s.newTs), `${D} 19:00`)
})

test('the morning starts after the previous night\'s session ends', () => {
  // The previous day's session runs to 03:00 on this day. With the night allowed,
  // this day's morning still starts only after it.
  const previous = [log(PREV, `${PREV}T22:00:00`, 'home', 'resume'), log(PREV, `${D}T03:00:00`, 'home', 'pause')]
  const day = session(D, `${D}T09:00:00`, `${D}T20:00:00`, 'office')
  const all = [...previous, ...day]
  assert.equal(stamp(dayFrame(D, NIGHT_HOURS, all).earliestMs), `${D} 03:01`)

  const s = suggest(day, 9 * HOUR, { rebalancing: EXCESS, hours: NIGHT_HOURS, allLogs: all })
  assert.deepEqual(s.blocks.map(b => [b.kind, stamp(b.resumeTs), stamp(b.pauseTs)]), [
    ['new_block', `${D} 20:45`, `${D} 23:59`],
    ['new_block', `${D} 03:01`, `${D} 08:15`],
  ])
  assert.equal(s.isPartial, true)
})

test('new home time for extra overtime stays inside the hours allowed', () => {
  const day = session(D, `${D}T09:00:00`, `${D}T17:00:00`, 'office')
  const s = suggest(day, 6 * HOUR, { rebalancing: EXCESS })
  for (const b of s.blocks) {
    assert.ok(stamp(b.resumeTs) >= `${D} 06:00` && stamp(b.pauseTs) <= `${D} 22:00`, `${stamp(b.resumeTs)}-${stamp(b.pauseTs)}`)
  }
  assert.equal(excessOtSlotCapacity(day, D, 45, dayFrame(D)) / MIN, (22 * 60 - (17 * 60 + 45)) + ((8 * 60 + 15) - 6 * 60))
})

test('hours whose latest time is not after the earliest leave no room at all', () => {
  const frame = dayFrame(D, { earliest: '22:00', latest: '06:00' })
  assert.equal(frame.latestMs, frame.earliestMs)
  assert.equal(excessOtSlotCapacity(session(D, `${D}T09:00:00`, `${D}T17:00:00`, 'office'), D, 45, frame), 0)
})
