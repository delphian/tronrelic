# Icons and State Feedback

TronRelic uses Lucide React for all icons and provides built-in animation classes for visual state feedback. This document covers icon usage, sizing conventions, and the animation patterns for loading, success, error, and update states.

## Why This Matters

Mixed icon libraries create visual inconsistency and bloat bundles. Hardcoded icon colors break when themes change. Missing state feedback leaves users uncertain whether their actions succeeded, failed, or are still processing.

Lucide React provides a single cohesive icon set that is tree-shakeable (~1-2kb per icon), TypeScript-first, and customizable via props. The built-in animation classes ensure consistent visual feedback across all components.

## Icons: Lucide React

All icons must come from `lucide-react`. Do not mix icon libraries or use custom SVGs unless absolutely necessary (brand logos).

### Usage

Import only the icons you need. Customize with props and always use CSS variables for colors:

```tsx
import { Info, AlertCircle, CheckCircle } from 'lucide-react';

<Info size={16} />
<AlertCircle size={18} style={{ color: 'var(--color-warning)' }} />
<CheckCircle size={18} style={{ color: 'var(--color-success)' }} />
```

### Standard Sizes

| Context | Size |
|---------|------|
| Inline with body text | `14px` |
| In headings or labels | `16px` |
| In buttons | `18px` |
| Hero/feature icons | `24px` |

### Common Icons

| Icon | Use Case |
|------|----------|
| `Info` | Tooltips, help text |
| `AlertCircle` | Warnings, alerts |
| `CheckCircle` | Success states |
| `XCircle` | Errors, close buttons |
| `ChevronDown` | Dropdowns, expandable sections |
| `TrendingUp` / `TrendingDown` | Positive/negative metrics |
| `ExternalLink` | External links |
| `Copy` | Copy-to-clipboard |
| `Search` | Search inputs |

Browse the full library at [lucide.dev/icons](https://lucide.dev/icons).

### Color Guidelines

Always use CSS variables for theme consistency:

```tsx
<Info style={{ color: 'var(--color-text-muted)' }} />
<AlertCircle style={{ color: 'var(--color-warning)' }} />
<XCircle style={{ color: 'var(--color-danger)' }} />
```

Acceptable alternative for subtle icons: `style={{ opacity: 0.6 }}`. Never hardcode hex colors like `color="#999"`.

### An Icon Repeated Many Times on One Page

A Lucide icon is an inline `<svg>`, so its whole drawing is written into the server-rendered HTML every time it appears. That costs nothing for a page's one-off icons. It adds up in a list: the energy markets page drew the same 24 icons 476 times, which came to about 200 KB of identical markup. Google's crawler reads only the first 2 MB of a page's HTML, so that markup counts against the page.

Where a component draws the same icons in every row of a list or table, wrap the list in `<IconSpriteScope>` and draw each repeated icon with `<SpriteIcon>`, both from `components/ui/SpriteIcon` (plugins: `context.ui.IconSpriteScope` and `context.ui.SpriteIcon`). The scope writes each listed icon into the page once, hidden, and each `SpriteIcon` inside it becomes a short reference to that copy.

```tsx
import { Send, ExternalLink } from 'lucide-react';

/** Declared outside the component, so the scope does not rebuild its definitions on every render. */
const ROW_ICONS = [Send, ExternalLink];

<IconSpriteScope icons={ROW_ICONS}>
    {rows.map((row) => (
        <a key={row.id} href={row.url}>
            <SpriteIcon icon={Send} size={14} className={styles.link_icon} />
        </a>
    ))}
</IconSpriteScope>
```

A `SpriteIcon` outside any scope, or one whose icon the scope does not list, draws the icon in full. A component that uses `SpriteIcon` therefore looks the same wherever it is placed, and forgetting to list an icon costs bytes without breaking anything.

Place the scope around the list's outermost element, never inside a `<table>`, `<tbody>`, `<tr>`, `<ul>`, or `<select>`. The scope renders a hidden `<svg>` ahead of its children, and the browser moves an element that is not allowed inside a table out of it while reading the HTML. React then finds markup that differs from what the server sent and renders that part of the page again in the browser.

Three limits apply to an icon drawn by reference:

- It takes its stroke from the shared copy, so `SpriteIcon` has no `color`, `strokeWidth`, or `fill` prop. Set the colour with `className` or `style`, as for any icon. Render the Lucide icon directly where one needs a different stroke width or a fill.
- A stylesheet rule that reaches inside the icon, such as `.icon path`, does not match it. Style the `<svg>` element.
- Both components are client components, and a server component cannot pass an icon component to one. Use them from a client component.

Keep rendering Lucide icons directly everywhere else. A referenced icon is smaller in the HTML, but the browser does slightly more style and paint work to draw it than it does for an inline one. On the markets page the trade was about 130 KB of HTML for roughly a tenth more main-thread work while scrolling, with no measurable change in load time. A page's one-off icons would pay that cost and save almost nothing.

## State Feedback

Always feed state changes back to the user. Most patterns ship as React components — reach for those before utility classes.

### Flash on Update

`.table-row--flash` (in `globals.scss`) animates a newly arrived or updated row with a 2.4s fade. Use on `<tr>` elements when a real-time update lands.

```tsx
<tr className={isNew ? 'table-row--flash' : undefined}>
    <td>{tx.hash}</td>
</tr>
```

`.live-indicator` (also in `globals.scss`) applies a green pulsing glow for "live" status badges and buttons.

```tsx
<button className="live-indicator">
    <Radio size={16} /> Live
</button>
```

### Loading

Set `loading` on a `<Button>` while work the user started is running. The button disables itself so a second press cannot start the work again, swaps its icon for a turning spinner (or adds one before the label when it has no icon), keeps its label, and announces "Working" to screen readers. Do not also pass `disabled={isSubmitting}`; `loading` already covers it.

```tsx
<Button variant="primary" loading={isSubmitting} icon={<Save size={18} />}>Save</Button>
```

Outside a button, use the shared `<Spinner>` from `components/ui/Spinner` (plugins: `context.ui.Spinner`). Give it a `label` when nothing else on screen says what is loading, so screen readers announce it. Do not declare a spin animation of your own: the shared one sets the speed in `--duration-spin` and slows to `--duration-spin-reduced` for visitors who ask their system for less motion. When the wait can last several seconds, add a short line of text saying what is happening, as the counterparty check does, because a spinner alone does not tell the visitor a long wait is expected.

A spinner is for work the user triggered. The main content of a page arrives with the server-rendered HTML and never shows one on first render; see [react.md](../react/react.md#ssr--live-updates-pattern).

For content placeholders during fetch, use the `<Skeleton>` primitive (see [ui-components.md](./ui-components.md)):

```tsx
<Skeleton style={{ width: '200px', height: '1.2em' }} />
```

### Errors

The base `.alert` utility class in `globals.scss` renders an alert surface (no tone modifiers currently exist — extend the class name in a CSS Module if you need variants). For row-level errors in tables, `<Tr hasError>` from the `<Table>` family applies built-in error styling.

```tsx
<div className="alert">Failed to process transaction.</div>

<Tr hasError>
    <Td colSpan={3}>{message}</Td>
</Tr>
```

## Further Reading

- [ui-scss-modules.md](./ui-scss-modules.md) - Component styling workflow and SCSS Module patterns
- [ui-accessibility.md](./ui-accessibility.md) - ARIA labels for icon buttons and focus management
- [Lucide React Documentation](https://lucide.dev/guide/packages/lucide-react) - Full API reference
- [Lucide Icon Browser](https://lucide.dev/icons) - Browse all available icons
