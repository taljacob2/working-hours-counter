# Roadmap

What is shipped, what is being built now, what comes next in order, and what is only an idea. Three rules keep it
honest: an item moves to Shipped with its date and its commit when it lands; the Next list is in the order the work
should run, not the order it was thought of; and a deliberate scope cut made in a round gets a numbered item here in
the same round, placed where it should run, so that a gap with a name also has a slot. Only ideas with no concrete shape
yet go under Later.

## Shipped

Everything before this file was started on 2026-11-28 is in the git history and the README's feature list; it is not
repeated here.

- **Import of HR's monthly sheet (2026-11-28, pull request 37, merge `e713387`).** HR's clock times replace the app's
  office logs, colliding home sessions are moved (home time inside HR's office hours too, by default), and HR's
  vacation days become off days. The same pull request added the workflow that runs both test suites and the
  production build on every pull request (`.github/workflows/tests.yml`). The owner merged it on their word before
  trying it on real data, meaning to check it on `master`; until they do, it has only run against the in-memory
  stand-in on the dev page.
- **Every setting loads right after sign-in (2026-11-28, pull request 37).** After signing in with an email and a
  password, or creating an account, three settings out of twenty-nine were loaded and the rest stayed at their
  defaults until the page was reloaded, and saving from that state wrote the defaults over stored values. Both ways
  into the app now call one loader, `src/lib/loadAll.js`. Watched before and after on the dev page that runs the
  whole app over a fake account (`dev/app.html`), never on a real account.
- **An app that could not load its data no longer opens on default settings (2026-11-28, pull request 37).** A
  screen says the data could not be loaded and why, with a Try again button and a way to sign out, and a failed
  settings query counts as a failure too. Watched on the dev page, never on a real account.
- **A session counts toward the day it started, across the whole app (2026-11-28, pull request 38, merge
  `d2757d6`).** A pause after midnight is filed under the day the session started, on the main screen, in the office
  auto-tracking, in hand edits and in the HR import, and the Excel report counts a stay past midnight forward. The
  owner merged it on their word before trying it on real data.

## Now

- **Rebalance keeps to the day a session belongs to, and to hours you choose (branch `rebalance-night-work`).** The
  owner watched it go wrong on 2026-11-29: a night session from 00:30 to 10:30 came out of Rebalance as 22:37 the
  evening before to 10:37. Rebalance read a log's day from its UTC time, so 00:30 in Israel counted as the day
  before, and it let the start move back across midnight. This was the second item of the Next list, found the day
  before and only read. The owner asked for the fix and for the hours Rebalance may use to become a setting. Done
  means: Rebalance picks every time inside the day's hours on the day a session is filed under, the hours are a
  setting, and the pull request is merged.

## Next, in this order

1. **HR's night shifts, in the import.** Added 2026-11-28 as a scope cut from the midnight round. A row of HR's sheet
   whose exit is earlier on the clock than its entry, such as 20:00 to 04:00, makes the import skip the whole day as
   entries that "end before they start". The Excel report now counts such a row forward, as a stay that ends the
   next day; the import should read it the same way, as an office stay of the day it started. Its office logs would
   then end after midnight, filed under that day, and the next day's home time would have to stay clear of them.

## Later, opportunistic

- A session carried over from yesterday is left out of today's figures and the month's totals while it runs; it
  counts once it is paused. Showing it live in the month's totals would need the totals to know about it.
- Sessions filed under two days before 2026-11-28, in a month that is never imported from HR, stay split and count
  nowhere. A repair on the Logs screen could refile them the way the import does.

- Vacation sync in the other direction: an off day set in the app that HR's sheet shows as a worked day. Today it is
  left alone on purpose (see `docs/design.md`).
- Sync HR's notes column, such as the name of a holiday, into the app.
- Signing out leaves the previous account's settings behind. The stores keep their values, and the `whl_*` copies in
  the browser's storage belong to the device and not to an account, so a second account that has no stored value for
  a setting gets the first account's. Read in the code on 2026-11-28, not watched; it only matters when two accounts
  share one browser.
