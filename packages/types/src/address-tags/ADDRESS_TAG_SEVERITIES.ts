/**
 * @fileoverview The address tags every surface must treat as a warning.
 *
 * A stored address tag is free text — the record carries no category, severity,
 * or type field — so nothing in the data says that `usdt:frozen` is a warning
 * and `exchange` is not. Any surface wanting to mark a dangerous address has to
 * decide that for itself, and if each one decides separately they will disagree.
 * This list is the one place that decision is made. The address chip reads it
 * to show its warning icon, and the counterparty check reads it to decide which
 * counterparties count as flagged.
 *
 * The classification is an explicit list rather than a rule over the reserved
 * `ofac:` / `usdt:` / `chainalysis:` prefixes. Those prefixes mean "written by a
 * machine ingestion source, not by a human", which only happens to coincide with
 * "dangerous" because all three such sources in the deployment today are risk
 * feeds. A benign ingestion source added later would inherit a warning it never
 * earned. `src/backend/modules/address-tags/__tests__/tag-severity-coverage.test.ts`
 * fails when a source's tag is missing here, so the opposite failure, a new risk
 * tag rendering with no warning, is caught at build time.
 */

import type { IAddressTagSeverityEntry } from './IAddressTagSeverityEntry.js';

/**
 * Every tag that carries a severity, in the order a surface should list them
 * when one address holds more than one. Ordered by how far the assertion
 * reaches: a sanctions listing restricts dealing with the address at all, while
 * a Tether freeze restricts one token's balance on it.
 *
 * Add an entry here whenever a backend ingestion source starts asserting a new
 * risk tag, or the test named in the file overview will fail.
 */
export const ADDRESS_TAG_SEVERITIES: readonly IAddressTagSeverityEntry[] = [
    {
        tag: 'ofac:sdn',
        severity: 'warning',
        label: 'Sanctioned — listed on the OFAC Specially Designated Nationals list'
    },
    {
        tag: 'chainalysis:sanctioned',
        severity: 'warning',
        label: 'Sanctioned — identified by Chainalysis screening'
    },
    {
        tag: 'usdt:frozen',
        severity: 'warning',
        label: 'Frozen — Tether has blacklisted this address for USDT'
    }
];
