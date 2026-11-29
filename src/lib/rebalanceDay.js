// One day's part of Rebalance: how a day gains or loses home time
// (computeDaySuggestion) and how much new home time it has room for
// (excessOtSlotCapacity). Moved out of the Logs screen so that the tests can run
// it (tests/rebalanceDay.test.mjs); the screen decides which days give and take,
// and these functions decide the times.
//
// Every time Rebalance picks lies inside the day's frame, which dayFrame()
// builds:
//   - between the earliest and latest times the user allows (Settings, default
//     06:00 to 22:00), on the day the logs are filed under;
//   - after the time the previous day's sessions run into past midnight, since a
//     session counts toward the day it started (src/lib/sessionDay.js).
// So Rebalance never moves a session across midnight in either direction, and a
// session that already runs past midnight is left where it is.
//
// A day's logs are the logs filed under it (date_key), and a log's day is that
// key. Reading the day from a log's UTC time instead made Rebalance treat 00:30
// in Israel (22:30 UTC the day before) as the previous day, and stretch a night
// session back to the evening before.

import { previousDayKey } from './sessionDay.js'

const MINUTE_MS = 60_000

/** Epoch ms of a local 'HH:MM' on a 'YYYY-MM-DD' day. */
const atLocal = (dk, hhmm) => new Date(`${dk}T${hhmm}:00`).getTime()
const ms = ts => new Date(ts).getTime()

/**
 * The frame Rebalance's times must fall in for the day `dateStr`.
 *
 *   window   { earliest: 'HH:MM', latest: 'HH:MM' }, the hours the user allows
 *   logs     all logs, or at least the previous day's, to find the time its
 *            sessions run into past midnight
 *
 * Returns { earliestMs, latestMs }. When the window is unusable (latest not
 * after earliest), the frame is empty and Rebalance adds nothing that day.
 */
export function dayFrame(dateStr, window = { earliest: '06:00', latest: '22:00' }, logs = []) {
  let earliestMs = atLocal(dateStr, window.earliest)
  const latestMs = atLocal(dateStr, window.latest)
  const prev = previousDayKey(dateStr)
  const intoThisDay = logs
    .filter(l => l.date_key === prev)
    .map(l => ms(l.timestamp))
    .filter(t => t >= atLocal(dateStr, '00:00'))
  if (intoThisDay.length) earliestMs = Math.max(earliestMs, Math.max(...intoThisDay) + MINUTE_MS)
  return latestMs > earliestMs ? { earliestMs, latestMs } : { earliestMs, latestMs: earliestMs }
}

/** The evening slot (after the day's last log) and the morning slot (before its first). */
function slots(sortedLogs, dateStr, commuteGapMins, frame) {
  const commuteMs = commuteGapMins * MINUTE_MS

  let eveningStart = atLocal(dateStr, '17:00')
  if (sortedLogs.length > 0) {
    const last = sortedLogs[sortedLogs.length - 1]
    eveningStart = last.platform === 'office' ? ms(last.timestamp) + commuteMs : ms(last.timestamp) + MINUTE_MS
  }
  eveningStart = Math.max(eveningStart, frame.earliestMs)

  let morningEnd = atLocal(dateStr, '09:00')
  let morningFirstHomeResume = null
  if (sortedLogs.length > 0) {
    const first = sortedLogs[0]
    const firstTs = ms(first.timestamp)
    if (first.platform === 'home' && first.action === 'resume') {
      morningEnd = firstTs
      morningFirstHomeResume = first
    } else {
      morningEnd = first.platform === 'office' ? firstTs - commuteMs : firstTs - MINUTE_MS
    }
  }
  morningEnd = Math.min(morningEnd, frame.latestMs)

  return {
    eveningStart,
    eveningCap: Math.max(0, frame.latestMs - eveningStart),
    morningEnd,
    morningCap: Math.max(0, morningEnd - frame.earliestMs),
    morningFirstHomeResume,
  }
}

/** How many ms of new home sessions fit in a day's evening and morning slots. */
export function excessOtSlotCapacity(sortedLogs, dateStr, commuteGapMins, frame = dayFrame(dateStr)) {
  const { eveningCap, morningCap } = slots(sortedLogs, dateStr, commuteGapMins, frame)
  return eveningCap + morningCap
}

/** New home time for a day that receives extra overtime: evening first, then morning. */
function humanHoursBlocks(sortedLogs, neededMs, dateStr, commuteGapMins, frame) {
  const { eveningStart, eveningCap, morningEnd, morningCap, morningFirstHomeResume } = slots(sortedLogs, dateStr, commuteGapMins, frame)
  const blocks = []
  let remaining = neededMs

  if (eveningCap > 0 && remaining > 0) {
    const take = Math.min(eveningCap, remaining)
    blocks.push({
      kind:       'new_block',
      resumeTs:   new Date(eveningStart).toISOString(),
      pauseTs:    new Date(eveningStart + take).toISOString(),
      durationMs: take,
    })
    remaining -= take
  }

  if (morningCap > 0 && remaining > 0) {
    const take = Math.min(morningCap, remaining)
    if (morningFirstHomeResume) {
      blocks.push({
        kind:       'extend_resume',
        logId:      morningFirstHomeResume.id,
        originalTs: morningFirstHomeResume.timestamp,
        newTs:      new Date(morningEnd - take).toISOString(),
        durationMs: take,
      })
    } else {
      blocks.push({
        kind:       'new_block',
        resumeTs:   new Date(morningEnd - take).toISOString(),
        pauseTs:    new Date(morningEnd).toISOString(),
        durationMs: take,
      })
    }
    remaining -= take
  }

  return { type: 'create_blocks', blocks, totalDeltaMs: neededMs - remaining, isPartial: remaining > 0 }
}

