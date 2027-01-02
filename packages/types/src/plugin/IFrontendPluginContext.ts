import type { ComponentType, ReactNode } from 'react';
import type { Socket } from 'socket.io-client';
import type { ISchedulerMonitorProps } from '../scheduler/ISchedulerJobStatus.js';
import type { ISkeletonProps } from '../ui/ISkeletonProps.js';
import type { ISpinnerProps } from '../ui/ISpinnerProps.js';
import type { ISpriteIconProps } from '../ui/ISpriteIconProps.js';
import type { IIconSpriteScopeProps } from '../ui/IIconSpriteScopeProps.js';
import type { ICollectionBrowserProps } from '../ui/ICollectionBrowserProps.js';
import type { IClickHouseTableBrowserProps } from '../ui/IClickHouseTableBrowserProps.js';
import type { ISystemLogsMonitorProps } from '../ui/ISystemLogsMonitorProps.js';
import type { IAiToolSchemaViewProps } from '../ui/IAiToolSchemaViewProps.js';
import type { IContentTranslationsProps } from '../ui/IContentTranslationsProps.js';
import type { IPageBootstrapPanelProps } from '../ui/IPageBootstrapPanelProps.js';
import type { ITranslationStatusBadgesProps } from '../ui/ITranslationStatusBadgesProps.js';
import type { IPanelProps } from '../ui/IPanelProps.js';
import type { ILinkProps } from '../ui/ILinkProps.js';
import type { IFigureListProps } from '../ui/IFigureListProps.js';
import type { IPriceRailProps } from '../ui/IPriceRailProps.js';
import type { ISparklineProps } from '../ui/ISparklineProps.js';
import type { IAdminPageProps } from '../ui/IAdminPageProps.js';
import type { IPaginationProps } from '../ui/IPaginationProps.js';
import type { ITranslator } from '../localization/ITranslator.js';
import type { INumberFormatter } from '../localization/INumberFormatter.js';
import type { IEmbeddedContentProps } from '../ui/IEmbeddedContentProps.js';
import type { IWidgetEmbedPickerClient } from '../widget/IWidgetEmbedPickerClient.js';

/**
 * User state exposed to frontend plugins.
 *
 * Mirrors the backend authorization surface so plugin gating reads the
 * same way on both sides: `isLoggedIn` is the primary gate (any
 * authenticated Better Auth account), `isAdmin` is the role check,
 * `hasPrimaryWallet` is the single wallet check, and `primaryWallet` is
 * the proven primary address. A present wallet is always
 * signature-verified — the wallet store only holds wallets proven by
 * signature — so there is no separate verified/unverified distinction.
 *
 * These flags decide what the UI shows and which requests it bothers to
 * send. They are not access control: the backend gates (`requiresAdmin`,
 * the `isAdmin(req)` predicate) still decide every request.
 *
 * @example
 * ```typescript
 * const { isLoggedIn, hasPrimaryWallet, primaryWallet } = context.useUser();
 *
 * // Primary gate: any signed-in account
 * if (!isLoggedIn) {
 *     return <p>Please sign in to access this feature</p>;
 * }
 *
 * // Wallet-specific gate: requires a proven primary wallet
 * if (!hasPrimaryWallet) {
 *     return <p>Link a TRON wallet to use this feature</p>;
 * }
 * ```
 */
export interface IPluginUserState {
    /**
     * Better Auth account id. Null until the session resolves (anonymous
     * visitors and the pre-hydration window).
     */
    userId: string | null;

    /**
     * Primary gate — true when the visitor has an authenticated Better
     * Auth session (email-OTP / OAuth / passkey). Mirrors the backend
     * `isLoggedIn(req)` predicate. Use this for login-only gating.
     */
    isLoggedIn: boolean;

    /**
     * True when the signed-in account is in the `admin` group. Mirrors the
     * backend `isAdmin(req)` predicate. Check it before calling an admin-only
     * endpoint (`/api/plugins/<id>/system/**`) from a component that renders
     * for every visitor, so non-admins never send a request that can only
     * fail. False for anonymous visitors and before the session resolves.
     */
    isAdmin: boolean;

    /**
     * True when the account has a signature-proven primary wallet.
     * Mirrors the backend `hasPrimaryWallet(req)` predicate. Use this for
     * wallet-gated features — a present wallet is always verified.
     */
    hasPrimaryWallet: boolean;

    /**
     * The proven primary wallet address, or null when none is linked.
     */
    primaryWallet: string | null;

    /**
     * False until the Better Auth session has resolved. Use for loading
     * states before identity is known.
     */
    initialized: boolean;
}

/**
 * UI component library provided to frontend plugins.
 *
 * Contains commonly used UI components that plugins can use without importing
 * from the frontend app directly. This prevents cross-workspace import issues
 * and allows the frontend to evolve component APIs independently.
 */
export interface IUIComponents {
    /** Card container component for grouping related content */
    Card: ComponentType<{
        children?: React.ReactNode;
        tone?: 'default' | 'muted' | 'accent';
        padding?: 'xs' | 'sm' | 'md' | 'lg';
        elevated?: boolean;
        className?: string;
        style?: React.CSSProperties;
    }>;

    /**
     * Panel — one titled section of a data page, drawn as a single card.
     *
     * A header row carries the title, a muted line of context shared by the
     * whole section (`meta`), and any controls (`actions`), then the content
     * follows with no second framed box inside it. Use it instead of a `Card`
     * plus a hand-built heading row, and instead of boxing each figure inside
     * a card, which reads as boxes inside boxes. The panel declares itself as
     * a size container named `panel`, so content inside it can use container
     * queries against the panel's width.
     */
    Panel: ComponentType<IPanelProps>;

    /**
     * EmbeddedContent — a rendered markdown body with its embedded widgets.
     *
     * Pass the HTML the shared markdown renderer stored and the `embeds` the
     * endpoint returned beside it from `IWidgetsService.resolveEmbeds`. Each
     * ` ```widget ` placeholder renders as its widget, on the server, and the
     * HTML around them renders as markup. Use it instead of
     * `dangerouslySetInnerHTML` for any body an author can embed widgets in.
     */
    EmbeddedContent: ComponentType<IEmbeddedContentProps>;

    /**
     * FigureList — figures as statement-style label-and-value rows.
     *
     * Label on the left, value right-aligned in tabular figures on the right,
     * a muted unit after the value, and an optional note under the label. Rows
     * flow into as many columns as the list's width allows. Reach for it when
     * a section has many figures; keep `StatGrid` + `StatTile` for a short
     * headline band of a few figures. Values render exactly as passed.
     */
    FigureList: ComponentType<IFigureListProps>;

    /** Badge component for labels and status indicators */
    Badge: ComponentType<{
        children?: React.ReactNode;
        tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
        /**
         * Padding density; steps the pill around the label and nothing else,
         * because the badge font already sits at the design system's
         * legibility floor. Reach for `sm` or below in a dense list — a
         * sidebar, a table cell, a narrow rail — where the full-size pill
         * takes more width than the word inside it deserves.
         */
        size?: 'xs' | 'sm' | 'md' | 'lg';
        title?: string;
        className?: string;
    }>;

    /** Loading skeleton placeholder component */
    Skeleton: ComponentType<ISkeletonProps>;

    /**
     * Turning busy indicator for work the user started, such as a search or
     * a refresh. A `Button` with `loading` set already shows one in place of
     * its icon, so reach for this only outside a button. Respects the
     * visitor's reduced-motion setting.
     */
    Spinner: ComponentType<ISpinnerProps>;

    /**
     * Wraps content that draws the same few icons many times, such as the
     * rows of a list, and writes each listed icon into the page once. Every
     * `SpriteIcon` inside it that asks for a listed icon then refers to that
     * one copy. Use it where repeated icons would otherwise add many
     * kilobytes of identical markup to the server-rendered page.
     */
    IconSpriteScope: ComponentType<IIconSpriteScopeProps>;

    /**
     * Draws one icon. Inside an `IconSpriteScope` that lists the icon, it is
     * a short reference to the scope's copy. Anywhere else it is drawn in
     * full, so a component using it looks the same wherever it is placed.
     */
    SpriteIcon: ComponentType<ISpriteIconProps>;

    /** Button component for actions */
    Button: ComponentType<{
        children?: React.ReactNode;
        onClick?: () => void;
        disabled?: boolean;
        loading?: boolean;
        variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'warning';
        size?: 'xs' | 'sm' | 'md' | 'lg';
        icon?: React.ReactNode;
        className?: string;
        type?: 'button' | 'submit' | 'reset';
        'aria-label'?: string;
    }>;

    /**
     * CopyButton — one-click "copy to clipboard" affordance.
     *
     * Writes `value` to the system clipboard on click and briefly swaps to a
     * confirmation state (`copiedLabel`) for `resetMs`. Wraps `Button`, so it
     * takes the same `variant`/`size` and defaults to a quiet `ghost`/`sm`
     * treatment. Use instead of hand-rolling `navigator.clipboard` in a plugin
     * (copy a post's text, an address, a code block) — the primitive owns the
     * async-clipboard call, the non-secure-context fallback, the confirmation
     * timing, and `event.stopPropagation()` so it is safe inside a clickable
     * row. Provide `label` for a text+icon button; omit it for icon-only and
     * set `aria-label` so the action is still announced.
     */
    CopyButton: ComponentType<{
        /** String written to the clipboard on click. */
        value: string;
        /** Visible label beside the icon; icon-only when omitted. */
        label?: string;
        /** Label shown during the post-copy confirmation window. */
        copiedLabel?: string;
        /** How long the confirmation state persists, in milliseconds. */
        resetMs?: number;
        /** Accessible label used when no visible `label` is shown. */
        'aria-label'?: string;
        variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'warning';
        size?: 'xs' | 'sm' | 'md' | 'lg';
        disabled?: boolean;
        /** Button `type`; set to `'button'` to avoid submitting an enclosing form. */
        type?: 'button' | 'submit' | 'reset';
        className?: string;
    }>;

    /**
     * IconButton — borderless icon-only button for inline row actions.
     *
     * Use when a bordered `<Button>` with an icon would visually dominate
     * a dense row (table actions, response header copy, etc.). The hover
     * color follows `variant`. `aria-label` is required because no visible
     * text describes the action.
     */
    IconButton: ComponentType<{
        children?: React.ReactNode;
        /**
         * Click handler with full event access. The event parameter is
         * preserved (rather than narrowed to `() => void`) because this
         * primitive is designed for inline row actions where plugin code
         * commonly needs `event.stopPropagation()` to avoid firing an
         * enclosing row's click handler.
         */
        onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
        disabled?: boolean;
        variant?: 'ghost' | 'primary' | 'danger' | 'success';
        size?: 'xs' | 'sm' | 'md' | 'lg';
        className?: string;
        title?: string;
        type?: 'button' | 'submit' | 'reset';
        'aria-label': string;
    }>;

