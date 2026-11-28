<script>
  import { onDestroy } from 'svelte'
  import { logs, requiredHours, minimumDailyHours, maximumDailyHours, use24HourFormat, offDays, dayOverrides, showToast } from '../stores/appStore.js'
  import { getSupabase } from '../lib/supabase.js'
  import { computeNetMs, fmtDuration, dateKey, byTs,
           loggedDaysInMonth, monthBounds, monthCumulativeOtMs, isOffDay } from '../lib/timeUtils.js'
  import { carriedSession, pressDateKey, runsPastMaximum, endTimeProblem } from '../lib/sessionDay.js'

  // ── Live clock ────────────────────────────────────────────────
  let now = new Date()
  const ticker = setInterval(() => now = new Date(), 1000)
  onDestroy(() => clearInterval(ticker))

  // ── Derived metrics ──────────────────────────────────────────
  $: todayKey = dateKey(now)
  $: todayLogs = $logs.filter(l => l.date_key === todayKey).sort(byTs)
  $: todayNetMs = computeNetMs(todayLogs, now)
  $: reqMs = $requiredHours * 3_600_000
  $: minMs = $minimumDailyHours * 3_600_000
  $: todayIsOffDay = isOffDay(todayKey, $offDays, $dayOverrides)
  $: todayOtMs = todayIsOffDay ? todayNetMs : todayNetMs - reqMs

  $: thisYear  = now.getFullYear()
  $: thisMonth = now.getMonth() + 1
  $: monthNetMs = (() => {
    const days = loggedDaysInMonth($logs, thisYear, thisMonth)
    return days.reduce((acc, dk) => {
      const dl = $logs.filter(l => l.date_key === dk).sort(byTs)
      return acc + computeNetMs(dl, dk === todayKey ? now : null)
    }, 0)
  })()
  $: cumOtMs = monthCumulativeOtMs($logs, thisYear, thisMonth, $requiredHours, $offDays, $dayOverrides)
  // OT from completed days only — used for the "leave by OT" target so it doesn't
  // drift as today's still-in-progress OT (which starts at -reqMs) is added in.
  $: cumOtMsCompleted = monthCumulativeOtMs($logs, thisYear, thisMonth, $requiredHours, $offDays, $dayOverrides, false)

  // Avg logged hours per worked day this month
  $: avgDailyMs = (() => {
    const days = loggedDaysInMonth($logs, thisYear, thisMonth)
    return days.length ? monthNetMs / days.length : 0
  })()

  // Progress bar
  $: progressPct   = Math.min(100, reqMs > 0 ? (todayNetMs / reqMs) * 100 : 0)
  $: progressColor = todayNetMs >= reqMs ? 'var(--color-ot-pos)'
                   : todayNetMs >= minMs ? 'var(--color-primary)'
                   : 'var(--color-ot-neg)'
  $: minTickPct    = reqMs > 0 ? ($minimumDailyHours / $requiredHours) * 100 : 0

  // "Leave by" — normal (required hours)
  $: leaveByDisplay = (() => {
    if (todayIsOffDay) return { value: '—', hint: null, done: false }
    if (todayNetMs >= reqMs) return { value: 'Done ✓', hint: null, done: true }
    const remainMs = reqMs - todayNetMs
    const leaveAt = new Date(now.getTime() + remainMs)
    return {
      value: leaveAt.toLocaleTimeString([], {
        hour: '2-digit', minute: '2-digit', hour12: !$use24HourFormat,
      }),
      hint: fmtDuration(remainMs) + ' left',
      done: false,
    }
  })()

  // "Leave by OT" — required hours adjusted by OT banked from completed days,
  // clamped so it never goes below minimumDailyHours.
  // Positive OT → you can leave earlier. Negative OT → you need to stay later.
  $: otAdjustedTarget = Math.max(minMs, reqMs - cumOtMsCompleted)

  $: otLeaveByDisplay = (() => {
    if (todayIsOffDay || otAdjustedTarget === reqMs) return null
    if (todayNetMs >= otAdjustedTarget) return { value: 'Done ✓', done: true }
    const remainMs = otAdjustedTarget - todayNetMs
    const leaveAt = new Date(now.getTime() + remainMs)
    return {
      value: leaveAt.toLocaleTimeString([], {
        hour: '2-digit', minute: '2-digit', hour12: !$use24HourFormat,
      }),
      done: false,
    }
  })()

  // OT tick position on the bar (% of reqMs width); hidden if beyond bar
  $: otTickPct   = reqMs > 0 ? (otAdjustedTarget / reqMs) * 100 : 0
  $: showOtTick  = otLeaveByDisplay !== null && otTickPct < 99.5

  // ── Platform state ───────────────────────────────────────────
  // A session started yesterday and still open after midnight is running, but
  // it counts toward yesterday, the day it started (src/lib/sessionDay.js), so
  // today's figures leave it out.
  $: carried = { office: carriedSession($logs, 'office', now), home: carriedSession($logs, 'home', now) }

  function platformState(platform, todayLogsArray, carriedResume) {
    if (carriedResume) return 'live'
    const pl = todayLogsArray.filter(l => l.platform === platform)
    if (!pl.length) return 'idle'
    return pl[pl.length - 1].action === 'resume' ? 'live' : 'paused'
  }
  function platformNetMs(platform, todayLogsArray, currentTime) {
    const pl = todayLogsArray.filter(l => l.platform === platform).sort(byTs)
    return computeNetMs(pl, platformState(platform, todayLogsArray, null) === 'live' ? currentTime : null)
  }

  const clock = ts => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: !$use24HourFormat })
  const pad = n => String(n).padStart(2, '0')
  // The value a datetime-local input shows for a moment, in local time.
  const inputValue = ts => {
    const d = new Date(ts)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  }

  // ── Asking when a session from yesterday ended ──────────────
  // Pausing a session carried over from yesterday that has run longer than the
  // daily maximum asks for its real end first: it was probably left running by
  // mistake, and closing it now would credit yesterday with every hour since.
  let askEnd = null        // { platform, resume, value } while the question is open
  let askEndError = ''

  async function saveAskedEnd() {
    const end = new Date(askEnd.value)
    askEndError = endTimeProblem(askEnd.resume, end, new Date()) || ''
    if (askEndError) return
    const { platform, resume } = askEnd
    if (await saveLog(platform, 'pause', end, resume.date_key)) askEnd = null
  }

  // ── Button press handler ─────────────────────────────────────
  async function press(platform, action) {
    const at = new Date()
    const open = carriedSession($logs, platform, at)
    if (open && action === 'resume') {
      showToast(`${platform} has been running since yesterday — duplicate ignored`, 'info')
      return
    }
    if (open && runsPastMaximum(open, at, $maximumDailyHours)) {
      askEnd = { platform, resume: open, value: inputValue(open.timestamp) }
      askEndError = ''
      return
    }
    // A pause that ends yesterday's session is filed under yesterday.
    const dk = pressDateKey($logs, platform, action, at)
    // Idempotency check
    const last = $logs.filter(l => l.platform === platform && l.date_key === dk).sort(byTs).at(-1)
    if (last && last.action === action) {
      showToast(`${platform} already ${action}d — duplicate ignored`, 'info')
      return
    }
    await saveLog(platform, action, at, dk)
  }

  // Saves one press at `at`, filed under `dk`. Returns true once it is saved.
  async function saveLog(platform, action, at, dk) {
    const entry = {
      id: crypto.randomUUID(),
      platform,
      action,
      timestamp: at.toISOString(),
      date_key: dk,
      created_at: new Date().toISOString(),
      note: '',
    }
    const sb = getSupabase()
    const { error } = await sb.from('work_logs').insert(entry)
    if (error) { showToast('Save failed: ' + error.message, 'error'); return false }
    logs.update(l => [...l, entry])
    const counted = dk === dateKey(new Date()) ? '' : ', counted toward yesterday'
    showToast(`${platform === 'office' ? '🏢' : '🏠'} ${platform} ${action}d${counted}`, 'success')
    return true
  }
