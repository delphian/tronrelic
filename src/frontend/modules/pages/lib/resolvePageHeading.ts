/**
 * @fileoverview Chooses the text of the `<h1>` a CMS page is given when its
 * body has none.
 *
 * A CMS page's body is markdown an admin wrote, and nothing makes them start
 * it with a first-level heading. A page without an `<h1>` gives a search
 * engine no on-page statement of its topic and gives a screen reader user no
 * page heading to jump to. The page's title already says what the page is, so
 * `CmsPageArticle` draws it as the heading whenever this function returns it.
 *
 * Only the body's HTML decides. An embedded widget's own headings start at
 * `<h2>`, so a widget neither supplies the page heading nor duplicates it.
 */

/**
 * Matches each HTML tag in the body in turn and captures its name, consuming
 * a quoted attribute value as part of the tag that owns it.
 *
 * Scanning tag by tag rather than searching for the text `<h1` is what keeps
 * attribute text out of the decision. The shared markdown renderer escapes
 * `<` in body text and in code, but leaves it alone inside an attribute
 * value, so a link title or image alt text an author wrote as `<h1 ...`
 * arrives here as a literal `<h1` that is not a heading at all.
 */
const TAG_PATTERN = /<([a-zA-Z][^\s/>]*)(?:"[^"]*"|'[^']*'|[^>"'])*>/g;

/**
 * Keeps the decision on real elements: the page's one `<h1>` has to come from
 * a heading tag the author wrote, never from text that only looks like one.
 */
function hasFirstLevelHeading(html: string): boolean {
    let found = false;
    for (const tag of html.matchAll(TAG_PATTERN)) {
        if (tag[1].toLowerCase() === 'h1') {
            found = true;
            break;
        }
    }
    return found;
}

/**
 * Decide whether a CMS page needs its title drawn as the page heading.
 *
 * A page must go out with exactly one `<h1>`. When the author wrote one in
 * the body, drawing the title as well would give the page two, so the title
 * is returned only for a body that has none.
 *
 * @param html - The page's rendered body, which is where an author's own
 *   first-level heading would be.
 * @param title - The page's title in the language being served, which becomes
 *   the heading. A missing or blank title leaves the page as it is.
 * @returns The text to render as the page's `<h1>`, or null when the body
 *   already has one or there is no title to use.
 */
export function resolvePageHeading(html: string, title: string | null | undefined): string | null {
    const heading = (title ?? '').trim();
    const bodyHasHeading = hasFirstLevelHeading(html);
    return heading !== '' && !bodyHasHeading ? heading : null;
}
