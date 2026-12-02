import { describe, it, expect, beforeEach } from 'vitest';
import {
  registerCleanup,
  runPendingCleanups,
  sweepStaleAuditUsers,
} from './audit-routes.mjs';

// OOP-8826 — the throwaway audit user is a REAL, CONFIRMED account in
// prod auth. A run killed mid-sweep used to leave it behind, silently,
// and the cleanup's DELETE was swallowed by a bare `catch {}`.
//
// These tests pin the two halves of the fix that can be tested
// without a browser: the stale-user sweep (the only thing that covers
// SIGKILL, which no handler can) and the cleanup registry (the thing
// a signal handler and a finally block both reach for).

const ENV = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_SECRET_KEY: 'sb_secret_test',
};

const NOW = Date.parse('2026-12-02T00:00:00.000Z');

/** A stand-in for fetch that answers the admin list and the DELETE. */
function fakeFetch(users, { deleteStatus = () => 200 } = {}) {
  const calls = [];
  const impl = async (url, opts = {}) => {
    const method = opts.method ?? 'GET';
    calls.push({ url, method });
    if (method === 'DELETE') {
      const id = url.split('/').pop();
      const status = typeof deleteStatus === 'function' ? deleteStatus(id) : deleteStatus;
      return { status, json: async () => ({}) };
    }
    return { status: 200, json: async () => ({ users }) };
  };
  impl.calls = calls;
  return impl;
}

describe('sweepStaleAuditUsers', () => {
  it('deletes an audit account that outlived its run', async () => {
    const fetchImpl = fakeFetch([
      {
        id: 'old-1',
        email: 'audit-a11y-1795382632855@example.com',
        created_at: '2026-11-22T21:23:53.000000Z',
      },
    ]);
    const result = await sweepStaleAuditUsers({ env: ENV, now: NOW, fetchImpl, log: () => {} });
    expect(result.deleted).toBe(1);
    expect(result.failed).toBe(0);
    const deletes = fetchImpl.calls.filter((c) => c.method === 'DELETE');
    expect(deletes).toHaveLength(1);
    expect(deletes[0].url).toContain('/auth/v1/admin/users/old-1');
  });

  it('leaves an account that is young enough to belong to a live run', async () => {
    // A run that is HAPPENING right now has a young account. The age
    // floor is load-bearing: without it the sweep deletes the user out
    // from under the run that owns it.
    const fetchImpl = fakeFetch([
      {
        id: 'live-1',
        email: 'audit-a11y-1795383307564@example.com',
        created_at: '2026-12-01T12:00:00.000000Z',
      },
    ]);
    const result = await sweepStaleAuditUsers({ env: ENV, now: NOW, fetchImpl, log: () => {} });
    expect(result.stale).toBe(0);
    expect(result.deleted).toBe(0);
    expect(fetchImpl.calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  });

  it('leaves every account that is not a throwaway audit user alone', async () => {
    const fetchImpl = fakeFetch([
      {
        id: 'customer-1',
        email: 'mei@lovebyte.dev',
        created_at: '2025-01-01T00:00:00.000000Z',
      },
      {
        id: 'other-prefix-1',
        email: 'e2e-media-1795382632855@example.com',
        created_at: '2025-01-01T00:00:00.000000Z',
      },
      {
        id: 'wrong-domain-1',
        email: 'audit-a11y-1795382632855@lovorithm.test',
        created_at: '2025-01-01T00:00:00.000000Z',
      },
    ]);
    const result = await sweepStaleAuditUsers({ env: ENV, now: NOW, fetchImpl, log: () => {} });
    expect(result.examined).toBe(3);
    expect(result.stale).toBe(0);
    expect(result.deleted).toBe(0);
    expect(fetchImpl.calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  });

  it('reports a DELETE that failed instead of throwing', async () => {
    const fetchImpl = fakeFetch(
      [
        {
          id: 'old-1',
          email: 'audit-a11y-1795382632855@example.com',
          created_at: '2026-11-22T21:23:53.000000Z',
        },
      ],
      { deleteStatus: () => 500 },
    );
    const result = await sweepStaleAuditUsers({ env: ENV, now: NOW, fetchImpl, log: () => {} });
    expect(result.failed).toBe(1);
    expect(result.deleted).toBe(0);
  });

  it('does nothing without credentials', async () => {
    const fetchImpl = fakeFetch([]);
    const result = await sweepStaleAuditUsers({
      env: {},
      now: NOW,
      fetchImpl,
      log: () => {},
    });
    expect(result.deleted).toBe(0);
    expect(fetchImpl.calls).toHaveLength(0);
  });
});

describe('runPendingCleanups', () => {
  beforeEach(async () => {
    // The registry is module state — drain it so one test cannot see
    // another test's cleanup.
    await runPendingCleanups();
  });

  it('runs a registered cleanup', async () => {
    let ran = 0;
    registerCleanup(async () => {
      ran += 1;
    });
    await runPendingCleanups();
    expect(ran).toBe(1);
  });

  it('runs a cleanup only once', async () => {
    let ran = 0;
    registerCleanup(async () => {
      ran += 1;
    });
    await runPendingCleanups();
    await runPendingCleanups();
    expect(ran).toBe(1);
  });

  it('reports a cleanup that throws without losing the others', async () => {
    let ran = 0;
    registerCleanup(async () => {
      ran += 1;
      throw new Error('the DELETE failed');
    });
    registerCleanup(async () => {
      ran += 1;
    });
    const failures = await runPendingCleanups();
    expect(ran).toBe(2);
    expect(failures).toEqual(['the DELETE failed']);
  });

  it('waits for a cleanup that is already in flight', async () => {
    // The signal handler and the finally block can both reach for the
    // same cleanup. The second one has to WAIT for the first, or the
    // process exits while the DELETE is still on the wire — and the
    // account it was meant to delete leaks.
    let finished = false;
    registerCleanup(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      finished = true;
    });
    const first = runPendingCleanups();
    const second = runPendingCleanups();
    await Promise.all([first, second]);
    expect(finished).toBe(true);
  });
});
