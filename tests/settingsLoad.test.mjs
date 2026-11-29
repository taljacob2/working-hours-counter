// What the app loads for an account when a session starts
// (src/lib/settingsLoad.js): every setting is read, the account's value wins
// over this device's saved copy, and that wins over the default. A query that
// fails stops the load instead of leaving the defaults in place.
//
// The test that matters most is "every setting is read from the account". The
// sign-in screen once had its own copy of the loader that read three settings
// and left the rest at their defaults; with one loader and this test, a setting
// that is dropped from it fails here.
//
// Run: npm test

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolveSettings, readAccount } from '../src/lib/settingsLoad.js'

const DEFAULTS = {
  requiredHours: 9,
  minimumDailyHours: 5,
  maximumDailyHours: 12,
  commuteGapMinutes: 45,
  use24HourFormat: true,
  offDays: [5, 6],
  dayOverrides: {},
  officeLocations: [],
  activeOfficeId: null,
  autoTrackEnabled: false,
  rebalHistoryCap: 0,
  rebalRandomnessMinutes: 5,
  rebalMinHomeSessionMinutes: 15,
  rebalEarliestTime: '06:00',
  rebalLatestTime: '22:00',
  notifMorningEnabled: false,
  notifMorningTime: '09:00',
  notifEveningEnabled: false,
  notifEveningTime: '19:00',
  notifTargetEnabled: false,
  notifTargetHoursOverride: null,
  notifDeliverVia: 'both',
  excelColorHomeHours: false,
  fillMissingOfficeHours: true,
  companyName: '',
  employeeName: '',
  employeeCode: '',
  cardNumber: '',
  payrollNumber: '',
  employmentStartDate: '',
  workAgreementText: '',
}

const OFFICE = { id: 'o1', name: 'Head office', lat: 51.5, lng: -0.1, radiusMeters: 150 }

