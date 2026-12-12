'use client';

/**
 * The last-resort error screen, shown when the root layout itself fails and
 * no other error boundary can catch the failure.
 *
 * This file must not import a stylesheet, or any component that imports one.
 * Next.js writes this screen's styles into the data it sends with every page,
 * as a second copy beside the layout's own. The build merges component styles
 * into a few large files, so importing one small component such as `Button`
 * adds the whole merged file, about 100 KB, to every page on the site.
 *
 * - Style it with the inline `style` objects below, and nothing else.
 * - When the layout fails on the server, this screen is its own document and
 *   the site's styles are missing. Every token is read with a literal
 *   fallback for that reason.
 * - When the layout fails in the browser, the site's styles can still be on
 *   the page, and `globals.scss` has rules for `body`, `main`, `h1`, and `p`.
 *   The inline styles set every layout property those rules set, so the
 *   screen is laid out the same way in both cases.
 * - It renders outside the providers, so it has no translations and stays in
 *   English.
 */

import { useEffect } from 'react';
import type { CSSProperties } from 'react';
import Link from 'next/link';

/**
 * Fills the window with the site background and puts the panel at the top,
 * centred across the page. The default body has a margin and no colour, and
 * the direction is set here because `globals.scss` also sets one.
 */
const bodyStyle: CSSProperties = {
    margin: 0,
    minHeight: '100vh',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'flex-start',
    padding: '4rem 1rem',
    boxSizing: 'border-box',
    fontFamily: "var(--font-body, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif)",
    background: 'var(--color-background, #03060f)',
    color: 'var(--color-text, #f5f7ff)'
};

/**
 * The panel holding the message, matching the accent card the site's other
 * error screens use. `flex`, `display`, and `margin` are set because
 * `globals.scss` makes every `<main>` a flex column that grows to fill the
 * window, which would stretch this panel to the full height of the screen.
 */
const panelStyle: CSSProperties = {
    flex: '0 0 auto',
    display: 'block',
    margin: 0,
    width: '100%',
    maxWidth: '40rem',
    padding: '2rem',
    boxSizing: 'border-box',
    borderRadius: '24px',
    border: '1px solid var(--color-border-strong, rgba(255, 255, 255, 0.12))',
    background: 'var(--color-surface-accent, rgba(10, 15, 26, 0.96))'
};

/**
 * Sets the heading's size and spacing, so it does not depend on whether the
 * browser's default or the site's `h1` rule applies.
 */
const headingStyle: CSSProperties = {
    margin: '0 0 0.75rem',
    fontSize: '1.75rem',
    lineHeight: 1.2
};

/**
 * Draws the error text in the muted colour so the heading stays the first
 * thing read. The margin is set for the same reason as the heading's.
 */
const messageStyle: CSSProperties = {
    margin: 0,
    color: 'var(--color-text-subtle, #7a8499)',
    overflowWrap: 'anywhere'
};

/** Lines the two actions up at the right edge, wrapping on a narrow screen. */
const actionsStyle: CSSProperties = {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: '0.75rem',
    marginTop: '1.5rem'
};

/** What both actions share, so the button and the link come out the same size and shape. */
const actionStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '2.5rem',
    padding: '0 1.25rem',
    borderRadius: '999px',
    font: 'inherit',
    fontWeight: 600,
    textDecoration: 'none',
    cursor: 'pointer'
};

/** The secondary action: an outline only, so it does not compete with the link home. */
const retryStyle: CSSProperties = {
    ...actionStyle,
    border: '1px solid var(--color-border-strong, rgba(255, 255, 255, 0.12))',
    background: 'transparent',
    color: 'var(--color-text, #f5f7ff)'
};

/** The primary action, filled with the brand colour. */
const homeStyle: CSSProperties = {
    ...actionStyle,
    border: '1px solid transparent',
    background: 'var(--color-primary, #4b8cff)',
    color: 'var(--color-on-primary, #0b1020)'
};

/**
 * Renders the screen a visitor sees when the root layout throws, so a failure
 * that high up still gives them a message and two ways out instead of a blank
 * page. It replaces the root layout, which is why it supplies its own `<html>`
 * and `<body>`.
 *
 * @param props.error - The value that was thrown. It is logged to the console
 *     for debugging and its message is shown when it has one.
 * @param props.reset - Supplied by Next.js. Calling it clears the error and
 *     renders the page again, which the "Try again" button does.
 * @returns The whole error document.
 */
export default function GlobalError({ error, reset }: { error: Error; reset: () => void }) {
    /**
     * Logs the thrown value once per error. The screen shows only its message,
     * so the console is where a developer finds the stack.
     */
    useEffect(() => {
        console.error('Global error boundary captured', error);
    }, [error]);

    return (
        <html lang="en">
            <body style={bodyStyle}>
                <main style={panelStyle}>
                    <h1 style={headingStyle}>Something went wrong</h1>
                    <p style={messageStyle}>
                        {error.message ?? 'An unexpected error occurred while rendering this page.'}
                    </p>
                    <div style={actionsStyle}>
                        <button type="button" style={retryStyle} onClick={() => reset()}>
                            Try again
                        </button>
                        <Link href="/" style={homeStyle}>
                            Return home
                        </Link>
                    </div>
                </main>
            </body>
        </html>
    );
}
