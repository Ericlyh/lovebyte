#!/usr/bin/env node
// Delete the throwaway audit accounts that outlived their run (OOP-8826).
//
// A run of scripts/a11y-audit.mjs creates a CONFIRMED
// `audit-a11y-<epochms>@example.com` account in prod auth. A run
// killed with SIGKILL leaves it behind: no signal handler can catch
// SIGKILL and no finally block can be reached. The account is deleted
// by the NEXT run's stale sweep, which runs at the top of every audit
// — this script is the on-demand version of the same sweep.
//
// Usage:
//   node scripts/a11y-stale-users.mjs
//   MAX_AGE_HOURS=48 node scripts/a11y-stale-users.mjs
//
// Exit code: 0 when every stale account was deleted, 1 when one or
// more could not be deleted, so a caller can tell the difference
// between "nothing to do" and "the sweep did not finish".

import { readEnvLocal, sweepStaleAuditUsers } from './lib/audit-routes.mjs';

const env = readEnvLocal();
const hours = Number(process.env.MAX_AGE_HOURS ?? 24);
const maxAgeMs = (Number.isFinite(hours) && hours > 0 ? hours : 24) * 60 * 60 * 1000;

const result = await sweepStaleAuditUsers({ env, maxAgeMs });
console.log(
  `stale-user sweep: ${result.examined} user(s) examined, ${result.stale} stale, ` +
    `${result.deleted} deleted, ${result.failed} failed`,
);
process.exit(result.failed ? 1 : 0);
