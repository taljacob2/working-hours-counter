# Design notes

This document holds the reasons behind the app's design choices. The README says how to set the app up and what it
does; this says why it does it that way, so that a later reader does not have to argue a settled question again.
"The owner" below is the person the app is built for; where a choice was made by Claude and not by the owner, the entry
says so.

## Decisions, and questions still open

A settled design question gets an entry here in the same round it settles, without being asked: the decision and the
reasoning behind it, so a later reader finds the why and not only the what. A question that is open stays here too,
marked open, until it closes. An entry is never deleted; a reversed decision gets a new entry that says what changed
and why.

### The HR import (`src/lib/hrImport.js`)

- **HR's sheet is the source of truth for office hours (2026-11-26).** On every day HR's monthly sheet lists clock
  times, the import replaces the app's office logs with them; days that already match to the minute are left alone.
  Why: the owner asked for it in these words, "the HR hours are the source of truth", and the app's own office logs
  come from a geofence and from button presses that are minutes off the badge. Not chosen: keeping the app's times
  where they differ only slightly, because any tolerance leaves two records that disagree.
- **HR is right by definition, so its times are never questioned (2026-11-29).** The owner, in these words: "HR is
  always right by definition". So when an import's result looks wrong, look for the cause on the app's side, such as a
  day the app never logged or a time typed in by hand long afterwards, and do not ask the owner whether HR is right.
  The case behind it: November's first import raised the month's OT by 11:53 and the owner doubted it. All of it came
  from HR's record: 10:07 was an office day on 22 November that the app had never logged, and 2:39 was an exit on 8
  November that had been typed in by hand eighteen days later. Claude asked the owner whether HR was right about those
  two days, and the owner said yes to both. Not chosen: a choice in the preview to keep the app's office hours over
  HR's on a given day.
- **A home session that collides is moved, not cut (2026-11-27).** A home session that overlaps HR's office hours, or
  falls inside the commute gap around them, keeps its full length and goes to the nearest free time of the same day.
  It moves in one piece if any free gap can hold it, a session standing where it lands is pushed along, and it is
  split only when no single gap is big enough. Why: the first version shortened such sessions, and the owner answered
  "i would like it to be moved and not cut entirely", with cutting kept for "the absolute worst case". Not chosen:
  keeping as much of the session in place as possible and moving only the overflow, because it leaves more fragments.
- **Home time inside HR's office hours is moved by default too (2026-11-28).** The part of a home session that lies
  inside the office stay itself is moved with the rest and keeps its length; a checkbox in the preview cuts it
  instead. Asked whether moving should be the default, the owner answered "true". Until then the default was
  Claude's choice, cutting, from 2026-11-27. The case against moving still holds, and the preview says it whenever
  there is such time: HR already counts those hours as office time, so moving them can count the same hours twice. In
  testing, a home session left running over an eight-hour office day became a twenty-hour day when moved. Claude's
  question did not restate that reason, so the owner may still want it back; going back is one default in
  `planHrImport` and one in the preview.