    /**
     * Switch — icon-rendered on/off toggle. Flips `on` state on click; the
     * color + icon reflect current state (right+success when on, left+muted
     * when off). Use for row-level boolean controls (tool enable/disable,
     * feature flag, notification on/off). Carries `role="switch"` +
     * `aria-checked` so assistive tech reads it as a toggle.
     *
     * Name it one of two ways, and the type demands one. `label` draws the
     * text beside the icon, inside the button, so the words never wrap away
     * from the switch and clicking them flips it; `aria-label` is then
     * optional. Without `label` the switch is icon-only and `aria-label` is
     * required. For a switch with a line of guidance under it, use
     * `<Field inline label hint>` around an icon-only switch instead.
     */
    Switch: ComponentType<{
        on: boolean;
        onChange: (next: boolean) => void;
        /**
         * Optional raw click handler. Runs before `onChange`; calling
         * `event.preventDefault()` vetoes the toggle, and
         * `event.stopPropagation()` keeps the click from reaching an
         * enclosing row handler.
         */
        onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
        disabled?: boolean;
        size?: 'xs' | 'sm' | 'md' | 'lg';
        className?: string;
        title?: string;
        type?: 'button' | 'submit' | 'reset';
    } & (
        | {
            /** Visible text beside the icon; it names the switch. */
            label: Exclude<React.ReactNode, null | undefined | boolean>;
            'aria-label'?: string;
        }
        | {
            label?: undefined;
            'aria-label': string;
        }
    )>;

    /**
     * SegmentedControl — the compact segmented toggle row every chart toolbar
     * uses for a time window, metric, chart view, or data source. Use it instead
     * of hand-rolling buttons over the `.segmented-control` class: the primitive
     * owns the active-state ARIA (`aria-pressed`, or `role="tab"` +
     * `aria-selected` under `variant="tablist"`) and arrow-key traversal, which
     * the hand-rolled rows in the dust-tracker and resource-tracker widgets did
     * not have.
     *
     * Fully controlled and presentational — it holds no state and fetches
     * nothing, so it is SSR-safe. Clicking the already-active segment is
     * ignored unless `reselect` is set, so wiring `onChange` straight to a
     * refetch needs no guard of its own. `onSelect` on an individual option
     * covers the mixed group: a metric segment that pins a rotation timer next
     * to a window segment that refetches.
     */
    SegmentedControl: <T extends string = string>(props: {
        /** Segments in display order; also the order arrow keys traverse. */
        options: ReadonlyArray<{
            /** Stable id compared against `value` to derive the active segment. */
            id: T;
            /** Visible content — usually a short label like `24h`. */
            label: React.ReactNode;
            disabled?: boolean;
            /** Accessible name when `label` is an icon or a terse abbreviation. */
            ariaLabel?: string;
            title?: string;
            /** `aria-controls` target id, for `variant="tablist"`. */
            controls?: string;
            /** Per-option side effect, fired after `onChange`. */
            onSelect?: (id: T) => void;
        }>;
        /** Active option id — the caller owns the state. */
        value: T;
        /** Receives the newly selected id before that option's own `onSelect`. */
        onChange?: (id: T) => void;
        /** Accessible name for the group, e.g. `Time window`. */
        label: string;
        /** `group` for a filter/toggle row, `tablist` when segments swap panels. @default 'group' */
        variant?: 'group' | 'tablist';
        /** Disables every segment — use while a fetch it would re-trigger is in flight. */
        disabled?: boolean;
        /** Re-fire callbacks when the active segment is clicked. @default false */
        reselect?: boolean;
        className?: string;
    }) => React.ReactElement | null;

    /** Input component for form fields */
    Input: ComponentType<{
        value?: string;
        onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void;
        onKeyDown?: (e: React.KeyboardEvent) => void;
        placeholder?: string;
        disabled?: boolean;
        required?: boolean;
        variant?: 'default' | 'ghost';
        /** Padding density; `xs` for dense inline filters, `md` for standard forms. */
        size?: 'xs' | 'sm' | 'md' | 'lg';
        /**
         * Marks the value as rejected: danger border and focus ring, plus
         * `aria-invalid`. Structural output is unchanged — still a bare
         * `<input>` — so a control that is a flex item stays one. Pair with
         * `Field` to say *why* it was rejected.
         */
        invalid?: boolean;
        type?: string;
        /**
         * The browser's autofill hint, such as `off` for a secret an admin
         * pastes once, or `new-password`. The core component passes it to the
         * `<input>`; without it a plugin cannot stop a browser offering to
         * fill or save a credential field.
         */
        autoComplete?: string;
        className?: string;
        id?: string;
        name?: string;
        min?: number;
        max?: number;
        step?: number;
        'aria-label'?: string;
        'aria-describedby'?: string;
    }>;

    /**
     * Field — a label, a control, and a message, wired together.
     *
     * Wrap any control (`Input`, `Select`, `Textarea`, or your own) to give it a
     * label and a line of text underneath: standing guidance through `hint`, or
     * the reason the value was refused through `error`. Field owns the ARIA
     * wiring — it clones a single element child to add `aria-describedby`
     * pointing at the message — which is the part hand-rolled validation
     * messages consistently leave out, making the explanation visible on screen
     * but never announced.
     *
     * `error` accepts an array so a value with several faults lists them all and
     * can be fixed in one edit. It does not restyle the control; set `invalid`
     * on the control itself, because a field may carry a message about something
     * other than that control's own value.
     */
    Field: ComponentType<{
        /**
         * The control this field wraps. Required — a field with none is nothing.
         *
         * Pass a single element. Field clones it to set `id`,
         * `aria-describedby`, and `aria-required`, so a custom component here
         * must forward those through to the DOM element it renders; one that
         * accepts only its own named props drops them, and the label then names
         * nothing while the message is referenced by nothing. Nothing on screen
         * reveals it. Give such a control an `aria-label` and pass `htmlFor`
         * instead.
         */
        children: React.ReactNode;
        label?: React.ReactNode;
        /** Standing guidance. Hidden while `error` is set, so only one line ever applies. */
        hint?: React.ReactNode;
        /** Why the value was refused; an array renders one line per problem. */
        error?: string | readonly string[];
        required?: boolean;
        /**
         * Puts the label and the control on one row, with the control at its
         * own width and the hint or error underneath. Use it for a `Switch`,
         * which the default stacked layout stretches into a wide button on a
         * line of its own, far from its label.
         */
        inline?: boolean;
        className?: string;
        /**
         * The id of the element the label should point at. Optional.
         *
         * Field never writes this value onto the control — it names an element
         * you have already decided about, which may be nested inside the child
         * rather than being the child. So whatever id you pass here, put it on
         * that element yourself. Field only ever assigns an id it generated
         * itself, and only to a single-element child that has none.
         *
         * Leave it out for an ordinary single control and Field handles the
         * association on its own. Pass it when children is a fragment, several
         * controls, or a wrapper around them, because there Field cannot tell
         * which element the label belongs to.
         */
        htmlFor?: string;
    }>;

    /**
     * Select — themed dropdown matching the Input treatment (shared input
     * tokens plus a Lucide chevron), wrapping a native `<select>` so keyboard,
     * accessibility, and mobile-picker behavior are preserved. Pass
     * `<option>` / `<optgroup>` children as usual; width is intrinsic by
     * default (sized to the selected option) — pass a `width: 100%` class to
     * fill a container. Use instead of a bare `<select>` so plugin dropdowns
     * match core admin surfaces.
     */
    Select: ComponentType<{
        value?: string;
        onChange?: (e: React.ChangeEvent<HTMLSelectElement>) => void;
        children?: React.ReactNode;
        variant?: 'default' | 'ghost';
        /** Padding density; shares the Input ladder so adjacent controls match. */
        size?: 'xs' | 'sm' | 'md' | 'lg';
        /** Marks the selection as rejected: danger border and `aria-invalid`. Pair with `Field`. */
        invalid?: boolean;
        disabled?: boolean;
        required?: boolean;
        className?: string;
        id?: string;
        name?: string;
        'aria-label'?: string;
        'aria-describedby'?: string;
    }>;

    /**
     * Textarea — themed multiline field matching the Input/Select treatment
     * (shared input tokens plus focus ring), wrapping a native `<textarea>`.
     * Supports standard textarea attributes (`rows`, `placeholder`,
     * `disabled`). Use instead of a bare `<textarea>` so plugin multiline
     * fields match core admin surfaces.
     */
    Textarea: ComponentType<{
        value?: string;
        onChange?: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
        /** Key handler so plugins can wire Ctrl/Cmd+Enter submit, matching Input. */
        onKeyDown?: (e: React.KeyboardEvent) => void;
        placeholder?: string;
        disabled?: boolean;
        required?: boolean;
        variant?: 'default' | 'ghost';
        /** Padding density; shares the Input ladder so adjacent controls match. */
        size?: 'xs' | 'sm' | 'md' | 'lg';
        /** Marks the value as rejected: danger border and `aria-invalid`. Pair with `Field`. */
        invalid?: boolean;
        rows?: number;
        className?: string;
        id?: string;
        name?: string;
        'aria-label'?: string;
        'aria-describedby'?: string;
    }>;

    /** Client-side time rendering component (prevents SSR hydration mismatches) */
    ClientTime: ComponentType<{
        date: Date | string | null | undefined;
        /**
         * `'relative'` ("2m ago") is the right default for a column of
         * closely-spaced events — a table where every row repeats the same
         * date spends its widest column on its least useful value. `'short'`
         * is the compact absolute form. Both have always been implemented;
         * they were missing from this contract, not from the component.
         */
        format?: 'time' | 'datetime' | 'date' | 'relative' | 'short';
        fallback?: string;
    }>;

