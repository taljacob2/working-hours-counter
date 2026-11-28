<script>
  import { logs, user, showToast, loading, commuteGapMinutes, rebalMinHomeSessionMinutes, requiredHours, maximumDailyHours, offDays, dayOverrides, use24HourFormat } from '../stores/appStore.js'
  import { getSupabase } from '../lib/supabase.js'
  import { parseXlsOfficeHours, warmUpPyodide, isPyodideReady } from '../lib/pyodideBridge.js'
  import { planHrImport, applyHrImport, applyPlanToLogs } from '../lib/hrImport.js'
  import { fmtDuration, monthCumulativeOtMs, computeNetMs, isOffDay, byTs } from '../lib/timeUtils.js'

  warmUpPyodide()

  let fileInput
  let isDragging = false

  // The parsed sheet waiting for review — null while the dropzone is showing.
  let parsed = null
  let enforceGap = true
  let moveOverlap = true
  let removeUnlisted = false
  let applying = false
  let applyError = ''
  let doneMessage = ''

  // Rebuilt whenever the logs, the relevant settings or the options change,
  // so the preview (and what Apply writes) always reflects the app's current
  // state — e.g. an auto-tracked log arriving while the preview is open.
  $: plan = parsed
    ? planHrImport({
        parsed,
        logs: $logs,
        dayOverrides: $dayOverrides,
        commuteGapMinutes: $commuteGapMinutes,
        minHomeSessionMinutes: $rebalMinHomeSessionMinutes,
        enforceCommuteGap: enforceGap,
        moveOfficeOverlap: moveOverlap,
        removeUnlistedOffice: removeUnlisted,
        maximumDailyHours: $maximumDailyHours,
      })
    : null

  // "After" uses the overrides as they will be: a day HR marks as vacation
  // becomes an off day, which changes how its hours count toward overtime.
  $: otBefore = plan ? monthCumulativeOtMs($logs, plan.year, plan.month, $requiredHours, $offDays, $dayOverrides) : 0
  $: otAfter  = plan ? monthCumulativeOtMs(plan.resultLogs, plan.year, plan.month, $requiredHours, $offDays, plan.resultDayOverrides) : 0

  // Days the import itself leaves above the daily maximum — HR's hours stand,
  // but it's worth knowing before applying since Rebalance is the way to fix it.
  $: aboveMaxDays = plan
    ? plan.days.filter(d => {
        if (d.office === 'unlisted' || d.office === 'skipped') return false
        if (isOffDay(d.date, $offDays, plan.resultDayOverrides)) return false
        const dayLogs = plan.resultLogs.filter(l => l.date_key === d.date).sort(byTs)
        return computeNetMs(dayLogs) > $maximumDailyHours * 3_600_000
      }).length
    : 0

  $: monthLabel = plan
    ? new Date(plan.year, plan.month - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' })
    : ''

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

  function fmtHm(hhmm) {
    if ($use24HourFormat) return hhmm
    const [h, m] = hhmm.split(':').map(Number)
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
  }
  const range  = iv  => `${fmtHm(iv.start)}–${fmtHm(iv.end)}${iv.endsNextDay ? ' (next day)' : ''}`
  const ranges = ivs => ivs.map(range).join(', ')

  function fmtDay(dk) {
    return new Date(dk + 'T12:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
  }

  /** A length of time in words: '9 min', '2h', '1h 55m'. */
  function fmtSpan(ms) {
    const mins = Math.round(ms / 60_000)
    const h = Math.floor(mins / 60), m = mins % 60
    return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m} min`
  }

  /** What happened to one home session and why, for its line in the preview. */
  function homeNote(h, gapMinutes, gapEnforced) {
    const parts = []
    if (h.lostMs === 0) {
      parts.push(h.to.length > 1
        ? 'split to fit, full length kept'
        : `moved ${fmtSpan(Math.abs(h.shiftMs))} ${h.shiftMs < 0 ? 'earlier' : 'later'}`)
    }
    parts.push(
      h.reason === 'overlap' ? "overlaps HR's office hours"
      : h.reason === 'room' ? 'makes room for the session moved next to it'
      : gapEnforced && gapMinutes > 0 ? `inside the ${gapMinutes} min commute gap`
      : "right up against HR's office hours"
    )
    if (h.lostMs > h.overlapCutMs) parts.push(`${fmtSpan(h.lostMs - h.overlapCutMs)} found no free time left that day`)
    return parts.join(' · ')
  }

  function handleFileSelect(e) {
    const file = e.target.files?.[0]
    if (file) readFile(file)
  }

  function handleDrop(e) {
    e.preventDefault()
    isDragging = false
    const file = e.dataTransfer?.files?.[0]
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.xls')) {
      showToast('Please upload an XLS file only', 'error')
      return
    }
    readFile(file)
  }

  async function readFile(file) {
    doneMessage = ''
    applyError = ''
    loading.set(true)
    if (!isPyodideReady()) showToast('Preparing the processing engine (one-time, may take a few seconds)...', 'info')
    try {
      // Parsed entirely client-side via Pyodide — the file never leaves the device.
      const xlsBytes = new Uint8Array(await file.arrayBuffer())
      parsed = await parseXlsOfficeHours(xlsBytes)
      enforceGap = true
      moveOverlap = true
      removeUnlisted = false
    } catch (err) {
      console.error(err)
      showToast("Couldn't read the file: " + err.message, 'error')
    } finally {
      loading.set(false)
      if (fileInput) fileInput.value = ''
    }
  }

  function cancel() {
    parsed = null
    applyError = ''
  }

  async function apply() {
    if (!plan?.hasChanges || applying) return
    // Freeze what was reviewed: the reactive plan is rebuilt (with fresh ids)
    // the moment the store changes below.
    const reviewed = plan
    const ot = { otBefore, otAfter }
    const label = monthLabel
    applying = true
    applyError = ''
    const sb = getSupabase()
    try {
      const { insertedRows } = await applyHrImport(sb, reviewed, { userId: $user.id, ...ot })
      logs.update(ls => applyPlanToLogs(ls, reviewed, insertedRows))
      if (reviewed.overrideChanges.length) {
        dayOverrides.set(reviewed.resultDayOverrides)
        localStorage.setItem('whl_day_overrides', JSON.stringify(reviewed.resultDayOverrides))
      }

      const parts = []
      if (reviewed.stats.officeDaysChanged) parts.push(`office hours set on ${plural(reviewed.stats.officeDaysChanged, 'day')}`)
      if (reviewed.stats.homeSessionsChanged) parts.push(`${plural(reviewed.stats.homeSessionsChanged, 'home session')} moved`)
      if (reviewed.stats.vacationDaysSynced) parts.push(`${plural(reviewed.stats.vacationDaysSynced, 'vacation day')} marked off`)
      const removed = reviewed.days.filter(d => d.office === 'removed').length
      if (removed) parts.push(`unlisted office sessions removed on ${plural(removed, 'day')}`)
      doneMessage = `Imported ${label}: ${parts.join(', ')}. To undo, open Logs → ⚖ Rebalance for that month and press Revert.`
      showToast('HR office hours imported', 'success')
      parsed = null
    } catch (err) {
      console.error(err)
      if (err.rolledBack) {
        applyError = `The import failed (${err.message}) and was rolled back — your logs and off days are unchanged. You can try again.`
      } else {
        // The rollback didn't go through either, so some of the import's writes
        // are stored. Show what is really there, and point at the way back: the
        // undo entry was recorded before anything was written.
        const { data } = await sb.from('work_logs').select('*').order('timestamp', { ascending: true })
        if (data) logs.set(data)
        applyError = `The import stopped partway (${err.message}) and couldn't be rolled back automatically. Nothing is lost: open Logs → ⚖ Rebalance for ${label} and press Revert to put everything back, then import again.`
        parsed = null
      }
    } finally {
      applying = false
    }
  }
