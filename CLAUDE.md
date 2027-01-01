# FitFlex backend

Before every push, run `npm run check:quick` and fix what it finds. It takes about a minute; the full suite on GitHub
takes about 20, and a failed run there sends an email.

- It compares with `release-candidate`. For a branch that goes to `main`, name it: `npm run check:quick -- main`. Otherwise it runs far more than the change needs.
- It needs packages (`npm ci --ignore-scripts`) and a local Postgres. Exit code 2 means it could not run, which is not a pass: say so in the pull request.
- It runs part of the suite only. Merge on a green GitHub run, never on this alone.