// One stored value per setting, each different from its default. The columns
// are: the store it ends up in, the key of its row in work_settings, the stored
// text, the key of this device's copy in localStorage, and the loaded value.
const STORED = [
  ['requiredHours',              'requiredDailyHours',         '8.5',     'whl_req_hours',             8.5],
  ['minimumDailyHours',          'minimumDailyHours',          '4',       'whl_min_hours',             4],
  ['maximumDailyHours',          'maximumDailyHours',          '10',      'whl_max_hours',             10],
  ['commuteGapMinutes',          'commuteGapMinutes',          '30',      'whl_commute_gap',           30],
  ['use24HourFormat',            'use24HourFormat',            'false',   'whl_24h_format',            false],
  ['offDays',                    'offDays',                    '[0,6]',   'whl_off_days',              [0, 6]],
  ['dayOverrides',               'dayOverrides',               '{"2026-07-06":"off"}', 'whl_day_overrides', { '2026-07-06': 'off' }],
  ['officeLocations',            'officeLocations',            JSON.stringify([OFFICE]), 'whl_office_locations', [OFFICE]],
  ['activeOfficeId',             'activeOfficeId',             'o1',      'whl_active_office_id',      'o1'],
  ['autoTrackEnabled',           'autoTrackEnabled',           'true',    'whl_auto_track',            true],
  ['rebalHistoryCap',            'rebalHistoryCap',            '7',       'whl_rebal_history_cap',     7],
  ['rebalRandomnessMinutes',     'rebalRandomnessMinutes',     '9',       'whl_rebal_randomness',      9],
  ['rebalMinHomeSessionMinutes', 'rebalMinHomeSessionMinutes', '20',      'whl_rebal_min_session',     20],
  ['rebalEarliestTime',          'rebalEarliestTime',          '00:00',   'whl_rebal_earliest',        '00:00'],
  ['rebalLatestTime',            'rebalLatestTime',            '23:59',   'whl_rebal_latest',          '23:59'],
  ['notifMorningEnabled',        'notifMorningEnabled',        'true',    'whl_notif_morning',         true],
  ['notifMorningTime',           'notifMorningTime',           '07:30',   'whl_notif_morning_time',    '07:30'],
  ['notifEveningEnabled',        'notifEveningEnabled',        'true',    'whl_notif_evening',         true],
  ['notifEveningTime',           'notifEveningTime',           '18:15',   'whl_notif_evening_time',    '18:15'],
  ['notifTargetEnabled',         'notifTargetEnabled',         'true',    'whl_notif_target',          true],
  ['notifTargetHoursOverride',   'notifTargetHoursOverride',   '7.5',     'whl_notif_target_hours',    7.5],
  ['notifDeliverVia',            'notifDeliverVia',            'push',    'whl_notif_deliver_via',     'push'],
  ['excelColorHomeHours',        'excelColorHomeHours',        'true',    'whl_excel_color_home',      true],
  ['fillMissingOfficeHours',     'fillMissingOfficeHours',     'false',   'whl_fill_missing_office',   false],
  ['companyName',                'companyName',                'Sample Company Ltd', 'whl_company_name', 'Sample Company Ltd'],
  ['employeeName',               'employeeName',               'Sample Person', 'whl_employee_name',   'Sample Person'],
  ['employeeCode',               'employeeCode',               '1234',    'whl_employee_code',         '1234'],
  ['cardNumber',                 'cardNumber',                 '5678',    'whl_card_number',           '5678'],
  ['payrollNumber',              'payrollNumber',              '91011',   'whl_payroll_number',        '91011'],
  ['employmentStartDate',        'employmentStartDate',        '2024-02-01', 'whl_employment_start_date', '2024-02-01'],
  ['workAgreementText',          'workAgreementText',          'Sample agreement', 'whl_work_agreement_text', 'Sample agreement'],
]
const EXPECTED = Object.fromEntries(STORED.map(([store, , , , value]) => [store, value]))
const ROWS = STORED.map(([, key, value]) => ({ key, value }))
const LOCAL = Object.fromEntries(STORED.map(([, , value, localKey]) => [localKey, value]))
const device = values => key => values[key] ?? null

test('with nothing stored anywhere, every setting is its default', () => {
  assert.deepEqual(resolveSettings([]), DEFAULTS)
})

test('no rows at all (null) gives the defaults too, and does not throw', () => {
  assert.deepEqual(resolveSettings(null), DEFAULTS)
})

test('every setting is read from the account', () => {
  assert.deepEqual(resolveSettings(ROWS), EXPECTED)
  // Guards the table above: a setting whose stored value equalled its default
  // would pass the line before even if the loader never read it.
  for (const [store] of STORED) assert.notDeepEqual(EXPECTED[store], DEFAULTS[store], `${store} must differ from its default`)
  assert.deepEqual(Object.keys(EXPECTED).sort(), Object.keys(DEFAULTS).sort())
})

test('every setting falls back to the copy saved on this device', () => {
  assert.deepEqual(resolveSettings([], device(LOCAL)), EXPECTED)
})

test('the account wins over this device, which wins over the default', () => {
  const local = device({ whl_max_hours: '11', whl_commute_gap: '20', whl_off_days: '[1]' })
  const got = resolveSettings([{ key: 'maximumDailyHours', value: '10' }, { key: 'offDays', value: '[0,6]' }], local)
  assert.equal(got.maximumDailyHours, 10)
  assert.deepEqual(got.offDays, [0, 6])
  assert.equal(got.commuteGapMinutes, 20)
  assert.equal(got.minimumDailyHours, 5)
})

