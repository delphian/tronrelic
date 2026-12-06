# Accessibility

TronRelic components use semantic HTML, visible focus states, ARIA labels, and associated validation messages so the interface works with a keyboard and a screen reader. Styling rules for plugin frontends are in [plugins-frontend-context-styling.md](../../plugins/plugins-frontend-context-styling.md).

## Why This Matters

Without semantic HTML, screen readers cannot navigate the interface. Without visible focus states, keyboard users cannot tell which element is active. Without ARIA labels, icon-only buttons are invisible to assistive technology.

## Semantic HTML

Use semantic HTML elements instead of generic divs for interactive content:

```tsx
// Good - semantic structure
<button onClick={handleClick}>Submit</button>
<nav>
    <ul>
        <li><a href="/markets">Markets</a></li>
    </ul>
</nav>

// Bad - divs with click handlers
<div onClick={handleClick}>Submit</div>
```

Buttons, links, lists, and navigation landmarks communicate purpose to assistive technology. Generic divs require extra ARIA attributes to achieve the same result.

## Focus Management

All interactive elements must have visible focus states. The design system provides these automatically for `<button>`, `<input>`, and `<a>` via the global `:focus-visible` outline in `globals.scss`.

When a component overrides the focus style — to swap the outline for a box-shadow ring, change the border color, or fit a custom shape — gate the rule on `:focus-visible`, not `:focus`. `:focus` fires for both keyboard tabbing and mouse clicks; mouse clicks should not leave a lingering focus ring. `:focus-visible` fires only when the browser determines focus came from keyboard navigation or assistive tech.

```scss
/* CORRECT — keyboard-only focus ring */
.my_input:focus-visible {
    outline: none;
    border-color: var(--input-border-focus);
    box-shadow: var(--input-shadow-focus);
}

/* WRONG — fires on mouse clicks too, leaves visual noise after activation */
.my_input:focus {
    outline: none;
    box-shadow: 0 0 0 2px var(--color-primary-alpha-30);
}
```

For custom interactive elements that don't get focus for free, add `tabIndex={0}`, handle keyboard activation in `onKeyDown`, and style with `:focus-visible`:

```tsx
<div
    role="button"
    tabIndex={0}
    className={styles.custom_interactive}
    onKeyDown={handleKeyDown}
>
    Custom Element
</div>
```

## ARIA Labels

Add ARIA labels for icons and interactive elements without visible text:

```tsx
import { Search, X } from 'lucide-react';

<button aria-label="Search markets">
    <Search size={18} />
</button>

<button onClick={onClose} aria-label="Close panel">
    <X size={20} />
</button>
```

Every icon-only button needs an `aria-label` describing its action, not its appearance.

## Validation Messages

Use `<Field>` for a form control that carries a label or a validation message. Writing the message as loose markup beside the control is what produced the problem this primitive exists to fix: the text is on screen, nothing connects it to the control, and a screen reader announces a field as invalid without ever saying why.

`Field` renders the message with an id and clones its child to add `aria-describedby` pointing at it, so the two are associated without the caller wiring anything. The error message is a polite live region, so a message appearing while the reader is already focused on the control gets announced instead of sitting there silently — polite rather than assertive, because these messages typically change on every keystroke.

Set `invalid` on the control itself for the visual state and `aria-invalid`. The two are separate props on purpose: a field can carry a message about something other than that control's own value, such as two dates that are each fine and wrong together.

```tsx
<Field label="Subject name" htmlFor="subject-name" error={defects}>
    <Input id="subject-name" value={name} onChange={onChange} invalid={defects.length > 0} />
</Field>
```

Pass a single element as children where you can — that is the case `Field` can inject `aria-describedby` into. A fragment or several controls still renders correctly, but nothing is injected, so set `aria-describedby` yourself in that shape.

## Further Reading

- [ui-icons-and-feedback.md](./ui-icons-and-feedback.md) - Icon usage and the loading state a `<Button>` announces
- [ui-scss-modules.md](./ui-scss-modules.md) - SCSS Module architecture and naming conventions
- [plugins-frontend-context-styling.md](../../plugins/plugins-frontend-context-styling.md) - Styling rules for plugin frontends
