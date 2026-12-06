# Responsive Design with Container Queries

TronRelic components adapt to their container's width using CSS container queries, not viewport media queries. This ensures components render correctly in any context — full pages, sidebars, modals, or plugin cards.

## Why This Matters

Viewport media queries assume components occupy the full viewport, so a component rendered in a sidebar, modal, or plugin card applies the wrong responsive rules and collapses in narrow contexts. Container queries fix this by letting each component respond to its own container width — write it once, drop it anywhere.

## How Container Queries Work

### 1. Declare a Container

Mark the responsive wrapper with `container-type` and a semantic name:

```scss
.analytics_card {
    container-type: inline-size;
    container-name: analytics-card;
}
```

### 2. Write Container-Scoped Rules

Use `@container` instead of `@media`. Import breakpoints from `_breakpoints.scss` for consistent values.

```scss
@use '../../../app/breakpoints' as *;

.analytics_card { padding: var(--card-padding-md); }

@container analytics-card (min-width: #{$breakpoint-mobile-md}) {
    .grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--grid-gap-sm);
    }
}

@container analytics-card (min-width: #{$breakpoint-mobile-lg}) {
    .grid {
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: var(--grid-gap-md);
    }
    .analytics_card { padding: var(--card-padding-lg); }
}
```

### 3. Conventions

Name containers after the component's purpose (`market-card`, `transaction-panel`, `whale-dashboard`) so debugging stays grep-friendly. Reserve `@media` for layout shells in `app/[lang]/layout.tsx` — component-level responsiveness always uses `@container`.

When a rule needs a different value at a breakpoint, select a different token rather than redefining one, as the example above does with `--grid-gap-sm` and `--grid-gap-md`. The rule is in [ui-design-token-layers.md](./ui-design-token-layers.md#token-immutability--components-select-tokens-dont-redefine).

## SCSS Variable Interpolation Gotcha

Container queries require `#{$variable}` interpolation. Without it, the rule compiles but the condition is silently dropped ([Sass #3471](https://github.com/sass/sass/issues/3471)):

```scss
/* Works */  @container my-card (max-width: #{$breakpoint-mobile}) { ... }
/* Fails */  @container my-card (max-width: $breakpoint-mobile) { ... }
/* Works */  @media (max-width: $breakpoint-mobile) { ... }
```

Media queries do not need interpolation. Container queries always do.

## Breakpoint Reference

Breakpoints are SCSS variables defined in `_breakpoints.scss`, not CSS custom properties, because a CSS custom property cannot be used in a `@media` or `@container` condition. The mobile range is split into three steps because 360px is the most common phone width in Asia.

| Variable | Value | Target |
|----------|-------|--------|
| `$breakpoint-mobile-sm` | 360px | Legacy/small devices |
| `$breakpoint-mobile-md` | 480px | Primary mobile (mid-range Android) |
| `$breakpoint-mobile-lg` | 768px | Large phones, landscape |
| `$breakpoint-tablet` | 1024px | Tablets, small laptops |
| `$breakpoint-desktop` | 1200px | Desktop displays |
| `$breakpoint-desktop-lg` | 1440px | Wide desktop / 1440p monitors; site-wide content cap |
| `$breakpoint-desktop-xl` | 1920px | Full HD |
| `$breakpoint-mobile` *(alias)* | = `$breakpoint-mobile-lg` (768px) | Convenience for the common mobile cutoff |

Import with `@use '../../../app/breakpoints' as *;` at the top of any SCSS Module that uses them.

## Further Reading

- [ui-scss-modules.md](./ui-scss-modules.md) - SCSS Module architecture, naming conventions, and styling workflow
- [ui-design-token-layers.md](./ui-design-token-layers.md) - Token hierarchy and immutability principle
- [CSS Container Queries (MDN)](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_Container_Queries) - Specification reference
