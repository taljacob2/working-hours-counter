---
name: push
description: Commit a finished, verified piece of work and push it, with the gate and the checks the repository requires. Use when a round is done, or when the user says to push.
---

# Push a finished round

Follow the rules in `.claude/rules/before-a-commit.md`; this is the procedure. In this repository finished work goes to
its own branch and reaches `master` through a pull request; nothing is pushed straight to `master`.

## 1. Run the checks that fit the change

The `full-checks` skill names them. Run the parts that cover what changed; when in doubt, run everything.

## 2. Stage and gate

Stage the files you changed by name. Then run the gate:

```
python -I .claude/scripts/gate.py
```

Exit code 0 lets you go on. Any hit stops here: fix the line, stage again, run again. Never commit past a hit.

## 3. Commit from a message file

Write the message to a file outside the repository and commit with `git commit -F <file>`, so quotes and backslashes
in the message survive the shell. The first line names what changed in plain words. The body gives the context and the
reason, what changed, every deliberate scope cut named as such, and what a check proved.

## 4. Push the branch and open a pull request

If the work was done on `master`, move it to a branch before committing: `git switch -c <short-name-of-the-change>`.

```
git fetch -q origin
git push -u origin HEAD
gh pr create --base master --fill
```

Before the first push, rebase the branch onto `origin/master` if `master` has moved, and run the checks again when the
rebase changed what you are pushing. Once a branch has been pushed, bring `master` in with a merge instead of a rebase,
so that nothing has to be force-pushed. Never force. Merging the pull request is the owner's step, not Claude's.

## 5. Afterwards

Record the commit's hash where the work is tracked, and say in the reply what was verified and what was left out.
