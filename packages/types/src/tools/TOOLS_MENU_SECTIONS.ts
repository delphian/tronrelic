/**
 * @fileoverview The section headings the `/tools` landing page groups its cards under.
 *
 * The cards on `/tools` come from the tools module and from several plugins.
 * Each one names its section through `IMenuNode.section`, and the landing
 * page groups cards whose text matches exactly. Keeping the headings here
 * means core and every plugin spell them the same way, so one misspelling
 * cannot split a section in two. Core code imports this constant. A plugin,
 * which may only import types from core, checks its string against
 * `ToolsMenuSection` instead.
 *
 * Sections appear in the order of their lowest-ordered card, so each section
 * owns a band of `order` values: energy and staking 10–19, safety checks
 * 20–29, wallet utilities 30–39, live network activity 40–49, and just for
 * fun 50–59. Energy comes first because energy costs are what most visitors
 * arrive to work out.
 */

/**
 * Heading text for each `/tools` section, keyed by a short name for code.
 */
export const TOOLS_MENU_SECTIONS = {
    energy: 'Energy and staking',
    safety: 'Safety checks',
    wallet: 'Wallet utilities',
    network: 'Live network activity',
    fun: 'Just for fun'
} as const;