    /**
     * StatTile — one labelled figure: uppercase label, prominent value, and an
     * optional one-line qualifier under it.
     *
     * Use this for any KPI band, summary strip, or "at a glance" readout rather
     * than hand-rolling label/value markup. The pattern had been rebuilt in
     * roughly twenty places (core modules, the admin console, and most plugins)
     * before it became a primitive; every copy agreed on the design and
     * disagreed on class names and spacing, so the drift only ever showed up
     * visually. The tile also gives themes one handle on the densest
     * information surface the site has.
     *
     * `size` is density, not a different design: `md` for page-level bands,
     * `sm` for compact admin strips. Set `surface={false}` where several tiles
     * already sit inside one card and per-tile chrome would read as nested
     * boxes. Values are rendered exactly as passed — format numbers, units and
     * locale yourself, since those are domain decisions the primitive would
     * only guess at.
     */
    StatTile: ComponentType<{
        /** What the figure measures. Rendered uppercase; pass sentence case. */
        label: React.ReactNode;
        /** The pre-formatted figure. */
        value: React.ReactNode;
        /** One-line qualifier that stops the figure being read out of context. */
        note?: React.ReactNode;
        /** Decorative leading icon beside the label; rendered `aria-hidden`. */
        icon?: React.ReactNode;
        /** Semantic colour applied to the value only. */
        tone?: 'neutral' | 'primary' | 'success' | 'warning' | 'danger';
        /** Density step. */
        size?: 'sm' | 'md';
        /** Whether the tile draws its own background, border and corner. */
        surface?: boolean;
        className?: string;
        style?: React.CSSProperties;
    }>;

    /**
     * StatGrid — auto-fitting grid for a row of `StatTile`s.
     *
     * Ships with the tile because every surface that rebuilt the tile also
     * rebuilt this grid, and bands whose columns collapse at different widths
     * are the visible half of that duplication. Auto-fit against a per-size
     * floor means one band flows from six columns on a wide page to two in a
     * slideout with no breakpoint rules at the call site. Pass the same `size`
     * you pass the tiles inside it.
     */
    StatGrid: ComponentType<{
        children?: React.ReactNode;
        /** Column density; match it to the tiles being laid out. */
        size?: 'sm' | 'md';
        /** Override the auto-fit column floor (e.g. `'180px'`). */
        minColWidth?: string;
        className?: string;
    }>;

    /** Tooltip component for contextual help text */
    Tooltip: ComponentType<{
        content: string;
        children: React.ReactNode;
        placement?: 'top' | 'bottom';
    }>;

    /**
     * TronAddress — the canonical way to render a TRON wallet address. For a
     * smart contract address use `TronContractAddress`.
     *
     * Shows the address as a compact monospace chip (`first 4 … last 4`, full
     * value in a tooltip) followed by a single wrench icon. The wrench opens a
     * menu that copies the address, opens it on Tronscan, forwards it to a
     * public tool page, and, for admins, edits its tags. The wrench is always
     * shown and has no switch, so every address offers the same actions
     * wherever it appears. Use this instead of hand-truncating an address and
     * hand-building a Tronscan anchor so every surface — core and plugin —
     * stays visually and behaviourally identical and only has to be fixed in
     * one place.
     *
     * Renders synchronously from `address`, so it is SSR-safe: pass the address
     * straight from your SSR data. The chip does not resolve labels itself —
     * pass a pre-resolved `label` (from an SSR fetcher) to display a name in
     * place of the truncation.
     */
    TronAddress: ComponentType<{
        /** Full base58check TRON address (`T…`); the value copied and linked. */
        address: string;
        /** Pre-resolved human label shown in place of the truncated address. */
        label?: string;
        className?: string;
    }>;

    /**
     * TronContractAddress — the canonical way to render a smart contract
     * address, as `TronAddress` is for a wallet.
     *
     * The same chip as `TronAddress`, with the same props: truncated monospace
     * address, tag underline, and one wrench whose menu copies the address and
     * holds the tag editor for admins. It differs where a contract differs
     * from a wallet. The menu's Tronscan entry opens the contract page, which
     * shows the code and calls, and the menu offers only tool pages that
     * accept a contract, leaving out wallet-only tools such as the Signature
     * Verifier. It shows no sanctions or freeze warning marker, because it
     * names a contract rather than a party funds are sent to; the USDT
     * contract is itself on Tether's blacklist. When a contract is a party to
     * the transfer or action shown, render it with `TronAddress`, which keeps
     * the marker.
     *
     * Use it for a token contract, a DEX router, or any other contract, such as
     * an observer's `contract_address`. Renders synchronously from `address`,
     * so it is SSR-safe; pass a pre-resolved `label`, such as a token symbol,
     * to show a name instead of the truncation.
     */
    TronContractAddress: ComponentType<{
        /** Full base58check contract address (`T…`); the value copied and linked. */
        address: string;
        /** Pre-resolved human label, such as a token symbol, shown in place of the truncation. */
        label?: string;
        className?: string;
    }>;

    /**
     * TronTransactionId — the canonical way to render a transaction id, as
     * `TronAddress` is for an address.
     *
     * Shows the id as a compact monospace chip (`first 6 … last 6`, full value
     * in a tooltip) followed by a single wrench icon, as on `TronAddress`. The
     * wrench opens a menu that copies the id and opens it on Tronscan. It has
     * no tool entries — tool pages consume an address, none consumes a
     * transaction id — and no tags, since a transaction is a one-off event
     * with nothing to name. The wrench is always shown and has no switch.
     *
     * Use this instead of an icon-only Tronscan anchor. A link labelled by
     * nothing but an out-arrow tells the reader neither which transaction it
     * points at nor that there is an id to copy, and every plugin that built
     * one hardcoded its own explorer URL. The window is wider than the address
     * chip's because 64 hex characters with no prefix need more of each end to
     * stay distinguishable in a list.
     *
     * Renders synchronously from `txId`, so it is SSR-safe: pass the id
     * straight from your SSR data.
     */
    TronTransactionId: ComponentType<{
        /** Full transaction id (64-character hex); the value copied and linked. */
        txId: string;
        className?: string;
    }>;

    /** Icon picker modal component for visual icon selection */
    IconPickerModal: ComponentType<{
        selectedIcon?: string;
        onSelect: (iconName: string) => void;
        onClose: () => void;
    }>;

    /**
     * ConfirmDialog — destructive-action confirmation body mounted inside a
     * `useModal()` modal. Pairs an alert icon with the message and a
     * danger/ghost button pair, tracking its own async spinner across
     * `onConfirm`. The dialog never closes itself — wire `onConfirm` /
     * `onCancel` to `close(modalId)`. Use instead of hand-rolling a confirm
     * modal body so plugin confirmations match core.
     */
    ConfirmDialog: ComponentType<{
        label: string;
        message?: React.ReactNode;
        confirmLabel?: string;
        cancelLabel?: string;
        onConfirm: () => Promise<void> | void;
        onCancel: () => void;
    }>;

    /**
     * Admin account picker — a searchable control for selecting a Better Auth
     * account by name/email. Self-contained: it queries the admin
     * account-search endpoint itself, so a consumer only binds value/onChange.
     * `value` is the selected account id (or null); `onChange` receives the new
     * id, or null when cleared. Admin-gated by that endpoint — use only on admin
     * surfaces. Lets a plugin choose an account (e.g. a bot author) without
     * reimplementing account search.
     */
    AccountPicker: ComponentType<{
        value: string | null;
        onChange: (accountId: string | null) => void;
        disabled?: boolean;
        placeholder?: string;
    }>;

    /**
     * AddressSelector — the canonical control for *choosing* a TRON wallet
     * address, as `TronAddress` is the canonical way to render one.
     *
     * Accepts a pasted or fully-typed address directly, and offers a typeahead
     * over the addresses core tracks in its address tags: partial text matches
     * both address text and tag text, and every suggestion shows its tags, so
     * an operator can pick "the exchange hot wallet" without recognising
     * base58. Self-contained — it queries the suggest endpoint itself, so a
     * consumer binds `value`/`onChange` and nothing else.
     *
     * `onChange` only ever emits a validated base58 address (or `null` when
     * cleared), so a consumer never has to re-validate what it receives.
     *
     * Suggestions are an enhancement, not a dependency: the lookup is
     * login-gated, so for an anonymous visitor the control degrades to a plain
     * input that still validates and accepts a pasted address. Use this instead
     * of an `Input` plus your own base58 regex so every address entry point
     * behaves identically and only has to be fixed in one place.
     */
    AddressSelector: ComponentType<{
        /** Currently-selected address, or null when nothing is chosen. */
        value: string | null;
        /** Fired with the newly-selected address, or null when cleared. */
        onChange: (address: string | null) => void;
        disabled?: boolean;
        placeholder?: string;
        /** Accessible name, for forms whose visible label sits elsewhere. */
        'aria-label'?: string;
        /** Maximum number of suggestions to offer. @default 10 */
        limit?: number;
        /**
         * Id of the control a `<label>` points at. Forwarded to whichever form
         * control the current state renders, which is what lets `ui.Field` put
         * a visible label on this selector: Field generates an id, clones it
         * onto its child, and points its label at it.
         */
        id?: string;
        /** Id of the element describing the control, such as a validation message. */
        'aria-describedby'?: string;
        /** Announces that a value is demanded. Usually set by `ui.Field required`. */
        'aria-required'?: boolean;
    }>;

    /**
     * Table wrapper matching the core `/system/*` admin tables.
     *
     * Compose with `Thead`, `Tbody`, `Tr`, `Th`, `Td` to get the same
     * visual treatment plugins see on the plugins admin page.
     */
    Table: ComponentType<{
        children?: React.ReactNode;
        variant?: 'default' | 'compact';
        /**
         * Pin the header row while the body scrolls. Bounds the wrapper to
         * `--table-sticky-max-height` (70vh by default) and makes it the
         * vertical scroll container — without that bound a sticky header has
         * nothing to stick against. Use on any table long enough to scroll
         * its own column labels out of view.
         */
        stickyHeader?: boolean;
        /**
         * Run the table out to the edges of the `Card` holding it, instead of
         * sitting inside the card's padding with a border of its own.
         *
         * Set this whenever the table is the last thing in a card and fills the
         * card's width. The card already draws the boundary, so a second border
         * a few pixels inside it reads as a seam, and the doubled gutter spends
         * width the columns need on a narrow screen. A heading above the table
         * keeps its own inset, so the card still reads as a titled panel.
         *
         * Leave it off when something follows the table in the same card, since
         * the variant pulls itself down onto the card's bottom edge.
         */
        flush?: boolean;
        /**
         * Stack each row into a labelled entry when the table's own container
         * is at or below this width, instead of scrolling sideways: `tablet` is
         * 1024px, `mobile` is 768px, and `phone` is 480px. Choose `tablet` for a
         * table whose columns do not fit 1024px, `mobile` for one that fits a
         * tablet but not a phone, and `phone` for one in a narrow band, such as
         * one of two side-by-side panels, where `mobile` would already stack it
         * on a desktop. Give each `Td` a `label`, because the header row is
         * hidden while rows are stacked. A stacked entry puts its labelled
         * values side by side, as many to a line as fit, and one to a line at
         * phone width.
         */
        stackAt?: 'tablet' | 'mobile' | 'phone';
        /**
         * Sorting to offer while the rows are stacked, when the header row and
         * its sort buttons are hidden: a column picker and direction toggle
         * shown above the stacked rows. `onSort` follows the headers' rule:
         * the active column flips the direction, any other column switches to
         * it. Has no effect without `stackAt`.
         */
        stackedSort?: {
            columns: ReadonlyArray<{ key: string; label: string }>;
            active: string;
            direction: 'asc' | 'desc';
            onSort(key: string): void;
        };
        className?: string;
        style?: React.CSSProperties;
    }>;