</script>

<div class="main-screen">
  <!-- ── Today metrics ── -->
  <section class="section">
    <p class="section-title">Today — {todayKey}</p>
    <div class="metrics-row">
      <div class="metric-card">
        <span class="metric-label">Net worked</span>
        <span class="metric-value tabnum">{fmtDuration(todayNetMs)}</span>
      </div>
      <div class="metric-card ot-card" class:ot-pos={todayOtMs >= 0} class:ot-neg={todayOtMs < 0}>
        <span class="metric-label">Today OT</span>
        <span class="metric-value tabnum">{fmtDuration(todayOtMs, true)}</span>
        <span class="ot-hint">
          {#if todayOtMs >= 0}🚀 Ahead by {fmtDuration(todayOtMs)}{:else}⏰ Need {fmtDuration(-todayOtMs)} more{/if}
        </span>
      </div>
      <div class="metric-card" class:leave-done={leaveByDisplay.done}>
        <span class="metric-label">Leave by</span>
        <span class="metric-value tabnum">{leaveByDisplay.value}</span>
        {#if leaveByDisplay.hint}
          <span class="ot-hint">{leaveByDisplay.hint}</span>
        {/if}
        {#if otLeaveByDisplay}
          <span class="ot-leave-hint" class:ot-done={otLeaveByDisplay.done}>
            ⚡ {otLeaveByDisplay.value}
          </span>
        {/if}
      </div>
    </div>

    <!-- Daily progress bar -->
    {#if !todayIsOffDay}
      <div class="progress-wrap">
        <div class="progress-track">
          <div class="progress-fill" style="width: {progressPct.toFixed(1)}%; background: {progressColor}"></div>
          {#if $minimumDailyHours > 0 && $minimumDailyHours < $requiredHours}
            <div class="progress-tick" style="left: {minTickPct.toFixed(1)}%"></div>
          {/if}
          {#if showOtTick}
            <div class="progress-ot-tick" style="left: {otTickPct.toFixed(1)}%"></div>
          {/if}
        </div>
        <div class="progress-labels">
          <span class="tabnum">{fmtDuration(todayNetMs)}</span>
          <span class="tabnum">
            {fmtDuration(reqMs)} target
            {#if showOtTick}
              <span class="progress-ot-label">⚡ {fmtDuration(otAdjustedTarget)}</span>
            {/if}
          </span>
        </div>
      </div>
    {/if}
  </section>

  <!-- ── Month metrics ── -->
  <section class="section">
    <p class="section-title">This Month</p>
    <div class="metrics-row">
      <div class="metric-card">
        <span class="metric-label">Month net</span>
        <span class="metric-value tabnum">{fmtDuration(monthNetMs)}</span>
      </div>
      <div class="metric-card ot-card" class:ot-pos={cumOtMs >= 0} class:ot-neg={cumOtMs < 0}>
        <span class="metric-label">Cumulative OT</span>
        <span class="metric-value tabnum">{fmtDuration(cumOtMs, true)}</span>
      </div>
      <div class="metric-card">
        <span class="metric-label">Avg / day</span>
        <span class="metric-value tabnum">{fmtDuration(avgDailyMs)}</span>
      </div>
    </div>
    <!-- OT Banner -->
    <div class="ot-banner" class:ot-pos={cumOtMs >= 0} class:ot-neg={cumOtMs < 0}>
      {#if cumOtMs >= 0}
        🚀 You're <strong>{fmtDuration(cumOtMs)}</strong> ahead this month — you can leave early!
      {:else}
        ⏰ You need <strong>{fmtDuration(-cumOtMs)}</strong> more to catch up this month.
      {/if}
    </div>
  </section>

  <!-- ── Platform buttons ── -->
  <section class="section">
    <div class="platforms">
      {#each ['office', 'home'] as platform}
        {@const state = platformState(platform, todayLogs, carried[platform])}
        {@const netMs = platformNetMs(platform, todayLogs, now)}
        <div class="platform-card platform--{platform}">
          <div class="platform-header">
            <span class="platform-icon">{platform === 'office' ? '🏢' : '🏠'}</span>
            <span class="platform-name">{platform === 'office' ? 'Office' : 'Home'}</span>
            <span class="pill {state === 'live' ? 'pill-live' : state === 'paused' ? 'pill-muted' : 'pill-muted'}">
              {state === 'live' ? '● Live' : state === 'paused' ? '⏸ Paused' : '○ Idle'}
            </span>
          </div>
          <div class="platform-net tabnum">{fmtDuration(netMs)}</div>
          {#if carried[platform]}
            <p class="carried-note">
              Running since yesterday at {clock(carried[platform].timestamp)}, {fmtDuration(now - new Date(carried[platform].timestamp))} so far. It counts toward yesterday, the day it started.
            </p>
          {/if}
          {#if askEnd?.platform === platform}
            <form class="ask-end" on:submit|preventDefault={saveAskedEnd}>
              <p>
                This session started yesterday at {clock(askEnd.resume.timestamp)} and has run longer than your {$maximumDailyHours}h daily maximum, so it may have been left running by mistake. When did it end?
              </p>
              <input type="datetime-local" bind:value={askEnd.value} min={inputValue(askEnd.resume.timestamp)} max={inputValue(now)} required />
              {#if askEndError}<p class="ask-end-error">⚠️ {askEndError}</p>{/if}
              <div class="ask-end-btns">
                <button type="submit" class="btn btn-primary">Save the end</button>
                <button type="button" class="btn btn-secondary" on:click={() => { askEnd = null }}>Cancel</button>
              </div>
            </form>
          {/if}
          <div class="platform-btns">
            <button
              class="action-btn resume-btn"
              class:active={state === 'live'}
              on:click={() => press(platform, 'resume')}
              disabled={state === 'live'}
            >
              ▶ Resume / Enter
            </button>
            <button
              class="action-btn pause-btn"
              class:active={state === 'paused'}
              on:click={() => press(platform, 'pause')}
              disabled={state !== 'live'}
            >
              ⏸ Pause / Exit
            </button>
          </div>
        </div>
      {/each}
    </div>
  </section>
</div>

<style>
  .main-screen { padding: 1.5rem; max-width: 900px; margin: 0 auto; display: flex; flex-direction: column; gap: 1.5rem; }
  .section { display: flex; flex-direction: column; gap: 0.75rem; }

  /* Metric cards */
  .metrics-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.75rem; }
  .metric-card {
    background: var(--color-surface); border: 1px solid var(--color-border);
    border-radius: var(--radius-md); padding: 1rem 1.25rem;
    display: flex; flex-direction: column; gap: 0.25rem;
    box-shadow: var(--shadow-sm);
  }
  .metric-label { font-size: 0.75rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-muted); }
  .metric-value { font-size: 1.75rem; font-weight: 700; line-height: 1.1; }
  .ot-hint { font-size: 0.75rem; color: inherit; margin-top: 2px; }
  .ot-card.ot-pos { border-color: var(--color-ot-pos); background: var(--color-ot-pos-subtle); color: var(--color-ot-pos); }
  .ot-card.ot-neg { border-color: var(--color-ot-neg); background: var(--color-ot-neg-subtle); color: var(--color-ot-neg); }
  .ot-card .metric-label { color: inherit; opacity: 0.75; }

  /* OT Banner */
  .ot-banner {
    padding: 0.75rem 1.25rem; border-radius: var(--radius-sm);
    font-size: 0.9rem;
  }
  .ot-banner.ot-pos { background: var(--color-ot-pos-subtle); color: var(--color-ot-pos); border: 1px solid var(--color-ot-pos); }
  .ot-banner.ot-neg { background: var(--color-ot-neg-subtle); color: var(--color-ot-neg); border: 1px solid var(--color-ot-neg); }

  /* Platform cards */
  .platforms { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
  .platform-card {
    background: var(--color-surface); border: 1.5px solid var(--color-border);
    border-radius: var(--radius-md); padding: 1.25rem;
    display: flex; flex-direction: column; gap: 0.75rem;
    box-shadow: var(--shadow-sm);
    transition: border-color var(--transition);
  }
  .platform--office { border-top: 4px solid var(--color-office); }
  .platform--home   { border-top: 4px solid var(--color-home); }
  .platform-header { display: flex; align-items: center; gap: 0.5rem; }
  .platform-icon { font-size: 1.25rem; }
  .platform-name { font-weight: 700; font-size: 1rem; flex: 1; text-transform: capitalize; }
  .platform-net { font-size: 2rem; font-weight: 800; letter-spacing: -0.02em; }
  .platform-btns { display: flex; flex-direction: column; gap: 0.5rem; }
  .action-btn {
    padding: 0.625rem 1rem; border-radius: var(--radius-sm);
    font-size: 0.9375rem; font-weight: 600; min-height: 48px;
    border: 2px solid transparent; transition: all var(--transition);
  }
  .resume-btn {
    background: var(--color-ot-pos-subtle); color: var(--color-ot-pos);
    border-color: var(--color-ot-pos);
  }
  .resume-btn:hover:not(:disabled) { background: var(--color-ot-pos); color: #fff; }
  .resume-btn:disabled { opacity: 0.35; cursor: not-allowed; }
  .pause-btn {
    background: var(--color-surface-2); color: var(--color-text-muted);
    border-color: var(--color-border);
  }
  .pause-btn:hover:not(:disabled) { background: var(--color-ot-neg-subtle); color: var(--color-ot-neg); border-color: var(--color-ot-neg); }
  .pause-btn:disabled { opacity: 0.35; cursor: not-allowed; }
  .action-btn.active { box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 25%, transparent); }
  .carried-note { font-size: 0.8125rem; color: var(--color-text-muted); }
  .ask-end {
    display: flex; flex-direction: column; gap: 0.5rem;
    padding: 0.75rem; border-radius: var(--radius-sm);
    background: var(--color-surface-2); border: 1px solid var(--color-border);
    font-size: 0.875rem;
  }
  .ask-end-error { color: var(--color-ot-neg); }
  .ask-end-btns { display: flex; gap: 0.5rem; flex-wrap: wrap; }

  /* Leave by card */
  .leave-done .metric-value { color: var(--color-ot-pos); }
  .ot-leave-hint {
    font-size: 0.72rem; font-weight: 600;
    color: var(--color-primary);
    margin-top: 2px;
  }
  .ot-leave-hint.ot-done { color: var(--color-ot-pos); }

  /* Daily progress bar */
  .progress-wrap  { display: flex; flex-direction: column; gap: 0.375rem; }
  .progress-track {
    position: relative; height: 8px;
    background: var(--color-surface-2); border-radius: 4px; overflow: visible;
  }
  .progress-fill {
    height: 100%; border-radius: 4px;
    transition: width 0.5s ease, background var(--transition);
    min-width: 3px;
  }
  .progress-tick {
    position: absolute; top: -3px; bottom: -3px; width: 2px;
    background: var(--color-text-muted); border-radius: 1px;
    opacity: 0.45; transform: translateX(-50%);
  }
  /* OT-adjusted target marker — diamond shape */
  .progress-ot-tick {
    position: absolute; top: 50%; width: 8px; height: 8px;
    background: var(--color-primary);
    border: 1.5px solid var(--color-surface);
    border-radius: 2px;
    transform: translate(-50%, -50%) rotate(45deg);
  }
  .progress-labels {
    display: flex; justify-content: space-between;
    font-size: 0.72rem; color: var(--color-text-muted);
  }
  .progress-ot-label {
    font-weight: 600; color: var(--color-primary);
  }

  /* ── Mobile compact layout ── */
  @media (max-width: 540px) {
    .main-screen  { padding: 0.625rem; gap: 0.75rem; }
    .section      { gap: 0.5rem; }

    /* Keep 3-column grid, shrink cards */
    .metrics-row  { gap: 0.375rem; }
    .metric-card  { padding: 0.55rem 0.4rem; gap: 0.15rem; }
    .metric-value { font-size: 1.15rem; }
    .metric-label { font-size: 0.58rem; letter-spacing: 0.02em; }
    .ot-hint      { display: none; }

    /* Banner is redundant with the card — hide it */
    .ot-banner    { display: none; }

    /* Keep 2-column platform grid, shrink cards */
    .platforms     { gap: 0.5rem; }
    .platform-card { padding: 0.75rem 0.625rem; gap: 0.5rem; }
    .platform-icon { font-size: 1rem; }
    .platform-name { font-size: 0.8125rem; }
    .platform-net  { font-size: 1.4rem; }
    .action-btn    { min-height: 38px; font-size: 0.75rem; padding: 0.3rem 0.4rem; }
  }
</style>
