# Theme System

A theme is a block of CSS that overrides design tokens at runtime, so an administrator can change the site's colours and backgrounds without editing source files. The `trp-themes` plugin stores and serves themes. This document covers the design-token side: what a theme can override, how the override reaches components, and what component code must do to stay themable. The plugin's admin page, REST routes, storage, and operator runbook are in the [trp-themes README](../../../src/plugins/trp-themes/README.md).

## Why This Matters

A theme can only change values that flow through `var(--token)`. A component that hardcodes a colour, or uses `!important`, keeps its default look while the rest of the page changes around it. Every component and plugin stylesheet must therefore use design tokens for every visual value.

## How a Theme Reaches the Page

Default token values live on `:root` in `semantic-tokens.scss`. Every theme's CSS targets the shared selector `[data-theme="active"]`, and the plugin rewrites any other selector to that one when a theme is saved.

```css
/* Default in semantic-tokens.scss */
:root {
    --color-primary: #4b8cff;
}

/* A stored theme */
[data-theme="active"] {
    --color-primary: #ff6b35;
}
```

During server rendering the plugin contributes through two hooks. `HOOKS.ssr.headFragments` adds one `<style>` block per active theme to `<head>`, ordered so a theme's dependencies come first. `HOOKS.ssr.htmlAttributes` sets `data-theme="active"` on `<html>` when at least one theme is active. Every component reading `var(--token)` then receives the themed value on first paint, with no repaint after hydration.

All active themes apply together, to every visitor. There is no per-visitor selection and no theme toggle in the site header. Disabling the plugin stops both contributions, and the site falls back to the defaults.

## What a Theme Can Override

A theme can override any custom property in [primitives.scss](../../../src/frontend/app/primitives.scss) or [semantic-tokens.scss](../../../src/frontend/app/semantic-tokens.scss). The plugin's **New** button fills the editor with every token from both files, so the template is always the complete list.

Component code may reference only Layer 2 tokens, never the Layer 1 scales (`--spacing-N`, `--radius-N`, and the raw `--font-size-*` scale). That restriction does not apply inside a theme. A theme is the remap layer, so overriding a Layer 1 scale to shift every token built on it is legitimate. See [ui-design-token-layers.md](./ui-design-token-layers.md) for the layer rule.

## Background Image Layers

Seven tokens let a theme place a background image behind a layout surface. Each defaults to `none`.

| Token | Applies to |
|-------|-----------|
| `--body-bg-image` | The whole site, fixed behind all content |
| `--page-bg-image` | `<Page>` |
| `--page-header-bg-image` | `<PageHeader>` |
| `--card-bg-image` | `<Card>` |
| `--stack-bg-image` | `<Stack>` |
| `--grid-bg-image` | `<Grid>` |
| `--section-bg-image` | `<Section>` |

Each layer has `-opacity`, `-size`, and `-position` companions, such as `--card-bg-opacity`. The body layer also has `-repeat` and `-attachment`. Keep `-opacity` between about 0.06 and 0.10, because a stronger image pulls the eye away from the data.

A single instance can opt out with the `noBackgroundImage` prop, which `<Page>`, `<PageHeader>`, `<Card>`, `<Stack>`, `<Grid>`, and `<Section>` all accept:

```tsx
<Card noBackgroundImage>Content</Card>
```

## Keeping Components Themable

- Use design tokens for every colour, spacing value, size, and shadow, and never use `!important`. Both rules apply to plugin stylesheets as much as to core ones.
- A Layer 2 token that a theme is expected to change must derive from the brand tokens, so a theme's override of `--color-primary` reaches it. See [Layer 2 Composition Rules](./ui-design-token-layers.md#layer-2-composition-rules).
- Before activating a theme, check it against every enabled plugin and against hover, focus, and active states. Changing `--color-primary` reaches links, focus rings, and buttons, and a contrast that works in core pages can fail in a plugin.

## Further Reading

- [trp-themes README](../../../src/plugins/trp-themes/README.md) — the admin page at `/system/plugins/themes/settings`, REST routes, storage, selector rewriting, and the operator runbook
- [ui-design-token-layers.md](./ui-design-token-layers.md) — the layer rule, composition rules, and density
- [system-hooks.md](../../system/system-hooks.md) — the `ssr.headFragments` and `ssr.htmlAttributes` hooks the plugin contributes to
- [ui-components.md](./ui-components.md) — the components that consume design tokens