</script>

<div class="card hr-import-card">
  <div class="header-row">
    <div class="title-group">
      <span class="icon">🏢</span>
      <h3>Import Office Hours From HR's File</h3>
    </div>
    {#if plan}
      <span class="pill pill-office tabnum">{monthLabel}</span>
    {/if}
  </div>

  {#if !plan}
    <p class="description">
      Upload the official hours report you received from the company (in <code>.xls</code> format). Its clock-in and clock-out times become your office hours for that month, and its vacation days become off days — HR's record is treated as the source of truth and replaces what the app tracked. Home sessions that collide with those office hours are moved, keeping their length. You review every change before anything is saved.
    </p>

    {#if doneMessage}
      <p class="done-msg">✓ {doneMessage}</p>
    {/if}
    {#if applyError}
      <p class="notice notice-error">⚠ {applyError}</p>
    {/if}

    <button
      type="button"
      class="dropzone"
      class:dragging={isDragging}
      on:dragover|preventDefault={() => isDragging = true}
      on:dragleave={() => isDragging = false}
      on:drop={handleDrop}
      on:click={() => fileInput.click()}
    >
      <span class="upload-icon">📥</span>
      <span class="primary-text">Click to choose a file or drag an Excel file here (.xls)</span>
      <span class="secondary-text">Supports JBClock reports · the month is read from the file</span>
    </button>
    <input type="file" accept=".xls" bind:this={fileInput} on:change={handleFileSelect} style="display: none;" />
  {:else}
    <div class="summary">
      {#if plan.stats.officeDaysChanged}
        <span class="pill pill-office">🏢 {plural(plan.stats.officeDaysChanged, 'day')} updated</span>
      {/if}
      {#if plan.stats.unchangedDays}
        <span class="pill pill-muted">✓ {plural(plan.stats.unchangedDays, 'day')} already {plan.stats.unchangedDays === 1 ? 'matches' : 'match'}</span>
      {/if}
      {#if plan.stats.homeSessionsChanged}
        <span class="pill pill-home">🏠 {plural(plan.stats.homeSessionsChanged, 'home session')} moved</span>
      {/if}
      {#if plan.stats.rejoinedSessions}
        <span class="pill pill-home">🌙 {plural(plan.stats.rejoinedSessions, 'session')} past midnight filed under one day</span>
      {/if}
      {#if plan.stats.lostHomeMs}
        <span class="pill pill-ot-neg tabnum">✂ {fmtDuration(plan.stats.lostHomeMs)} of home time cut</span>
      {/if}
      {#if plan.stats.vacationDaysSynced}
        <span class="pill pill-primary">🌴 {plural(plan.stats.vacationDaysSynced, 'vacation day')} marked off</span>
      {/if}
      {#if plan.hasChanges && otAfter !== otBefore}
        <span class="pill {otAfter >= 0 ? 'pill-ot-pos' : 'pill-ot-neg'} tabnum">OT {fmtDuration(otBefore, true)} → {fmtDuration(otAfter, true)}</span>
      {/if}
    </div>

    {#if plan.stats.ignoredOwnEntries}
      <p class="notice notice-warn">
        ⚠ {plan.stats.ignoredOwnEntries} {plan.stats.ignoredOwnEntries === 1 ? 'entry' : 'entries'} in this file came from this app's own merge (home or backfilled hours), not from HR, and {plan.stats.ignoredOwnEntries === 1 ? 'was' : 'were'} ignored. If you have HR's original file, import that one instead.
      </p>
    {/if}
    {#if plan.stats.uncoveredDays}
      <p class="notice">
        ℹ {plural(plan.stats.uncoveredDays, 'day')} with office logs {plan.stats.uncoveredDays === 1 ? 'falls' : 'fall'} on or after the day this file was printed{plan.printDate ? ` (${fmtDay(plan.printDate)})` : ''}, so HR has nothing on {plan.stats.uncoveredDays === 1 ? 'it' : 'them'} yet — left as {plan.stats.uncoveredDays === 1 ? 'it is' : 'they are'}.
      </p>
    {/if}
    {#if plan.rejoined.length}
      <p class="notice">
        ℹ {plan.rejoined.length === 1 ? 'A session' : `${plan.rejoined.length} sessions`} that ran past midnight {plan.rejoined.length === 1 ? 'was' : 'were'} filed under two days, so neither day counted {plan.rejoined.length === 1 ? 'it' : 'them'}. A session counts toward the day it started, so {plan.rejoined.length === 1 ? 'it is' : 'each is'} filed under that day again: {plan.rejoined.map(r => `${fmtDay(r.date)} ${r.platform} ${fmtHm(r.start)}–${fmtHm(r.end)} (next day)`).join(', ')}.
      </p>
    {/if}
    {#if plan.leftSplit.length}
      <p class="notice notice-warn">
        ⚠ {plan.leftSplit.length === 1 ? 'A session' : `${plan.leftSplit.length} sessions`} filed under two days {plan.leftSplit.length === 1 ? 'is' : 'are'} longer than your {$maximumDailyHours}h daily maximum, so {plan.leftSplit.length === 1 ? 'it' : 'they'} may have been left running by mistake. {plan.leftSplit.length === 1 ? 'It is' : 'They are'} left as {plan.leftSplit.length === 1 ? 'it is' : 'they are'}; fix {plan.leftSplit.length === 1 ? 'it' : 'them'} by hand on the Logs screen: {plan.leftSplit.map(r => `${fmtDay(r.date)} ${r.platform} ${fmtHm(r.start)}–${fmtHm(r.end)} (next day)`).join(', ')}.
      </p>
    {/if}
    {#if aboveMaxDays}
      <p class="notice">
        ℹ {plural(aboveMaxDays, 'day')} will end up above your {$maximumDailyHours}h daily maximum. HR's hours stand as they are — use ⚖ Rebalance on the Logs screen to redistribute home hours.
      </p>
    {/if}

    {#if plan.stats.overlapHomeMs && moveOverlap}
      <p class="notice">
        ℹ {fmtSpan(plan.stats.overlapHomeMs)} of home time sits inside HR's office hours themselves. It is moved with the rest and keeps its full length, but HR already counts those hours as office time, so moving them can count the same hours twice. Untick the option below to cut that part instead.
      </p>
    {:else if plan.stats.overlapHomeMs}
      <p class="notice">
        ℹ {fmtSpan(plan.stats.overlapHomeMs)} of home time sits inside HR's office hours themselves. HR already counts those hours as office time, so that part is cut rather than moved. Everything else keeps its full length. Tick the option below to move it too.
      </p>
    {/if}

    {#if $commuteGapMinutes > 0 || plan.stats.overlapHomeMs > 0 || plan.stats.unlistedDays > 0}
      <div class="options">
        {#if $commuteGapMinutes > 0}
          <label class="opt-row">
            <input type="checkbox" bind:checked={enforceGap} disabled={applying} />
            <span>Keep your {$commuteGapMinutes} min commute gap between HR's office hours and home sessions <em>(off: only home sessions that actually overlap office hours are touched)</em></span>
          </label>
        {/if}
        {#if plan.stats.overlapHomeMs > 0}
          <label class="opt-row">
            <input type="checkbox" bind:checked={moveOverlap} disabled={applying} />
            <span>Move the {fmtSpan(plan.stats.overlapHomeMs)} of home time that sits inside HR's office hours too, keeping its full length <em>(off: that part is cut, since HR already counts it as office time)</em></span>
          </label>
        {/if}
        {#if plan.stats.unlistedDays > 0}
          <label class="opt-row">
            <input type="checkbox" bind:checked={removeUnlisted} disabled={applying} />
            <span>Also remove the app's office sessions on the {plural(plan.stats.unlistedDays, 'day')} HR has no record of <em>(off: kept, so the Excel merge can still report them to HR)</em></span>
          </label>
        {/if}
      </div>
    {/if}

    {#if plan.days.length}
      <div class="day-list">
        {#each plan.days as d (d.date)}
          <div class="day-row" class:day-row--quiet={d.office === 'unlisted' || d.office === 'skipped'}>
            <span class="day-date tabnum">{fmtDay(d.date)}</span>
            <div class="day-changes">
              {#if d.office === 'replaced'}
                <p><span class="tag tag-office">Office</span> <s>{ranges(d.appOffice) || 'unfinished entry'}</s> → <strong>{ranges(d.hr)}</strong></p>
              {:else if d.office === 'added'}
                <p><span class="tag tag-office">Office</span> <strong>+ {ranges(d.hr)}</strong></p>
              {:else if d.office === 'removed'}
                <p><span class="tag tag-office">Office</span> <s>{ranges(d.appOffice) || 'unfinished entry'}</s> removed · {d.vacation ? 'HR lists this day as vacation' : "not in HR's file"}</p>
              {:else if d.office === 'unlisted'}
                <p><span class="tag tag-office">Office</span> {ranges(d.appOffice) || 'unfinished entry'} kept · {d.vacation ? 'HR lists this day as vacation' : "not in HR's file"}</p>
              {:else if d.office === 'skipped'}
                <p><span class="tag tag-skip">Skipped</span> {d.note} — left unchanged</p>
              {/if}
              {#each d.home as h}
                <p>
                  <span class="tag tag-home">Home</span>
                  <s>{range(h.from)}</s> → {#if h.to.length}<strong>{ranges(h.to)}</strong>{:else}<strong>removed</strong>{/if}
                  {#if h.lostMs}<span class="lost tabnum">{fmtDuration(-h.lostMs, true)}</span>{/if}
                  <span class="why">· {homeNote(h, $commuteGapMinutes, enforceGap)}</span>
                </p>
              {/each}
              {#if d.vacationSynced}
                <p><span class="tag tag-vac">Vacation</span> HR lists this day as vacation → <strong>marked as an off day</strong></p>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    {/if}

    {#if !plan.hasChanges}
      <p class="notice">✓ Your office hours and vacation days already match this file — there is nothing to import.</p>
    {/if}

    {#if applyError}
      <p class="notice notice-error">⚠ {applyError}</p>
    {/if}

    <div class="actions">
      <button type="button" class="btn btn-secondary" on:click={cancel} disabled={applying}>
        {plan.hasChanges ? 'Cancel' : 'Close'}
      </button>
      {#if plan.hasChanges}
        <button type="button" class="btn btn-primary" style="flex:1" on:click={apply} disabled={applying}>
          {applying ? '⏳ Importing…' : `✓ Apply ${plural(plan.changeCount, 'change')}`}
        </button>
      {/if}
    </div>
    {#if plan.hasChanges}
      <p class="undo-hint">Reversible: the import is recorded in that month's Rebalance history on the Logs screen, where Revert restores the logs and off days exactly as they are now.</p>
    {/if}
  {/if}
</div>

<style>
  .hr-import-card {
    border-top: 4px solid var(--color-office);
    direction: ltr;
  }

  .header-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--space-2);
    margin-bottom: var(--space-3);
  }

  .title-group {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .title-group h3 {
    font-size: 1.1rem;
    font-weight: 600;
  }

  .icon {
    font-size: 1.3rem;
  }

  .description {
    font-size: 0.875rem;
    color: var(--color-text-muted);
    line-height: 1.5;
    margin-bottom: var(--space-4);
  }

  .done-msg {
    font-size: 0.8125rem;
    line-height: 1.45;
    color: var(--color-ot-pos);
    background: var(--color-ot-pos-subtle);
    border-radius: var(--radius-sm);
    padding: var(--space-3);
    margin-bottom: var(--space-4);
  }

  .dropzone {
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
    border: 2px dashed var(--color-border);
    border-radius: var(--radius-md);
    padding: var(--space-6) var(--space-4);
    background: var(--color-surface-2);
    transition: border-color var(--transition), background var(--transition), transform var(--transition);
    outline: none;
    text-align: center;
  }

  .dropzone:hover, .dropzone.dragging {
    border-color: var(--color-office);
    background: var(--color-office-subtle);
  }

  .dropzone:active {
    transform: scale(0.995);
  }

  .upload-icon {
    font-size: 2.2rem;
    filter: grayscale(0.2);
  }

  .primary-text {
    font-size: 0.9375rem;
    font-weight: 500;
    color: var(--color-text);
  }

  .secondary-text {
    font-size: 0.8125rem;
    color: var(--color-text-muted);
  }

  .summary {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    margin-bottom: var(--space-3);
  }

  .notice {
    font-size: 0.8125rem;
    line-height: 1.45;
    color: var(--color-text-muted);
    background: var(--color-surface-2);
    border-radius: var(--radius-sm);
    padding: var(--space-3);
    margin-bottom: var(--space-3);
  }

  .notice-warn {
    color: var(--color-text);
    border-left: 3px solid hsl(38 90% 50%);
  }

  .notice-error {
    color: var(--color-ot-neg);
    background: var(--color-ot-neg-subtle);
  }

  .options {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin-bottom: var(--space-3);
  }

  .opt-row {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
    margin: 0;
    font-size: 0.8125rem;
    line-height: 1.4;
    font-weight: normal;
    color: var(--color-text);
    cursor: pointer;
  }

  .opt-row input {
    flex-shrink: 0;
    margin-top: 2px;
    cursor: pointer;
  }

  .opt-row em {
    font-style: normal;
    color: var(--color-text-muted);
  }

  .day-list {
    max-height: 340px;
    overflow-y: auto;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    margin-bottom: var(--space-3);
  }

  .day-row {
    display: flex;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);
    font-size: 0.8125rem;
    line-height: 1.5;
  }

  .day-row + .day-row {
    border-top: 1px solid var(--color-border);
  }

  .day-row--quiet {
    color: var(--color-text-muted);
  }

  .day-date {
    flex: 0 0 5.75rem;
    font-weight: 600;
  }

  .day-changes {
    flex: 1;
    min-width: 0;
  }

  .day-changes s {
    color: var(--color-text-muted);
  }

  .tag {
    display: inline-block;
    min-width: 3.4rem;
    font-size: 0.6875rem;
    font-weight: 700;
    letter-spacing: 0.03em;
    text-transform: uppercase;
  }

  .tag-office { color: var(--color-office); }
  .tag-home   { color: var(--color-home); }
  .tag-skip   { color: var(--color-text-muted); }
  .tag-vac    { color: var(--color-primary); min-width: 4.4rem; }

  .lost {
    color: var(--color-ot-neg);
    font-weight: 600;
    margin-left: var(--space-1);
  }

  .why {
    color: var(--color-text-muted);
  }

  .actions {
    display: flex;
    gap: var(--space-2);
  }

  .undo-hint {
    font-size: 0.75rem;
    line-height: 1.4;
    color: var(--color-text-muted);
    margin-top: var(--space-2);
  }

  /* On a phone the date column would squeeze the changes into a sliver — stack them. */
  @media (max-width: 540px) {
    .day-row { flex-direction: column; gap: 2px; }
    .day-date { flex: none; }
  }
</style>
