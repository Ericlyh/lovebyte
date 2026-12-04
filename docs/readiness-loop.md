# Launch-readiness loop — executor spec

Paperclip routine **Paperclip: Lovorithm Launch-Readiness Loop**
(triage target: OOP-5816). This file is the executor's spec: what a
single firing of the routine does, in order, and what "done" means.

The companion runbook for humans is `docs/launch-checklist.md`. The
difference: the checklist is run *before a deploy by a human*, this
loop is run *daily by an agent with no human present*.

**Who runs the gate.** As of 2026-11-04 (OOP-7167) the gate is
*executed by launchd*, not by the agent:

- LaunchAgent `com.molt.paperclip.readiness-gate` fires
  `/Users/molt/.paperclip/bin/readiness-gate-launchd.sh` at 02:20 HKT
  daily, which runs `node scripts/readiness-gate.mjs --json-file
  /Users/molt/.paperclip/state/readiness-gate/<date>.json`.
- The launchd audit log `/Users/molt/.paperclip/logs/readiness-gate-launchd.log`
  records every trigger with its exit code.
- The routine is the **observer**: it reads the verdict and triages the
  gap ids. It does not re-run the gate.

This split exists because the gate needs no LLM, but it used to be
invoked from inside a Paperclip routine — so when the model provider's
token plan was exhausted the ACP turn died and the gate silently never
ran. Five consecutive daily firings (2026-10-30 .. 2026-11-03) left the
site **unverified**, and the only board trace was an issue auto-parked
`blocked` with "no live execution path", which names neither the cause
nor the skipped check.

---

## 0. Preflight

```bash
cd /Users/molt/Developer/lovebyte
git log --oneline -5 origin/main && git status --short
```

If the tree is dirty or `origin/main` is ahead, do not start work on
top of it — pull first (`git pull --ff-only origin main`). Never build
from a tree that is not committed; the Vercel deploy ships the pushed
commit, so an uncommitted fix is invisible to production.

## 1. Read the objective gate's verdict

The gate has already run — launchd did it at 02:20 HKT, before this
firing wakes. Read its verdict:

```bash
python3 /Users/molt/.paperclip/bin/check-readiness-gate-window.py \
  --date "$(TZ=Asia/Hong_Kong date +%F)"
```

Exit codes:

| code | meaning | what to do |
|------|---------|-----------|
| 0 | ready to serve | go to step 5 (publish the clean result) |
| 1 | gaps found | go to step 2 (fix the top gap) |
| 2 | probe could not run (no Chrome / no network) | file a `priority=medium` issue; stop |
| 3 | the gate did not run at all | file a `priority=high` issue; if no verdict exists for today, run `node scripts/readiness-gate.mjs` inline once as a fallback so the day is not skipped |

Codes 0–2 mirror the gate's own exit code, so the verdict is the same
number either way. Code 3 is the launchd-health signal: it means the
timer never fired, or the gate died before writing a verdict.

The gate checks, against `https://lovorithm.vercel.app`:

- HTTP 200 on `/`, `/browse`, `/g/demo`, `/status`, `/support`,
  `/privacy`, `/terms`, `/login`, `/signup`. The accepted range is
  `GATE_ROUTES_MIN`–`GATE_ROUTES_MAX` (default 200–399): a 404 or a 500
  on a critical route is a failure. The gate used to test only
  `status < 200`, which let a broken route pass as healthy (OOP-6701).
- Each critical route is served **in full** within `GATE_ROUTE_MAX_MS`
  (default 4000ms). The gate reads the response body, not just the
  headers: `/browse` once answered 200 with its first byte in 350ms and
  its markup 6.5s later, so a visitor saw a blank white page while a
  database read timed out. A slow route is a failed route.
- **A slow first hit is retried before it counts as a gap.** The gate
  runs once a day, so whichever route it probes first is the first
  request after the function slept: it pays the cold lambda boot (~4s on
  the landing page) and that cost is paid ONCE per idle period. A route
  with a slow dependency pays it on EVERY request — that is the failure
  the budget exists to catch. So when the first hit misses the budget
  the probe hits the route again: miss it on the retry too and the route
  is genuinely slow and the gate fails; serve within budget on the
  retry and the first hit was the cold boot, which is recorded as a
  **note** (visible in the run summary, not a filed gap). Without this
  the gate flapped on the cold boot alone and the loop could never
  converge (OOP-6701).
- The **data layer** is live (OOP-6154): `/status` must emit
  `data-status-state="operational"` — that marker is only rendered when
  the incident read actually succeeded, and `"unknown"` means the read
  failed — and `/api/catalog/feed` must serve at least one gift
  (`GATE_CATALOG_MIN`, default 1). HTTP 200 alone is not readiness: with
  a dead Supabase host every route still answered 200 over an empty
  catalog.
