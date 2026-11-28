// Dev-only stand-in for a Supabase project, for the pages under dev/. It lets the
// real Supabase client run unchanged: the client is created as usual and every
// request it makes is answered here, from tables kept in this browser tab.
//
// installFakeSupabase(seed) does three things, and must run before the app's
// modules are loaded:
//
//   1. Replaces window.fetch. Requests for /auth/v1/ and /rest/v1/ are answered
//      from memory whatever host they name, requests to this page's own origin
//      (the dev server) pass through, and every other request is refused. So
//      nothing reaches a real project, even when .env names one.
//   2. Replaces window.localStorage with a stand-in kept in sessionStorage under
//      its own prefix. The fake session and the whl_* values the app writes then
//      never mix with those of the real app on the same origin.
//   3. Makes the browser's location unavailable, so that a page with a fake
//      account never asks for the real one. window.__geoWatches counts how often
//      the app tried to watch it.
//
// The tables and the stand-in storage live as long as the tab does, so a reload
// keeps the session and what was saved; reset() clears both.
//
// From the browser console:
//   __db                               the fake tables
//   __failNext = 'work_logs.select'    make the next such call fail once; the
//                                      operations are select, insert, upsert,
//                                      update and delete
//   __failNext = 'auth.logout'         make the next sign-out fail once, as if
//                                      the server could not be reached
//   __requests                         every answered request, oldest first
//
// A call made while the page loads cannot be armed from the console, so the
// address can arm it: add ?fail=work_logs.select to the page's address.

const TAB = window.sessionStorage
const LS_PREFIX = 'devapp:ls:'
const DB_KEY = 'devapp:db'
const USER_ID = '00000000-0000-4000-8000-000000000001'

// What each table fills in when an insert leaves it out, and which columns
// make a row unique. Mirrors the SQL in src/screens/ConfigScreen.svelte.
const TABLES = {
  work_logs:          { key: ['id'],              defaults: () => ({ user_id: USER_ID, created_at: now(), note: '' }) },
  work_settings:      { key: ['user_id', 'key'],  defaults: () => ({ user_id: USER_ID }) },
  push_subscriptions: { key: ['id'],              defaults: () => ({ id: crypto.randomUUID(), user_id: USER_ID, created_at: now() }) },
  rebalance_history:  { key: ['id'],              defaults: () => ({ id: crypto.randomUUID(), applied_at: now() }) },
}

const now = () => new Date().toISOString()
const b64url = obj => btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const reply = (body, status = 200) => new Response(body == null ? null : JSON.stringify(body), {
  status, headers: body == null ? {} : { 'Content-Type': 'application/json' },
})

function installStorage() {
  const names = () => Object.keys(TAB).filter(k => k.startsWith(LS_PREFIX)).map(k => k.slice(LS_PREFIX.length))
  const standIn = {
    getItem: k => TAB.getItem(LS_PREFIX + k),
    setItem: (k, v) => TAB.setItem(LS_PREFIX + k, String(v)),
    removeItem: k => TAB.removeItem(LS_PREFIX + k),
    clear: () => names().forEach(k => TAB.removeItem(LS_PREFIX + k)),
    key: i => names()[i] ?? null,
    get length() { return names().length },
  }
  Object.defineProperty(window, 'localStorage', { configurable: true, value: standIn })
}

function installGeolocation() {
  window.__geoWatches = 0
  const unavailable = (ok, fail) => { fail?.({ code: 2, message: 'The dev page gives no location.' }) }
  const standIn = {
    getCurrentPosition: unavailable,
    watchPosition: (ok, fail) => { window.__geoWatches += 1; unavailable(ok, fail); return window.__geoWatches },
    clearWatch: () => {},
  }
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: standIn })
}

