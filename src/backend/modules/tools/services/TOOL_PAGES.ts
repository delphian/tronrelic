/**
 * @fileoverview The public tool pages this module serves, in one list.
 *
 * The Tools menu and the sitemap both read this list, so a tool added here gets
 * its menu entry and its sitemap entry together, and a tool removed here leaves
 * both. Each `url` must either match a route under
 * `src/frontend/app/[lang]/(site)/(core)/tools/`, or belong to a CMS page the
 * module offers on its Bootstrap tab and be marked `cmsPage`.
 *
 * Each tool names the `/tools` landing page section it belongs to, and its
 * `order` falls inside that section's band (see `TOOLS_MENU_SECTIONS`), so
 * plugin cards can slot in between core ones. Every icon is a different
 * shape from every other card on the page, so the cards stay apart at a
 * glance.
 */

import { TOOLS_MENU_SECTIONS, type ToolsMenuSection } from '@/types';

/** One tool page: its menu entry and the address it is served at. */
interface IToolPage {
    /** Menu label, also the card title on the `/tools` landing page. */
    label: string;
    /** Root-relative address of the tool's page. */
    url: string;
    /** Lucide icon name for the menu entry. */
    icon: string;
    /** Sort position among the Tools menu's children, inside its section's band. */
    order: number;
    /** Heading the tool's card is grouped under on the `/tools` landing page. */
    section: ToolsMenuSection;
    /** One-sentence summary shown on the menu entry and the landing page card. */
    description: string;
    /**
     * True when no route in code serves the address and a CMS page owns it.
     * The pages module lists a published CMS page in the sitemap under its
     * current address, so the module leaves these out of its own entries; an
     * address with no page yet answers 404 and must not be listed.
     */
    cmsPage?: boolean;
}

/** Address of the Tools category landing page, derived by the menu from the container's label. */
export const TOOLS_CATEGORY_PATH = '/tools';

/** Every tool page, in menu order. */
export const TOOL_PAGES: ReadonlyArray<IToolPage> = [
    { label: 'Energy Estimator', url: '/tools/energy-estimator', icon: 'Zap', order: 10, section: TOOLS_MENU_SECTIONS.energy, description: 'Estimate how much energy your smart contract calls need each day, and compare staking TRX for it with burning TRX to pay the fees.', cmsPage: true },
    { label: 'Stake Calculator', url: '/tools/stake-calculator', icon: 'Calculator', order: 12, section: TOOLS_MENU_SECTIONS.energy, description: 'See how much energy and bandwidth a TRX stake gives you, or how much TRX to stake for the energy you need, at live network rates.', cmsPage: true },
    { label: 'Staking Rewards', url: '/tools/staking-rewards', icon: 'PiggyBank', order: 14, section: TOOLS_MENU_SECTIONS.energy, description: 'Estimate the TRX you earn each year by voting with staked TRX, and compare every Super Representative by commission and reward rate.', cmsPage: true },
    { label: 'Fees Paid', url: '/tools/fees-paid', icon: 'Flame', order: 15, section: TOOLS_MENU_SECTIONS.energy, description: 'See how much TRX a TRON wallet burned on fees for its recent USDT transfers and other contract calls, and how much energy it was short.', cmsPage: true },
    { label: 'Counterparty Check', url: '/tools/counterparty-check', icon: 'ShieldCheck', order: 20, section: TOOLS_MENU_SECTIONS.safety, description: 'Check a TRON address before you send money to it or receive money from it: risk tags, account age and control, and exposure to flagged wallets.', cmsPage: true },
    { label: 'Approval Checker', url: '/tools/approval-checker', icon: 'LockOpen', order: 22, section: TOOLS_MENU_SECTIONS.safety, description: 'Scan a TRON wallet\'s recent TRC20 token approvals for unlimited allowances, and see which contracts can spend its tokens.', cmsPage: true },
    { label: 'Address Origins', url: '/tools/address-origins', icon: 'GitBranch', order: 24, section: TOOLS_MENU_SECTIONS.safety, description: 'Trace a TRON wallet back through the accounts that activated it to find where it came from, and spot ancestors shared by several wallets.', cmsPage: true },
    { label: 'Address Generator', url: '/tools/address-generator', icon: 'KeyRound', order: 30, section: TOOLS_MENU_SECTIONS.wallet, description: 'Create a new TRON wallet with a recovery phrase, or search for a vanity address. Everything runs in your browser, so keys never leave your device.', cmsPage: true },
    { label: 'Address Converter', url: '/tools/address-converter', icon: 'ArrowLeftRight', order: 32, section: TOOLS_MENU_SECTIONS.wallet, description: 'Convert a TRON address between its Base58 form (starting with T) and its hex form (starting with 41).', cmsPage: true },
    { label: 'Signature Verifier', url: '/tools/signature-verifier', icon: 'Signature', order: 34, section: TOOLS_MENU_SECTIONS.wallet, description: 'Check whether a TRON wallet signed a message, to confirm who controls an address. A link carrying the wallet, message, and signature verifies on load.', cmsPage: true },
    { label: 'Timestamp Converter', url: '/tools/timestamp-converter', icon: 'Clock', order: 36, section: TOOLS_MENU_SECTIONS.wallet, description: 'Convert between Unix timestamps, calendar dates, and TRON block numbers, in either direction.', cmsPage: true }
];