    /** Table header section. */
    Thead: ComponentType<{
        children?: React.ReactNode;
        className?: string;
    }>;

    /** Table body section. */
    Tbody: ComponentType<{
        children?: React.ReactNode;
        className?: string;
    }>;

    /**
     * Table row.
     *
     * `hasError` applies the error surface tone; `isExpanded` renders the
     * row with the muted "details drawer" background used by the plugins
     * admin table for its expanded rows.
     */
    Tr: ComponentType<{
        children?: React.ReactNode;
        hasError?: boolean;
        isExpanded?: boolean;
        onClick?: () => void;
        className?: string;
    }>;

    /**
     * Table header cell.
     *
     * `width="shrink"` sizes the column to content (for fixed-width
     * columns like status badges and action buttons); `width="expand"`
     * forces the column to fill remaining space.
     */
    Th: ComponentType<{
        children?: React.ReactNode;
        width?: 'auto' | 'shrink' | 'expand';
        /**
         * Right-align the column and render it in tabular figures. Set it on
         * the header and every cell beneath for any quantity a reader
         * compares down the column — right alignment lines values up on
         * their least significant digit and tabular figures stop the column
         * jittering. Leave it off for text, addresses, and dates.
         */
        numeric?: boolean;
        colSpan?: number;
        rowSpan?: number;
        className?: string;
    }>;

    /**
     * Table data cell. `muted` dims the text for secondary metadata;
     * `colSpan` spans the cell across multiple columns (used by the
     * expanded details drawer).
     */
    Td: ComponentType<{
        children?: React.ReactNode;
        muted?: boolean;
        /** Mirror the `numeric` set on this column's `Th` — see that prop. */
        numeric?: boolean;
        /**
         * The column name shown with the value while the table's rows are
         * stacked (see `stackAt`). Omit it for a cell that should head the
         * stacked entry, such as the row's identifying value, or for a
         * trailing cell of action buttons.
         */
        label?: string;
        /**
         * How much of a stacked entry's line this field takes when fields sit
         * side by side. Set `'full'` for free text such as an error message,
         * which otherwise wraps into a tall, narrow block, and `2` for a value
         * such as a path that would wrap to three or more lines in one column.
         * Leave it off for short values and for a value that only wraps to two
         * lines, because a wider field can push the entry's last field onto a
         * line of its own. Needs `label`.
         */
        stackSpan?: 2 | 'full';
        colSpan?: number;
        rowSpan?: number;
        className?: string;
    }>;

    /**
     * Link to another page of the site that navigates without a full page
     * load where it is safe to, and falls back to a plain `<a>` where it is
     * not. Pass an href already localized with `context.useLocalizedHref()`;
     * prefetching is off unless `prefetch` is set. See {@link ILinkProps}.
     */
    Link: ComponentType<ILinkProps>;

    /**
     * Page control for a list fetched one page at a time: previous and next
     * buttons and a window of page numbers. Renders nothing when everything
     * fits on one page. Use it instead of drawing page buttons by hand, so
     * every pager on the site looks and behaves the same, including the bare
     * frame it takes on a compact admin page. See {@link IPaginationProps}.
     *
     * @example
     * ```tsx
     * <ui.Pagination total={total} pageSize={25} currentPage={page} onPageChange={setPage} />
     * ```
     */
    Pagination: ComponentType<IPaginationProps>;
}

/**
 * Chart component library provided to frontend plugins.
 *
 * Provides data visualization components for analytics and dashboards.
 */
export interface IChartComponents {
    /** Line chart component for time-series data visualization */
    LineChart: ComponentType<{
        series: Array<{
            id: string;
            label: string;
            data: Array<{ date: string; value: number; max?: number; count?: number }>;
            color?: string;
            fill?: boolean;
            /** Optional aggregate annotation rendered after the label in the legend only (not the tooltip). Lets the legend act as a complete key, e.g. a window total. */
            legendValue?: React.ReactNode;
        }>;
        /** Optional heading rendered above the chart. Lets a caller (e.g. a widget surfacing an operator-set graph title) label the chart without wrapping it in its own header. Omitted renders no title element. */
        title?: string;
        /** Optional controls rendered on the right of the chart's header row, sharing that row with the title. Lets a widget place its window/view toggles on the same line as the title instead of stacking a separate toolbar above the chart. Omitted renders no header actions. */
        actions?: React.ReactNode;
        yAxisFormatter?: (value: number) => string;
        xAxisFormatter?: (value: Date) => string;
        /** Custom formatter for the tooltip's date heading; falls back to xAxisFormatter. Lets the axis keep compact relative labels while the tooltip shows an absolute localized date. */
        tooltipDateFormatter?: (value: Date) => string;
        emptyLabel?: string;
        height?: number;
        className?: string;
        /** Render the legend. Defaults to true. Set false to suppress it (e.g. when a host supplies its own key). */
        showLegend?: boolean;
        /** Fixed minimum date for X-axis (prevents auto-scaling when data is sparse) */
        minDate?: Date;
        /** Fixed maximum date for X-axis (prevents auto-scaling when data is sparse) */
        maxDate?: Date;
        /** Fixed minimum value for Y-axis (overrides auto-calculated minimum) */
        yAxisMin?: number;
        /** Fixed maximum value for Y-axis (overrides auto-calculated maximum) */
        yAxisMax?: number;
    }>;

    /**
     * Grouped column (bar) chart for categorical/time-bucketed totals.
     *
     * Renders one column per series for each shared category, grouped side by
     * side, and supports negative values below a zero baseline. The `mode` prop
     * selects density: `normal` paints axes, legend, and an interactive tooltip;
     * `widget` strips chrome to bars and baseline for a compact widget-zone fit.
     */
    BarChart: ComponentType<{
        series: Array<{
            id: string;
            label: string;
            data: Array<{ date: string; value: number; metadata?: Record<string, unknown> }>;
            color?: string;
            /** Optional aggregate annotation rendered after the label in the legend only (not the tooltip or bar title). Lets the legend act as a complete key, e.g. a window total. */
            legendValue?: React.ReactNode;
        }>;
        /** Optional heading rendered above the chart. Lets a caller (e.g. a widget surfacing an operator-set graph title) label the chart without wrapping it in its own header. Omitted renders no title element. */
        title?: string;
        /** Optional controls rendered on the right of the chart's header row, sharing that row with the title. Lets a widget place its resource/window toggles on the same line as the title instead of stacking a separate toolbar above the chart. Omitted renders no header actions. */
        actions?: React.ReactNode;
        /** Rendering density (default: 'normal') */
        mode?: 'normal' | 'widget';
        /** Chart height in pixels (default: 320 normal, 120 widget) */
        height?: number;
        yAxisFormatter?: (value: number) => string;
        xAxisFormatter?: (value: Date) => string;
        /**
         * Renderer for a hovered bar's `metadata`, appended below the series rows
         * in the tooltip (normal density only — `widget` mode paints no tooltip).
         *
         * Injected rather than hardcoded so the chart stays domain-agnostic: it
         * knows a point may carry metadata, while the caller owns how that
         * metadata reads. A plugin annotating each bucket with a transaction
         * count supplies its own line here; charts that attach no metadata render
         * an unchanged tooltip. Called once per hovered series-point that carries
         * metadata, so the returned node should identify which series it belongs
         * to whenever more than one series is charted.
         */
        tooltipMetadataFormatter?: (metadata: Record<string, unknown>) => React.ReactNode;
        /** Render the legend. Defaults to the mode's behavior (shown in 'normal', hidden in 'widget'); set explicitly to override — e.g. true to show a key in a compact widget. */
        showLegend?: boolean;
        emptyLabel?: string;
        className?: string;
        /** Fixed minimum value for Y-axis (overrides auto-calculated minimum) */
        yAxisMin?: number;
        /** Fixed maximum value for Y-axis (overrides auto-calculated maximum) */
        yAxisMax?: number;
    }>;

    /**
     * PriceRail — listed values and observed values on one horizontal scale.
     *
     * Ticks mark the listed values (a rate card's tiers, say) with the span
     * from cheapest to dearest shaded; markers pin observed values (what
     * buyers paid) to the same axis, each with its own label line. Tick labels
     * that would overlap are dropped from the label row while the tick mark
     * stays, with its value in a tooltip. Unit-agnostic: pass plain numbers and
     * a `formatValue`. Renders server-side with no client state, so it is safe
     * to use straight from SSR data.
     */
    PriceRail: ComponentType<IPriceRailProps>;

    /**
     * Sparkline — a miniature line chart with no axes, labels, or tooltip.
     *
     * Shows the shape of a change beside the figure it belongs to. Its
     * vertical scale is zoomed to the readings, so print the range or the
     * change in text next to it. Fills its container's width, and renders
     * server-side with no client state, so it is safe to use straight from SSR
     * data. Use `LineChart` when a reader needs to read values off the chart.
     */
    Sparkline: ComponentType<ISparklineProps>;
}

/**
 * Serialized menu node consumed by the `SubMenu` layout component.
 *
 * Mirrors the wire shape the menu service emits (`GET /api/menu`) after JSON
 * serialization, so a plugin can pass the namespace tree it fetched via
 * `serverDataFetcher` straight through without remapping. All ids and the
 * `parent` reference are opaque strings.
 */
export interface ISubMenuItem {
    /** Stable node id. */
    _id: string;

    /** Display label for the tab. */
    label: string;

    /** Tab url; also the active-state key when paired with `activeUrl`. */
    url?: string;

    /** Optional lucide-react icon name. */
    icon?: string;

    /** Sort order within the row (ascending). */
    order: number;

    /** Parent node id, or null for a root-level tab. */
    parent?: string | null;

    /** Whether the tab renders; disabled tabs are filtered out. */
    enabled: boolean;