// ── Sign-in ───────────────────────────────────────────────────
// Any email and any password are accepted. The access token has the shape of
// a JWT because the client may decode it, but nothing signs or verifies it.
function sessionFor(email) {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600
  const user = {
    id: USER_ID, aud: 'authenticated', role: 'authenticated', email: email || 'dev@example.test',
    app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, identities: [], created_at: now(),
  }
  const accessToken = [b64url({ alg: 'none', typ: 'JWT' }), b64url({ sub: USER_ID, role: 'authenticated', email: user.email, exp: expiresAt }), b64url('unsigned')].join('.')
  return { access_token: accessToken, token_type: 'bearer', expires_in: 3600, expires_at: expiresAt, refresh_token: 'dev-page-refresh', user }
}

function signedIn(headers) {
  try {
    const payload = (headers.get('Authorization') || '').replace(/^Bearer /, '').split('.')[1]
    return JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).sub === USER_ID
  } catch { return false }
}

function auth(path, method, body, headers) {
  if (path === '/auth/v1/token' || path === '/auth/v1/signup') return reply(sessionFor(body?.email))
  if (path === '/auth/v1/user') return signedIn(headers) ? reply(sessionFor().user) : reply({ msg: 'No session' }, 401)
  if (path === '/auth/v1/logout') return reply(null, 204)
  return reply({ msg: `The dev page has no ${method} ${path}` }, 404)
}

// ── Tables ────────────────────────────────────────────────────
// Just enough of PostgREST for the calls the app makes: eq, neq, in, gt, gte,
// lt, lte and is.null filters, order, limit, insert, upsert, update, delete,
// "return the rows" and "return exactly one row". Columns are never trimmed.
function filterFor(column, expr) {
  const dot = expr.indexOf('.')
  const op = expr.slice(0, dot), value = expr.slice(dot + 1)
  const text = row => row[column] == null ? null : String(row[column])
  if (op === 'in') {
    const list = (value.slice(1, -1).match(/"(?:[^"\\]|\\.)*"|[^,]+/g) || []).map(v => v.replace(/^"|"$/g, ''))
    return row => list.includes(text(row))
  }
  if (op === 'is') return row => (value === 'null') === (row[column] == null)
  const compare = { eq: c => c === 0, neq: c => c !== 0, gt: c => c > 0, gte: c => c >= 0, lt: c => c < 0, lte: c => c <= 0 }[op]
  if (!compare) throw new Error(`The dev page has no filter "${op}"`)
  return row => text(row) != null && compare(text(row) < value ? -1 : text(row) > value ? 1 : 0)
}

