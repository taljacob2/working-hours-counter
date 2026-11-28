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
  adds the workflow that runs both test suites on every pull request (`.github/workflows/tests.yml`), which was the
  first item of the Next list for a few hours on 2026-11-28.

## Next, in this order

1. **Build on every pull request.** Added 2026-11-28 as a scope cut from the tests workflow, which runs the two test
   suites and nothing else. A change that breaks `npm run build` is found only when the deploy workflow fails after the
   merge to `master`. It needs one more job with `npm ci` and `npm run build`; the build reads no secrets.
2. **Load every setting right after sign-in.** Found in passing on 2026-11-26 while reading the code, and not yet
   confirmed in the running app. `loadAll` in `src/screens/SignInScreen.svelte` reads three settings, while the one in
   `src/App.svelte` reads all of them, so after signing in the off days, the maximum hours, the office locations and
   the notification settings appear to stay at their defaults until the page is reloaded. Check it in the app first;
   if it holds, both places should call one function.
3. **Home sessions that cross midnight, in the HR import.** Added 2026-11-28 as a scope cut from the HR import round.
   A session that starts on one day and is paused on the next is two unpaired logs to the import, so it is neither
   checked against HR's office hours nor moved, and a session moved late in the evening is stopped at 23:59 instead of
   running past it. It matters for late shifts. It depends on deciding how a session belongs to a day when its two
   logs carry different `date_key` values.

## Later, opportunistic

- Vacation sync in the other direction: an off day set in the app that HR's sheet shows as a worked day. Today it is
  left alone on purpose (see `docs/design.md`).
- Sync HR's notes column, such as the name of a holiday, into the app.