    /** Namespace the node belongs to. */
    namespace?: string;

    /** Group ids that gate visibility (any-of). */
    requiresGroups?: string[];

    /** Whether the node is admin-gated. */
    requiresAdmin?: boolean;

    /** Nested children, when the node is a container. */
    children?: ISubMenuItem[];
}

/**
 * Layout component library provided to frontend plugins.
 *
 * Contains structural layout components for building consistent page layouts.
 * These components provide TypeScript safety, IDE autocomplete, and encapsulated
 * responsive behavior that CSS utility classes cannot offer.
 */
export interface ILayoutComponents {
    /**
     * Page wrapper component with responsive gap spacing.
     *
     * Provides the primary page-level grid layout with design-system consistent gaps.
     * Responsive behavior reduces gap on mobile viewports.
     *
     * @example
     * ```tsx
     * <layout.Page>
     *   <layout.PageHeader title="Dashboard" subtitle="Overview" />
     *   <ui.Card>Content</ui.Card>
     * </layout.Page>
     * ```
     */
    Page: ComponentType<{
        children: React.ReactNode;
        className?: string;
    }>;

    /**
     * Page header component with title and optional subtitle.
     *
     * Renders a semantic header section with consistent typography and spacing.
     * Supports ReactNode for title/subtitle to allow skeleton loading states.
     *
     * @example
     * ```tsx
     * <layout.PageHeader
     *   title="Energy Markets"
     *   subtitle="Compare real-time pricing across platforms"
     * />
     * ```
     */
    PageHeader: ComponentType<{
        title: React.ReactNode;
        subtitle?: React.ReactNode;
        children?: React.ReactNode;
        className?: string;
    }>;

    /**
     * The shell of an admin page: a `Page` holding the header and then the
     * children, one stack gap apart. Use it for every plugin admin page
     * instead of placing `PageHeader`, `SubMenu`, and the panel directly in
     * `Page`, where the wider page gap separates the header from its own
     * tabs, so the page matches every core admin page. See
     * {@link IAdminPageProps}.
     *
     * @example
     * ```tsx
     * <layout.AdminPage title="Dust Tracker" subtitle="Thresholds and delivery">
     *   <layout.SubMenu namespace="dust-tracker" items={tabs} activeUrl={activeUrl} onSelect={selectTab} />
     *   {tab === 'settings' && <SettingsPanel />}
     * </layout.AdminPage>
     * ```
     */
    AdminPage: ComponentType<IAdminPageProps>;

    /**
     * Stack component for vertical or horizontal spacing between children.
     *
     * Provides flexbox-based stacking with configurable gap sizes and direction.
     * Default direction is vertical (column).
     *
     * @example
     * ```tsx
     * <layout.Stack gap="md">
     *   <ui.Card>First</ui.Card>
     *   <ui.Card>Second</ui.Card>
     * </layout.Stack>
     *
     * <layout.Stack direction="horizontal" gap="sm">
     *   <ui.Button>Cancel</ui.Button>
     *   <ui.Button variant="primary">Save</ui.Button>
     * </layout.Stack>
     * ```
     */
    Stack: ComponentType<{
        children: React.ReactNode;
        gap?: 'sm' | 'md' | 'lg';
        direction?: 'vertical' | 'horizontal';
        /**
         * Let a horizontal stack wrap onto further lines when its children do
         * not fit, instead of running past its container. Set it on a row of
         * buttons or controls that has to work on a phone.
         */
        wrap?: boolean;
        className?: string;
    }>;

    /**
     * Grid component for multi-column layouts.
     *
     * Provides CSS grid with configurable column counts and gap sizes.
     * Use columns="responsive" for automatic responsive behavior.
     *
     * @example
     * ```tsx
     * <layout.Grid columns="responsive" gap="md">
     *   <ui.Card>Card 1</ui.Card>
     *   <ui.Card>Card 2</ui.Card>
     *   <ui.Card>Card 3</ui.Card>
     * </layout.Grid>
     * ```
     */
    Grid: ComponentType<{
        children: React.ReactNode;
        columns?: 2 | 3 | 'responsive';
        gap?: 'sm' | 'md' | 'lg';
        className?: string;
    }>;

    /**
     * Section component for grouping related content with spacing.
     *
     * Provides a semantic section wrapper with consistent gap between children.
     *
     * @example
     * ```tsx
     * <layout.Section gap="lg">
     *   <h2>Settings</h2>
     *   <SettingsForm />
     * </layout.Section>
     * ```
     */
    Section: ComponentType<{
        children: React.ReactNode;
        gap?: 'sm' | 'md' | 'lg';
        className?: string;
    }>;

    /**
     * In-page submenu (tab row) backed by the menu service.
     *
     * The recommended way to build a plugin's internal navigation — the row of
     * tabs on a single-page admin surface (e.g. query / history / tools /
     * settings). Register the tabs as leaf nodes in the plugin's own menu
     * namespace (memory-only, caller-set `requiresAdmin`), fetch that namespace
     * tree SSR-first via the plugin `serverDataFetcher`, and render it here.
     * Backing the row with the menu service — instead of a hand-rolled
     * `<button>` array — inherits per-user gating, ordering, live refresh, and
     * lets other plugins contribute tabs into the row.
     *
     * Provide `onSelect` to drive in-page tab state (clicks suppress
     * navigation); omit it for ordinary navigation links. Pair `onSelect` with
     * `activeUrl` to highlight the active tab, since all tabs share one route.
     *
     * @example
     * ```tsx
     * const [tab, setTab] = useState('query');
     * <layout.SubMenu
     *   namespace="ai-assistant"
     *   items={submenuTree}
     *   activeUrl={`/system/plugins/ai-assistant?tab=${tab}`}
     *   onSelect={(item) => setTab(tabKeyFromUrl(item.url))}
     * />
     * ```
     */
    SubMenu: ComponentType<{
        namespace: string;
        items: ISubMenuItem[];
        activeUrl?: string;
        onSelect?: (item: ISubMenuItem) => void;
        ariaLabel?: string;
    }>;
}

/**
 * System component library provided to frontend plugins.
 *
 * Contains system administration and monitoring components that plugins can use
 * for admin interfaces without creating cross-workspace dependencies.
 */
export interface ISystemComponents {
    /**
     * Scheduler Monitor component for displaying and managing scheduled jobs.
     *
     * Provides real-time job status tracking, enable/disable controls, and
     * schedule modification. Supports filtering to show only specific jobs.
     *
     * The component authenticates through the caller's admin session cookie,
     * so it takes no token. Props are declared once in
     * {@link ISchedulerMonitorProps} and imported by the implementation —
     * do not restate the shape inline here.
     *
     * @example
     * ```tsx
     * // Show all jobs
     * <context.system.SchedulerMonitor />
     *
     * // Show only specific jobs
     * <context.system.SchedulerMonitor
     *   jobFilter={['markets:refresh']}
     *   title="Market Jobs"
     *   hideStats
     * />
     * ```
     */
    SchedulerMonitor: ComponentType<ISchedulerMonitorProps>;

    /**
     * MongoDB collection browser, scoped to a collection-name prefix.
     *
     * Lets a plugin admin page offer a Database tab over its own
     * `plugin_<id>_` collections — inspecting sizes and indexes, paging
     * documents, and correcting or removing them — so an operator never
     * leaves the plugin's section to reach a Mongo shell. Filtering is
     * server-side: a scoped caller never receives the wider inventory.
     *
     * Pass `allowEdit={false}` / `allowDelete={false}` where the plugin
     * maintains invariants across collections that a raw write would break.
     *
     * @example
     * ```tsx
     * <context.system.CollectionBrowser
     *   prefix="plugin_my-plugin_"
     *   allowDelete={false}
     * />
     * ```
     */
    CollectionBrowser: ComponentType<ICollectionBrowserProps>;

    /**
     * ClickHouse table browser, scoped to one plugin's tables.
     *
     * Pass `pluginId` — your `manifest.id` — rather than a prefix string. Both
     * stores follow one rule, `plugin_<id>_` with the id kept exactly as the
     * manifest declares it, so the component can derive the prefix from the id
     * and there is no second form to get wrong. Deriving it is still worth
     * doing, because a prefix written out by hand drifts when an identifier
     * changes and the mistake does not announce itself: the browser matches
     * nothing and renders empty rather than reporting an error.
     *
     * Read-only by design — ClickHouse deletes are asynchronous `ALTER TABLE`
     * operations, a poor fit for a point-and-click surface. Set
     * `hideWhenEmpty` when the embedding plugin may store nothing in
     * ClickHouse, so it renders nothing rather than an empty panel.
     *
     * @example
     * ```tsx
     * <context.system.ClickHouseTableBrowser pluginId="my-plugin" hideWhenEmpty />
     * ```
     */
    ClickHouseTableBrowser: ComponentType<IClickHouseTableBrowserProps>;

    /**
     * System log viewer, scoped to one service's entries.
     *
     * Lets a plugin admin page offer a Logs tab over its own log entries, so
     * an operator reads the plugin's errors and warnings without leaving for
     * `/system/logs`. Pass `service` as `plugin:<manifest id>`, which is the
     * service name the injected plugin logger records under. Filtering and
     * level counts run server-side, and the deployment-wide "Clear All Logs"
     * action is removed in scoped mode.
     *
     * @example
     * ```tsx
     * <context.system.SystemLogsMonitor service="plugin:my-plugin" />
     * ```
     */
    SystemLogsMonitor: ComponentType<ISystemLogsMonitorProps>;

    /**
     * Read-only list of an AI tool's input parameters.
     *
     * Lets a plugin admin page that lists its own AI tools show what a model
     * is allowed to pass to each one — name, type, whether it is required,
     * and its description — rendered the same way the `/system/ai-tools`
     * detail panel renders it. Pass the `inputSchema` from the `IAiToolInfo`
     * the registry returned. Renders nothing interactive and fetches nothing.
     *
     * @example
     * ```tsx
     * <context.system.AiToolSchemaView schema={tool.inputSchema} />
     * ```
     */
    AiToolSchemaView: ComponentType<IAiToolSchemaViewProps>;

