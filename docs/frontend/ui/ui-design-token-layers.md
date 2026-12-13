# Design Tokens

TronRelic's design tokens are CSS variables that name design decisions (colors, spacing, typography, radii, shadows). They come in three layers: foundation scales at the bottom, the consumable surface in the middle, and component code on top.

## Why This Matters

Hardcoded values fragment the UI and make theming impossible. Layering gives a single source of truth at each level: change one Layer 2 token and every component using it updates, and a theme is a remap rather than a rewrite. Breaking the layering leaves token names that no longer describe their values, themes that do not reach every component, and breakpoints that redefine what "medium" means.

## The Rule

**Component code references Layer 2. Layer 1 is composition input.**

That is the whole consumption rule. There is no ranking to memorize and no second numbering scheme — if a token is declared in `semantic-tokens.scss`, component CSS may use it; if it is declared in `primitives.scss`, component CSS may not.

## The Three Layers

### Layer 1 — Foundation Scales (`primitives.scss`)

Three scales and nothing else: `--spacing-1…16`, `--radius-1…6`, `--font-size-xxs…3xl`. Each exists solely to be composed into a Layer 2 token. Component code never picks a rung off these ladders.

The spacing and type scales are in rem, so both follow the root font size. `globals.scss` sets that size on `<html>` from the Layer 2 token `--font-size-root`, which is 93.75%: 15px at the browser's usual 16px default, and larger for a visitor who has enlarged their browser font. Changing that one token resizes all text and spacing together. Radii, control heights, icons, avatars, and max-widths are in px and do not follow it.

### Layer 2 — Consumable Surface (`semantic-tokens.scss`)

Everything component code may reference. Naming here is **deliberately mixed**: `--color-primary` and `--card-padding-md` describe use cases, `--gap-md` and `--shadow-sm` describe values, and all four belong because all four are endpoints.

The boundary between Layer 1 and Layer 2 is **input versus endpoint**, not primitive-name versus semantic-name. `--shadow-sm` reads like a primitive but nothing composes from it, so it is Layer 2. `--spacing-7` is an input to `--gap-md`, so it is Layer 1.

Prefer the use-case name when one fits — `--card-padding-md` inside a card rather than `--gap-md` — because it carries intent and gives a theme a narrower handle. **This is guidance, not a rule.** The value-named scales exist precisely for what use-case names do not cover, and reaching for one is not a violation.

### Layer 3 — Component Code (`.module.scss`, `globals.scss` utilities)

Where tokens meet markup. Component CSS Modules consume Layer 2; `globals.scss` defines the small set of global utility classes (`.text-muted`, `.chip`, `.alert`, etc.).

If no Layer 2 token fits, **add one** — don't reach into Layer 1.

## Layer 2 Composition Rules

Layer 2 tokens must derive from theme-controlled tokens. Literal values short-circuit the cascade — a theme override of `--color-primary` cannot reach surfaces whose tokens bake in literal blue.

**No literals in themable Layer 2 tokens.** Any semantic token a theme is expected to override — colors, gradients, shadows tinted by brand — must compose from `--color-primary` (or sibling brand tokens) via `var()`, the alpha ladder, or `color-mix()`. Literal `rgba(…)` and hex values survive in `semantic-tokens.scss` only on tokens that should *not* theme: status base colors (`--color-danger: #ff6f7d` is the source of truth), dark backdrop primitives, fully neutral whites/blacks.

**No half-derived tokens.** A token that mixes `var(--color-primary)` with a literal stop (e.g., `linear-gradient(135deg, var(--color-primary), #6da3ff)`) themes the derived half and freezes the literal half. The result is a visible color shear when the theme remaps primary. Derive every stop from theme-controlled values; use `color-mix(in srgb, var(--color-primary) 70%, white)` for a lighter variant.

**No duplicate token names across layers.** Defining the same token in both `primitives.scss` and `semantic-tokens.scss` creates dead code — the later file wins the cascade silently. Endpoints belong in Layer 2; composition inputs in Layer 1. A token name may appear only once in the source tree.

### Alpha Ladder

Brand-tinted overlays — focus rings, hover washes, badge backgrounds, gradient stops — consume `--color-primary` at fixed opacities. Express the ladder once in Layer 2; downstream consumers reference it:

