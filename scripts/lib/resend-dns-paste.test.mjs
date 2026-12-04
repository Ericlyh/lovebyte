import { describe, expect, it } from 'vitest';
import {
  findPasteDrift,
  formatPasteTable,
  normalizeRecords,
} from './resend-dns-paste.mjs';

/**
 * Tests for the Resend DNS paste-set helper (OOP-6168).
 *
 * The property pinned here is the one the hand-typed paste set broke:
 * a DNS value must appear VERBATIM to count as present. A value that is
 * one character off is a different key, not a near-enough copy — it
 * base64-decodes cleanly, registers at the registrar, and then never
 * verifies at Resend, which is the failure mode this module exists to
 * catch before a human pastes it.
 */

// Real-shaped values: a 218-char base64 DKIM blob, an MX target, an SPF
// TXT and a CNAME. The DKIM string below is exactly 218 characters and
// differs from the MX value in both length and content.
const DKIM = `p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDsnb03RHfY0Ot2CZXtDOPpPWIBEoyLXvPQQG65zI6vHf5KKQeOCUZdCY3TDts8MN0TqIQuzItHbEYo1iw3cqZeM33YlLjqHe4GQSDMB/uzNWruNX0dMB05vZb3+LdqL/jjSyBemwnjWn+qj9c7Bth2Gq3k4MJ04BtrgeSJkAveQwIDAQAB`;
const MX_VALUE = 'feedback-smtp.us-east-1.amazonses.com';
const SPF_VALUE = 'v=spf1 include:amazonses.com ~all';
const CNAME_VALUE = 'send.forge.rmta.net';

const RAW_RECORDS = [
  { type: 'TXT', name: 'resend._domainkey', value: DKIM, status: 'failed', ttl: 'Auto' },
  { type: 'MX', name: 'outbound', value: MX_VALUE, priority: 10, status: 'failed', ttl: 'Auto' },
  { type: 'TXT', name: 'outbound', value: SPF_VALUE, status: 'failed', ttl: 'Auto' },
  { type: 'CNAME', name: 'routbound', value: CNAME_VALUE, status: 'failed', ttl: 'Auto' },
];

const TABLE = [
  '| Type | Name | Value | Priority |',
  '|---|---|---|---|',
  `| TXT | \`resend._domainkey\` | \`${DKIM}\` | — |`,
  `| MX | \`outbound\` | \`${MX_VALUE}\` | 10 |`,
  `| TXT | \`outbound\` | \`${SPF_VALUE}\` | — |`,
  `| CNAME | \`routbound\` | \`${CNAME_VALUE}\` | — |`,
].join('\n');

describe('normalizeRecords', () => {
  it('keeps type, name, value and MX priority', () => {
    const rows = normalizeRecords(RAW_RECORDS);
    expect(rows).toHaveLength(4);
    expect(rows[1]).toEqual({
      type: 'MX',
      name: 'outbound',
      value: MX_VALUE,
      priority: 10,
    });
  });

  it('reports a null priority for records that have none', () => {
    const rows = normalizeRecords(RAW_RECORDS);
    expect(rows[0].priority).toBeNull();
  });

  it('drops records without a usable type, name or value', () => {
    const rows = normalizeRecords([
      { type: 'TXT', name: 'ok', value: 'v' },
      { type: 'TXT', name: 'no-value' },
      { name: 'no-type', value: 'v' },
      { type: 'TXT', value: 'v' },
      null,
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('ok');
  });

  it('returns an empty list for a non-array', () => {
    expect(normalizeRecords(undefined)).toEqual([]);
    expect(normalizeRecords(null)).toEqual([]);
  });
});

describe('formatPasteTable', () => {
  it('renders every record as a row with its priority', () => {
    const table = formatPasteTable(normalizeRecords(RAW_RECORDS));
    const lines = table.split('\n');
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe('| Type | Name | Value | Priority |');
    expect(table).toContain(`\`${DKIM}\``);
    expect(table).toContain('| 10 |');
  });

  it('shows an em dash for a record with no priority', () => {
    const table = formatPasteTable(normalizeRecords(RAW_RECORDS));
    expect(table).toContain('| — |');
  });
});

describe('findPasteDrift', () => {
  it('passes when every value appears verbatim', () => {
    const result = findPasteDrift(normalizeRecords(RAW_RECORDS), TABLE);
    expect(result.ok).toBe(true);
    expect(result.missing).toEqual([]);
    expect(result.mismatched).toEqual([]);
  });

  it('finds a value pasted in prose, not just in a table', () => {
    const prose = `Add a TXT record for resend._domainkey with ${DKIM} and an MX for outbound pointing at ${MX_VALUE}.`;
    const result = findPasteDrift(normalizeRecords(RAW_RECORDS), prose);
    // The other two records are absent from this prose.
    expect(result.missing.map((m) => m.name).sort()).toEqual(['outbound', 'routbound']);
    expect(result.mismatched).toEqual([]);
  });

  it('reports a one-character typo as a mismatch, not a pass', () => {
    // This is the real defect: the last base64 character changed from
    // 'k' to 'm'. The string is still 218 characters and still decodes
    // as base64 — it is simply a different key.
    const typo = DKIM.replace('SJkAveQw', 'SJmAveQw');
    expect(typo).toHaveLength(DKIM.length);

    const result = findPasteDrift(normalizeRecords(RAW_RECORDS), TABLE.replace(DKIM, typo));
    expect(result.ok).toBe(false);
    expect(result.missing).toEqual([]);
    expect(result.mismatched).toHaveLength(1);
    expect(result.mismatched[0]).toMatchObject({
      type: 'TXT',
      name: 'resend._domainkey',
    });
    expect(result.mismatched[0].offset).toBeGreaterThanOrEqual(0);
  });

  it('reports a value of the wrong length as missing', () => {
    const truncated = DKIM.slice(0, -1);
    const result = findPasteDrift(normalizeRecords(RAW_RECORDS), TABLE.replace(DKIM, truncated));
    expect(result.ok).toBe(false);
    expect(result.mismatched).toEqual([]);
    expect(result.missing).toHaveLength(1);
    expect(result.missing[0].name).toBe('resend._domainkey');
  });

  it('reports an absent record as missing with its expected length', () => {
    const withoutMx = TABLE.replace(MX_VALUE, '');
    const result = findPasteDrift(normalizeRecords(RAW_RECORDS), withoutMx);
    expect(result.ok).toBe(false);
    expect(result.missing.map((m) => m.name)).toEqual(['outbound']);
    expect(result.missing[0].expectedLength).toBe(MX_VALUE.length);
  });

  it('passes on empty text only when there are no records', () => {
    expect(findPasteDrift([], '').ok).toBe(true);
    expect(findPasteDrift(normalizeRecords(RAW_RECORDS), '').ok).toBe(false);
  });
});
