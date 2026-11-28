// Which day a log is filed under (src/lib/sessionDay.js): a session counts
// toward the day it started, so a pause after midnight that ends yesterday's
// session is filed under yesterday.
//
// Run: npm test
//
// Times are built and read in local time, so the tests don't depend on the
// machine's timezone.

import test from 'node:test'
import assert from 'node:assert/strict'
import { previousDayKey, nextDayKey, carriedSession, pressDateKey, editDateKey, runsPastMaximum, endTimeProblem } from '../src/lib/sessionDay.js'
import { computeNetMs, byTs } from '../src/lib/timeUtils.js'

let seq = 0
const log = (platform, action, local, dateKey = local.slice(0, 10)) => ({
  id: `L${++seq}`, platform, action, timestamp: new Date(local).toISOString(), date_key: dateKey,
})
const at = local => new Date(local)

test('the day before and the day after, across a month and a year', () => {
  assert.equal(previousDayKey('2026-12-01'), '2026-11-30')
  assert.equal(previousDayKey('2027-01-01'), '2026-12-31')
  assert.equal(nextDayKey('2026-11-30'), '2026-12-01')
  assert.equal(nextDayKey('2026-12-31'), '2027-01-01')
  assert.equal(nextDayKey('2028-02-28'), '2028-02-29')
})

test('a session started yesterday and still open carries over past midnight', () => {
  const resume = log('home', 'resume', '2026-11-27T23:10:00')
  const logs = [log('home', 'resume', '2026-11-27T19:00:00'), log('home', 'pause', '2026-11-27T20:00:00'), resume]
  assert.equal(carriedSession(logs, 'home', at('2026-11-28T00:40:00')), resume)
  assert.equal(carriedSession(logs, 'office', at('2026-11-28T00:40:00')), null, 'only the platform it was started on')
})

test('nothing carries over once yesterday\'s session is closed, or once today has a log of its own', () => {
  const closed = [log('home', 'resume', '2026-11-27T23:10:00'), log('home', 'pause', '2026-11-28T00:20:00', '2026-11-27')]
  assert.equal(carriedSession(closed, 'home', at('2026-11-28T00:40:00')), null)
  const today = [log('home', 'resume', '2026-11-27T23:10:00'), log('home', 'resume', '2026-11-28T08:00:00')]
  assert.equal(carriedSession(today, 'home', at('2026-11-28T09:00:00')), null)
})

test('a session left open since an earlier day does not carry over', () => {
  const logs = [log('home', 'resume', '2026-11-26T22:00:00')]
  assert.equal(carriedSession(logs, 'home', at('2026-11-28T00:40:00')), null)
})

test('a pause that ends yesterday\'s session is filed under yesterday; every other press under today', () => {
  const logs = [log('home', 'resume', '2026-11-27T23:10:00')]
  const now = at('2026-11-28T00:40:00')
  assert.equal(pressDateKey(logs, 'home', 'pause', now), '2026-11-27')
  assert.equal(pressDateKey(logs, 'home', 'resume', now), '2026-11-28')
  assert.equal(pressDateKey(logs, 'office', 'pause', now), '2026-11-28')
  assert.equal(pressDateKey([], 'home', 'pause', now), '2026-11-28')
})

test('filed that way, the session counts toward the day it started', () => {
  const resume = log('home', 'resume', '2026-11-27T23:10:00')
  const now = at('2026-11-28T00:40:00')
  const pause = log('home', 'pause', '2026-11-28T00:40:00', pressDateKey([resume], 'home', 'pause', now))
  const yesterday = [resume, pause].filter(l => l.date_key === '2026-11-27').sort(byTs)
  assert.equal(computeNetMs(yesterday) / 60_000, 90)
})

test('a pause edited by hand to after midnight stays with the session it closes', () => {
  const resume = log('home', 'resume', '2026-11-27T23:10:00')
  const pause = log('home', 'pause', '2026-11-27T23:50:00')
  const logs = [resume, pause]
  assert.equal(editDateKey(logs, pause, at('2026-11-28T00:30:00')), '2026-11-27')
  assert.equal(editDateKey(logs, { id: null, platform: 'home', action: 'pause' }, at('2026-11-28T00:30:00')), '2026-11-28',
    'a new pause after the existing one closes nothing')
  assert.equal(editDateKey(logs, resume, at('2026-11-28T00:05:00')), '2026-11-28', 'a resume is filed under its own day')
  assert.equal(editDateKey([log('home', 'resume', '2026-11-26T23:10:00')], { id: null, platform: 'home', action: 'pause' }, at('2026-11-28T00:30:00')), '2026-11-28',
    'only a session started the day before')
})

test('a session runs past the maximum only once it is longer than the maximum', () => {
  const resume = log('home', 'resume', '2026-11-27T20:00:00')
  assert.equal(runsPastMaximum(resume, at('2026-11-28T08:00:00'), 12), false)
  assert.equal(runsPastMaximum(resume, at('2026-11-28T08:01:00'), 12), true)
  assert.equal(runsPastMaximum(resume, at('2026-11-27T21:00:00'), 0.5), true)
})

test('an end time has to fall after the start and not in the future', () => {
  const resume = log('home', 'resume', '2026-11-27T20:00:00')
  const now = at('2026-11-28T09:00:00')
  assert.equal(endTimeProblem(resume, at('2026-11-27T23:30:00'), now), null)
  assert.equal(endTimeProblem(resume, at('2026-11-28T01:00:00'), now), null)
  assert.match(endTimeProblem(resume, at('2026-11-27T20:00:00'), now), /after the session started/)
  assert.match(endTimeProblem(resume, at('2026-11-28T09:01:00'), now), /future/)
  assert.match(endTimeProblem(resume, new Date(''), now), /Enter/)
})