    /**
     * The core translation editor for one managed content item.
     *
     * Translations of managed content are run by core for every type whose
     * registration sets `translation`, so a plugin owning such a type mounts
     * this editor from its own admin page rather than building one. It lists
     * the languages configured on `/system/localization`, shows the item's
     * translation into each, and edits one at a time with the English beside
     * every field. Only a signed-in admin may save. Pass `renderPreview` to
     * offer a preview of the type's Markdown field.
     *
     * @example
     * ```tsx
     * <context.system.ContentTranslations
     *   typeId="blog:post"
     *   contentId={post.contentId}
     *   title={post.title}
     *   publicPath={`/blog/${post.slug}`}
     *   onClose={() => setTranslating(null)}
     * />
     * ```
     */
    ContentTranslations: ComponentType<IContentTranslationsProps>;

    /**
     * A compact row of one item's translations for an admin list: one badge
     * per live translation, green when published, amber when the English
     * changed, neutral for a draft. Fetch the statuses for the whole list in
     * one request to `/api/admin/content/<typeId>/translation-status?ids=...`
     * and pass each item's entry, or an empty array when it has none.
     *
     * @example
     * ```tsx
     * <context.system.TranslationStatusBadges statuses={statuses?.[post.contentId] ?? []} />
     * ```
     */
    TranslationStatusBadges: ComponentType<ITranslationStatusBadgesProps>;

    /**
     * The Bootstrap panel: one row per default CMS page the plugin offers,
     * with each address's state and a Create button while the address is
     * free. Creating proposes the page for curator review, so visitors see
     * nothing until a curator approves it. The plugin's backend builds the
     * rows with the core `'page-bootstrap'` service, and its admin routes
     * serve them; the panel only draws them and calls `onCreate`.
     *
     * @example
     * ```tsx
     * <context.system.PageBootstrapPanel
     *   rows={rows}
     *   onRowUpdated={replaceRow}
     *   onCreate={async (id) => (await context.api.post(`/plugins/my-plugin/system/bootstrap/${id}`)).page}
     * />
     * ```
     */
    PageBootstrapPanel: ComponentType<IPageBootstrapPanelProps>;
}

/**
 * API client functions provided to frontend plugins.
 *
 * Pre-configured API client that handles authentication, base URL resolution,
 * and common error handling. Plugins use this instead of raw fetch calls.
 */
export interface IApiClient {
    /**
     * Make a GET request to the API.
     *
     * Sends the session cookie and resolves the full URL from the site's
     * runtime configuration. Rejects when no answer arrives within 90 seconds,
     * so a request that hangs cannot block a page's later refreshes. The other
     * methods have no limit, because aborting a write does not undo it.
     *
     * @param path - API path (e.g., '/plugins/whale-alerts/timeseries')
     * @param params - Optional query parameters as key-value pairs
     * @returns Promise that resolves with the parsed JSON response
     */
    get<T = any>(path: string, params?: Record<string, any>): Promise<T>;

    /**
     * Make a POST request to the API.
     *
     * @param path - API path
     * @param body - Request body (will be JSON-stringified)
     * @returns Promise that resolves with the parsed JSON response
     */
    post<T = any>(path: string, body?: any): Promise<T>;

    /**
     * Make a PUT request to the API.
     *
     * @param path - API path
     * @param body - Request body (will be JSON-stringified)
     * @returns Promise that resolves with the parsed JSON response
     */
    put<T = any>(path: string, body?: any): Promise<T>;

    /**
     * Make a DELETE request to the API.
     *
     * @param path - API path
     * @returns Promise that resolves with the parsed JSON response
     */
    delete<T = any>(path: string): Promise<T>;

    /**
     * Make a PATCH request to the API.
     *
     * @param path - API path
     * @param body - Request body (will be JSON-stringified)
     * @returns Promise that resolves with the parsed JSON response
     */
    patch<T = any>(path: string, body?: any): Promise<T>;

    /**
     * Send a POST that the browser delivers even if the page closes or goes
     * to the background straight afterwards.
     *
     * An analytics event fired as the visitor leaves the page, such as a
     * click on a link that opens another app, is often lost when sent with
     * `post`: an unloading page cancels the request, and a phone can suspend
     * a page in the background before the request goes out. This method
     * hands the request to the browser with `navigator.sendBeacon`, or a
     * `keepalive` fetch where that is unavailable, so the browser finishes it
     * on its own. The visitor's cookies are sent with it, as with `post`, so
     * the backend sees the same session and analytics cookie.
     *
     * The response is never read and a failure is never reported, so use it
     * only for an event whose occasional loss is acceptable, never for an
     * action the visitor waits on. Browsers cap a beacon's body at about
     * 64 KB. It does nothing during server rendering.
     *
     * @param path - API path, in the same form `post` takes (e.g.
     *   '/plugins/my-plugin/clicks')
     * @param body - Request body, JSON-stringified as `post` does; the route
     *   reads it as JSON
     */
    beacon(path: string, body: unknown): void;
}

/**
 * WebSocket utilities provided to frontend plugins.
 *
 * Provides access to the Socket.IO client for real-time event subscriptions.
 * Plugins can listen to events and emit custom events without managing
 * connection lifecycle.
 *
 * Helper methods automatically prefix event names with the plugin ID to prevent
 * collisions between plugins while maintaining clean plugin code.
 */
export interface IWebSocketClient {
    /**
     * Socket.IO client instance.
     *
     * Use this to subscribe to events or check connection status. The connection
     * lifecycle is managed by the frontend app, so plugins don't need to handle
     * connect/disconnect logic.
     *
     * For most use cases, prefer the helper methods (on, off, emit, once) which
     * automatically handle plugin-namespaced event names.
     *
     * @example
     * ```typescript
     * // Use helper methods for automatic prefixing
     * websocket.on('large-transfer', handler);
     *
     * // Use raw socket for system events like 'connect'
     * websocket.socket.on('connect', handler);
     * ```
     */
    socket: Socket;

    /**
     * Subscribe to a plugin-namespaced event.
     *
     * Automatically prefixes the event name with the plugin ID to prevent collisions.
     * For example, if your plugin ID is 'whale-alerts' and you call:
     * `websocket.on('large-transfer', handler)`, the actual event listened to
     * will be 'whale-alerts:large-transfer'.
     *
     * @param event - Event name (without plugin prefix)
     * @param handler - Event handler function
     *
     * @example
     * ```typescript
     * useEffect(() => {
     *     const handler = (data) => console.log('Whale transaction:', data);
     *     websocket.on('large-transfer', handler);
     *     return () => websocket.off('large-transfer', handler);
     * }, [websocket]);
     * ```
     */
    on: (event: string, handler: (...args: any[]) => void) => void;

    /**
     * Unsubscribe from a plugin-namespaced event.
     *
     * Must pass the same handler reference used in the `on()` call for proper cleanup.
     * Automatically prefixes the event name with the plugin ID.
     *
     * @param event - Event name (without plugin prefix)
     * @param handler - Event handler function to remove
     */
    off: (event: string, handler: (...args: any[]) => void) => void;

    /**
     * Subscribe to a plugin-namespaced event that fires only once.
     *
     * Automatically prefixes the event name with the plugin ID and removes
     * the listener after the first event is received.
     *
     * @param event - Event name (without plugin prefix)
     * @param handler - Event handler function
     */
    once: (event: string, handler: (...args: any[]) => void) => void;

    /**
     * Subscribe to a plugin room for real-time updates.
     *
     * Sends a subscription request to the backend with a room name and optional
     * subscription parameters. The room name is automatically prefixed with the
     * plugin ID to prevent collisions (e.g., 'whale-alerts' becomes
     * 'plugin:whale-alerts:whale-alerts').
     *
     * @param roomName - Room name to subscribe to (automatically prefixed)
     * @param payload - Optional subscription parameters (e.g., thresholds, filters)
     *
     * @example
     * ```typescript
     * // Subscribe to default room
     * websocket.subscribe('whale-alerts');
     *
     * // Subscribe to specific room with configuration
     * websocket.subscribe('high-value', { minAmount: 1_000_000 });
     *
     * // Subscribe to multiple rooms
     * websocket.subscribe('whale-alerts');
     * websocket.subscribe('medium-value', { minAmount: 100_000 });
     * ```
     */
    subscribe: (roomName: string, payload?: any) => void;

    /**
     * Unsubscribe from a plugin room.
     *
     * Sends an unsubscription request to the backend to leave a room and clean up
     * any server-side state. The room name is automatically prefixed with the plugin
     * ID to match the subscription behavior.
     *
     * @param roomName - Room name to unsubscribe from (automatically prefixed)
     * @param payload - Optional unsubscription parameters
     *
     * @example
     * ```typescript
     * useEffect(() => {
     *     // Subscribe on mount
     *     websocket.subscribe('whale-alerts', { minAmount: 500_000 });
     *
     *     // Unsubscribe on cleanup
     *     return () => {
     *         websocket.unsubscribe('whale-alerts', { minAmount: 500_000 });
     *     };
     * }, [websocket]);
     * ```
     */
    unsubscribe: (roomName: string, payload?: any) => void;

    /**
     * Subscribe to WebSocket connect events.
     *
     * Registers a handler that fires when the WebSocket connection is established
     * or re-established after a disconnect. Useful for resubscribing to rooms or
     * refreshing data after reconnection.
     *
     * @param handler - Function to call when connection is established
     *
     * @example
     * ```typescript
     * useEffect(() => {
     *     const resubscribe = () => {
     *         websocket.emit('whale-alerts', { minAmount: 500_000 });
     *     };
     *     websocket.onConnect(resubscribe);
     *     return () => websocket.offConnect(resubscribe);
     * }, [websocket]);
     * ```
     */
    onConnect: (handler: () => void) => void;

    /**
     * Unsubscribe from WebSocket connect events.
     *
     * Removes a handler previously registered with onConnect. Must pass the same
     * handler reference used in the onConnect call.
     *
     * @param handler - Function to remove from connect event listeners
     */
    offConnect: (handler: () => void) => void;

    /**
     * Check if the WebSocket is currently connected.
     *
     * Useful for displaying connection status in UI or deferring actions
     * until the connection is established.
     *
     * @returns True if connected, false otherwise
     */
    isConnected: () => boolean;
}

/**
 * Frontend plugin context provided to plugin components and pages.
 *
 * Contains UI components, API client, WebSocket access, and utilities that
 * plugins need to build features without importing from the frontend app.
 * This context enables dependency injection similar to the backend plugin system,
 * preventing cross-workspace import issues and allowing independent evolution.
 *
 * Plugins receive this context as a prop to their component and page exports,
 * allowing them to access shared infrastructure without hardcoded dependencies.
 *
 * @example
 * ```typescript
 * export function MyPluginPage({ context }: { context: IFrontendPluginContext }) {
 *     const { ui, charts, api, websocket } = context;
 *
 *     useEffect(() => {
 *         const handler = (data) => console.log(data);
 *         websocket.on('large-transfer', handler);
 *         return () => websocket.off('large-transfer', handler);
 *     }, [websocket]);
 *
 *     return (
 *         <ui.Card>
 *             <charts.LineChart series={[...]} />
 *         </ui.Card>
 *     );
 * }
 * ```
 */
