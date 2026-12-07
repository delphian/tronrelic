/**
 * @fileoverview Forward targets for the address chip's tools dropdown.
 *
 * The address chip lets a user hand an address off to a public tool page that
 * can act on it. Only tools that actually consume a single address belong here
 * (converting it, checking its approvals, tracing its origin, verifying a
 * signature by it, checking it before paying it, adding up the fees it paid) —
 * calculators and the timestamp converter take no address and are deliberately
 * excluded, so the menu never offers a dead end.
 *
 * Wallets and contracts get separate lists because most of those tools only
 * make sense for a wallet. A contract never signs a message or a contract
 * call, so it has no signature to verify and paid no fees of its own. It
 * holds no token approvals worth auditing, and it is created by a deployment
 * rather than an activating transfer, so Address Origins has no chain to climb.
 *
 * The list is co-located with the component rather than pulled from the tools
 * module because a `components/ui/` primitive must not depend upward on a
 * domain module, and there is no iterable tool registry to read (the tools'
 * `IToolDescriptor` is unused dead code). These are the tools' default
 * addresses. Each belongs to a CMS page whose embedded tool widget reads the
 * `?address=` value, so a link answers 404 until that page is approved and
 * follows the page's redirect if an admin moves it. Adding a new
 * address-consuming tool means adding one row here plus the `?address=`
 * pre-fill in that tool's widget.
 */

/**
 * The query parameter every forwardable tool reads to pre-fill an incoming
 * address. Standardized here so the chip and the receiving pages share one
 * contract; a receiver that reads a different name (signature-verifier's
 * historical `?wallet=`) accepts this as an alias.
 */
export const TOOL_ADDRESS_PARAM = 'address';

/**
 * One selectable forward target.
 */
export interface IForwardableTool {
    /** URL slug under `/tools/`. */
    slug: string;
    /** Menu label shown to the user. */
    label: string;
}

/**
 * Address-consuming public tool pages offered for a wallet, in menu order.
 * Kept small and explicit on purpose — see the file overview for why
 * calculators are excluded.
 */
export const FORWARDABLE_TOOLS: readonly IForwardableTool[] = [
    { slug: 'address-converter', label: 'Address Converter' },
    { slug: 'address-origins', label: 'Address Origins' },
    { slug: 'approval-checker', label: 'Approval Checker' },
    { slug: 'counterparty-check', label: 'Counterparty Check' },
    { slug: 'fees-paid', label: 'Fees Paid' },
    { slug: 'signature-verifier', label: 'Signature Verifier' }
] as const;

/**
 * Tool pages offered for a smart contract address. The converter applies, and
 * so does the counterparty check, which grades sending to a contract on its
 * own; the file overview explains why the other wallet tools are left out.
 * Add a row here when a tool page gains contract support, such as a contract
 * inspector.
 */
export const CONTRACT_FORWARDABLE_TOOLS: readonly IForwardableTool[] = [
    { slug: 'address-converter', label: 'Address Converter' },
    { slug: 'counterparty-check', label: 'Counterparty Check' }
] as const;

/**
 * Build the deep link that opens a tool page with the address pre-filled, why:
 * the chip should not know how each tool spells its route — it only knows the
 * shared `?address=` contract. Encoding guards against any unexpected
 * characters in the value.
 *
 * @param slug - Target tool slug from {@link FORWARDABLE_TOOLS}.
 * @param address - Full address to forward; becomes the `?address=` value.
 * @returns The relative URL (`/tools/<slug>?address=<encoded>`).
 */
export function buildToolForwardUrl(slug: string, address: string): string {
    return `/tools/${slug}?${TOOL_ADDRESS_PARAM}=${encodeURIComponent(address)}`;
}
