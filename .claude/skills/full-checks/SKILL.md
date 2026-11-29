---
name: full-checks
description: Run every check this repository requires before a push, in the order that keeps them from colliding. Use before pushing, or when asked whether everything passes.
---

# The full checks

A push comes only after these pass (`.claude/rules/before-a-commit.md`).

## 1. The code

```
npm run build
npm test
npm run test:py
```

`npm run build` takes about ten seconds, rewrites `dist/` and `public/py/` (both git-ignored), and prints a few dozen
Svelte accessibility warnings that were already there; only a non-zero exit code is a failure. `npm test` runs the HR
import rules, the settings loader's tests and the rule for which day a session belongs to, and Rebalance's day planning, with Node's built-in runner and needs nothing installed, so a test there
imports only plain modules, never one that needs a package. `npm run test:py` runs the HR sheet parser tests and
the report's tests for a stay past midnight, and needs Python with `pip install -r requirements.txt`; on a machine without that, say so in the reply instead of
skipping it silently. All three commands also run on every pull request (`.github/workflows/tests.yml`), the build
there without the Supabase values; run them here first all the same, because a failed check on the pull request costs
a round trip.

## 2. The instruction files

```
python -I .claude/scripts/budget.py
```

Refuses when a `CLAUDE.md` has 200 lines or more, a rules file is over its size, an area's rules load more than their
budget together, a `SKILL.md` has 500 lines or more, or an instruction file names a path outside the repository.
`.claude/README.md` says why these sizes.

## 3. What tests cannot show

A change to a screen or a component needs a look at the running app, because the tests cover the rules and not the
interface. Two dev pages make that possible without an account; start them with `npm run dev`.

- `/working-hours-counter/dev/app.html` runs the whole app, sign-in screen included, over a fake account whose
  requests are answered in the browser tab. Any email and password sign in, every setting has a value that differs
  from its default, and `__settings()` in the console lists what was loaded. Use it for any screen and for the path
  from signing in to a loaded app.
- `/working-hours-counter/dev/hr-import.html` runs only the HR import card and the Logs screen, over logs built for
  the import's cases, so preview, apply and revert can be tried against known days.

Never test against the owner's real data without being asked to. Anything that depends on the phone, such as the
office geofence in the background or local notifications, can only be checked in the Android build.