- Lighthouse performance ≥ 95 and accessibility ≥ 98 on `/`, `/g/demo`,
  `/browse`. Each route is sampled `GATE_LH_SAMPLES` times (default 3) and
  the **median** is scored: the unchanged homepage measured perf 81–99
  across ten runs while the host was loaded, so one sample against a 95
  threshold is a coin flip (OOP-6548). The samples are printed with each
  result, so a firing stays auditable.
- **A median that misses the threshold is retried.** A median of three is
  still not enough on a busy host: on 2026-11-04 the same byte-identical
  build measured `/browse` at perf 98 (samples 99,98,98) and then perf 83
  (samples 83,80,94) twelve minutes apart, with no deploy in between, and
  the gate filed `lighthouse-browse-perf` against an unchanged page. So a
  missing median is re-measured with `GATE_LH_RETRY_SAMPLES` extra samples
  (default 3), pooled with the first ones, and the verdict is the median
  over everything taken. Only a still-missing median is a gap. This
  mirrors the HTTP probe's cold-boot retry (OOP-6701): the two failure
  modes are told apart by a retry, not by a bigger sample count. Set
  `GATE_LH_RETRY_SAMPLES=0` to disable it. A route that recovered is
  recorded in the run's notes, not as a gap.
- **The gate records the host's load average** next to the Lighthouse
  scores (`hostLoad` in the verdict JSON) and notes a gap recorded
  above `GATE_HOST_LOAD_MAX` (default 8). The threshold is high on
  purpose: a load of 5–6 is **normal** on this host and scores cleanly,
  so a low threshold would flag most runs as suspect and suppress real
  regressions. The score itself is still reported exactly as measured —
  the gate does not second-guess its own threshold.
- **Every Lighthouse pass measures a CONTROL** (OOP-7572): `/lh-control.html`,
  a static page with a fixed amount of main-thread work, served by the same
  CDN and measured in the same run as the routes. Its score IS the
  instrument's score under the current host conditions, so it decides
  whether the run's perf numbers are measurements of the site at all.
  - If the control scores ≥ `GATE_LH_CONTROL_MIN` (default 90), the
    instrument was healthy and the route scores are scored as usual.
  - If it scores below, **the perf dimension of the run is NOT MEASURED**:
    no route perf gap is filed, and the run reports the gap
    `lighthouse-unmeasurable` instead. That is an explicit "we do not
    know", not a claim that the site got slower.
  - Accessibility is unaffected — it is read from the document and does not
    depend on timing — so an a11y gap is still filed in an unmeasurable run.

  Why the control exists: on 2026-11-16 the **unchanged homepage scored 32
  on one day and 98 on another**, with no deploy in between, and every
  route failed together on the loaded days. A gap that cannot be told apart
  from host contention is a gap the board cannot act on. Measured on this
  host over the CDN, a *trivial* static control scores 100 under contention
  while the real homepage scores 66 — a page with no main-thread work has
  nothing to starve — so the control carries a fixed workload (a
  4,000-cell grid plus a fixed arithmetic loop). Measured the same way:
  the control scored **99–100 when the host was quiet and 62–66 under
  contention**, against the real homepage's **99 quiet and 61–67 loaded**:
  the control falls with the routes. It is static on purpose — a
  site-wide regression must not be able to drag the control down, or the
  gate would hide the very regression it exists to catch.

  The threshold is 90 rather than the routes' 95 because the control's
  healthy score is 99–100, and a 95 threshold would leave only a
  four-point margin: a control that scored 94 on a mildly busy host
  would declare the perf dimension unmeasurable and mask a real
  regression. At 90 the margin is ~9 points on the healthy side and ~28
  on the degraded side.

  The bigger lesson from 2026-11-04: the same commit measured `/browse`
  at **83, 87, 92, 93** in four launchd runs and **98, 99, 99, 99** in
  four direct runs, and the cause was **not** the host load. The launchd
  job carried `ProcessType=Background`, which makes macOS deprioritise
  it — so the instrument's own Chrome was starved and the scores it
  produced were depressed. With the QoS removed the launchd runs score
  98, 99, 99 *at a higher load average* (5.6–5.8) than the depressed
  ones (3.9). A measurement instrument must not be deprioritised.
- `og:title`, `og:description`, `twitter:card` present on `/`

`og:image` is currently a **warning**, not a failure — no static OG
asset ships yet. It is tracked as its own issue.

## 2. Triage the gaps against the board

```bash
DATE="$(TZ=Asia/Hong_Kong date +%F)"
node scripts/loop-triage.mjs \
  /Users/molt/.paperclip/state/readiness-gate/$DATE.json
```