/**
 * The shape a consumer needs an image to come back in, and how hard a
 * requirement that is.
 *
 * This exists because a consumer that needs a fixed ratio — a link-preview card,
 * a header band, a button graphic — used to have no way to say so. It took
 * whatever the user happened to upload and squared it up afterwards on the
 * server, which is a correction applied out of the user's sight, to a picture
 * they were never shown. Stating the shape here lets the picker show the crop
 * before anything is committed, so the person choosing the image decides which
 * part of it survives.
 *
 * Every field is advisory in the same sense as `accept`: a provider that cannot
 * crop ignores the block and returns the file as-is, so a consumer must still
 * cope with an image that does not match.
 */
export interface IImagePickConstraints {
    /**
     * Desired width divided by height — `16 / 9` for a social card, `1` for a
     * square avatar. Omit it to let the user choose the shape themselves.
     */
    aspectRatio?: number;

    /**
     * Pixel width the cropped result should be scaled to. Supply it when the
     * consumer renders at a known size, so the stored file is that size instead
     * of a full-resolution crop the browser shrinks on every page view.
     */
    width?: number;

    /** Pixel height for the scaled result. Usually implied by `width` and `aspectRatio`. */
    height?: number;

    /**
     * How insistent the shape is.
     *
     * `'optional'` (the default) offers cropping and lets the user skip it.
     * `'required'` sends every chosen image through the crop step before it can
     * be returned, which is the setting for a slot where a wrong-shaped image
     * would visibly break the layout. `'off'` hides cropping entirely — use it
     * when the consumer wants the original bytes untouched.
     */
    crop?: 'required' | 'optional' | 'off';
}

/**
 * Options a consumer passes when opening the file picker. All advisory to the
 * active provider — a provider may ignore hints it cannot honor.
 */
export interface IFilePickOptions {
    /**
     * MIME-type hints the picker should prefer/allow (e.g. `['image/*']`).
     * Advisory: the provider uses these to filter its browse view and constrain
     * the upload control, but consumers must still validate the returned file.
     */
    accept?: string[];

    /** Title shown on the picker modal. */
    title?: string;

    /** Whether the picker offers an upload control (default true) or is browse-only. */
    allowUpload?: boolean;

    /**
     * The shape the consumer wants an image in. Only meaningful when the accept
     * hints admit images; a provider ignores it for any other file type.
     */
    image?: IImagePickConstraints;
}

/**
 * A file the user chose through the picker — either newly uploaded or selected
 * from existing storage. `fileId` and `url` are both returned so a consumer can
 * store whichever it needs; both are opaque and must not be parsed or rebuilt.
 */
export interface IFileSelection {
    /** Provider inventory id (opaque). */
    fileId: string;

    /** Browser-safe URL to the file (opaque; may be relative or absolute). */
    url: string;

    /** MIME type the provider reported. */
    mimeType: string;

    /** Original filename, for display. */
    name: string;

    /**
     * Pixel width of the image, when the provider knows it. A consumer that
     * asked for a specific shape can check what it actually got — a provider
     * with no cropping returns the original dimensions, or none at all.
     */
    width?: number;

    /** Pixel height, under the same conditions as `width`. */
    height?: number;
}

/**
 * The concrete picker a files-provider plugin delivers at runtime. Core never
 * implements this — the enabled files provider registers one via
 * {@link IFilePickerClient.registerProvider}. `open` resolves with the user's
 * selection, or `null` when they cancel/dismiss.
 */
export interface IFilePickerProvider {
    /** Id of the delivering provider plugin, for diagnostics/telemetry. */
    providerId: string;

    /** Open the picker UI; resolve the selection, or `null` on cancel. */
    open: (options?: IFilePickOptions) => Promise<IFileSelection | null>;
}

/**
 * Core-owned files client — the standardized "pick a local file to upload OR
 * pick from already-uploaded files" interface. The picker UI itself is
 * provider-delivered: whichever files-provider plugin is enabled registers its
 * own picker (last registration wins), so an operator can disable the default
 * provider and enable an alternative without any consumer change. Consumers
 * depend only on this interface and never reference a provider plugin.
 *
 * When no provider is registered (e.g. the files plugin is disabled),
 * `isAvailable` is `false` and `pick` resolves to `null` — treat files as a
 * capability that can be absent and degrade gracefully.
 *
 * NOTE: this is the frontend picker interface only. A core backend
 * files-module facade (a stable, always-present server-side handle over the
 * `'files'` service registry) is intentionally deferred — backend consumers
 * still reach `IFileService` via `context.services.watch('files')` directly.
 */
export interface IFilePickerClient {
    /**
     * Open the active provider's picker and await the user's choice. Resolves
     * `null` on cancel/dismiss OR when no provider is currently available.
     */
    pick: (options?: IFilePickOptions) => Promise<IFileSelection | null>;

    /** Reactive flag: whether a files provider is currently registered. */
    isAvailable: boolean;

    /**
     * Provider-only: register this frontend as the active picker provider.
     * A provider plugin calls this from its side-effect component on mount and
     * invokes the returned disposer on unmount, so disabling the plugin
     * withdraws the capability automatically. Last registration wins.
     */
    registerProvider: (provider: IFilePickerProvider) => () => void;
}

/**
 * Options a consumer passes when asking the active image-gen provider to make an
 * image. The prompt is the only required field; everything else is advisory and
 * a provider drops knobs it cannot honor.
 */
export interface IImageGenOptions {
    /** Natural-language description of the image to generate. */
    prompt: string;

    /**
     * Reference images the prompt may draw on, instead of generating from
     * nothing. Pass the SAME {@link IFileSelection} objects the file picker or a
     * prior generation yields — the provider reads their opaque `fileId`s, so
     * every reference must already live in the platform file inventory (no
     * external URL is ever fetched).
     *
     * How many you pass changes what the provider does, because "revise this
     * picture" and "build a new picture out of these pictures" are genuinely
     * different requests:
     *
     * - **none** (omitted, `null`, or empty) — prompt-only generation.
     * - **one** — image-to-image edit. The prompt describes the *change* to make
     *   to that image.
     * - **two or more** — composition. The prompt describes a *new* image and
     *   refers to elements of the supplied references ("put the watch from the
     *   first image on the wrist in the second").
     *
     * Providers cap how many references they accept and reject an over-limit
     * call with a message naming the limit, so a consumer offering a
     * multi-reference control must surface that rejection. Order is meaningful:
     * pass them in the order the prompt refers to them.
     *
     * Elements are non-nullable: a control with fixed slots that can be empty
     * drops the empty ones before calling. Core does filter nullish entries at
     * runtime, but that is defense for untyped callers rather than a widening of
     * this contract — a provider is guaranteed a fully populated array.
     */
    referenceImages?: IFileSelection[] | null;

    /**
     * Single reference image.
     *
     * @deprecated Use {@link IImageGenOptions.referenceImages} instead — it
     * covers this case as a one-element list and additionally supports
     * composition from several references. Retained so existing callers keep
     * working: the core seam normalizes this into `referenceImages` before the
     * active provider sees it, and a non-empty `referenceImages` always wins
     * when both are supplied. Core keeps this field populated when exactly one
     * reference survives normalization, so a provider pinned to a types release
     * predating `referenceImages` still receives it. `null` is accepted so a consumer holding
     * `useState<IFileSelection | null>(null)` can pass it through without
     * coercing to `undefined`.
     */
    referenceImage?: IFileSelection | null;

    /**
     * Provider-specific knobs (aspect ratio, style, seed, negative prompt).
     * Advisory: the active provider validates these and drops keys it does not
     * recognize, so a consumer can pass a superset without breaking on a swap.
     */
    providerOptions?: Record<string, unknown>;
}

/**
 * The concrete image generator an image-gen provider plugin delivers at runtime.
 * Core never implements this — the enabled provider registers one via
 * {@link IImageGenClient.registerProvider}. `generate` persists the produced
 * image through the platform file inventory and resolves the SAME
 * {@link IFileSelection} the file picker yields, so a generated image is
 * interchangeable with a picked one. It rejects (never returns null) when
 * generation fails — a safety-filter refusal, rate limit, or provider error —
 * so the consumer can surface the reason.
 */
export interface IImageGenProvider {
    /** Id of the delivering provider plugin, for diagnostics/telemetry. */
    providerId: string;

    /**
     * Whether this provider can compose one image from two or more references.
     * Omitted means no, which is what keeps providers pinned to a types release
     * predating `referenceImages` safe: such a provider reads only the
     * deprecated singular field, which core clears at two or more references, so
     * a composition call would otherwise reach it as a bare prompt and persist
     * an unrelated image instead of failing. Declaring `true` is therefore the
     * opt-in that says "this provider reads `referenceImages`". It is a
     * capability flag, not a limit — a composing provider still enforces its own
     * numeric ceiling, which is model-dependent and rejects over-limit calls
     * with a message naming the limit.
     */
    supportsComposition?: boolean;

    /**
     * Generate an image, persist it, and resolve the saved file selection. The
     * reference count in `options.referenceImages` selects the path: none
     * generates from scratch, one edits that image, several compose a new image
     * from them. The provider rejects when its active generator cannot do the
     * selected operation or when the reference count exceeds its limit.
     *
     * Implementations read `options.referenceImages` only. Core normalizes the
     * deprecated singular `options.referenceImage` into it before calling, so a
     * provider never has to handle both fields. Core additionally mirrors a lone
     * reference back onto the singular field purely so providers pinned to a
     * types release predating `referenceImages` keep working; a provider written
     * against this contract ignores it.
     */
    generate: (options: IImageGenOptions) => Promise<IFileSelection>;
}

/**
 * Core-owned image-generation client — the standardized "type a prompt, get a
 * saved image back as a file selection" seam, modeled exactly on
 * {@link IFilePickerClient}. Core owns this interface; the enabled image-gen
 * provider plugin delivers the concrete generator (last registration wins), so
 * an operator can swap providers without any consumer change. Because
 * `generate` yields an {@link IFileSelection}, a consumer can feed the result
 * straight into the same slot a picked file fills.
 *
 * When no provider is registered, `isAvailable` is `false` and `generate`
 * resolves to `null` — treat image generation as a capability that can be
 * absent and hide the control (falling back to picking/uploading a file).
 */
