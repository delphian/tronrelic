/**
 * @fileoverview The CMS page the tools module proposes for the counterparty check.
 *
 * `/tools/counterparty-check` belongs to the CMS: no route in code serves
 * that address, so it answers 404 until this page exists. An admin creates it
 * from the Bootstrap tab of `/system/tools`, which proposes it through the
 * pages module, and a curator approves or rejects it on `/system/curation`.
 * After approval admins edit and translate it on `/system/pages`, and each
 * language is served only once the page has a published translation into it.
 *
 * The check is embedded as a required widget. It gives signed-out visitors
 * the reduced check and pre-fills from the `?address=` value the address chip
 * menu sends.
 */

import type { IPageProposal } from '@/types';
import { COUNTERPARTY_CHECK_PATH, COUNTERPARTY_CHECK_WIDGET_TYPE_ID } from '@/types';
import { buildRequiredWidgetEmbed } from './buildRequiredWidgetEmbed.js';

/**
 * Markdown body: a heading and an intro line, then the check. Opens with the
 * page's only `<h1>`, because the CMS route adds no heading of its own.
 */
const BODY = `# Counterparty Check

Check a TRON address before you send money to it or agree to receive money from it

${buildRequiredWidgetEmbed(COUNTERPARTY_CHECK_WIDGET_TYPE_ID)}
`;

/**
 * The page the tools module proposes, in the shape `IPageService.proposePage`
 * accepts. `source` names the module as the actor in the curation queue.
 */
export const COUNTERPARTY_CHECK_PAGE_PROPOSAL: IPageProposal & { slug: string } = {
    title: 'TRON Counterparty Check | Is This Address Safe to Pay?',
    slug: COUNTERPARTY_CHECK_PATH,
    body: BODY,
    description: 'Check a TRON address before you pay it or accept funds from it: sanctions and scam tags, account age and control, exposure to flagged wallets, and lookalike addresses.',
    keywords: [
        'TRON address check',
        'TRON counterparty check',
        'is this TRON address safe',
        'TRON scam address checker',
        'USDT TRC20 address risk',
        'TRON sanctions check',
        'address poisoning check',
        'TRON wallet risk'
    ],
    source: 'tools-module'
};
