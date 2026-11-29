// Turns what is stored for an account into the value of every settings store.
//
// There is one copy of this on purpose. The app used to have two, one for a
// session found when the page opens and one for the sign-in screen, and the
// second fell behind until it read three settings out of twenty-nine: after an
// email sign-in the rest stayed at their defaults until the page was reloaded,
// and saving anything from that state wrote the defaults over the stored values.
//
// Each setting is looked up in three places and the first hit wins: the
// account's row in work_settings, this device's localStorage (kept from before
// settings were synced, and still written on every save), then the default.
//
// The keys of the returned object are the names of the stores in
// src/stores/appStore.js, so the caller can set them in a loop. The function
// reads only what it is handed, which lets the tests run it without a browser.
//
//   rows    the rows of work_settings, [{ key, value }]; null is read as no
//           rows
//   local   key => string | null, normally localStorage.getItem
//   newId   makes the id of an office location migrated from the old
//           single-location setting
export function resolveSettings(rows, local = () => null, newId = () => crypto.randomUUID()) {
  const remote = key => rows?.find(row => row.key === key)?.value
  const text = (key, localKey, fallback) => remote(key) ?? local(localKey) ?? fallback
  const flag = (key, localKey, fallback) => text(key, localKey, fallback) === 'true'
  const json = (key, localKey, fallback) => {
    try { return JSON.parse(text(key, localKey, JSON.stringify(fallback))) } catch { return fallback }
  }

  // An empty stored value counts as missing here, unlike everywhere else.
  const use24 = remote('use24HourFormat') || local('whl_24h_format')

  // Office locations: the saved list, or else the single location older
  // versions stored, turned into a list of one and made the active location.
  let officeLocations = []
  let activeOfficeId = null
  const savedLocations = remote('officeLocations')
  const localLocations = local('whl_office_locations')
  if (savedLocations || localLocations) {
    try { officeLocations = JSON.parse(savedLocations ?? localLocations) } catch { officeLocations = [] }
    activeOfficeId = remote('activeOfficeId') || local('whl_active_office_id') || null
  } else {
    const oldLocation = json('officeLocation', 'whl_office_location', null)
    if (oldLocation) {
      activeOfficeId = newId()
      officeLocations = [{ id: activeOfficeId, name: 'Office', ...oldLocation }]
    }
  }

  const targetHours = text('notifTargetHoursOverride', 'whl_notif_target_hours', '')

  return {
    requiredHours: parseFloat(text('requiredDailyHours', 'whl_req_hours', '9')),
    minimumDailyHours: parseFloat(text('minimumDailyHours', 'whl_min_hours', '5')),
    maximumDailyHours: parseFloat(text('maximumDailyHours', 'whl_max_hours', '12')),
    commuteGapMinutes: parseInt(text('commuteGapMinutes', 'whl_commute_gap', '45'), 10),
    use24HourFormat: use24 ? use24 === 'true' : true,
    offDays: json('offDays', 'whl_off_days', [5, 6]),
    dayOverrides: json('dayOverrides', 'whl_day_overrides', {}),

    officeLocations,
    activeOfficeId,
    autoTrackEnabled: flag('autoTrackEnabled', 'whl_auto_track', 'false'),

    rebalHistoryCap: parseInt(text('rebalHistoryCap', 'whl_rebal_history_cap', '0'), 10),
    rebalRandomnessMinutes: parseInt(text('rebalRandomnessMinutes', 'whl_rebal_randomness', '5'), 10),
    rebalMinHomeSessionMinutes: parseInt(text('rebalMinHomeSessionMinutes', 'whl_rebal_min_session', '15'), 10),
    rebalEarliestTime: text('rebalEarliestTime', 'whl_rebal_earliest', '06:00'),
    rebalLatestTime: text('rebalLatestTime', 'whl_rebal_latest', '22:00'),

    notifMorningEnabled: flag('notifMorningEnabled', 'whl_notif_morning', 'false'),
    notifMorningTime: text('notifMorningTime', 'whl_notif_morning_time', '09:00'),
    notifEveningEnabled: flag('notifEveningEnabled', 'whl_notif_evening', 'false'),
    notifEveningTime: text('notifEveningTime', 'whl_notif_evening_time', '19:00'),
    notifTargetEnabled: flag('notifTargetEnabled', 'whl_notif_target', 'false'),
    notifTargetHoursOverride: targetHours ? parseFloat(targetHours) : null,
    notifDeliverVia: text('notifDeliverVia', 'whl_notif_deliver_via', 'both'),

    excelColorHomeHours: flag('excelColorHomeHours', 'whl_excel_color_home', 'false'),
    fillMissingOfficeHours: flag('fillMissingOfficeHours', 'whl_fill_missing_office', 'true'),

    companyName: text('companyName', 'whl_company_name', ''),
    employeeName: text('employeeName', 'whl_employee_name', ''),
    employeeCode: text('employeeCode', 'whl_employee_code', ''),
    cardNumber: text('cardNumber', 'whl_card_number', ''),
    payrollNumber: text('payrollNumber', 'whl_payroll_number', ''),
    employmentStartDate: text('employmentStartDate', 'whl_employment_start_date', ''),
    workAgreementText: text('workAgreementText', 'whl_work_agreement_text', ''),
  }
}

// Reads an account's logs and stored settings, and throws the error of the
// first query that fails. It sets nothing: loadAll.js sets the stores from what
// this returns, so a failed read leaves no store half loaded.
//
// A failed settings query is an error like a failed logs query. It used to be
// passed over, which left every setting at this device's copy or its default,
// and the next save then wrote those over what the account had stored.
//
//   sb      the Supabase client
//   local   as for resolveSettings
export async function readAccount(sb, local = () => null) {
  const { data: logs, error: logsError } = await sb
    .from('work_logs').select('*').order('timestamp', { ascending: true })
  if (logsError) throw logsError

  const { data: rows, error: settingsError } = await sb.from('work_settings').select('key, value')
  if (settingsError) throw settingsError

  return { logs: logs || [], settings: resolveSettings(rows, local) }
}