export interface IImageGenClient {
    /**
     * Generate an image from the prompt and resolve the persisted selection.
     * Resolves `null` when no provider is currently available; rejects when a
     * registered provider fails to generate (the consumer surfaces the reason).
     */
    generate: (options: IImageGenOptions) => Promise<IFileSelection | null>;

    /** Reactive flag: whether an image-gen provider is currently registered. */
    isAvailable: boolean;

    /**
     * Provider-only: register this frontend as the active image-gen provider.
     * A provider plugin calls this from its side-effect component on mount and
     * invokes the returned disposer on unmount, so disabling the plugin
     * withdraws the capability automatically. Last registration wins.
     */
    registerProvider: (provider: IImageGenProvider) => () => void;
}

export interface IFrontendPluginContext {
    /** Plugin identifier used for namespacing events and API routes */
    pluginId: string;

    /** UI component library (Card, Badge, Button, CopyButton, IconButton, Switch, SegmentedControl, Input, Select, Textarea, Field, Skeleton, Spinner, IconSpriteScope, SpriteIcon, StatTile, StatGrid, ClientTime, Tooltip, TronAddress, TronContractAddress, TronTransactionId, AddressSelector, IconPickerModal, ConfirmDialog, Table family, Pagination) */
    ui: IUIComponents;

    /** Layout component library (Page, PageHeader, AdminPage, Stack, Grid, Section, SubMenu) */
    layout: ILayoutComponents;

    /** Chart component library (LineChart, BarChart) */
    charts: IChartComponents;

    /** System component library (SchedulerMonitor) */
    system: ISystemComponents;

    /** API client for making authenticated requests to backend */
    api: IApiClient;

    /** WebSocket client for real-time event subscriptions with auto-prefixing */
    websocket: IWebSocketClient;

    /**
     * Modal control hook for opening and closing modals programmatically.
     *
     * Returns methods to open, close, and manage modal state. Must be called
     * within a component context (similar to React hooks pattern).
     *
     * @example
     * ```typescript
     * const { open: openModal, close: closeModal } = context.useModal();
     * const modalId = openModal({
     *   title: 'Select Icon',
     *   size: 'lg',
     *   content: <IconPickerModal onSelect={handleSelect} onClose={() => closeModal(modalId)} />
     * });
     * ```
     */
    useModal: () => {
        open: (options: {
            title?: string;
            content: React.ReactNode;
            size?: 'sm' | 'md' | 'lg' | 'xl';
            dismissible?: boolean;
            onClose?: () => void;
        }) => string;
        close: (id: string) => void;
        closeAll: () => void;
    };

    /**
     * User state hook for accessing current user identity and wallet information.
     *
     * Returns reactive user state that mirrors the Better Auth session.
     * `isLoggedIn` is the primary gate; `isAdmin` is the role check;
     * `hasPrimaryWallet` and `primaryWallet` are the wallet-specific
     * signals. Must be called within a component
     * context (similar to React hooks pattern).
     *
     * @example
     * ```typescript
     * const { isLoggedIn, hasPrimaryWallet, primaryWallet } = context.useUser();
     *
     * if (!isLoggedIn) {
     *     return <p>Please sign in to access this feature</p>;
     * }
     * if (!hasPrimaryWallet) {
     *     return <p>Link a TRON wallet to use this feature</p>;
     * }
     * ```
     */
    useUser: () => IPluginUserState;

    /**
     * Hook returning a function that opens the site's own sign-in dialog.
     *
     * A feature that only signed-in visitors may use calls this when an
     * anonymous visitor tries it, instead of building a prompt of its own
     * that tells the visitor to find the sign-in button. The dialog is the
     * same one the header's sign-in button opens, so every plugin starts
     * sign-in the same way, and it closes itself once sign-in succeeds; the
     * session then re-renders every control that reads `useUser()`, so the
     * caller has nothing further to do.
     *
     * Pass `message` to say why the dialog appeared, such as "Suggesting a
     * relic requires an account." Omitted opens the plain dialog.
     *
     * Do not pass the returned function straight to an `onClick` prop, because
     * React would call it with the click event as its options. Wrap it:
     * `onClick={() => openSignInDialog({ message })}`.
     *
     * @example
     * ```typescript
     * const openSignInDialog = context.useSignInDialog();
     * const { isLoggedIn } = context.useUser();
     *
     * const onSuggest = () => {
     *     if (!isLoggedIn) {
     *         openSignInDialog({ message: 'Suggesting a relic requires an account. Sign in or create one to continue.' });
     *         return;
     *     }
     *     // ...
     * };
     * ```
     */
    useSignInDialog: () => (options?: { message?: string }) => void;

    /**
     * Toast notification hook for displaying temporary notification messages.
     *
     * Returns methods to push and dismiss toast notifications. Must be called
     * within a component context (similar to React hooks pattern).
     *
     * Set `titleHref` to send the reader to the page that shows the event in
     * full, and pass rendered content as the `description` when a value has a
     * component of its own — an address belongs in `ui.TronAddress` here just
     * as it does in a table.
     *
     * @example
     * ```typescript
     * const { push } = context.useToast();
     * push({
     *     tone: 'warning',
     *     title: 'Whale transfer detected',
     *     titleHref: '/tools/whales',
     *     description: <ui.TronAddress address={transfer.fromAddress} />,
     *     duration: 7000
     * });
     * ```
     */
    useToast: () => {
        push: (toast: {
            id?: string;
            tone?: 'info' | 'success' | 'warning' | 'danger';
            title: string;
            /**
             * Destination the title links to, for a toast whose subject has a
             * page of its own. Core renders the anchor, so every linked toast
             * title looks the same wherever it was pushed from.
             */
            titleHref?: string;
            /**
             * Secondary content. Accepts rendered output rather than only a
             * string, so a value keeps the component the rest of the interface
             * shows it with instead of being flattened to text for the toast.
             */
            description?: ReactNode;
            duration?: number;
            actionLabel?: string;
            onAction?: () => void;
        }) => string;
        dismiss: (id: string) => void;
    };

    /**
     * File picker hook — the standardized way to let a user pick a local file to
     * upload OR choose from already-uploaded files. The picker UI is delivered by
     * the enabled files-provider plugin (see {@link IFilePickerClient}); consumers
     * call `pick()` and store the returned selection, never touching a provider's
     * endpoints. `isAvailable` is reactive, so a consumer can hide its "choose
     * file" control when no provider is enabled and fall back (e.g. a URL field).
     * Must be called within a component context (React hooks pattern).
     *
     * @example
     * ```typescript
     * const { pick, isAvailable } = context.useFilePicker();
     * const onChoose = async () => {
     *     const file = await pick({ accept: ['image/*'], title: 'Choose image' });
     *     if (file) setImageUrl(file.url);
     * };
     * ```
     */
    useFilePicker: () => IFilePickerClient;

    /**
     * Insert widget hook for a markdown editor. `pick()` opens the core dialog
     * that lists every embeddable widget type with its settings form, and
     * resolves with the ` ```widget ` block to insert at the cursor, or null
     * when the author cancels. The dialog lists types from an admin endpoint,
     * so use it on admin pages. Must be called within a component context.
     *
     * @example
     * ```typescript
     * const { pick } = context.useWidgetEmbedPicker();
     * const onInsert = async () => {
     *     const block = await pick();
     *     if (block) insertAtCursor(block);
     * };
     * ```
     */
    useWidgetEmbedPicker: () => IWidgetEmbedPickerClient;

    /**
     * Image-generation hook — the standardized "type a prompt, get a saved image
     * back" seam. The concrete generator is delivered by the enabled image-gen
     * provider plugin (see {@link IImageGenClient}); consumers call `generate()`
     * and receive an {@link IFileSelection} identical in shape to a picked file,
     * so the result drops into the same slot. `isAvailable` is reactive, so a
     * consumer hides its "generate" control when no provider is enabled and falls
     * back to picking/uploading. Must be called within a component context
     * (React hooks pattern).
     *
     * @example
     * ```typescript
     * const { generate, isAvailable } = context.useImageGen();
     * const onGenerate = async () => {
     *     const image = await generate({ prompt: 'a neon TRON dashboard' });
     *     if (image) setImageUrl(image.url);
     * };
     * ```
     */
    useImageGen: () => IImageGenClient;

    /**
     * Translation hook — renders the plugin's interface text in the language
     * of the current page. Keys are scoped to this plugin automatically, so two
     * plugins can both use `title` without colliding. On an English page `t`
     * returns the English text passed to it; on a translated page it returns
     * the stored translation, or the English text when none exists yet. The
     * same lookup runs during server rendering and in the browser, so the
     * first client render matches the server HTML. Translations are managed on
     * `/system/localization`. Must be called within a component context
     * (React hooks pattern).
     *
     * @example
     * ```typescript
     * const { t } = context.useTranslation();
     * return <layout.PageHeader title={t('page.title', 'Energy Markets')} />;
     * ```
     */
    useTranslation: () => ITranslator;

    /**
     * Link localization hook — returns a function that points an on-site
     * link at the current page's language. Without it, a link on a translated
     * page such as `/zh/resource-markets` sends the visitor back to the
     * English site. The returned function adds the language prefix only when
     * the target route is published in that language, keeps any query string
     * or fragment, and returns English-page links and off-site links
     * unchanged, so it is safe to call on every link. The server and the
     * browser read the same localization data, so both render the same
     * `href`. Must be called within a component context (React hooks
     * pattern).
     *
     * @example
     * ```typescript
     * const localize = context.useLocalizedHref();
     * return <a href={localize('/resource-markets/catfee')}>CatFee</a>;
     * ```
     */
    useLocalizedHref: () => (href: string) => string;

    /**
     * Number formatting hook — writes figures with the digit grouping and
     * decimal mark of a language, so a reader of a comma-decimal language
     * such as Vietnamese does not read "1,234" as about 1.2. With no argument
     * the formatter follows the current page's language. Pass `'en'` to keep
     * figures in English on a page whose other figures are not yet formatted
     * through this hook, because a page that mixes the two styles is harder to
     * read than one in English throughout. The server and the browser bind the
     * same language, so the first client render matches the server HTML. Use
     * the `id` style for block heights, timestamps, and other values a reader
     * may copy. Must be called within a component context (React hooks
     * pattern).
     *
     * @example
     * ```typescript
     * const { format } = context.useNumberFormat();
     * return <span>{format(energy, { style: 'integer' })} energy</span>;
     * ```
     */
    useNumberFormat: (language?: string) => INumberFormatter;
}