```scss
--color-primary-alpha-10: color-mix(in srgb, var(--color-primary) 10%, transparent);
--color-primary-alpha-15: color-mix(in srgb, var(--color-primary) 15%, transparent);
--color-primary-alpha-18: color-mix(in srgb, var(--color-primary) 18%, transparent);
--color-primary-alpha-30: color-mix(in srgb, var(--color-primary) 30%, transparent);
--color-primary-alpha-38: color-mix(in srgb, var(--color-primary) 38%, transparent);
--color-primary-alpha-70: color-mix(in srgb, var(--color-primary) 70%, transparent);
```

The same pattern applies to `--color-success-alpha-*`, `--color-danger-alpha-*`, and `--color-warning-alpha-*`, but those ladders do not hold the same steps as primary. Each colour carries only the opacities its own surfaces asked for — success at 18 and 45, warning at 15 and 40, danger at 18, 30, 50, 60, and 90 — so read `semantic-tokens.scss` before assuming a step exists rather than reasoning across from the primary list above. Adding a new alpha step is a Layer 2 edit, not a per-call decision.

### color-mix() for Theme-Aware Variants

When a token needs a variant of a brand color and no alpha-ladder entry fits, derive it inline:

```scss
/* Lighter primary for gradient sheen */
--button-primary-background: linear-gradient(135deg, var(--color-primary), color-mix(in srgb, var(--color-primary) 70%, white));

/* Primary at 25% opacity for colored drop-shadow */
--button-primary-shadow: 0 20px 36px color-mix(in srgb, var(--color-primary) 25%, transparent);
```

Prefer `color-mix()` over a hand-computed rgba value, whose RGB triple is disconnected from `--color-primary` and so stops following the theme.

### Text-Contrast Companions

Brand colors that appear as solid surfaces (primary, future on-secondary) pair with a `--color-on-X` token for the text/icon color drawn on top. Themes override `--color-on-X` whenever their brand value's luminance crosses the contrast threshold — a dark primary needs light on-primary, a light primary needs dark.

This is distinct from `--color-X-text`, which is calibrated for text on `--color-X-alpha-*` washes, not on solid X. `--color-danger-text: #ffc1c8` reads correctly on the muted danger overlay; the same token would fail contrast against solid `--color-danger`. Two different concerns, two different tokens.

```scss
--color-on-primary: #0b1020;        /* dark text on default light-blue primary */
--button-primary-color: var(--color-on-primary);
```

Add `--color-on-X` for additional brand colors only when a real surface needs one — preemptive tokens accumulate unused.

### Intentional Literal Exceptions

Three categories of literal colors are legitimate and should *not* be forced through the token system:

1. **Functional fixed colors.** QR-code backgrounds (`#ffffff`), barcode foregrounds — colors required for the artifact to be scanned or read by external systems. Themes must not change them.
2. **Data-visualization palettes.** Heatmap green→red gradients, chart series colors that encode data semantics rather than brand identity. The mapping is part of the data, not the theme.
3. **Plugin-local design tokens.** A plugin with its own bounded palette (five-elements colors, ranking medal hues) should declare them as plugin-local CSS variables on the component (`--bazi-element-wood`, `--leaderboard-medal-gold`) and consume through `var()`. The plugin owns its design tokens; the core theme system does not try to override them.

Declare the intent in a comment so the next audit reads it as deliberate, not as a missed leak.

## Size-Variant Convention

