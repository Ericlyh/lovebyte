// The DNS paste set for the Resend sending domain (OOP-6168).
//
// Exported on its own so the decision this helper makes — "does the text
// a human is about to paste contain the records Resend actually expects?"
// — can be unit-tested without reaching Resend or the network.
//
// Why this exists:
//
//   The four `lovebyte.app` records have to be pasted into GoDaddy by
//   hand, and the DKIM value is a 218-character base64 blob. That blob
//   gets copied by hand into every place the paste set appears — the
//   launch checklist, a board card, a comment — and a copy that is even
//   ONE character wrong is a DIFFERENT RSA public key. It base64-decodes
//   cleanly, so nothing rejects it; Resend simply never sees a match and
//   the domain stays `failed` forever.
//
//   That is not hypothetical. The 2026-11-30 card asked the human to
//   paste a DKIM value whose last byte read `SJm` where Resend's live
//   key reads `SJk`. It decoded to valid DER, it was 218 characters
//   like the real one, and it was still the wrong key — so the paste
//   would have "succeeded" at the registrar and failed at Resend, with
//   nothing in the board to explain why.
//
//   So the paste set is GENERATED from Resend's API and checked against
//   it, never retyped. This module holds the pure parts: normalising
//   Resend's records, rendering the paste table, and finding drift.

/**
 * One row of the paste table.
 *
 * @typedef {object} DnsRecord
 * @property {string} type    DNS record type (TXT / MX / CNAME)
 * @property {string} name    record name, relative to the domain
 * @property {string} value   the value to paste
 * @property {number|null} priority  MX priority, or null for other types
 */

/**
 * Normalise Resend's `records[]` into the rows the paste table uses.
 *
 * Resend reports the record type under `type` and the value under
 * `value`; the priority only exists on MX records. Anything unrecognised
 * is dropped rather than guessed at — a paste table with a wrong row is
 * worse than a paste table that is short.
 *
 * @param {Array<object>} records  `records[]` from `GET /domains/{id}`
 * @returns {DnsRecord[]}
 */
export function normalizeRecords(records) {
  if (!Array.isArray(records)) return [];
  const rows = [];
  for (const r of records) {
    if (!r || typeof r.type !== 'string' || typeof r.name !== 'string') continue;
    if (typeof r.value !== 'string' || r.value.length === 0) continue;
    rows.push({
      type: r.type,
      name: r.name,
      value: r.value,
      priority: typeof r.priority === 'number' ? r.priority : null,
    });
  }
  return rows;
}

/**
 * Render the paste table as markdown, ready to paste into GoDaddy.
 *
 * @param {DnsRecord[]} records
 * @returns {string}
 */
export function formatPasteTable(records) {
  const header = '| Type | Name | Value | Priority |';
  const divider = '|---|---|---|---|';
  const body = records.map((r) => {
    const priority = r.priority === null ? '—' : String(r.priority);
    return `| ${r.type} | \`${r.name}\` | \`${r.value}\` | ${priority} |`;
  });
  return [header, divider, ...body].join('\n');
}

/**
 * Collect the candidate values a text could be carrying.
 *
 * A paste set appears in two shapes: a markdown table, where each value
 * sits in a backticked cell, and prose, where it sits bare. Both are
 * collected here, because a value can contain spaces (the SPF record
 * does) and must not be split on them.
 *
 * Backticked spans are kept whole. The backticks are then stripped and
 * the remainder is split on whitespace, which covers a value written
 * bare in a table cell.
 *
 * A bare token in prose can carry sentence punctuation around it ("...at
 * feedback-smtp.us-east-1.amazonses.com."). Each token is therefore
 * also added with trailing punctuation removed, so prose reads as a
 * match while a value that genuinely ends in punctuation still matches
 * via its raw form.
 */
function candidateValues(text) {
  const source = String(text ?? '');
  const backticked = [];
  for (const m of source.matchAll(/`([^`]*)`/g)) {
    if (m[1]) backticked.push(m[1]);
  }
  const bare = source.replace(/`/g, ' ').split(/\s+/).filter(Boolean);
  const candidates = [...backticked, ...bare];
  for (const token of bare) {
    const trimmed = token.replace(/[.,;:!?]+$/, '');
    if (trimmed && trimmed !== token) candidates.push(trimmed);
  }
  return candidates;
}

/**
 * How many leading characters two strings share.
 */
function commonPrefixLength(a, b) {
  const len = Math.min(a.length, b.length);
  let i = 0;
  while (i < len && a[i] === b[i]) i += 1;
  return i;
}

/**
 * How far a candidate is from the expected value: the length of the
 * shared prefix. A typo shares almost the whole string; an unrelated
 * value shares almost none.
 */
const MIN_SHARED_PREFIX = 8;

/**
 * Check a body of text against the records Resend expects.
 *
 * A record passes when its value appears VERBATIM. That is the whole
 * point: a near-miss is a failure, and it is reported as one.
 *
 * Two failure shapes are told apart, because they need different fixes:
 *
 *   - `missing`  — the value is not in the text at all (the record was
 *     never written down, or was truncated);
 *   - `mismatch` — a token of the same length IS in the text but differs
 *     from the live value: a typo. This is the case that silently
 *     produces a paste that registers but never verifies.
 *
 * @param {DnsRecord[]} records  the live records
 * @param {string} text          the text a human is about to paste
 * @returns {{
 *   ok: boolean,
 *   missing: Array<{type: string, name: string, expectedLength: number}>,
 *   mismatched: Array<{type: string, name: string, offset: number, expectedLength: number}>,
 * }}
 */
export function findPasteDrift(records, text) {
  const candidates = candidateValues(text);
  const missing = [];
  const mismatched = [];

  for (const r of records) {
    if (candidates.includes(r.value)) continue;

    // Not verbatim. Look for a candidate of the same length that shares
    // most of its prefix: that is a typo, and the offset tells the human
    // exactly which character to fix.
    let best = null;
    let bestShared = -1;
    for (const c of candidates) {
      if (c.length !== r.value.length) continue;
      const shared = commonPrefixLength(c, r.value);
      if (shared > bestShared) {
        bestShared = shared;
        best = c;
      }
    }

    if (best !== null && bestShared >= MIN_SHARED_PREFIX) {
      mismatched.push({
        type: r.type,
        name: r.name,
        offset: bestShared,
        expectedLength: r.value.length,
      });
    } else {
      missing.push({
        type: r.type,
        name: r.name,
        expectedLength: r.value.length,
      });
    }
  }

  return {
    ok: missing.length === 0 && mismatched.length === 0,
    missing,
    mismatched,
  };
}
