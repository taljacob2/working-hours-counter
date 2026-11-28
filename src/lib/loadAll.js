// Loads what a signed-in session needs into the stores: the account's logs and
// every setting. It is the only loader. A session found when the page opens and
// the sign-in screen both go through it (see App.svelte), so that neither can
// fall behind the other again; settingsLoad.js says what happened when there
// were two.

import * as stores from '../stores/appStore.js'
import { readAccount } from './settingsLoad.js'

// Throws when the logs or the settings cannot be read, and then sets no store:
// opening the app on defaults would let the next save write them over what the
// account has stored. App.svelte shows the reason with a way to try again.
export async function loadAll(sb) {
  stores.loading.set(true)
  try {
    const { logs, settings } = await readAccount(sb, key => localStorage.getItem(key))
    stores.logs.set(logs)
    for (const [name, value] of Object.entries(settings)) stores[name].set(value)
  } finally {
    stores.loading.set(false)
  }
}
