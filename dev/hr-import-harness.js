// Dev-only harness for the HR office-hours import. Mounts the real import card
// and the real Logs screen over fake July 2026 logs and an in-memory stand-in
// for Supabase, so the whole flow — preview → apply → revert — can be tried
// without an account and without touching real data.
//
//   npm run dev  →  http://localhost:5173/working-hours-counter/dev/hr-import.html
//
// Not referenced by index.html, so it is never part of the production build.
// The sample sheet is the synthetic one tests/hr_sample.py builds; a real HR
// file can be dropped on the card as usual.
//
// From the browser console:
//   __db                                  the fake tables
//   __failNext = 'work_logs.delete'       make the next such call fail once

import '../src/app.css'
import { mount } from 'svelte'
import HrOfficeImportButton from '../src/components/HrOfficeImportButton.svelte'
import LogsScreen from '../src/screens/LogsScreen.svelte'
import Toast from '../src/components/Toast.svelte'
import Spinner from '../src/components/Spinner.svelte'
import { logs, user, calCursor, selectedDate, dayOverrides, commuteGapMinutes, rebalMinHomeSessionMinutes, requiredHours, maximumDailyHours } from '../src/stores/appStore.js'
import { initSupabase } from '../src/lib/supabase.js'
import sampleXlsUrl from '../tests/fixtures/hr_sample.xls?url'

document.documentElement.setAttribute('data-theme', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')

let seq = 0
const log = (dk, time, platform, action) => ({
  id: `L${++seq}`, user_id: 'u1', platform, action,
  timestamp: new Date(`${dk}T${time}`).toISOString(), date_key: dk, created_at: new Date().toISOString(), note: '',
})
const session = (dk, start, end, platform) => [log(dk, start, platform, 'resume'), log(dk, end, platform, 'pause')]

// Mirrors the cases in tests/hrImport.test.mjs — see the comments there.
const fakeLogs = [
  ...session('2026-07-01', '08:52:20', '17:21:10', 'office'),
  ...session('2026-07-01', '06:30:00', '08:30:00', 'home'),
  ...session('2026-07-01', '18:00:00', '19:30:00', 'home'),
  ...session('2026-07-02', '09:10:40', '18:00:20', 'office'),
  ...session('2026-07-05', '08:00:00', '18:00:00', 'home'),
  ...session('2026-07-07', '12:00:00', '13:00:00', 'home'),
  log('2026-07-08', '08:20:00', 'office', 'resume'),
  ...session('2026-07-08', '20:00:00', '21:00:00', 'home'),
  ...session('2026-07-12', '12:40:00', '13:20:00', 'home'),
  ...session('2026-07-13', '05:30:00', '06:28:00', 'home'),
  ...session('2026-07-13', '06:30:00', '08:30:00', 'home'),
  ...session('2026-07-14', '23:35:00', '23:55:00', 'home'),
  ...session('2026-07-06', '09:00:00', '17:00:00', 'office'),
  ...session('2026-07-19', '09:00:00', '17:00:00', 'office'),
  ...session('2026-07-29', '09:00:00', '17:00:00', 'office'),
]

// In-memory stand-in for the PostgREST query builder: chainable and thenable,
// covering the calls the import and the Logs screen make.
const db = { work_logs: fakeLogs.map(r => ({ ...r })), rebalance_history: [], work_settings: [] }
window.__db = db
window.__failNext = null
function query(table) {
  const filters = []
  let op = 'select', payload = null, single = false
  const exec = () => {
    const name = `${table}.${op}`
    if (window.__failNext === name) {
      window.__failNext = null
      return { data: null, error: new Error(`simulated ${name} failure`) }
    }
    const match = r => filters.every(f => f(r))
    let data = null
    if (op === 'select') {
      data = db[table].filter(match).map(r => ({ ...r }))
    } else if (op === 'insert') {
      const rows = (Array.isArray(payload) ? payload : [payload]).map(r => ({
        id: crypto.randomUUID(), user_id: 'u1', created_at: new Date().toISOString(), applied_at: new Date().toISOString(), ...r,
      }))
      if (rows.some(r => db[table].some(x => x.id === r.id))) return { data: null, error: new Error('duplicate key value') }
      db[table].push(...rows)
      data = rows.map(r => ({ ...r }))
    } else if (op === 'upsert') {
      const keyOf = r => table === 'work_settings' ? r.key : r.id
      for (const row of payload) db[table] = [...db[table].filter(r => keyOf(r) !== keyOf(row)), { user_id: 'u1', ...row }]
      data = []
    } else if (op === 'update') {
      db[table] = db[table].map(r => match(r) ? { ...r, ...payload } : r)
    } else if (op === 'delete') {
      db[table] = db[table].filter(r => !match(r))
    }
    return { data: single ? (data?.[0] ?? null) : data, error: null }
  }
  const q = {
    select: () => q,
    insert: p => { op = 'insert'; payload = p; return q },
    update: p => { op = 'update'; payload = p; return q },
    upsert: p => { op = 'upsert'; payload = p; return q },
    delete: () => { op = 'delete'; return q },
    eq: (c, v) => { filters.push(r => r[c] === v); return q },
    in: (c, vs) => { filters.push(r => vs.includes(r[c])); return q },
    order: () => q,
    limit: () => q,
    single: () => { single = true; return q },
    then: (res, rej) => Promise.resolve().then(exec).then(res, rej),
  }
  return q
}
const sb = initSupabase('http://localhost:9', 'dev-harness')
sb.from = query

logs.set(fakeLogs)
user.set({ id: 'u1' })
dayOverrides.set({})
commuteGapMinutes.set(45)
rebalMinHomeSessionMinutes.set(15)
requiredHours.set(9)
maximumDailyHours.set(12)
calCursor.set(new Date(2026, 6, 1))
selectedDate.set('2026-07-01')

mount(Toast, { target: document.getElementById('overlays') })
mount(Spinner, { target: document.getElementById('overlays') })
mount(HrOfficeImportButton, { target: document.getElementById('import') })
mount(LogsScreen, { target: document.getElementById('logs') })

// Feeds the sample sheet through the card's own file input, exactly as if it
// had been picked in the file dialog.
document.getElementById('load-sample').addEventListener('click', async () => {
  const buf = await (await fetch(sampleXlsUrl)).arrayBuffer()
  const dt = new DataTransfer()
  dt.items.add(new File([buf], 'hr_sample.xls', { type: 'application/vnd.ms-excel' }))
  const input = document.querySelector('#import input[type=file]')
  input.files = dt.files
  input.dispatchEvent(new Event('change', { bubbles: true }))
})
