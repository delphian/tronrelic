/**
 * @fileoverview The CMS pages the tools module offers to create.
 *
 * Each entry becomes a row with a Create button on the Bootstrap tab of
 * `/system/tools`. Add an entry here to offer another page; the admin page
 * and the endpoints pick it up with no other change.
 *
 * Every page offered here is a tool page, so every one is proposed under the
 * Tools root of the pages module's page structure. That gives a created page
 * its Home, Tools breadcrumb without an admin placing it by hand. The root is
 * added to the whole list in one step, so an entry added later cannot miss it.
 */

import type { IPageBootstrapItem } from '@/types';
import { TOOLS_CATEGORY_PATH } from './TOOL_PAGES.js';
import { STAKE_CALCULATOR_PAGE_PROPOSAL } from './STAKE_CALCULATOR_PAGE_PROPOSAL.js';
import { STAKING_REWARDS_PAGE_PROPOSAL } from './STAKING_REWARDS_PAGE_PROPOSAL.js';
import { ENERGY_ESTIMATOR_PAGE_PROPOSAL } from './ENERGY_ESTIMATOR_PAGE_PROPOSAL.js';
import { TIMESTAMP_CONVERTER_PAGE_PROPOSAL } from './TIMESTAMP_CONVERTER_PAGE_PROPOSAL.js';
import { ADDRESS_CONVERTER_PAGE_PROPOSAL } from './ADDRESS_CONVERTER_PAGE_PROPOSAL.js';
import { ADDRESS_GENERATOR_PAGE_PROPOSAL } from './ADDRESS_GENERATOR_PAGE_PROPOSAL.js';
import { SIGNATURE_VERIFIER_PAGE_PROPOSAL } from './SIGNATURE_VERIFIER_PAGE_PROPOSAL.js';
import { APPROVAL_CHECKER_PAGE_PROPOSAL } from './APPROVAL_CHECKER_PAGE_PROPOSAL.js';
import { ADDRESS_ORIGINS_PAGE_PROPOSAL } from './ADDRESS_ORIGINS_PAGE_PROPOSAL.js';
import { COUNTERPARTY_CHECK_PAGE_PROPOSAL } from './COUNTERPARTY_CHECK_PAGE_PROPOSAL.js';
import { FEES_PAID_PAGE_PROPOSAL } from './FEES_PAID_PAGE_PROPOSAL.js';

/**
 * The tool pages in display order, as each tool describes its own page. The
 * root they share is added below, not written into each entry.
 */
const TOOL_PAGE_ENTRIES: ReadonlyArray<IPageBootstrapItem> = [
    {
        id: 'stake-calculator',
        label: 'Stake Calculator page',
        description: 'The page at the stake calculator\'s address, with the calculator embedded as a required widget. No built-in page serves this address, so it answers 404 until this page is approved.',
        proposal: STAKE_CALCULATOR_PAGE_PROPOSAL
    },
    {
        id: 'staking-rewards',
        label: 'Staking Rewards Calculator page',
        description: 'The page at the staking rewards calculator\'s address, with the calculator embedded as a required widget. No built-in page serves this address, so it answers 404 until this page is approved.',
        proposal: STAKING_REWARDS_PAGE_PROPOSAL
    },
    {
        id: 'energy-estimator',
        label: 'Energy Estimator page',
        description: 'The page at the energy estimator\'s address, with the estimator embedded as a required widget. No built-in page serves this address, so it answers 404 until this page is approved.',
        proposal: ENERGY_ESTIMATOR_PAGE_PROPOSAL
    },
    {
        id: 'timestamp-converter',
        label: 'Timestamp Converter page',
        description: 'The page at the timestamp converter\'s address, with the converter embedded as a required widget. No built-in page serves this address, so it answers 404 until this page is approved.',
        proposal: TIMESTAMP_CONVERTER_PAGE_PROPOSAL
    },
    {
        id: 'address-converter',
        label: 'Address Converter page',
        description: 'The page at the address converter\'s address, with the converter embedded as a required widget. No built-in page serves this address, so it answers 404 until this page is approved.',
        proposal: ADDRESS_CONVERTER_PAGE_PROPOSAL
    },
    {
        id: 'address-generator',
        label: 'Address Generator page',
        description: 'The page at the address generator\'s address, with the generator embedded as a required widget. No built-in page serves this address, so it answers 404 until this page is approved.',
        proposal: ADDRESS_GENERATOR_PAGE_PROPOSAL
    },
    {
        id: 'signature-verifier',
        label: 'Signature Verifier page',
        description: 'The page at the signature verifier\'s address, with the verifier embedded as a required widget. No built-in page serves this address, so it answers 404 until this page is approved.',
        proposal: SIGNATURE_VERIFIER_PAGE_PROPOSAL
    },
    {
        id: 'approval-checker',
        label: 'Approval Checker page',
        description: 'The page at the approval checker\'s address, with the checker embedded as a required widget. No built-in page serves this address, so it answers 404 until this page is approved.',
        proposal: APPROVAL_CHECKER_PAGE_PROPOSAL
    },
    {
        id: 'address-origins',
        label: 'Address Origins page',
        description: 'The page at Address Origins\' address, with the tracer embedded as a required widget. No built-in page serves this address, so it answers 404 until this page is approved.',
        proposal: ADDRESS_ORIGINS_PAGE_PROPOSAL
    },
    {
        id: 'counterparty-check',
        label: 'Counterparty Check page',
        description: 'The page at the counterparty check\'s address, with the check embedded as a required widget. No built-in page serves this address, so it answers 404 until this page is approved.',
        proposal: COUNTERPARTY_CHECK_PAGE_PROPOSAL
    },
    {
        id: 'fees-paid',
        label: 'Fees Paid page',
        description: 'The page at the fees paid check\'s address, with the check embedded as a required widget. No built-in page serves this address, so it answers 404 until this page is approved.',
        proposal: FEES_PAID_PAGE_PROPOSAL
    }
];

/**
 * Propose a tool page under the Tools root.
 *
 * The root is named by its address, `/tools`, which is also where the Tools
 * menu's landing page lives. If an admin has removed or renamed that root,
 * the pages module creates the page unplaced instead of refusing it.
 *
 * @param item - A tool page entry as written above.
 * @returns The entry with the Tools root set on its proposal.
 */
function placeUnderTools(item: IPageBootstrapItem): IPageBootstrapItem {
    return { ...item, proposal: { ...item.proposal, rootUrl: TOOLS_CATEGORY_PATH } };
}

/**
 * Pages offered on the Bootstrap tab, in display order, each placed under
 * the Tools root when it is created.
 */
export const TOOLS_BOOTSTRAP_PAGES: ReadonlyArray<IPageBootstrapItem> = TOOL_PAGE_ENTRIES.map(placeUnderTools);
