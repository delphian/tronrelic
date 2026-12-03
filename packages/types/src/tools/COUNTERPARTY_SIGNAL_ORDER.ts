/**
 * @fileoverview The order the counterparty check lists its signals in, per
 * direction.
 *
 * A visitor reads from the top and may stop early, so the checks that
 * matter most for the chosen direction come first. Before sending, the risk
 * is paying the wrong address or one that cannot be reached, so
 * impersonation and the account checks lead. Before receiving, the risk is
 * accepting tainted funds that get frozen, so the tags and exposure lead.
 */

import type { CounterpartyDirection } from './CounterpartyDirection.js';
import type { CounterpartySignalId } from './CounterpartySignalId.js';

/**
 * Signal ids in display order for each direction. Every id appears once in
 * each list.
 */
export const COUNTERPARTY_SIGNAL_ORDER: Readonly<Record<CounterpartyDirection, readonly CounterpartySignalId[]>> = {
    send: [
        'impersonation',
        'risk-tags',
        'account',
        'control',
        'tronscan',
        'direct-exposure',
        'flow-exposure',
        'permission-changes'
    ],
    receive: [
        'risk-tags',
        'direct-exposure',
        'flow-exposure',
        'tronscan',
        'control',
        'permission-changes',
        'account',
        'impersonation'
    ]
};
