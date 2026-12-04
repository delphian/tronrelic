/**
 * @fileoverview A date formatter that gives the same text on the server and in the first browser render.
 *
 * `date.toLocaleDateString()` with no arguments uses the runtime's own locale
 * and time zone. The server container runs as en-US in UTC, and the visitor's
 * browser rarely does, so a chart axis formatted that way during server
 * rendering disagreed with the browser's first render. React reported error
 * #418 (text mismatch) and threw away the server HTML for the whole page,
 * rendering it again in the browser, which was a large share of the page's
 * main-thread work.
 *
 * This hook formats in en-US and UTC until the component has mounted, so both
 * renders produce identical text, and then switches to the visitor's own
 * locale and time zone. The switch is an ordinary re-render after hydration,
 * which React accepts.
 */

import { useEffect, useState } from 'react';

/** Format a date the same way on every runtime, for the server render and the hydration render. */
function formatDateDeterministic(value: Date): string {
    return value.toLocaleDateString('en-US', { timeZone: 'UTC' });
}

/** Format a date in the visitor's own locale and time zone, once hydration is over. */
function formatDateLocal(value: Date): string {
    return value.toLocaleDateString();
}

/**
 * Return a date formatter that is safe to call during server rendering.
 *
 * The two formatters are module-level functions, so the returned value keeps
 * the same identity between renders and changes exactly once, when the
 * component mounts.
 *
 * @returns A formatter that writes en-US UTC dates until mount and the
 *   visitor's local date afterwards. Charts use it as the default axis
 *   formatter when the caller supplies none.
 */
export function useHydrationSafeDateFormatter(): (value: Date) => string {
    const [hasMounted, setHasMounted] = useState(false);

    useEffect(() => {
        setHasMounted(true);
    }, []);

    return hasMounted ? formatDateLocal : formatDateDeterministic;
}
