// Shared route table + session helpers for the browser audits (OOP-6735).
//
// ONE list of shipped routes, used by BOTH scripts/a11y-audit.mjs and
// scripts/mobile-audit.mjs. Before this module each script carried its
// own list, the two drifted, and the a11y one audited 10 of the ~32
// pages the site actually ships — including /support, which is exactly
// where the contrast violation that OOP-6733 fixed was hiding.
//
// Dynamic segments are resolved at RUN time rather than hard-coded. The
// catalog feed and the shares table are the live sources of a real gift
// id, a real creator handle and a real share token. A hard-coded id rots
// the day the seed is re-run, and a route that 404s is a route nobody
// actually audited.
//
// The public URL form is locale-less on purpose: the app tree is
// src/app/[locale]/… but src/proxy.ts rewrites the locale-less public
// URL to the internal /{locale}/… path, so these are the paths a
// visitor (and a recipient link) actually uses.

import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

/**
 * Every page the site ships.
 *
 * `auth: true` means the route redirects an anonymous visitor to
 * /login. Those routes are only measured when the audit can sign in; an
 * unsigned audit reports them as "not measured" rather than pretending
 * the login page is the builder.
 *
 * `expect` (OOP-8160) is the element the route's INTENDED render
 * carries. The audit asserts it once the page has settled: a route
 * whose expectation is missing — or that bounced to another page — is
 * reported as NOT MEASURED and fails the gate, instead of counting the
 * wrong page as clean.
 *
 * The expectation has to be absent from the route's OWN error and
 * empty renders, which is why it is a page-specific element and not
 * something every page carries (a footer, a heading, the auth card).
 * `expectAny` lists the elements that are all legitimate renders of
 * that one route.
 *
 * `redirectsTo` declares where the route is allowed to bounce. A
 * `:segment` in the pattern matches any one segment.
 *
 * `query` is appended to the url the audit visits — a route that only
 * renders its own page when it is given a parameter.
 */
