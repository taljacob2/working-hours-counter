<script>
  import { onMount, onDestroy } from 'svelte'
  import { screen, user, logs, requiredHours, theme, offDays, dayOverrides, officeLocation, autoTrackEnabled, showToast, notifMorningEnabled, notifMorningTime, notifEveningEnabled, notifEveningTime, notifTargetEnabled, notifTargetHoursOverride, notifDeliverVia } from './stores/appStore.js'
  import { initSupabase, getSupabase } from './lib/supabase.js'
  import { loadAll } from './lib/loadAll.js'
  import { GeoFenceWatcher } from './lib/geoFence.js'
  import { dateKey } from './lib/timeUtils.js'
  import { rescheduleAll, cancelTodayReminders, scheduleTargetReached, cancelTargetReached, requestNotificationPermission } from './lib/notifications.js'

  import Spinner     from './components/Spinner.svelte'
  import Toast       from './components/Toast.svelte'
  import InstallBanner from './components/InstallBanner.svelte'
  import TopBar      from './components/TopBar.svelte'
  import ConfigScreen   from './screens/ConfigScreen.svelte'
  import SignInScreen   from './screens/SignInScreen.svelte'
  import MainScreen     from './screens/MainScreen.svelte'
  import LogsScreen     from './screens/LogsScreen.svelte'
  import SettingsScreen   from './screens/SettingsScreen.svelte'
  import AnalyticsScreen  from './screens/AnalyticsScreen.svelte'

  onMount(async () => {
    // Apply saved theme
    const savedTheme = localStorage.getItem('whl_theme') ||
      (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    theme.set(savedTheme)
    document.documentElement.setAttribute('data-theme', savedTheme)

    // Check Supabase config (Env vars first, then localStorage)
    const url = import.meta.env.NEXT_PUBLIC_SUPABASE_URL || localStorage.getItem('whl_sb_url')
    const key = import.meta.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || localStorage.getItem('whl_sb_key')
    if (!url || !key) { screen.set('config'); return }

    // Init client
    let sb
    try { sb = initSupabase(url, key) }
    catch { screen.set('config'); return }

    // Check existing session
    const { data: { session } } = await sb.auth.getSession()
    if (!session) { screen.set('signin'); return }

    user.set(session.user)
    // A session found at start opens the app even when loading fails, as it
    // always has; the reason is in the console.
    try { await loadAll(sb) } catch (e) { console.error('loadAll error', e) }
    enterApp()
  })

  // Opens the app once a session's data is in the stores. Both ways in end
  // here: a session found when the page opens, and the sign-in screen.
  function enterApp() {
    screen.set('main')
    scheduleNotifications()
  }

  // Handed to the sign-in screen, which calls it once the account is signed
  // in. It throws when the logs cannot be read, and that screen shows why.
  async function onSignedIn(sb) {
    await loadAll(sb)
    enterApp()
  }

  // ── GeoFence watcher ─────────────────────────────────────────
  let geoWatcher = null

  function startGeoFence() {
    stopGeoFence()
    const loc = $officeLocation
    const enabled = $autoTrackEnabled
    if (!enabled || !loc) return

    geoWatcher = new GeoFenceWatcher({
      location: loc,
      enterThresholdMs: (loc.resumeThresholdHours ?? 0.25) * 3_600_000,
      leaveThresholdMs: (loc.pauseThresholdHours  ?? 0.25) * 3_600_000,
      fireOnInitialInside: true,
      onEnter: crossedAt => pressOffice('resume', crossedAt),
      onLeave: crossedAt => pressOffice('pause',  crossedAt),
    })
    geoWatcher.start()
  }

  function stopGeoFence() {
    geoWatcher?.stop()
    geoWatcher = null
  }

  // Re-start whenever settings change
  $: if ($autoTrackEnabled !== undefined || $officeLocation !== undefined) startGeoFence()

  // ── Notifications ────────────────────────────────────────────
  let notifReady = false

  async function scheduleNotifications() {
    notifReady = true
    // Settings can say "on" (e.g. synced from another device) without this
    // device ever having actually granted the OS permission — verify/request
    // it here too, not just from the Settings toggle, so a silent permission
    // gap doesn't just fail every scheduled notification with no feedback.
    if (($notifMorningEnabled || $notifEveningEnabled || $notifTargetEnabled) && $notifDeliverVia !== 'push') {
      const granted = await requestNotificationPermission()
      if (!granted) showToast('Notification permission not granted — reminders won\'t fire. Enable it in system settings.', 'error')
    }
    rescheduleAll({
      morningEnabled: $notifMorningEnabled,
      morningTime:    $notifMorningTime,
      eveningEnabled: $notifEveningEnabled,
      eveningTime:    $notifEveningTime,
      offDaysArr:     $offDays,
      dayOverridesObj: $dayOverrides,
      deliverVia:     $notifDeliverVia,
    })
  }

  $: if (notifReady) scheduleNotifications(
    $notifMorningEnabled, $notifMorningTime,
    $notifEveningEnabled, $notifEveningTime,
    $offDays, $dayOverrides, $notifDeliverVia
  )

  onDestroy(stopGeoFence)

  async function pressOffice(action, crossedAt = new Date()) {
    const sb = getSupabase()
    const dk = dateKey(crossedAt)
    const { data: dayLogs } = await sb.from('work_logs')
      .select('*').eq('date_key', dk).eq('platform', 'office')
      .order('timestamp', { ascending: false }).limit(1)
    const last = dayLogs?.[0]
    if (last?.action === action) return  // already in this state — idempotent
    const entry = {
      id: crypto.randomUUID(),
      platform: 'office',
      action,
      timestamp: crossedAt.toISOString(),
      date_key: dk,
      created_at: new Date().toISOString(),
      note: '',
    }
    const { error } = await sb.from('work_logs').insert(entry)
    if (error) { showToast('Auto-track save failed: ' + error.message, 'error'); return }
    logs.update(l => [...l, entry])
    showToast(`🏢 Auto-tracked: office ${action}d`, 'success')
    if (action === 'resume') {
      cancelTodayReminders()
      if ($notifTargetEnabled) scheduleTargetReached(crossedAt, ($notifTargetHoursOverride ?? $requiredHours) * 3_600_000)
    } else {
      cancelTargetReached()
    }
  }

  $: isApp = ['main', 'logs', 'analytics', 'settings'].includes($screen)
</script>

<Spinner />
<Toast />
{#if $screen !== 'loading'}
  <InstallBanner />
{/if}

{#if $screen === 'loading'}
  <!-- intentionally blank — Spinner overlay is shown -->
{:else if $screen === 'config'}
  <ConfigScreen />
{:else if $screen === 'signin'}
  <SignInScreen {onSignedIn} />
{:else if isApp}
  <TopBar />
  <div class="app-body">
    {#if $screen === 'main'}
      <MainScreen />
    {:else if $screen === 'logs'}
      <LogsScreen />
    {:else if $screen === 'analytics'}
      <AnalyticsScreen />
    {:else if $screen === 'settings'}
      <SettingsScreen />
    {/if}
  </div>
{/if}

<style>
  .app-body {
    min-height: calc(100dvh - 56px);
  }
  @media (max-width: 600px) {
    .app-body {
      padding-bottom: calc(4.5rem + env(safe-area-inset-bottom));
    }
  }
</style>
