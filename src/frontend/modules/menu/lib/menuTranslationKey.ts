/**
 * @fileoverview Builds the translation key a menu item's text, or a landing-page section heading, is looked up under.
 *
 * Menu labels and descriptions are written by operators at `/system/menu` and
 * by plugins, so they cannot be given hand-picked translation keys the way
 * text in code is. The key has to come from the item itself, and it has to
 * stay the same across restarts, or every saved translation would be
 * orphaned the next time the backend boots.
 *
 * The item's id is not stable enough for that. Items a plugin registers
 * without saving them to the database get a fresh id on every boot. The
 * menu service already treats `(namespace, url)` as the lasting identity of
 * such items, which is how an operator's edits to them survive a restart,
 * so the key uses the URL too. An item with no URL falls back to its label;
 * renaming it then starts a new key rather than marking the old translation
 * stale. That case is rare, because the menu service gives a category a URL
 * derived from its label when it is created without one.
 *
 * @module modules/menu/lib/menuTranslationKey
 */

import type { MenuNodeSerialized } from '@/shared';

/** Which piece of an item's text the key is for. */
export type MenuTranslationField = 'label' | 'description' | 'seoTitle';

/** Characters a translation key may not contain; the backend accepts `[A-Za-z0-9_.:-]` only. */
const UNSAFE_KEY_CHARACTERS = /[^A-Za-z0-9_.:-]/g;

/** Longest key the backend accepts. */
const MAX_KEY_LENGTH = 200;

/**
 * Suffix that separates each field's key from the label key of the same item.
 * The label key has none, so existing label translations keep their keys.
 */
const FIELD_SUFFIXES: Record<MenuTranslationField, string> = {
    label: '',
    description: '.description',
    seoTitle: '.seoTitle'
};

/**
 * Hash a string down to eight hex characters with the FNV-1a 32-bit algorithm.
 *
 * Replacing a character the backend refuses, and cutting a key down to the
 * length it accepts, both throw information away. Two menu URLs that differ
 * only in the parts that were thrown away would then produce one key, and
 * because a translation is stored once per namespace and key, the two items
 * would share a single piece of text. Hashing the untouched identity gives
 * those keys something to differ by. The algorithm is written out here rather
 * than imported because this module runs both in the browser and in the
 * Next.js server, so it cannot use Node's `crypto`, and FNV-1a is short and
 * returns the same value in both places for the same input.
 *
 * @param value - The identity string as it looked before any character was
 *   replaced or any truncation happened, so the hash stands in for exactly
 *   the detail the readable part of the key can no longer show.
 * @returns Eight lowercase hex characters, which the backend's key format
 *   already accepts.
 */
function fnv1aHex(value: string): string {
    let hash = 0x811c9dc5;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }

    return hash.toString(16).padStart(8, '0');
}

/** Longest readable slug a section heading contributes to its key, before the hash. */
const MAX_SECTION_SLUG_LENGTH = 40;

/**
 * Join an item's identity to a suffix, keeping the result inside the backend's key format.
 *
 * URL slashes become colons so `/a/b` and `/a_b` stay distinct, and every
 * other character the backend refuses becomes an underscore. The identity
 * part is shortened first when needed, so the suffix always survives the
 * length cap and keys for different pieces of one item never collide.
 *
 * A key that needed neither replacing nor shortening is left exactly as it
 * reads, because translators work with these keys on the Translations tab of
 * `/system/localization` and `menu.main.url::resource-markets` tells them
 * which item they are translating. When something was replaced or cut,
 * though, the readable text alone no longer identifies the item, so the key
 * carries a hash of the original identity as well. Menu URLs may hold any
 * non-whitespace characters and run to 2048 characters, so two of them can
 * otherwise flatten to the same key.
 *
 * @param namespace - The menu namespace the item belongs to.
 * @param node - The item the key identifies; only its URL and label are read.
 * @param suffix - Text appended after the identity to name which piece of the
 *   item's text the key is for. It must already be in the accepted format.
 * @returns A key in the backend's accepted format, at most 200 characters.
 */
function buildMenuKey(
    namespace: string,
    node: Pick<MenuNodeSerialized, 'url' | 'label'>,
    suffix: string
): string {
    const identity = node.url
        ? `url:${node.url.replace(/\//g, ':')}`
        : `label:${node.label.trim().toLowerCase()}`;
    const identityKey = `menu.${namespace}.${identity}`;
    const safeKey = identityKey.replace(UNSAFE_KEY_CHARACTERS, '_');
    const budget = MAX_KEY_LENGTH - suffix.length;
    const distinguisher = (safeKey !== identityKey || safeKey.length > budget)
        ? `.${fnv1aHex(identityKey)}`
        : '';
    const body = distinguisher
        ? `${safeKey.slice(0, budget - distinguisher.length)}${distinguisher}`
        : safeKey;

    return `${body}${suffix}`;
}

/**
 * Build the translation key for one menu item's label, description, or search title.
 *
 * Two items in the same namespace that share a URL share a key, which is
 * what a category and the link to its own page want, since they show the
 * same text. The description key is the label key plus `.description`, and
 * the search title key is the label key plus `.seoTitle`.
 *
 * @param namespace - The menu namespace the item belongs to, so the same URL
 *   can carry different text in, say, `main` and `footer`.
 * @param node - The item whose text is being translated; only its URL and
 *   label are read.
 * @param field - Whether the caller is rendering the item's label (the
 *   default, used by every menu), its description (used by category
 *   landing pages), or its search title (used by a landing page's metadata).
 * @returns A key in the backend's accepted format, at most 200 characters.
 */
export function menuTranslationKey(
    namespace: string,
    node: Pick<MenuNodeSerialized, 'url' | 'label'>,
    field: MenuTranslationField = 'label'
): string {
    return buildMenuKey(namespace, node, FIELD_SUFFIXES[field]);
}

/**
 * Build the translation key for a section heading on a category landing page.
 *
 * Section headings come from the `section` text that each child sets, so
 * like labels they need a key derived from the data. The heading belongs to
 * the landing page it appears on, so the key starts from the container's
 * label key, and "Safety checks" on `/tools` and on another landing page can
 * be translated differently. It then adds `.section.`, a readable slug of
 * the heading so translators can tell which heading a key is for, and a
 * hash of the exact heading text. The hash is always added, because the
 * slug drops case and punctuation, and two headings that differ only in
 * those would otherwise share a translation. A heading in a script the slug
 * cannot carry, such as Chinese, gets only the hash.
 *
 * @param namespace - The menu namespace of the landing page, which is
 *   `main` for every category landing page.
 * @param container - The container node whose landing page shows the
 *   heading; only its URL and label are read.
 * @param sectionLabel - The heading text as the children set it. It is
 *   trimmed first, matching how the landing page groups children.
 * @returns A key in the backend's accepted format, at most 200 characters.
 */
export function menuSectionTranslationKey(
    namespace: string,
    container: Pick<MenuNodeSerialized, 'url' | 'label'>,
    sectionLabel: string
): string {
    const heading = sectionLabel.trim();
    const slug = heading
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+/, '')
        .slice(0, MAX_SECTION_SLUG_LENGTH)
        .replace(/-+$/, '');
    const suffix = `.section${slug ? `.${slug}` : ''}.${fnv1aHex(heading)}`;

    return buildMenuKey(namespace, container, suffix);
}
