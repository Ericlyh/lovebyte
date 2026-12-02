# Accessibility gate — executor spec

Paperclip routine **Paperclip: Lovorithm Accessibility Gate**
(triage target: OOP-5816). This file is the executor's spec: what a
single firing of the routine does, in order, and what "done" means.

The gate itself is `scripts/a11y-audit.mjs` — an axe-core sweep over
every page the site ships. It is the accessibility half of the launch
readiness work; `docs/readiness-loop.md` is the launch-readiness half.

Why this exists (OOP-6735): the audit script crashed before it measured
anything (it launched Playwright's bundled Chromium, which is not
installed on this host), it audited 10 of the ~32 shipped routes, and
the Lighthouse script could never pass because one of its targets was an
image endpoint. A gate that cannot run is worse than no gate: the board
read "audit ran clean" while nothing had been measured.

---

## 0. Preflight

```bash
cd /Users/molt/Developer/lovebyte
git log --oneline -5 origin/main && git status --short
```

The audit runs against PRODUCTION, so the checkout only has to be
readable — it does not have to be clean or up to date. (Unlike the
readiness loop, this gate never fixes anything in place; it reports.)

## 1. Run the objective gate

```bash
AUDIT_BASE=https://lovorithm.vercel.app node scripts/a11y-audit.mjs
```

The exit code IS the verdict:

| exit | meaning | what to do |
|------|---------|------------|
| 0 | no critical, no serious, no colour-contrast violation | post the summary, stop |
| 1 | a critical or serious violation, or a colour-contrast violation | file an issue (step 3) |
| other | the audit could not run (no browser, no route reachable) | file a "the gate could not run" issue (step 3) |

The audit needs the system Chrome — `chromium.launch({ channel: 'chrome' })`,
not Playwright's bundled build. Do NOT run `npx playwright install`; it is
a large download and the host already has Chrome. On a machine without
system Chrome, set `PW_CHANNEL=chromium` and install Playwright's
Chromium instead.

It signs in with a throwaway user (created over the Supabase admin API
from `.env.local`, deleted again in a `finally` block) so the gated
routes — the five `/create/*` builders, `/settings`, `/purchases`,
`/checkout/*`, `/u/me` — are measured instead of bouncing to `/login`.
Without `.env.local` those routes are reported as `not measured`; the
run summary says how many routes were measured.

The throwaway user is a **real, confirmed** account in prod auth, so
its deletion is crash-safe (OOP-8826 — see §2a). A run that was killed
mid-sweep used to leave the account behind, invisibly: no gate output,
no board trace. Two strays sat in prod auth from 2026-11-22 until
2026-12-02.

## 2a. The throwaway account is never left behind

Three layers, in `scripts/a11y-audit.mjs` and
`scripts/lib/audit-routes.mjs`:

1. **The sweep runs inside a `try`/`finally`.** The `finally` closes
   the browser and deletes the account, so an error thrown while the
   routes are being measured still cleans up. (The FAIL path keeps its
   own explicit cleanup call: `process.exit()` does not run `finally`
   blocks.)
2. **SIGTERM and SIGINT handlers** delete the account before the
   process exits. SIGKILL cannot be caught — layer 3 is what covers it.
3. **Every run first sweeps the stale accounts** — the
   `audit-a11y-*@example.com` accounts more than 24 hours old — and
   deletes them. That is the only thing that reaches an account left
   behind by a SIGKILL.

The DELETE is **reported, not swallowed**: the gate's output carries a
line per deletion, and a failure to delete is an error line, not a
silent hole.

To sweep by hand (e.g. after a killed run):

```bash
node scripts/a11y-stale-users.mjs              # only accounts > 24h old
MAX_AGE_HOURS=1 node scripts/a11y-stale-users.mjs
```

Exit code 0 = every stale account was deleted; 1 = one or more could
not be deleted.

After any firing, the count of leftover accounts is checkable:

```bash
curl -s "$URL/auth/v1/admin/users?page=1&per_page=1000" \
  -H "apikey: $SECRET" -H "Authorization: Bearer $SECRET" \
  | grep -c 'audit-a11y-'
```

It must read **0**.

## 2. Read the output

The summary line is the number to quote:

```
=== Total: 0 critical + 0 serious, 5 incomplete ===
=== Measured 33 of 33 routes (0 skipped [0 no session, 0 rendered the wrong page], 0 failed to load) ===
```

- `critical` / `serious` — measured failures. The gate fails on these.
- `incomplete` — axe could not resolve a background. On this site those
  are the gradient, icon-only-control and hidden-input cases; the
  gradient class is covered by the static gate
  (`node scripts/check-contrast.mjs`, which also runs in `pnpm test`).
- `not measured` — a COVERAGE gap: the route was visited but not
  measured. Since OOP-8160 there are three reasons, and the summary
  counts them separately — `no session` (the audit could not sign in),
  `rendered the wrong page` (the route answered with a page other than
  the one it was supposed to render), and `failed to load`. Any of the
  three fails the run: a page that was not measured cannot be reported
  as clean.

## 3. Triage

Exit 0 → post the summary on OOP-5816 and stop.

Exit 1 → for each failing route, file ONE issue:

- title: `a11y: <rule> on <route>`
- priority: `high` for a critical violation, `medium` for a serious one
- assignee: Claude Code (host), agentId
  `32a76d69-dd7f-4b4c-aadb-eb0cb71baf58`
- `blocks`: this routine's issue
- description: the route, the axe rule id, the target selector, the
  failure summary, and the exact command that reproduces it

A violation that is already claimed by an open issue is NOT a new
finding — comment the fresh result on that issue instead of filing a
second one. The same duplicate rule the readiness loop uses for its gap
ids (see `scripts/loop-triage.mjs`).

How an issue claims a violation: its title or description contains BOTH
marker lines — `a11y-rule: <axe-rule-id>` and `a11y-route: <route>`
(case-insensitive). Both are needed: a rule id alone does not claim a
route, and a route alone does not claim a rule. The markers are what
make the mapping stable across firings — the axe rule id and the route
are stable, so the markers are too. File every new violation with both
markers in its description.

Search the OPEN issues only (`?status=todo`, `?status=in_progress`,
`?status=blocked`, ...): the unfiltered list endpoint does not return
the newest issues, so a violation filed yesterday can be invisible to
today's triage — the exact case the duplicate rule exists to handle.

The audit cannot run → file a `priority=medium` issue named
`Accessibility gate could not run`, assigned to Claude Code (host), with
the command and its output.

## 4. Known exceptions

`scripts/a11y-audit.mjs` → `KNOWN_EXCEPTIONS`. It is **empty**. The one
entry that was there — `html-has-lang` on the 404 document (OOP-6762) —
is fixed: `src/app/global-not-found.tsx` owns the app-wide 404 document
and carries `<html lang>` like every other page, and the entry was
deleted with the fix. Add an entry only for a rule that is measured and
not yet fixed, and delete it in the same commit as the fix.

`KNOWN_HEADING_EXCEPTIONS` is a separate list of the four routes whose
heading outline is broken and tracked by **OOP-6766**: `builder-quiz`,
`builder-code`, `recipient-open` and `create-finish`. They are still
MEASURED — the outline is printed with the rest of the route's results
— they just do not fail the run until they are fixed. The `create-finish`
entry is a side effect of the audit resolving a gift id the throwaway
audit user does not own, so that route renders the typed 404.

## 5. Related gates

- `node scripts/check-contrast.mjs` — the static colour gate. It reads
  the source, so it judges what axe cannot: text over a gradient, and
  `:hover` states. Runs in `pnpm test`.
- `node scripts/mobile-audit.mjs` — the 360px overflow gate. Same
  route table, same sign-in, same exit-code contract.
- `node scripts/lighthouse-audit.mjs` — the performance / best-practices
  / SEO gate over four HTML pages, median of N samples.