The gate is honest, which means a gap that is caused by something you
cannot fix comes back every single morning. Triage separates the two
kinds:

- **`already-tracked`** — an open issue already claims this gap. Post
  the current gate result as a comment on that issue and move on. If
  the tracking issue is `blocked`, do **not** try to fix the gap and do
  **not** file a new issue — the cause is with a human.
- **`new`** — nothing tracks this gap. File an issue for it, and put
  `gap:<id>` in the description so the next firing recognises it.

An issue claims a gap by containing the marker `gap:<id>` in its title
or description. The gate's gap ids are stable, so the marker is stable:
`data-status-unknown`, `data-catalog-empty`,
`lighthouse-browse-perf`, `http-browse-slow`, `og-missing-og-image`,
`lighthouse-unmeasurable`, and so on. Today `OOP-6154` claims the two
data-layer gaps.

`lighthouse-unmeasurable` is the one gap id that is **not** about the
site: it means the perf dimension of that run could not be measured, so
the board learns "we do not know" instead of a regression it cannot
support. It carries the `instrument` scope, so it is titled
`Measurement gap: …` and never reads as a quality regression.

This step exists so the loop does not fill the board with one duplicate
issue per gap per day — a loop that spams is a loop nobody reads.

## 3. Pick the top gap

Order by blast radius, not by how easy it is to fix:

1. Any critical route returning a non-200 (an outage for a user).
2. Any route returning 200 but rendering an empty/error state (e.g. the
   catalog feed returns `{"gifts":[]}` because the data layer is down —
   this is a *silent* failure and is worse than a 500).
3. Any critical route served slower than `GATE_ROUTE_MAX_MS` — a route
   that takes 7 seconds to produce its markup is unusable even though
   it answers 200.
4. Lighthouse perf < 95 or a11y < 98.
5. Missing `og:`/`twitter:` metadata.

Skip anything triage marked `already-tracked` — it is not a gap you
can close this firing. Exactly **one** gap per firing. The loop is a
loop, not a batch.

An `already-tracked` gap is still worth checking, though: it is a
statement that the gap is being *worked on*, not that the thing it
describes is right. When the tracker claims a gap whose fix is a
human paste (the Resend DNS records), verify that the paste set the
human is holding is the live one — a stale copy of a long base64
value looks correct and is not. `node scripts/resend-dns-paste.mjs
--check <file>` compares any copy against Resend's live records and
names the character offset of a difference.

`lighthouse-unmeasurable` is not in that list. It says the perf
dimension of that run could not be measured — a statement about the
instrument, not a defect in the site — so the loop records the run's
numbers on it and moves on instead of trying to "fix" the site against
a measurement the host produced.

## 4. Fix it

- Reproduce locally first (`pnpm dev`), then fix.
- `pnpm typecheck && pnpm test` must be green before you commit.
- Commit with a message that names the gate line that was red.

## 5. Verify and ship

```bash
git push origin main            # triggers the Vercel GitHub deploy
# then wait for the deployment to go READY and re-run:
node scripts/readiness-gate.mjs
```

The deploy is verified, never assumed: check `readyState === 'READY'`
and `aliasAssigned` on the deployment object before re-running the gate.

This inline re-run is deliberate and is the one place the agent runs the
gate itself: it verifies a fix that was just deployed, not the daily
check.

## 6. Publish the result

Post the run summary as a comment on the triage target (OOP-5816):

```
**Loop run <date>.**
- Gate: PASS / FAIL (<n> gaps)
- Fixed: <what>
- Verified: <command + output>
- Remaining: <list>
```

Also comment the result on every issue triage marked `already-tracked`,
so the tracker issue carries the current state of its gap.

---

## Hard rules

- **One gap per firing.** If two gaps appear, file the second as an
  issue instead of fixing both.
- **The daily gate runs in launchd, not in the agent.** When the
  verdict is present, read it — do not re-run the gate. A second run in
  the same window measures a warmer site than a cold visitor sees, and
  the gate's cold-start retry exists precisely because the first hit
  after a sleep is the slow one.
- **Never set `SKIP_BUILD_GATE=1`.** The build gate is the thing that
  catches a broken bundle before it reaches users.
- **Never deploy from an uncommitted tree.** Push, then verify the
  deployment, then re-run the gate.
- **The data layer is the first thing to check.** If the Supabase host
  does not resolve, every DB-backed route degrades to an empty state
  rather than an error. An empty catalog is a P1, not a quiet success.
- **A slow dependency is a failure, not a slow success.** `/browse` once
  held its whole body open for 6.5 seconds while a database read sat in
  a client-library retry backoff, and the visitor saw a blank page. Fix
  the failure mode at the source — `src/lib/supabase/net.ts` caps the
  cost of an unreachable host — rather than the symptom.