export const AUDIT_ROUTES = [
  // --- public, no session needed -------------------------------------
  { path: '/', label: 'landing', expect: '.lb-landing-hero' },
  // OOP-6738 — the /browse grid is fetched in the browser, so its card
  // headings only exist once the feed lands. The audits wait for the
  // first card before they measure the page, or the measurement is
  // taken on a half-loaded page that has no card headings yet.
  { path: '/browse', label: 'browse', waitFor: '.lb-gift-card', expect: '.lb-gift-card' },
  { path: '/gifts', label: 'gift-guides', expect: '.lb-gift-card' },
  { path: '/gifts/birthday-ideas', label: 'gift-guide-detail', expect: '.lb-gift-faq' },
  { path: '/g/demo', label: 'recipient-demo', expect: '.lb-recipient__foot' },
  { path: '/g/:token', label: 'recipient-share', expect: '.lb-recipient__foot' },
  // The opened gift renders one view per gift type — a letter, a
  // memory-cards game, a drag-and-drop puzzle, a quiz, a collage or a
  // code gift. Every one of them is a legitimate render of this route;
  // the "not shipped yet" branch renders none of them.
  {
    path: '/g/:token/open',
    label: 'recipient-open',
    expectAny: [
      '.lb-letter__foot',
      '.lb-memory-page',
      '.lb-puzzle-page',
      '.lb-quiz-page',
      '.lb-multimedia-page',
      '.lb-code-page',
    ],
  },
  { path: '/l/:giftId', label: 'listing', expect: '.lb-listing' },
  { path: '/u/:handle', label: 'profile', expect: '.lb-profile-handle' },
  // No class is unique to the login page — it shares the auth card with
  // /signup and /signup/check-email. The password field is.
  { path: '/login', label: 'login', expect: 'input[autocomplete="current-password"]' },
  { path: '/signup', label: 'signup', expect: '.lb-field__rules' },
  { path: '/signup/check-email', label: 'signup-check-email', expect: '.lb-form__error-hint' },
  { path: '/support', label: 'support', expect: '.lb-support-card' },
  { path: '/status', label: 'status', expect: '.lb-status-page' },
  { path: '/privacy', label: 'privacy', expect: '.lb-content-effective' },
  { path: '/terms', label: 'terms', expect: '.lb-content-effective' },
  { path: '/checkout/cancel', label: 'checkout-cancel', expect: '.lb-onboarding-card' },
  // OOP-8160 — without a session_id this route redirects to /, so the
  // audit was measuring the LANDING PAGE and reporting it as
  // "checkout-success clean". With a session_id that matches no
  // purchase it renders its own "processing" card, which is a real
  // render of this route (the share-link card below it needs a real
  // Stripe session).
  {
    path: '/checkout/success',
    label: 'checkout-success',
    query: 'session_id=audit-no-purchase',
    expect: '.lb-onboarding-card',
  },
  // A URL that matches no route. It is served by the app-wide 404
  // document — src/app/global-not-found.tsx (OOP-6762), which owns its
  // own <html lang> — so it is audited like any other page.
  { path: '/random-404', label: 'not-found', notFound: true, expect: '.lb-landing-page' },

  // --- signed-in only (they redirect an anonymous visitor to /login) --
  { path: '/create', label: 'create-picker', auth: true, expect: '.lb-create-code' },
  { path: '/create/quiz', label: 'builder-quiz', auth: true, expect: '.lb-quiz-builder' },
  { path: '/create/memory-cards', label: 'builder-memory-cards', auth: true, expect: '.lb-memory-pair' },
  { path: '/create/animated-letter', label: 'builder-animated-letter', auth: true, expect: '.lb-letter-builder' },
  { path: '/create/dragdrop-puzzle', label: 'builder-dragdrop-puzzle', auth: true, expect: '.lb-puzzle-upload' },
  { path: '/create/multimedia-collage', label: 'builder-multimedia-collage', auth: true, expect: '.lb-multimedia-collage' },
  { path: '/create/code', label: 'builder-code', auth: true, expect: '.lb-code-builder' },
  // The finish page shows the publish card to the draft's OWNER and a
  // typed 404 to anyone else. The audit signs in as a throwaway user
  // who does not own the catalogue gift it resolves, so the typed 404
  // is the render it gets — a real render of this route.
  {
    path: '/create/:giftId/finish',
    label: 'create-finish',
    auth: true,
    expectAny: ['.lb-publish-card', '.lb-finish-page'],
  },
  // A free gift, or a paid one whose creator can take payouts. A paid
  // listing whose creator cannot take payouts yet renders an error
  // card instead of the summary.
  {
    path: '/checkout/:giftId',
    label: 'checkout',
    auth: true,
    expectAny: ['.lb-checkout-summary', '.lb-form__error'],
  },
  { path: '/settings', label: 'settings', auth: true, expect: '.lb-settings-current' },
  // A buyer with purchases, or a buyer with an empty ledger.
  {
    path: '/purchases',
    label: 'purchases',
    auth: true,
    expectAny: ['.lb-purchases-list', '.lb-purchases-bought'],
  },
  // OOP-8160 — /u/me is a redirect shim to the viewer's own profile.
  // The expectation is the "my profile" section of that page, so the
  // audit proves it landed on ITS OWN profile and not on a stranger's.
  // A viewer with no profile yet is redirected to /onboarding.
  {
    path: '/u/me',
    label: 'profile-me',
    auth: true,
    expectAny: ['#lb-profile-mine-title', '.lb-field--avatar'],
    redirectsTo: ['/u/:handle', '/onboarding', '/login'],
  },
  // The edit page of somebody else's handle redirects to the edit page
  // of the viewer's own profile.
  {
    path: '/u/:handle/edit',
    label: 'profile-edit',
    auth: true,
    expect: '.lb-form__section-heading',
    redirectsTo: '/u/:handle/edit',
  },
  { path: '/onboarding', label: 'onboarding', auth: true, expect: '.lb-field--avatar' },
];

/**
 * Parse the repo's .env.local, if it is there.
 *
 * The file holds the Supabase URL and the secret key. It is NOT in git
 * (it is gitignored), so a CI checkout or a clean clone has no
 * credentials — the audits then run unsigned and say so, rather than
 * silently measuring the login page instead of the builders.
 */
export function readEnvLocal() {
  try {
    const raw = readFileSync(new URL('../../.env.local', import.meta.url).pathname, 'utf8');
    return raw
      .split('\n')
      .filter((l) => l && !l.startsWith('#'))
      .reduce((acc, line) => {
        const [k, ...v] = line.split('=');
        acc[k.trim()] = v.join('=').trim();
        return acc;
      }, {});
  } catch {
    return {};
  }
}

/**
 * Launch the browser the audits use.
 *
 * Playwright's BUNDLED Chromium is not installed on this host (there is
 * no ms-playwright cache), so `chromium.launch()` died with
 * "Executable doesn't exist at …/chrome-headless-shell" and BOTH audits
 * crashed before they measured anything (OOP-6735). The system Chrome
 * works. `PW_CHANNEL` overrides it — CI installs Playwright's own
 * Chromium and sets `PW_CHANNEL=chromium`, this host uses `chrome`.
 *
 * One helper, so the fix cannot drift between the two scripts again.
 */
export async function launchBrowser() {
  const channel = process.env.PW_CHANNEL ?? 'chrome';
  return chromium.launch({ channel });
}

/**
 * Resolve the dynamic segments to real, live ids.
 *
 * @returns {Promise<{giftId: string, handle: string, token: string}>}
 */
