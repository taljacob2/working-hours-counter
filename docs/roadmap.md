# Roadmap

What is shipped, what is being built now, what comes next in order, and what is only an idea. Three rules keep it
honest: an item moves to Shipped with its date and its commit when it lands; the Next list is in the order the work
should run, not the order it was thought of; and a deliberate scope cut made in a round gets a numbered item here in
the same round, placed where it should run, so that a gap with a name also has a slot. Only ideas with no concrete shape
yet go under Later.

## Shipped

Everything before this file was started on 2026-11-28 is in the git history and the README's feature list; it is not
repeated here.

## Now

- **Import of HR's monthly sheet (pull request 37).** HR's clock times replace the app's office logs, colliding home
  sessions are moved, and HR's vacation days become off days. It is built and its tests pass. Done means: the owner
  has imported a real HR sheet against their real data, checked the preview, applied it and reverted it, and the pull
  request is merged. Until then it has only run against the in-memory stand-in on the dev page. The same pull request
  adds the workflow that runs both test suites and the production build on every pull request
  (`.github/workflows/tests.yml`); the tests and the build were each the first item of the Next list for a few hours
  on 2026-11-28 before the owner asked for them.
- **Every setting loads right after sign-in (pull request 37).** This was the first item of the Next list until the
  owner asked for it on 2026-11-28. The suspicion held when watched in the running app: after signing in with an
  email and a password, or creating an account, three settings out of twenty-nine were loaded and the rest stayed at
  their defaults until the page was reloaded. With the same logs the month's overtime read +38:00 where +21:00 was
  right, and marking one day from that state replaced the stored per-date overrides with that one day. Both ways into
  the app now call one loader, `src/lib/loadAll.js`. It was watched before and after on the dev page that runs the
  whole app over a fake account (`dev/app.html`), never on a real account. By the code, signing in with Google or
  GitHub was not affected, because the page reloads on the way back; that was read, not watched. Done means: the pull
  request is merged.

## Next, in this order

1. **An app that could not load its data should not open on default settings.** Found on 2026-11-28 while fixing the
   sign-in bug, and watched on the dev page (`dev/app.html?fail=work_logs.select`). When the page opens with a session
   and the logs cannot be read, the app opens all the same, with no logs and every setting at its default; the only
   trace is a line in the console. Saving a setting or marking a day from there writes defaults over the account's
   stored values, the same damage the sign-in bug did, only rarer. A failed settings query is passed over too, at
   start and at sign-in, and leaves every setting at this device's copy or its default; that part was read in the
   code, not watched. It needs a decision first: what the app shows when it cannot load, where an error with a retry
   button is the obvious candidate.
2. **Home sessions that cross midnight, in the HR import.** Added 2026-11-28 as a scope cut from the HR import round.
   A session that starts on one day and is paused on the next is two unpaired logs to the import, so it is neither
   checked against HR's office hours nor moved, and a session moved late in the evening is stopped at 23:59 instead of
   running past it. It matters for late shifts. It depends on deciding how a session belongs to a day when its two
   logs carry different `date_key` values.

## Later, opportunistic

- Vacation sync in the other direction: an off day set in the app that HR's sheet shows as a worked day. Today it is
  left alone on purpose (see `docs/design.md`).
- Sync HR's notes column, such as the name of a holiday, into the app.
- Signing out leaves the previous account's settings behind. The stores keep their values, and the `whl_*` copies in
  the browser's storage belong to the device and not to an account, so a second account that has no stored value for
  a setting gets the first account's. Read in the code on 2026-11-28, not watched; it only matters when two accounts
  share one browser.