- **Home time is otherwise cut only when the day is full (2026-11-27).** Apart from the entry above, a home session
  loses time only when its calendar day has no free time left for it. Moved time never lands in the future. Until
  2026-11-28 it never crossed midnight either; since sessions count toward the day they started, it may (see "Which
  day a session belongs to" below).
- **HR's vacation days become off days; the app's own off days stay (2026-11-27).** A day HR marks as vacation gets
  the app's per-date override `off`, even over an override of `work`. The owner asked for the sync: "you should sync
  it to the app". That it runs one way only is Claude's choice: an off day set in the app is how a vacation reaches
  HR in the first place, because the Excel merge writes it into HR's file, so removing it on import would undo the
  owner's own request.
- **Office logs HR has no record of are kept unless asked (2026-11-26).** Claude's choice. HR may simply not have
  recorded a forgotten badge yet, and the Excel merge's backfill exists to report exactly those days. A checkbox
  removes them. Days on or after the date the sheet was printed are never touched, because the sheet knows nothing
  about them yet.
- **The import records how to undo itself before it writes (2026-11-27).** Claude's choice. The browser client has no
  transactions, so the import first saves an entry in `rebalance_history` that lists every change, then writes with
  the deletes last. A failed write is rolled back; if the rollback fails too, the entry is still there and Revert on
  the Logs screen restores everything from it. For this, Revert was changed to put rows back with an upsert, so that
  it can be repeated. Not chosen: a table of its own for imports, because the existing history already has the shape
  and the screen.
- **A home log and an office log never share a timestamp (2026-11-26).** The import keeps home sessions at least a
  minute away from office hours even when the commute gap is off or set to zero, and joins two HR stays that touch
  into one. Why: the day's net time pairs resume and pause logs across both platforms in time order, so two logs at
  the same instant make the total depend on which one happens to sort first.

### Loading an account's data (`src/lib/loadAll.js`)

- **One loader, for both ways into the app (2026-11-28).** The owner asked for the fix, "fix the sign-in settings bug
  too"; its shape is Claude's choice. The app had two copies of the code that loads an account, one in `App.svelte`
  for a session found when the page opens and one in the sign-in screen, and the second had fallen behind until it
  read three settings out of twenty-nine. Now `loadAll` is the only loader. What each setting becomes is decided by
  `resolveSettings` in `src/lib/settingsLoad.js`, which reads only what it is handed so that the tests can run it;
  it returns one value per settings store, and a test fails when a store is added that it does not load. The sign-in
  screen no longer loads anything itself: `App.svelte` hands it a function that loads, opens the app and schedules
  the reminders, so those steps exist once. Before this, the office geofence did not start after an email sign-in
  (watched), and by the code the reminders were not scheduled either. Not chosen: adding the missing settings to the
  sign-in screen's copy, because a second copy is how it fell behind.
- **Each setting still comes from the account, then this device, then its default (2026-11-28).** Kept as it was; the
  move changed one thing on purpose. When neither the account nor the device has an office location, the list is
  now set to empty, where the old code left the store untouched. On a fresh page that is the same; it differs only
  after signing out and in again without a reload, where a list loaded for the previous account could stay.
- **A load that fails never opens the app; a screen says why and can try again (2026-11-28).** The owner chose it,
  "yes, fix the load failure with a retry screen", when Claude proposed an error with a retry button. Until then a
  session found as the page opened went into the app even when its logs could not be read, with no logs and every
  setting at its default, and the next save wrote those defaults over the account's stored values. Now `App.svelte`
  shows `src/screens/LoadFailedScreen.svelte` instead: the reason, a Try again button that runs the same load as
  sign-in, and a Sign out link for a session that belongs to the wrong account. At sign-in, a failed load keeps the
  user on the sign-in screen with the reason, as before. Claude's choices within it:
  - A settings query that fails is a failure, like logs that cannot be read. It used to be passed over, leaving this
    device's copies or the defaults, which does the same damage. Every project set up with the app's SQL has had the
    `work_settings` table since the first commit, so no working setup should start failing.
  - The stores are set only once both reads have succeeded (`readAccount` in `src/lib/settingsLoad.js` reads,
    `loadAll` sets), so a failure never leaves the logs loaded and the settings not.
  - The Sign out link is Claude's addition: the way out when trying again does not help. When it cannot reach the
    server it says so and stays, because Supabase then keeps the session, and the next page load would come straight
    back to this screen.
  - Not chosen: trying again on its own when the browser comes back online, and opening the app read-only. Either
    can be added later; neither was asked for.

### Which day a session belongs to

- **A session counts toward the day it started (2026-11-28).** Asked whether a session that crosses midnight should
  count toward the day it started, the owner answered "ok". In the data, a session's end is filed under the same
  `date_key` as its start, even when it falls after midnight, so the day it started counts all of it. Until now the
  end was filed under the day it was pressed, and neither day counted the session. Not offered: splitting a session
  at midnight so that each day gets its part, which would write logs nobody pressed.
- **The rule holds across the whole app, not only in the HR import (2026-11-28).** The roadmap item was about the
  import, but reading the code showed the buttons split such a session too. Asked whether to fix the whole app or the
  import only, the owner chose "Whole app": the main screen's buttons, the office auto-tracking, the main screen's
  display after midnight, the HR import, and sessions already filed under two days.
- **A session from yesterday that has run past the daily maximum asks when it ended (2026-11-28).** A pause after
  midnight closes yesterday's session under yesterday's date, which would credit a session left running by mistake
  with all its hours. Asked what should happen then, the owner chose "Ask past your daily max": once the session has
  run longer than the maximum daily hours setting, the main screen asks when it really ended instead of closing it
  at the time of the press. Not chosen: always closing it at the time of the press.
- **How the rule is carried out (2026-11-28).** Claude's choices within the three decisions above:
  - Only a session started yesterday carries over (`src/lib/sessionDay.js`). One left open since an earlier day stays
    as it was, counted nowhere, so that a session forgotten days ago does not come back on the main screen.
  - The main screen shows a session carried over from yesterday as running, with a line saying since when and that it
    counts toward yesterday. Today's figures and the month's totals leave it out until it ends; it counts once paused.
  - Office auto-tracking files an exit after midnight under the day the stay started, and never asks, because the
    geofence saw when the office was left.
  - A pause saved by hand in the Logs screen that closes a session started the day before stays with it. Rebalance
    keeps a log's `date_key` as it is when it moves the log, since it moves logs within their day. It used to refile
    the log under the UTC date of its new time, which in Israel is the day before for anything between 00:00 and
    02:59; that bug was found while making this change.
  - The HR import lets moved home time run past midnight, up to the next day's first log or HR's first office stay
    that day less the commute gap, but never start after midnight; time the previous day's sessions run into is
    taken. One piece still wins over a split, so a long session may move into the night instead of being split around
    the office stay: on the test sheet, ten hours that sat inside an office day of 09:00-17:00 now run from 17:45 to
    03:45 rather than 00:00-08:15 and 17:45-19:30. The preview marks such an end "(next day)".
  - Sessions filed under two days before the rule are refiled by the HR import, for the days of the sheet and the day
    before it, through the same preview and Revert. One longer than the daily maximum is listed and left for a hand
    fix, by the same reasoning as the main screen's question. There is no separate repair for months that are never
    imported.
  - The Excel report counts an exit that is earlier on the clock than its entry as the next day's, so a row from
    23:00 to 01:00 is two hours, not minus twenty-two. HR's own night-shift rows are counted the same way.

### Rebalance (`src/lib/rebalanceDay.js`)

- **Every time Rebalance picks falls inside the day's hours, on the day a session is filed under (2026-11-29).**
  The owner reported a night session from 00:30 to 10:30 that came out of Rebalance as 22:37 the evening before to
  10:37. Rebalance took a log's day from its UTC time, so 00:30 in Israel counted as the day before, and the limit for
  moving a start earlier became 06:00 of that day. Run on the old code, the owner's day gives exactly 22:37. Asked
  whether to fix it, the owner answered "Yes, fix it". Now a day's frame runs from the earliest to the latest time
  allowed, on the day's own date, and starts no earlier than a minute after the previous night's session ends.
  Rebalance never moves a session across midnight in either direction, and leaves alone a session that already
  runs past it. The day planning moved out of the Logs screen into `src/lib/rebalanceDay.js`, unchanged apart from
  the frame, so that the tests can run it.
- **The hours Rebalance may use are a setting, 06:00 to 22:00 by default (2026-11-29).** Asked whether the hours
  should change for someone who works nights, the owner chose "Make them a setting". Claude's question said
  Rebalance used 06:00 to 22:00; only part of it did, and extending a session went up to 23:59. Now one window
  applies to all of it, so by default an extension stops at 22:00 instead of 23:59; setting the latest time to 23:59
  gives the old reach back. Claude's choices within it: the window lies inside one day, earliest before latest, and
  Settings refuses to save it otherwise; a window across midnight was not built, because a session starts on its own
  day and Rebalance should not create one that crosses midnight.

### Tests and working conventions

- **Tests use what the project already has (2026-11-27).** `npm test` uses Node's built-in test runner and
  `npm run test:py` uses Python's `unittest`, so no test dependency was added. The tests and the dev page live in
  the repository because the owner asked why they were not added "to the repo if it helps you out". The sample sheet
  they use is built by `tests/hr_sample.py`, because a real HR file holds personal attendance data and stays
  git-ignored.
- **The tests run on every pull request, the parser on two Pythons (2026-11-28).** The owner asked for the workflow
  (`.github/workflows/tests.yml`). Running the sheet parser tests on Python 3.10 and 3.14 is Claude's choice: 3.10 is
  the Python the command-line scripts run with on the owner's machine, and 3.14 is the one Pyodide runs the same code
  with in the browser, which is where the import actually happens. The build was left out of the workflow at first;
  the next entry changed that the same day.
- **The workflow builds the app too, without secrets (2026-11-28).** The owner asked for it: "add the build check to
  the workflow too". Without it, a change that breaks `npm run build` was found only when the deploy failed after the
  merge. The job passes no Supabase or VAPID values, which is Claude's choice: the build only inlines them and
  compiles the same without them, so the check needs no secrets and also works for a pull request from a fork. The
  deploy workflow builds again with the real values.
- **A dev page runs the whole app over a fake account (2026-11-28).** Claude's choice, following the owner's earlier
  word that tools which help belong in the repository. The sign-in bug lived on the path from the sign-in screen to
  a loaded app, which no test and no existing dev page ran, and the working rules forbid trying things on the owner's
  real data unasked. `dev/app.html` runs the real `App.svelte` with the real Supabase client;
  `dev/fake-supabase.js` answers the client's requests in the browser tab and refuses every request to another host,
  so nothing reaches a real project even when `.env` names one. It keeps its own copy of the browser's storage, so
  its fake session never mixes with the real app's on the same address, and it reports the location as unavailable,
  so a fake account never asks for the real one. Not chosen: replacing the client object, as the HR import's page
  does, because then the sign-in screen and the session handling would not be the real ones.
- **Finished work goes through a branch and a pull request (2026-11-28).** The owner's choice, asked when the working
  rules were set up. Nothing is pushed straight to `master`; `.claude/skills/push/SKILL.md` is the procedure.
- **The commit gate ignores characters outside ASCII (2026-11-28).** Claude's choice. The code holds Hebrew text and
  typographic characters throughout, and the default setting warned 99 times on one commit, which teaches a reader to
  skip the gate's output. The gate still refuses tokens, control bytes, carriage returns and byte-order marks.