export async function resolveRouteParams({ base, env }) {
  const fallback = {
    giftId: '00000000-0000-0000-0000-000000000000',
    handle: 'arjun',
    token: 'demo',
  };

  let giftId = fallback.giftId;
  let handle = fallback.handle;

  try {
    const res = await fetch(`${base}/api/catalog/feed`, { redirect: 'manual' });
    const body = await res.json().catch(() => null);
    const gift = body?.gifts?.[0];
    if (gift?.id) giftId = gift.id;
    if (gift?.owner?.handle) handle = gift.owner.handle;
  } catch {
    // Keep the fallbacks — a route that 404s is still audited, it just
    // audits the not-found page. The run summary says which ids were used.
  }

  // A real share token: the shares table is readable with the publishable
  // key (the `shares_select_public_by_token` policy), so the audit can
  // measure the recipient page of an actual gift.
  let token = fallback.token;
  const supa = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? env.SUPABASE_SECRET_KEY;
  if (supa && key) {
    try {
      const res = await fetch(`${supa}/rest/v1/shares?select=token&limit=1`, {
        headers: { apikey: key, Authorization: `Bearer ${key}` },
      });
      const rows = await res.json().catch(() => null);
      if (Array.isArray(rows) && rows[0]?.token) token = rows[0].token;
    } catch {
      // Fall back to the seeded demo token.
    }
  }

  return { giftId, handle, token };
}

/** Substitute the resolved ids into the route table. */
export function expandRoutes(routes, params) {
  return routes.map((route) => ({
    ...route,
    path: route.path
      .replace(':giftId', params.giftId)
      .replace(':handle', params.handle)
      .replace(':token', params.token),
  }));
}

/**
 * OOP-8826 — the throwaway audit accounts, and how they get deleted.
 *
 * Every firing creates a REAL, CONFIRMED account in prod auth. A run
 * killed mid-sweep never reaches its cleanup call, so the account
 * survives — invisibly: no gate output, no board trace. Two strays sat
 * in prod auth from 2026-11-22 until 2026-12-02 for exactly that
 * reason.
 *
 * Three mechanisms close the hole:
 *
 *   1. the cleanup is REGISTERED as soon as the account exists, so a
 *      signal handler or a finally block can reach it;
 *   2. a SIGTERM / SIGINT handler runs the registered cleanups;
 *   3. a stale sweep deletes the accounts that outlived their run —
 *      the only thing that covers SIGKILL, which no handler can.
 */
const pendingCleanups = new Set();
let cleanupChain = Promise.resolve();

/** Register a cleanup so a signal handler or a finally block can run it. */
export function registerCleanup(fn) {
  pendingCleanups.add(fn);
  return fn;
}

/**
 * Run every registered cleanup, once.
 *
 * The calls are SERIALISED on a chain, so a signal handler that fires
 * while the finally block is already deleting the user WAITS for that
 * delete instead of racing it — and exiting while the delete is in
 * flight would leak the account it was meant to delete.
 */
export function runPendingCleanups() {
  const fns = [...pendingCleanups];
  pendingCleanups.clear();
  cleanupChain = cleanupChain.then(async () => {
    const failures = [];
    for (const fn of fns) {
      try {
        await fn();
      } catch (err) {
        failures.push(err?.message ?? String(err));
      }
    }
    return failures;
  });
  return cleanupChain;
}

/** The prefix of every throwaway account the audits create. */
export const AUDIT_USER_EMAIL_PREFIX = 'audit-a11y-';

/**
 * List the auth users, one page at a time.
 *
 * GoTrue's admin endpoint answers `{users: [...]}`; a bare array is
 * accepted too, because the shape is the one thing that has changed
 * between GoTrue versions.
 */
async function* listAdminUsers({ supa, headers, fetchImpl, log }) {
  const perPage = 200;
  for (let page = 1; page <= 50; page += 1) {
    const res = await fetchImpl(
      `${supa}/auth/v1/admin/users?page=${page}&per_page=${perPage}`,
      { headers },
    );
    if (res.status >= 300) {
      log(`could not list the audit users — HTTP ${res.status}`);
      return;
    }
    const body = await res.json().catch(() => null);
    const users = Array.isArray(body) ? body : (body?.users ?? []);
    for (const user of users) yield user;
    if (users.length < perPage) return;
  }
}

/**
 * Delete the throwaway audit users that outlived their run.
 *
 * A SIGKILL leaves no handler to run and no finally block to reach, so
 * the account survives in prod auth. This sweep is what closes that
 * hole: it deletes every `audit-a11y-*@example.com` account older
 * than `maxAgeMs`.
 *
 * The age floor is load-bearing — a run that is HAPPENING right now
 * has a young account, and the sweep must not delete the user out from
 * under it.
 *
 * @returns {Promise<{examined: number, stale: number, deleted: number, failed: number}>}
 */
