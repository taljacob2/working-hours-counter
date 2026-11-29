// Dev-only page that runs the whole app, the real App.svelte with its sign-in
// screen, over a fake account: an in-memory stand-in answers every request the
// Supabase client makes (see fake-supabase.js). Use it to try a screen, or the
// path from signing in to a loaded app, without an account and without touching
// real data.
//
//   npm run dev  →  http://localhost:5173/working-hours-counter/dev/app.html
//
// Not referenced by index.html, so it is never part of the production build.
//
// The page starts signed out, as a device the app has never run on. Any email
// and any password sign in. The account already has logs for the current month
// and a value for every setting, each one different from the app's default, so
// a setting that was not loaded shows as its default. A reload keeps the
// session and whatever was saved; the Reset button goes back to the start.
//
// From the browser console, besides what fake-supabase.js offers:
//   __settings()    the current value of every settings store
//
// To watch what happens around midnight, add ?now=2026-11-28T00:30 to the
// address: the page runs as if it were that moment, and the clock ticks on
// from there. The account's logs are seeded relative to that day.

import { installFakeSupabase } from './fake-supabase.js'

// Before anything reads the clock: every `new Date()` and `Date.now()` on the
// page, the app's included, is shifted to the moment ?now= names.
const shiftTo = new URLSearchParams(window.location.search).get('now')
if (shiftTo && !Number.isNaN(new Date(shiftTo).getTime())) {
  const RealDate = Date
  const offset = new RealDate(shiftTo).getTime() - RealDate.now()
  window.Date = class ShiftedDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [RealDate.now() + offset])) }
    static now() { return RealDate.now() + offset }
  }
}

const pad = n => String(n).padStart(2, '0')
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

function seed() {
  const today = new Date()
  const at = (day, time) => new Date(today.getFullYear(), today.getMonth(), day, ...time.split(':').map(Number))
  let seq = 0
  const session = (day, start, end, platform) => [['resume', start], ['pause', end]].map(([action, time]) => ({
    id: `seed-${++seq}`, platform, action, timestamp: at(day, time).toISOString(), date_key: dayKey(at(day, time)),
  }))

  // An office day with an evening at home on every Monday to Thursday of this
  // month that has already passed, and a home day on each Friday, which is a
  // work day for this account (its off days are Saturday and Sunday).
  const work_logs = []
  for (let day = 1; day < today.getDate(); day++) {
    const weekday = at(day, '12:00').getDay()
    if (weekday >= 1 && weekday <= 4) work_logs.push(...session(day, '08:40', '17:10', 'office'), ...session(day, '19:30', '20:15', 'home'))
    if (weekday === 5) work_logs.push(...session(day, '09:00', '15:30', 'home'))
  }

  const setting = (key, value) => ({ key, value: typeof value === 'string' ? value : JSON.stringify(value) })
  const work_settings = [
    setting('requiredDailyHours', '8.5'),
    setting('minimumDailyHours', '4'),
    setting('maximumDailyHours', '10'),
    setting('commuteGapMinutes', '30'),
    setting('use24HourFormat', 'false'),
    setting('offDays', [0, 6]),
    setting('dayOverrides', { [dayKey(at(3, '12:00'))]: 'off', [dayKey(at(4, '12:00'))]: 'off' }),
    setting('officeLocations', [{ id: 'seed-office', name: 'Sample office', lat: 51.4779, lng: -0.0015, radiusMeters: 150 }]),
    setting('activeOfficeId', 'seed-office'),
    setting('autoTrackEnabled', 'true'),
    setting('rebalHistoryCap', '7'),
    setting('rebalRandomnessMinutes', '9'),
    setting('rebalMinHomeSessionMinutes', '20'),
    setting('rebalEarliestTime', '05:30'),
    setting('rebalLatestTime', '23:00'),
    setting('notifMorningEnabled', 'true'),
    setting('notifMorningTime', '07:30'),
    setting('notifEveningEnabled', 'true'),
    setting('notifEveningTime', '18:15'),
    setting('notifTargetEnabled', 'true'),
    setting('notifTargetHoursOverride', '7.5'),
    setting('notifDeliverVia', 'push'),
    setting('excelColorHomeHours', 'true'),
    setting('fillMissingOfficeHours', 'false'),
    setting('companyName', 'Sample Company Ltd'),
    setting('employeeName', 'Sample Person'),
    setting('employeeCode', '1234'),
    setting('cardNumber', '5678'),
    setting('payrollNumber', '91011'),
    setting('employmentStartDate', '2024-02-01'),
    setting('workAgreementText', 'Sample agreement'),
  ]
  return { work_logs, work_settings }
}

const fake = installFakeSupabase(seed)

// Without Supabase values in .env the app would stop at its setup screen. These
// name no real project, and every request is answered by the stand-in anyway.
if (!localStorage.getItem('whl_sb_url')) {
  localStorage.setItem('whl_sb_url', 'https://dev-page.invalid')
  localStorage.setItem('whl_sb_key', 'dev-page')
}

document.getElementById('dev-reset').addEventListener('click', () => fake.reset())
document.getElementById('dev-hide').addEventListener('click', () => document.getElementById('dev-note').remove())

// The app's modules are loaded only now, after the stand-ins are in place.
await import('../src/app.css')
const { mount } = await import('svelte')
const { get } = await import('svelte/store')
const stores = await import('../src/stores/appStore.js')
const { default: App } = await import('../src/App.svelte')

const { resolveSettings } = await import('../src/lib/settingsLoad.js')
window.__settings = () => Object.fromEntries(Object.keys(resolveSettings([])).map(name => [name, get(stores[name])]))

mount(App, { target: document.getElementById('app') })
