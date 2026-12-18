# SCSS Modules and Component Styling

SCSS Modules provide scoped, collision-free styles for React components. This document covers the two-layer SCSS architecture, naming conventions for TypeScript safety, and the step-by-step workflow for styling new components.

## Why This Matters

Without scoped styling, class name collisions break unrelated components when one is changed. Hardcoded design values fragment the interface and prevent theming. TronRelic's two-layer system solves both: `globals.scss` provides shared design tokens and utility classes, while SCSS Modules isolate component-specific styles with automatically scoped class names.

## Component-First Architecture

Before reaching for CSS, use TronRelic's React components. Styling customizes components — it does not replace them.

**Decision order:**
1. Layout components (`<Page>`, `<Stack>`, `<Grid>`) for structure
2. UI components (`<Card>`, `<Button>`, `<Badge>`) for semantic elements
3. Design tokens (`var(--color-primary)`) for customization
4. SCSS Modules for component-specific layout, states, and container queries
5. Raw `<div>` only when no existing component fits

New components compose existing ones internally, as the [complete example](#complete-example) at the end of this document shows.

## Two-Layer SCSS Architecture

`globals.scss` is shared by every component, and each `.module.scss` file belongs to one. The global utility classes in general use are `.text-muted`, `.text-subtle`, `.link` for an inline link in prose, and `.alert` for a notice box, which has no component. An anchor with no class inside `.alert` is drawn like `.link`, so a notice written as raw HTML, such as a raw HTML widget, shows its links without adding the class. Buttons and badges are not global classes; use the `<Button>` and `<Badge>` components.

| Belongs in `globals.scss` | Belongs in SCSS Modules |
|--------------------------|------------------------|
| CSS variables (`--color-*`, `--spacing-*`) | Component grid/flex layout |
| Global utility classes (`.text-muted`, `.alert`) | Component hover/focus states |
| Base resets, element defaults | Container queries |
| Global keyframe animations | Component-scoped transitions |
| Viewport layout breakpoints | Anything used by only one component |

## SCSS Module Naming Conventions

SCSS Modules generate typed objects in TypeScript. Use underscores for multi-word identifiers so a class reads as `styles.market_card` rather than `styles['market-card']`. The pattern table is in [ui.md](./ui.md#scss-module-naming). The same rule applies inside a BEM element, so `.card__header_title` reads as `styles.card__header_title`. Only a BEM modifier, such as `.card--selected`, needs bracket notation, which is acceptable because modifiers are rarer than base classes and elements.

## How to Style Components

### Step 1: Create the SCSS Module

Place the file next to your component. Name it `ComponentName.module.scss`.

```
components/MarketCard/
├── MarketCard.tsx
├── MarketCard.module.scss
└── index.ts
```

### Step 2: Import and Apply

Import the module as `styles` and apply its classes through `className={styles.card}`. Use React components for cards, layout, buttons, and badges. Use SCSS Modules for custom internal layouts, unique hover/focus states, container queries, and domain-specific visual treatments.

### Step 3: Reference Design Tokens

Reference Layer 2 tokens from `semantic-tokens.scss`, never a Layer 1 primitive or a literal value, and select a different token at a breakpoint rather than redefining one. Both rules, and what to do when no token fits, are in [ui-design-token-layers.md](./ui-design-token-layers.md#the-rule).

## Complete Example

```tsx
import { Card } from '../../../../components/ui/Card';
import { Stack } from '../../../../components/layout';
import { Badge } from '../../../../components/ui/Badge';
import { useNumberFormat } from '../../../localization';
import styles from './MarketCard.module.scss';

/**
 * Displays energy market provider information with pricing and availability.
 * Composes Card, Stack, and Badge; adds domain-specific styling via SCSS Module.
 */
export function MarketCard({ name, price, availability }: MarketCardProps) {
    const { format } = useNumberFormat();
    return (
        <Card className={styles.card}>
            <Stack gap="sm">
                <div className={styles.header}>
                    <h3 className={styles.title}>{name}</h3>
                    <Badge tone="success">{availability}</Badge>
                </div>
                <div className={styles.price}>{format(price)} TRX</div>
            </Stack>
        </Card>
    );
}
```

```scss
@use '../../../../app/breakpoints' as *;

.card { container-type: inline-size; container-name: market-card; }
.header { display: flex; align-items: center; justify-content: space-between; }
.title { font-size: var(--font-size-heading-sm); font-weight: var(--font-weight-semibold); color: var(--color-primary); }
.price { font-size: var(--font-size-heading-lg); font-weight: var(--font-weight-bold); color: var(--color-text); }

@container market-card (max-width: #{$breakpoint-mobile-sm}) {
    .header { flex-direction: column; align-items: flex-start; gap: var(--gap-sm); }
    .price { font-size: var(--font-size-heading-md); }
}
```

## Further Reading

- [ui-responsive-design.md](./ui-responsive-design.md) - Container queries, breakpoints, and the SCSS variable interpolation gotcha
- [ui-icons-and-feedback.md](./ui-icons-and-feedback.md) - Lucide icons, animations, and state feedback patterns
- [ui-accessibility.md](./ui-accessibility.md) - Semantic HTML, focus states, ARIA labels, and validation messages
- [ui-design-token-layers.md](./ui-design-token-layers.md) - Complete token hierarchy, naming conventions, and reference
- [ui-ssr-hydration.md](./ui-ssr-hydration.md) - Hydration error prevention for timezone-sensitive data
- [frontend-architecture.md](../frontend-architecture.md) - File organization and component folder patterns