function rest(db, save, table, url, method, headers, body) {
  const spec = TABLES[table]
  if (!spec) return reply({ code: '42P01', message: `relation "public.${table}" does not exist` }, 404)

  const filters = []
  let order = null, limit = null, conflict = spec.key
  for (const [name, value] of url.searchParams) {
    if (name === 'select' || name === 'columns' || name === 'offset') continue
    if (name === 'order') order = value
    else if (name === 'limit') limit = Number(value)
    else if (name === 'on_conflict') conflict = value.split(',')
    else filters.push(filterFor(name, value))
  }
  const matches = row => filters.every(f => f(row))
  const prefer = headers.get('Prefer') || ''
  const upsert = method === 'POST' && prefer.includes('resolution=merge-duplicates')
  const op = { GET: 'select', POST: upsert ? 'upsert' : 'insert', PATCH: 'update', DELETE: 'delete' }[method]
  if (!op) return reply({ message: `The dev page has no ${method}` }, 405)

  if (window.__failNext === `${table}.${op}`) {
    window.__failNext = null
    return reply({ code: 'DEV', message: `simulated ${table}.${op} failure` }, 500)
  }
  // Row-level security, roughly: without a session nothing is visible and nothing can be written.
  if (!signedIn(headers)) {
    if (op === 'select') return reply([])
    return reply({ code: '42501', message: `new row violates row-level security policy for table "${table}"` }, 403)
  }

  let rows = []
  if (op === 'select') {
    rows = db[table].filter(matches)
    if (order) {
      const [column, direction] = order.split('.')
      rows.sort((a, b) => (a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0) * (direction === 'desc' ? -1 : 1))
    }
    if (limit != null) rows = rows.slice(0, limit)
  } else if (op === 'insert' || op === 'upsert') {
    const same = (a, b) => conflict.every(c => a[c] === b[c])
    for (const given of Array.isArray(body) ? body : [body]) {
      const row = { ...spec.defaults(), ...given }
      const missing = spec.key.find(c => row[c] == null)
      if (missing) return reply({ code: '23502', message: `null value in column "${missing}" of relation "${table}" violates not-null constraint` }, 400)
      const at = db[table].findIndex(existing => same(existing, row))
      if (at >= 0 && !upsert) return reply({ code: '23505', message: `duplicate key value violates unique constraint "${table}_pkey"` }, 409)
      if (at >= 0) db[table][at] = { ...db[table][at], ...given }
      else db[table].push(row)
      rows.push(at >= 0 ? db[table][at] : row)
    }
  } else if (op === 'update') {
    db[table] = db[table].map(row => matches(row) ? (rows.push({ ...row, ...body }), rows.at(-1)) : row)
  } else {
    rows = db[table].filter(matches)
    db[table] = db[table].filter(row => !matches(row))
  }
  if (op !== 'select') save()

  const copies = rows.map(row => ({ ...row }))
  if (op !== 'select' && !prefer.includes('return=representation')) return reply(null, method === 'POST' ? 201 : 204)
  if ((headers.get('Accept') || '').includes('vnd.pgrst.object')) {
    if (copies.length !== 1) return reply({ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }, 406)
    return reply(copies[0], method === 'POST' ? 201 : 200)
  }
  return reply(copies, method === 'POST' ? 201 : 200)
}

export function installFakeSupabase(seed) {
  installStorage()
  installGeolocation()

  const empty = () => Object.fromEntries(Object.keys(TABLES).map(t => [t, []]))
  const fromSeed = () => {
    const given = seed()
    return Object.fromEntries(Object.entries(empty()).map(([t]) => [t, (given[t] || []).map(row => ({ ...TABLES[t].defaults(), ...row }))]))
  }
  let saved = null
  try { saved = JSON.parse(TAB.getItem(DB_KEY)) } catch { saved = null }
  const db = saved || fromSeed()
  const save = () => TAB.setItem(DB_KEY, JSON.stringify(db))
  save()

  window.__db = db
  window.__failNext = new URLSearchParams(window.location.search).get('fail')
  window.__requests = []

  const realFetch = window.fetch.bind(window)
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, window.location.href)
    const method = (init.method || input.method || 'GET').toUpperCase()
    const serves = url.pathname.startsWith('/auth/v1/') || url.pathname.startsWith('/rest/v1/')
    if (!serves && url.origin === window.location.origin) return realFetch(input, init)
    if (url.pathname === '/auth/v1/logout' && window.__failNext === 'auth.logout') {
      window.__failNext = null
      window.__requests.push(`${method} ${url.pathname} -> no answer`)
      throw new TypeError('Failed to fetch')
    }

    const headers = new Headers(init.headers || input.headers || {})
    let body = null
    try { body = init.body ? JSON.parse(init.body) : null } catch { body = null }
    let response
    if (url.pathname.startsWith('/auth/v1/')) response = auth(url.pathname, method, body, headers)
    else if (serves) response = rest(db, save, url.pathname.slice('/rest/v1/'.length), url, method, headers, body)
    else response = reply({ message: `The dev page refuses requests to ${url.host}` }, 503)
    window.__requests.push(`${method} ${url.pathname}${url.search} -> ${response.status}`)
    return response
  }

  return {
    db,
    // Back to the seeded tables and a signed-out, never-used device.
    reset() {
      Object.keys(TAB).filter(k => k === DB_KEY || k.startsWith(LS_PREFIX)).forEach(k => TAB.removeItem(k))
      window.location.replace(window.location.pathname)
    },
  }
}
