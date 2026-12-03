/**
 * @fileoverview How seriously a surface should treat an address tag.
 *
 * A stored address tag is free text with no severity field, so whether a tag
 * is a warning is decided by `ADDRESS_TAG_SEVERITIES` in this folder. The
 * backend and the frontend both read that one list, so the address chip and
 * the counterparty check warn on the same tags.
 */

/**
 * How seriously a consumer should treat a tag. Only one level exists today
 * because every classified tag is a sanctions or freeze assertion, and those all
 * warrant the same treatment. The union exists so that adding a second level —
 * an informational marker, say — does not change the type at every call site.
 */
export type AddressTagSeverity = 'warning';
