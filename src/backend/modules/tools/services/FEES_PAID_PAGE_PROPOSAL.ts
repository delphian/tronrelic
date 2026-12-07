/**
 * @fileoverview The CMS page the tools module proposes for the fees paid check.
 *
 * `/tools/fees-paid` belongs to the CMS: no route in code serves that address,
 * so it answers 404 until this page exists. An admin creates it from the
 * Bootstrap tab of `/system/tools`, which proposes it through the pages
 * module, and a curator approves or rejects it on `/system/curation`. After
 * approval admins edit and translate it on `/system/pages`, and each language
 * is served only once the page has a published translation into it. Its slug
 * is only the default address.
 *
 * The check is embedded as a required widget. The text below it answers the
 * questions people search for around TRON fees, so the page is useful before
 * a visitor types an address.
 *
 * - The text never states how many days a check covers. The form states the
 *   real span, read from stored chain data.
 * - Network figures are worded as values at the time of writing, because
 *   they are chain parameters that can change.
 */

import type { IPageProposal } from '@/types';
import { FEES_PAID_PATH, FEES_PAID_WIDGET_TYPE_ID } from '@/types';
import { buildRequiredWidgetEmbed } from './buildRequiredWidgetEmbed.js';

/**
 * Markdown body: a heading and an intro line, the check, then the supporting
 * text. Opens with the page's only `<h1>`, because the CMS route adds no
 * heading of its own.
 */
const BODY = `# How Much TRX Has Your Wallet Burned on Fees?

Enter any TRON address to see the TRX it burned paying for energy and bandwidth on its recent contract calls, including every USDT transfer it sent.

${buildRequiredWidgetEmbed(FEES_PAID_WIDGET_TYPE_ID)}

## What this check counts

The check adds up the fees on smart contract calls the wallet signed. That covers every TRC-20 transfer, such as sending USDT, and also swaps, approvals, and any other contract interaction. For each call it reads the transaction receipt and totals the TRX burned for energy, the TRX burned for bandwidth, and the energy the wallet already had and spent.

It does not count plain TRX transfers, which use no energy, or calls that another wallet signed on this wallet's behalf.

## Why a USDT transfer burns TRX

Every smart contract call on TRON uses energy. A wallet gets energy by staking TRX or by having another wallet delegate energy to it. When a wallet does not have enough, the network burns TRX from its balance to pay for the missing energy, at a price set by a network parameter.

At the time of writing, a USDT transfer uses about 65,000 energy and the network burns 100 SUN (0.0001 TRX) for each unit a wallet lacks, so a wallet with no energy burns several TRX on every transfer. A transfer to an address whose USDT balance is zero uses considerably more energy, because the network has to create the balance record.

## Failed transactions burn TRX too

A contract call that fails still uses energy up to the point it failed, and the wallet pays for it. A call that runs out of energy uses all of the fee limit it was sent with. The check includes failed calls in its totals for that reason.

## How to check a single transaction

Open the transaction on a TRON block explorer and read its receipt. The energy fee is the TRX burned for energy, the net fee is the TRX burned for bandwidth, and the energy usage figures show how much energy the wallet's own supply covered.

## How to stop burning TRX on fees

A wallet stops burning TRX once it has enough energy before it sends. There are two ways to get it:

- **Stake TRX for energy.** Staked TRX gives energy that refills every day. The [Stake Calculator](/tools/stake-calculator) shows how much TRX to stake for the energy you need, and the [Energy Estimator](/tools/energy-estimator) compares staking with burning.
- **Rent energy.** An energy rental market delegates energy to your wallet for a fee that is usually well below the burn price. It suits a wallet that sends often but does not want to lock up TRX.
`;

/**
 * The page the tools module proposes, in the shape `IPageService.proposePage`
 * accepts. `source` names the module as the actor in the curation queue.
 */
export const FEES_PAID_PAGE_PROPOSAL: IPageProposal & { slug: string } = {
    title: 'TRON Fees Paid Checker: TRX Burned by Any Wallet',
    slug: FEES_PAID_PATH,
    body: BODY,
    description: 'Enter a TRON address to see how much TRX it burned on fees for USDT transfers and other contract calls. No wallet connection or sign-up needed.',
    keywords: [
        'TRON fees paid',
        'TRON fee checker',
        'TRX burned on fees',
        'TRON wallet fee history',
        'USDT TRC20 fees paid',
        'how much TRX have I burned',
        'TRX burned for energy',
        'check TRON fees by address',
        'TRON gas spent',
        'USDT transfer fee history'
    ],
    source: 'tools-module'
};