/**
 * The one change Rebalance makes to a day to move its net time by the amount
 * rebalMap (or the daily maximum) asks for, or null. Pure: it reads only what it
 * is handed. `frame` comes from dayFrame().
 */
export function computeDaySuggestion(sortedDayLogs, dateStr, rebalancing, rebalMap, maxMs, commuteGapMins, netMs, minSessionMs = 0, frame = dayFrame(dateStr)) {
  if (!sortedDayLogs.length) return null

  const isStillAboveMax = rebalancing?.stillAboveMax?.includes(dateStr) ?? false

  let deltaMs
  if (isStillAboveMax) {
    deltaMs = -(Math.max(0, netMs - maxMs))
    if (deltaMs === 0) return null
  } else if (rebalMap[dateStr] != null) {
    deltaMs = rebalMap[dateStr]
    if (deltaMs === 0) return null
  } else {
    return null
  }

  const logsCopy = sortedDayLogs
  const commuteMs = commuteGapMins * MINUTE_MS

  const isExcessOtRec = !isStillAboveMax &&
    (rebalancing?.excessOtRecipients?.has(dateStr) ?? false)
  if (isExcessOtRec && deltaMs > 0) {
    return humanHoursBlocks(logsCopy, deltaMs, dateStr, commuteGapMins, frame)
  }

  let openHomeResume = null
  for (const l of logsCopy) {
    if (l.platform === 'home') {
      if (l.action === 'resume') openHomeResume = l
      else if (l.action === 'pause') openHomeResume = null
    }
  }

  if (deltaMs > 0 && openHomeResume) {
    const curTs = ms(openHomeResume.timestamp)
    let limitTs = frame.latestMs
    const nextOffice = logsCopy.find(l => l.timestamp > openHomeResume.timestamp && l.platform === 'office')
    if (nextOffice) limitTs = Math.min(limitTs, ms(nextOffice.timestamp) - commuteMs)
    const inc = Math.min(deltaMs, limitTs - curTs)
    // inc is the resulting session's entire length (curTs is the open resume's own start) —
    // skip rather than pause into a sliver shorter than the configured minimum.
    if (inc > 0 && inc >= minSessionMs) return { type: 'create_log', action: 'pause', newTs: new Date(curTs + inc).toISOString(), deltaMs: inc, isPartial: inc < deltaMs }
  }

  const getBenefit = (oldTs, newTs) => {
    const getDist = dt => { const c = new Date(dt); c.setHours(13, 30, 0, 0); return Math.abs(dt.getTime() - c.getTime()) }
    return getDist(new Date(oldTs)) - getDist(new Date(newTs))
  }

  if (deltaMs < 0) {
    const needed = -deltaMs
    const candidates = []
    for (let i = 0; i < logsCopy.length; i++) {
      const log = logsCopy[i]
      if (log.platform !== 'home') continue
      if (log.action === 'pause') {
        const prev = logsCopy[i - 1]
        if (prev?.action === 'resume' && prev.platform === 'home') {
          const sessionMs = new Date(log.timestamp) - new Date(prev.timestamp)
          if (sessionMs > 0) {
            if (needed >= sessionMs) {
              candidates.push({ isDeleteSession: true, resumeLogId: prev.id, pauseLogId: log.id, sessionDurationMs: sessionMs, appliedRed: sessionMs, isPartial: needed > sessionMs })
            } else {
              // Never trim a session down to less than the configured minimum — cap the
              // reduction at whatever leaves exactly the floor, and mark the shortfall partial.
              const appliedRed = Math.min(needed, Math.max(0, sessionMs - minSessionMs))
              if (appliedRed > 0) {
                const newTsIso = new Date(ms(log.timestamp) - appliedRed).toISOString()
                candidates.push({ logId: log.id, originalTs: log.timestamp, newTs: newTsIso, deltaMs: appliedRed, isPartial: appliedRed < needed, appliedRed, benefit: getBenefit(log.timestamp, newTsIso) })
              }
            }
          }
        }
      } else if (log.action === 'resume') {
        const next = logsCopy[i + 1]
        if (next?.action === 'pause' && next.platform === 'home') {
          const sessionMs = new Date(next.timestamp) - new Date(log.timestamp)
          if (sessionMs > 0) {
            if (needed >= sessionMs) {
              candidates.push({ isDeleteSession: true, resumeLogId: log.id, pauseLogId: next.id, sessionDurationMs: sessionMs, appliedRed: sessionMs, isPartial: needed > sessionMs })
            } else {
              const appliedRed = Math.min(needed, Math.max(0, sessionMs - minSessionMs))
              if (appliedRed > 0) {
                const newTsIso = new Date(ms(log.timestamp) + appliedRed).toISOString()
                candidates.push({ logId: log.id, originalTs: log.timestamp, newTs: newTsIso, deltaMs: appliedRed, isPartial: appliedRed < needed, appliedRed, benefit: getBenefit(log.timestamp, newTsIso) })
              }
            }
          }
        }
      }
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.appliedRed !== a.appliedRed ? b.appliedRed - a.appliedRed : (b.benefit ?? 0) - (a.benefit ?? 0))
      const best = candidates[0]
      if (best.isDeleteSession) return { type: 'delete_session', resumeLogId: best.resumeLogId, pauseLogId: best.pauseLogId, sessionDurationMs: best.sessionDurationMs, isPartial: best.isPartial }
      return { logId: best.logId, originalTs: best.originalTs, newTs: best.newTs, deltaMs: best.deltaMs, isPartial: best.isPartial }
    }
  } else {
    const needed = deltaMs
    const candidates = []
    for (let i = 0; i < logsCopy.length; i++) {
      const log = logsCopy[i]
      if (log.platform !== 'home') continue
      if (log.action === 'pause') {
        // A pause moves later, up to the next log (less the commute gap before an
        // office stay) and never past the frame's latest time.
        const next = logsCopy[i + 1]
        const curTs = ms(log.timestamp)
        let limitTs = frame.latestMs
        if (next) limitTs = Math.min(limitTs, ms(next.timestamp) - (next.platform === 'office' ? commuteMs : 0))
        const inc = limitTs - curTs
        if (inc > 0) { const appliedInc = Math.min(inc, needed); const newTsIso = new Date(curTs + appliedInc).toISOString(); candidates.push({ logId: log.id, originalTs: log.timestamp, newTs: newTsIso, deltaMs: needed, isPartial: appliedInc < needed, appliedInc, benefit: getBenefit(log.timestamp, newTsIso) }) }
      } else if (log.action === 'resume') {
        // A resume moves earlier, down to the previous log (plus the commute gap after
        // an office stay) and never before the frame's earliest time.
        const prev = logsCopy[i - 1]
        const curTs = ms(log.timestamp)
        let limitTs = frame.earliestMs
        if (prev) limitTs = Math.max(limitTs, ms(prev.timestamp) + (prev.platform === 'office' ? commuteMs : 0))
        const inc = curTs - limitTs
        if (inc > 0) { const appliedInc = Math.min(inc, needed); const newTsIso = new Date(curTs - appliedInc).toISOString(); candidates.push({ logId: log.id, originalTs: log.timestamp, newTs: newTsIso, deltaMs: needed, isPartial: appliedInc < needed, appliedInc, benefit: getBenefit(log.timestamp, newTsIso) }) }
      }
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.appliedInc !== a.appliedInc ? b.appliedInc - a.appliedInc : b.benefit - a.benefit)
      const best = candidates[0]
      return { logId: best.logId, originalTs: best.originalTs, newTs: best.newTs, deltaMs: best.deltaMs, isPartial: best.isPartial }
    }
  }

  if (deltaMs > 0 && !openHomeResume) {
    const lastLog = logsCopy[logsCopy.length - 1]
    let startTs = atLocal(dateStr, '17:00')
    if (lastLog) startTs = ms(lastLog.timestamp) + (lastLog.platform === 'office' ? commuteMs : MINUTE_MS)
    startTs = Math.max(startTs, frame.earliestMs)
    const limitTs = frame.latestMs
    const endTs = Math.min(startTs + deltaMs, limitTs)
    // Skip rather than create a brand-new home session shorter than the configured minimum.
    if (endTs - startTs < minSessionMs || endTs <= startTs) return null
    return { type: 'create_block_logs', resumeTs: new Date(startTs).toISOString(), pauseTs: new Date(endTs).toISOString(), deltaMs: endTs - startTs, isPartial: startTs + deltaMs > limitTs }
  }

  // Last resort: move the day's last home log, but never out of the frame in the
  // direction it moves.
  const homeLogs = logsCopy.filter(l => l.platform === 'home')
  if (!homeLogs.length) return null
  const last = homeLogs[homeLogs.length - 1]
  const lastMs = ms(last.timestamp)
  const adj = last.action === 'pause' ? deltaMs : -deltaMs
  const newMs = adj < 0 ? Math.max(lastMs + adj, Math.min(frame.earliestMs, lastMs)) : Math.min(lastMs + adj, Math.max(frame.latestMs, lastMs))
  if (newMs === lastMs) return null
  return { logId: last.id, originalTs: last.timestamp, newTs: new Date(newMs).toISOString(), deltaMs: newMs - lastMs, isPartial: newMs - lastMs !== adj }
}
