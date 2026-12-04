#!/usr/bin/env node
/**
 * Print (and verify) the DNS paste set for the Resend sending domain
 * (OOP-6168).
 *
 * Why this exists:
 *
 *   The four `lovebyte.app` records have to be pasted into GoDaddy by
 *   hand, and the DKIM value is a 218-character base64 blob. Every copy
 *   of that blob gets made by hand, and a copy that is even ONE character
 *   wrong is a DIFFERENT RSA public key — it base64-decodes cleanly, the
 *   registrar accepts it, and Resend never sees a match. The domain then
 *   sits at `failed` for ever, with nothing in the board to say why.
 *
 *   That is not hypothetical: the 2026-11-30 card asked a human to paste
 *   a DKIM value whose last byte read `SJm` where Resend's live key reads
 *   `SJk`. The paste would have "worked" and still never have verified.
 *
 *   So the paste set is GENERATED from Resend's API, never retyped, and
 *   `--check` compares any text against the live records so a stale copy
 *   is caught before a human pastes it.
 *
 *   node scripts/resend-dns-paste.mjs
 *       print the paste table, generated from Resend
 *
 *   node scripts/resend-dns-paste.mjs --check docs/launch-checklist.md
 *       verify that file carries the live records verbatim
 *
 *   node scripts/resend-dns-paste.mjs --check <file> --print
 *       both: print the table and verify the file
 *
 * Requires `RESEND_API_KEY`. `RESEND_DOMAIN_ID` overrides the domain
 * (default: the `lovebyte.app` sending domain).
 *
 * Exit code: 0 = the checked files carry every record verbatim,
 *             1 = a record is missing or differs (a typo), or the
 *                 domain could not be read.
 */
import { readFileSync } from 'node:fs';
import {
  findPasteDrift,
  formatPasteTable,
  normalizeRecords,
} from './lib/resend-dns-paste.mjs';

const DEFAULT_DOMAIN_ID = 'f11186cb-c3f6-404d-88bd-eade58836d60';
const DOMAIN_ID = process.env.RESEND_DOMAIN_ID ?? DEFAULT_DOMAIN_ID;
const API_KEY = process.env.RESEND_API_KEY ?? '';

const args = process.argv.slice(2);
const print = args.includes('--print');
const checkFiles = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--check') {
    const next = args[i + 1];
    if (next && !next.startsWith('--')) {
      checkFiles.push(next);
      i += 1;
    }
  }
}

if (!API_KEY) {
  console.error('RESEND_API_KEY is not set — cannot read the live records.');
  process.exit(1);
}

const res = await fetch(`https://api.resend.com/domains/${DOMAIN_ID}`, {
  headers: { Authorization: `Bearer ${API_KEY}` },
});
if (!res.ok) {
  console.error(
    `Resend returned ${res.status} for domain ${DOMAIN_ID}: ${await res.text()}`,
  );
  process.exit(1);
}
const domain = await res.json();
const records = normalizeRecords(domain.records);

if (records.length === 0) {
  console.error(`Resend domain ${DOMAIN_ID} reported no usable records.`);
  process.exit(1);
}

if (print || checkFiles.length === 0) {
  console.log(`# DNS records for ${domain.name} (Resend domain ${domain.id})`);
  console.log(`# Domain status: ${domain.status}`);
  console.log('');
  console.log(formatPasteTable(records));
  console.log('');
}

let failed = false;
for (const file of checkFiles) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    console.error(`${file}: cannot read (${err.message})`);
    failed = true;
    continue;
  }
  const drift = findPasteDrift(records, text);
  if (drift.ok) {
    console.log(`${file}: OK — all ${records.length} records present verbatim.`);
    continue;
  }
  failed = true;
  for (const m of drift.mismatched) {
    console.error(
      `${file}: ${m.type} ${m.name} DIFFERS from the live record at character ${m.offset} ` +
        `(expected length ${m.expectedLength}) — a value that differs is a different key, ` +
        `not a near-enough copy. Regenerate it; do not retype it.`,
    );
  }
  for (const m of drift.missing) {
    console.error(
      `${file}: ${m.type} ${m.name} is MISSING (expected a ${m.expectedLength}-character value).`,
    );
  }
}

process.exit(failed ? 1 : 0);