export async function sweepStaleAuditUsers({
  env,
  maxAgeMs = 24 * 60 * 60 * 1000,
  now = Date.now(),
  fetchImpl = fetch,
  log = console.log,
} = {}) {
  const supa = env?.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = env?.SUPABASE_SECRET_KEY;
  if (!supa || !secretKey) {
    log('stale-user sweep skipped — no Supabase credentials');
    return { examined: 0, stale: 0, deleted: 0, failed: 0, skipped: 'no credentials' };
  }

  const headers = { apikey: secretKey, Authorization: `Bearer ${secretKey}` };
  const cutoff = now - maxAgeMs;
  const stale = [];
  let examined = 0;
  for await (const user of listAdminUsers({ supa, headers, fetchImpl, log })) {
    examined += 1;
    const email = user?.email ?? '';
    if (!email.startsWith(AUDIT_USER_EMAIL_PREFIX) || !email.endsWith('@example.com')) continue;
    const createdAt = Date.parse(user?.created_at ?? '');
    if (!Number.isFinite(createdAt) || createdAt >= cutoff) continue;
    stale.push(user);
  }

  let deleted = 0;
  let failed = 0;
  for (const user of stale) {
    try {
      const res = await fetchImpl(`${supa}/auth/v1/admin/users/${user.id}`, {
        method: 'DELETE',
        headers,
      });
      if (res.status >= 300) {
        failed += 1;
        log(`could NOT delete the stale audit user ${user.email} — HTTP ${res.status}`);
      } else {
        deleted += 1;
        log(`deleted the stale audit user ${user.email}`);
      }
    } catch (err) {
      failed += 1;
      log(`could NOT delete the stale audit user ${user.email} — ${err.message}`);
    }
  }
  return { examined, stale: stale.length, deleted, failed };
}

/**
 * Create a throwaway user, sign in through the real /login form, and
 * hand back a cleanup that deletes the user again.
 *
 * The sign-in is a real UI sign-in (not a token injection) because the
 * app reads the session from the Supabase auth COOKIE — a bearer token
 * gets 401 on the upload routes (see scripts/media-e2e.mjs).
 *
 * Returns null when there are no credentials — a CI checkout has no
 * .env.local, and an unsigned audit is honest about what it could not
 * measure instead of measuring /login and calling it a builder.
 *
 * OOP-8826 — the returned cleanup is also REGISTERED (see
 * `registerCleanup`), so a signal handler or a finally block can
 * delete the account even when the caller never regains control.
 *
 * @returns {Promise<{cleanup: () => Promise<void>} | null>}
 */
export async function signInAsAuditUser({ page, base, env }) {
  const supa = env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = env.SUPABASE_SECRET_KEY;
  if (!supa || !secretKey) return null;

  const email = `audit-a11y-${Date.now()}@example.com`;
  const password = `pw-${Math.random().toString(36).slice(2)}-A1`;

  const created = await fetch(`${supa}/auth/v1/admin/users`, {
    method: 'POST',
    headers: {
      apikey: secretKey,
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  const createdBody = await created.json().catch(() => null);
  if (created.status >= 300) {
    throw new Error(`could not create the throwaway audit user: HTTP ${created.status}`);
  }
  const userId = createdBody?.id;

  // OOP-8826 — the DELETE is REPORTED, not swallowed. A leftover
  // throwaway user is not worth failing the audit over, but it IS
  // worth saying so: a bare `catch {}` hid the leak for a month, and
  // the board saw nothing.
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned || !userId) return;
    cleaned = true;
    pendingCleanups.delete(cleanup);
    try {
      const res = await fetch(`${supa}/auth/v1/admin/users/${userId}`, {
        method: 'DELETE',
        headers: { apikey: secretKey, Authorization: `Bearer ${secretKey}` },
      });
      if (res.status >= 300) {
        console.error(
          `a11y audit: could NOT delete the throwaway audit user ${email} — HTTP ${res.status}`,
        );
      } else {
        console.log(`a11y audit: deleted the throwaway audit user ${email}`);
      }
    } catch (err) {
      console.error(
        `a11y audit: could NOT delete the throwaway audit user ${email} — ${err.message}`,
      );
    }
  };
  // Registered the MOMENT the account exists, not when the sign-in
  // finishes: a run killed DURING the sign-in never returns to its
  // caller, and the account would leak with nothing left to delete it.
  registerCleanup(cleanup);

  try {
    await page.goto(`${base}/login`, { waitUntil: 'domcontentloaded' });
    await page.fill('input[name="email"]', email);
    await page.fill('input[name="password"]', password);
    await Promise.all([
      page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30000 }).catch(() => {}),
      page.click('button[type="submit"]'),
    ]);
    await page.waitForTimeout(1500);
  } catch (err) {
    await cleanup();
    throw err;
  }

  return { cleanup };
}
