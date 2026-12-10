/**
 * @fileoverview Rewrite the link target of every anchor in rendered body HTML.
 *
 * Page and post bodies reach the frontend as sanitized HTML from the shared
 * markdown renderer, not as link props, so code that needs to change where
 * body links point, such as keeping a translated page's links in its own
 * language, has to change them in that HTML. This is the one reader and
 * writer for anchor targets in it.
 *
 * - The renderer's serializer writes every attribute value in double quotes
 *   and writes `"` and `&` inside a value as character references, so an
 *   anchor's start tag follows a regular pattern and its attributes can be
 *   read without a full HTML parser.
 * - The serializer writes `<` in text and code as a character reference, so
 *   an anchor shown in a code sample never matches. It leaves `<` alone inside
 *   an attribute value, so this reads the complete start tag of every element
 *   rather than searching for `<a`.
 * - A value holding a named character reference other than the five decoded
 *   here is left alone, because rewriting it could change the URL.
 */

/**
 * Matches any element's start tag, capturing its name, its attribute text, and
 * its end. Every element is matched rather than anchors alone, because
 * starting each match at a tag boundary is the only way to know a `<a` is a
 * real tag. An attribute value keeps a literal `<`, so an image whose alt text
 * ends with `<a title=` would otherwise be read as the start of an anchor and
 * hide the real anchor that follows it.
 *
 * A tag name and an attribute name both exclude `<`, which no serializer puts
 * in either one. Allowing it made the time taken grow with the square of the
 * input length, because a `<` inside a name let one failed attempt run on past
 * every following `<`, so text such as `<a <a <a ...` was rescanned from each
 * of them. Excluded, a failed attempt stops at the next `<`. An attribute
 * value still keeps `<`, which is what finds the anchor after an alt text
 * holding one.
 */
const START_TAG = /<([a-zA-Z][^\s"'<>/=]*)((?:\s+[^\s"'<>/=]+(?:="[^"]*")?)*)(\s*\/?>)/g;

/** Matches one attribute in a start tag: leading space, name, optional quoted value. */
const ATTRIBUTE = /(\s+)([^\s"'>/=]+)(?:="([^"]*)")?/g;

/** Matches one character reference the decoder understands. */
const CHARACTER_REFERENCE = /&(?:#x([0-9a-f]+)|#(\d+)|(amp|quot|lt|gt|apos));/gi;

/** The characters the named references the decoder understands stand for. */
const NAMED_REFERENCES: Record<string, string> = { amp: '&', quot: '"', lt: '<', gt: '>', apos: "'" };

/**
 * Turn one character reference into the character it stands for. Used as the
 * replacer for `CHARACTER_REFERENCE`, whose three groups are mutually exclusive.
 *
 * @param _reference - The whole reference, unused.
 * @param hex - The code point in hexadecimal, for a `&#x..;` reference.
 * @param decimal - The code point in decimal, for a `&#..;` reference.
 * @param named - The name, for one of the five named references.
 * @returns The character; throws a RangeError past the last code point.
 */
function decodeReference(_reference: string, hex?: string, decimal?: string, named?: string): string {
    let character = '';
    if (hex !== undefined) {
        character = String.fromCodePoint(parseInt(hex, 16));
    } else if (decimal !== undefined) {
        character = String.fromCodePoint(parseInt(decimal, 10));
    } else if (named !== undefined) {
        character = NAMED_REFERENCES[named.toLowerCase()];
    }
    return character;
}

/**
 * Turn an attribute value as serialized back into the URL it holds, or null
 * when it holds a reference this decoder cannot read safely.
 *
 * @param value - The attribute value as it appears between the quotes.
 * @returns The decoded URL, or null to leave the anchor unchanged.
 */
function decodeAttributeValue(value: string): string | null {
    let decoded: string | null = null;
    // Any `&` left after removing the known references starts one the
    // decoder does not know, so the value is not safe to rewrite.
    if (!value.replace(CHARACTER_REFERENCE, '').includes('&')) {
        try {
            decoded = value.replace(CHARACTER_REFERENCE, decodeReference);
        } catch {
            decoded = null;
        }
    }
    return decoded;
}

/** Write a URL as a double-quoted attribute value, the way the serializer does. */
function encodeAttributeValue(url: string): string {
    return url.replace(/&/g, '&#x26;').replace(/"/g, '&#x22;');
}

/**
 * Rewrite the `href` among one anchor's attributes. Reading the attributes in
 * order, rather than searching the tag for `href="`, keeps text inside
 * another attribute's value from being taken for the link.
 *
 * @param attributes - The attribute text of one anchor start tag.
 * @param rewrite - The caller's mapping from link target to rendered target.
 * @returns The attribute text to write back, unchanged unless the target changed.
 */
function rewriteAttributes(attributes: string, rewrite: (href: string) => string): string {
    return attributes.replace(ATTRIBUTE, (attribute: string, space: string, name: string, value?: string) => {
        let next = attribute;
        const href = name.toLowerCase() === 'href' && value !== undefined ? decodeAttributeValue(value) : null;
        if (href !== null) {
            const rewritten = rewrite(href);
            if (rewritten !== href) {
                next = `${space}${name}="${encodeAttributeValue(rewritten)}"`;
            }
        }
        return next;
    });
}

/**
 * Pass every anchor's link target through a function and write back the ones
 * it changes.
 *
 * The function receives each `href` decoded, so it sees the URL a browser
 * would follow, and an anchor whose target it returns unchanged keeps its
 * original markup byte for byte. Anchors with no `href` are skipped.
 *
 * @param html - Sanitized HTML from the shared markdown renderer.
 * @param rewrite - Maps a link target to the target to render; return the
 *   input to leave the anchor as it is.
 * @returns The HTML with the changed targets written in.
 */
export function rewriteAnchorHrefs(html: string, rewrite: (href: string) => string): string {
    return html.replace(START_TAG, (tag: string, name: string, attributes: string, end: string) => {
        let next = tag;
        if (name.toLowerCase() === 'a') {
            next = `<${name}${rewriteAttributes(attributes, rewrite)}${end}`;
        }
        return next;
    });
}