Component-scoped semantic tokens that vary by density use the `xs | sm | md | lg` suffix uniformly. Buttons expose `--button-padding-xs/sm/md/lg`, `--button-font-size-xs/sm/md/lg`, `--button-height-xs/sm/md/lg`. Cards expose `--card-padding-xs/sm/md/lg`. Inputs expose `--input-padding-xs/sm/md/lg` and `--input-font-size-xs/sm/md/lg`, both shared by `<Input>`, `<Textarea>`, and `<Select>`. Badges expose `--badge-padding-xs/sm/md/lg`. The unsuffixed button and input names (`--button-height`, `--button-padding`, `--button-font-size`, `--input-padding`, `--input-font-size`) are not aliases: each names the step a control takes when its caller passes no `size`, which the density setting selects, as described under [Density](#density). `--badge-padding` alone survives as a deprecated alias for `-md`; prefer the `<Badge>` `size` prop. When adding a new component-scoped density, extend the same four-step ladder rather than inventing a parallel scale — callers then pick the step that matches the visual weight they need, and responsive rules swap tokens instead of redefining them.

`xs` derives from `sm` at half scale, expressed as `calc(… * 0.5)` off the same primitive so the relationship survives a change to the scale underneath. Halving stops where a value has a functional floor rather than an aesthetic one: `--button-height-xs` holds at 24px because half of `sm` is a 17px target, under the WCAG 2.2 SC 2.5.8 minimum, and `--button-font-size-xs` and `--input-font-size-xs` both hold at 0.72rem because half of `sm` is unreadable. A ladder step is a design decision, not arithmetic.

**A family only ladders the dimensions that actually vary.** Badge padding steps but badge font size does not, because `--badge-font-size` already sits at that same 0.72rem floor — a font ladder there would be four names for one value, which reads as a real choice and is not. Ask what a step changes before adding it, and leave out the dimension that has nowhere left to go.

## Token Immutability — Components Select, Tokens Don't Redefine

A token's value never changes based on breakpoint or context. Rules switch *which token they reference* instead of redefining what tokens mean. The density-relative tokens described under [Density](#density) are the one exception.

```scss
/* CORRECT — the rule selects a different token at the narrow breakpoint */
.table th,
.table td {
    padding: var(--table-cell-padding);
}

@media (max-width: $breakpoint-mobile) {
    .table th,
    .table td {
        padding: var(--table-cell-padding-compact);
    }
}
```

```scss
/* WRONG — redefines what the token means */
:root {
    --table-cell-padding: 0.85rem 1.1rem;
}
@media (max-width: $breakpoint-mobile) {
    :root {
        --table-cell-padding: 0.4rem 0.5rem;  /* the name now describes nothing */
    }
}
```

Why this matters: when `--table-cell-padding` always means the same value, the name stays honest and developers can trust it. The moment tokens redefine across breakpoints, the name describes nothing and debugging requires checking definitions at every viewport.

**Reference implementation:** `src/frontend/app/globals.scss` — the mobile block selects `--table-cell-padding-compact` rather than redefining `--table-cell-padding`.

Immutability governs how a rule *picks* a token; it does not oblige a component to pick by breakpoint at all. Where density is a `size` or `padding` prop, the caller owns the choice and the component holds it at every width — `<Card>` works this way deliberately, so a surface that wants a tighter card asks for `padding="xs"` instead of inheriting a step-down it cannot see. Reach for a responsive rule when the *component* must adapt to its own space, and prefer `@container` over `@media` when you do (see [ui-responsive-design.md](./ui-responsive-design.md)).

## Density

Density is how tightly a region of the interface is packed. A public page and an admin form want different answers, and without a setting each admin page has to shrink its own gaps, cards, and controls by hand. Set it by putting `data-density` on an element: `compact` (0.75), `cozy` (0.875), `default` (1), or `roomy` (1.125). The root layout stamps the site default on `<html>`, and `<RouteDensity>`, which renders the page's `<main>` element, stamps `compact` on it for every page under `/system`, so every admin page, core or plugin, is compact without asking for it. The attribute sits on `<main>` itself because `<main>` declares the page gutter, and a density token resolves on the element that uses it. Dialogs and slide-over panels render outside the page, so they read the same rule through `useRouteDensity()`.

Density does two things, and both live in the density block of `semantic-tokens.scss`.

**It scales layout spacing.** The generic gaps and padding, card padding, stack, grid, section and page gaps, the `<main>` gutter, table cell padding, and the `--radius-*` scale are each multiplied by the step's number. This is the one deliberate exception to token immutability: these tokens are density-relative by design.

**It selects the default control size.** A control's padding is never scaled, because its height and touch target are fixed pixel values. Instead `<Button>`, `<Input>`, `<Textarea>`, and `<Select>` read the unsuffixed tokens named above when their caller passes no `size`, and a density step chooses what those point at. Normally that is the `md` step. Under `compact` a button takes its `sm` step, and a form control takes `--input-padding-compact` (0.5rem by 0.75rem) with the `sm` type size, which puts a one-line field at about the button's 34px height so the two line up. `--input-padding-compact` sits between `sm` and `md` because `sm` leaves only 0.25rem beside the text, which suits an inline filter and is too tight for a labelled form field. It is not a fifth `size` step: no caller can ask for it by name, and the ladder stays `xs | sm | md | lg`. Every named token keeps one value at every density, so a `size="md"` control never changes. Only the selection moves.

`compact` selects four more things the same way. The `<PageHeader>` title drops from the large heading range to `--font-size-heading-md`, and `--page-header-subtitle-font-size` drops from `--font-size-body-lg` to `--font-size-body-sm`, because an admin page title only names the tool the operator already chose, and on a phone the full-size subtitle was the tallest part of the header. `--paragraph-margin`, which the base `p` rule in `globals.scss` applies above and below a paragraph, drops from the browser's 1em to zero, because an admin page spaces its content with layout gaps and the browser margin added a full line of space around every intro line. Rendered Markdown on an admin page, such as an editor preview, sets its own paragraph margin so its paragraphs stay apart. `--table-stack-label-width`, the column that holds field names when a `<Table stackAt>` stacks its rows on a phone, moves from `--table-stack-label-width-md` (8.5rem) to `--table-stack-label-width-compact` (6rem), because admin labels are mostly short words and the wider column left the values beside them too little of the line. And `--pagination-padding`, `--pagination-background`, and `--pagination-border` move from the `-framed` set to the `-bare` set, so `<Pagination>` drops the bordered bar around its 34px buttons. In an admin table footer that bar was taller than the controls beside it, and the tallest object on the page.

Three rules follow for anything rendered on an admin page:

- Leave `size` off a button or form control unless it must hold one size everywhere, such as an `xs` filter in a table row. An explicit `size="md"` or `size="lg"` opts the control out of the page's density.
- A stylesheet that draws its own control uses the unsuffixed tokens, as in `padding: var(--input-padding)`, so the control follows the page.
- Spacing written with a Layer 1 primitive or a literal `px` or `rem` value does not scale. That is one more reason to use Layer 2 tokens.

A token that should scale must be declared in the density block rather than the main one. A custom property is substituted where it is declared, so a scaled token declared only on `:root` keeps the default density inside a `data-density` region.

## Breakpoints

Breakpoints are SCSS variables, not tokens. The table, the import line, and the interpolation rule for `@container` are in [ui-responsive-design.md](./ui-responsive-design.md#breakpoint-reference).

## Theme Customization

A theme overrides tokens with CSS under the shared `[data-theme="active"]` selector, which the `trp-themes` plugin injects at runtime, so no source file changes. Read [ui-theme.md](./ui-theme.md) before creating a theme or changing a token a theme is expected to override.

## Auditing Token Compliance

Run `scripts/audit-design-tokens.sh` from the `tronrelic/` directory, or pass `--summary` for counts alone. It reports three kinds of drift: component code that references Layer 1, colour literals in component and plugin stylesheets, and blue or cyan literals in `semantic-tokens.scss` that should derive from `--color-primary`. The Layer 1 check has a known backlog of spacing and raw font-size references, and it reports every hit without knowing which lines a change touched. Treat a hit as a regression only when your own diff added or changed that line, and as existing debt otherwise.

Each hit is either a real violation, to replace with a semantic token, the alpha ladder, or `color-mix()`, or an intentional literal from the exceptions above. An intentional literal should carry a comment saying so. If it does not, add one, and consider whether a plugin-local variable would be cleaner.

## Further Reading

**Source files:**
- [primitives.scss](../../../src/frontend/app/primitives.scss) — Foundation primitives
- [semantic-tokens.scss](../../../src/frontend/app/semantic-tokens.scss) — Semantic tokens + curated t-shirt scales
- [globals.scss](../../../src/frontend/app/globals.scss) — Global utility classes
- [_breakpoints.scss](../../../src/frontend/app/_breakpoints.scss) — Breakpoint variables (single source of truth)
- [audit-design-tokens.sh](../../../scripts/audit-design-tokens.sh) — The token compliance audit

**Related docs:**
- [ui-scss-modules.md](./ui-scss-modules.md) — How component CSS Modules consume these tokens
- [ui-responsive-design.md](./ui-responsive-design.md) — Container queries and the SCSS interpolation gotcha
- [ui-theme.md](./ui-theme.md) — What a theme can override, how it reaches the page, and keeping components themable