test('every loaded setting is a store, and every store is loaded or listed here as not a setting', () => {
  // Read as text: importing the stores needs the svelte package, and these
  // tests run with nothing installed.
  const source = readFileSync(new URL('../src/stores/appStore.js', import.meta.url), 'utf8')
  const writable = [...source.matchAll(/^export const (\w+)\s*=\s*writable\(/gm)].map(m => m[1])
  const notSettings = ['screen', 'user', 'logs', 'theme', 'toasts', 'loading', 'calCursor', 'selectedDate', 'logResolution', 'editingLogId']
  assert.deepEqual(Object.keys(DEFAULTS).sort(), writable.filter(name => !notSettings.includes(name)).sort())
})

test('an empty target-hours value means "use the required hours"', () => {
  assert.equal(resolveSettings([{ key: 'notifTargetHoursOverride', value: '' }]).notifTargetHoursOverride, null)
})

test('an empty 24-hour value on the account falls back to this device', () => {
  const got = resolveSettings([{ key: 'use24HourFormat', value: '' }], device({ whl_24h_format: 'false' }))
  assert.equal(got.use24HourFormat, false)
})

test('a stored list that cannot be read gives the default, not an error', () => {
  const got = resolveSettings([
    { key: 'offDays', value: 'not json' },
    { key: 'dayOverrides', value: '{' },
    { key: 'officeLocations', value: '[oops' },
    { key: 'activeOfficeId', value: 'o1' },
  ])
  assert.deepEqual(got.offDays, [5, 6])
  assert.deepEqual(got.dayOverrides, {})
  assert.deepEqual(got.officeLocations, [])
})

test('the single office location older versions stored becomes a list of one, and active', () => {
  const old = { lat: 51.5, lng: -0.1, radiusMeters: 200 }
  const got = resolveSettings([{ key: 'officeLocation', value: JSON.stringify(old) }], () => null, () => 'new-id')
  assert.deepEqual(got.officeLocations, [{ id: 'new-id', name: 'Office', ...old }])
  assert.equal(got.activeOfficeId, 'new-id')
})

test('a saved list of office locations wins over the old single location', () => {
  const got = resolveSettings([
    { key: 'officeLocations', value: JSON.stringify([OFFICE]) },
    { key: 'activeOfficeId', value: 'o1' },
    { key: 'officeLocation', value: '{"lat":1,"lng":2,"radiusMeters":3}' },
  ], () => null, () => 'new-id')
  assert.deepEqual(got.officeLocations, [OFFICE])
  assert.equal(got.activeOfficeId, 'o1')
})

// A stand-in for the Supabase client with only the two reads readAccount
// makes. `fail` names the table whose query returns an error.
function client({ logs = [], rows = [], fail = null } = {}) {
  const asked = []
  const sb = {
    asked,
    from: table => ({
      select: () => {
        asked.push(table)
        const result = table === fail
          ? { data: null, error: { message: `${table} could not be read` } }
          : { data: table === 'work_logs' ? logs : rows, error: null }
        const query = Promise.resolve(result)
        query.order = () => query
        return query
      },
    }),
  }
  return sb
}

test('reading an account returns its logs and every setting', async () => {
  const logs = [{ id: 'a', action: 'resume' }]
  const got = await readAccount(client({ logs, rows: ROWS }))
  assert.deepEqual(got.logs, logs)
  assert.deepEqual(got.settings, EXPECTED)
})

test('logs that cannot be read stop the load with their error', async () => {
  const sb = client({ rows: ROWS, fail: 'work_logs' })
  await assert.rejects(readAccount(sb), { message: 'work_logs could not be read' })
  assert.deepEqual(sb.asked, ['work_logs'])
})

test('settings that cannot be read stop the load too, instead of leaving the defaults', async () => {
  // They used to be passed over, and the next save wrote the defaults over
  // what the account had stored.
  await assert.rejects(readAccount(client({ fail: 'work_settings' })), { message: 'work_settings could not be read' })
})

test('an account with no logs and no settings reads as empty logs and the defaults', async () => {
  const got = await readAccount(client({ logs: null, rows: null }))
  assert.deepEqual(got, { logs: [], settings: DEFAULTS })
})
