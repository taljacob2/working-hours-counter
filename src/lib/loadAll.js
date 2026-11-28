// Loads what a signed-in session needs into the stores: the account's logs and
// every setting. It is the only loader. A session found when the page opens and
// the sign-in screen both go through it (see App.svelte), so that neither can
// fall behind the other again; settingsLoad.js says what happened when there
// were two.

import * as stores from '../stores/appStore.js'
import { resolveSettings } from './settingsLoad.js'

// Throws when the logs cannot be read. The settings query is allowed to fail:
// every setting then falls back to this device's saved copy or its default.
export async function loadAll(sb) {
  stores.loading.set(true)
  try {
    const { data: logData, error: logErr } = await sb
      .from('work_logs').select('*').order('timestamp', { ascending: true })
    if (logErr) throw logErr
    stores.logs.set(logData || [])

    const { data: rows } = await sb.from('work_settings').select('key, value')
    const settings = resolveSettings(rows, key => localStorage.getItem(key))
    for (const [name, value] of Object.entries(settings)) stores[name].set(value)
  } finally {
    stores.loading.set(false)
  }
}
