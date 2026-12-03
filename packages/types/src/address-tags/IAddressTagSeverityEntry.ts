/**
 * @fileoverview One entry of the address tag severity list.
 *
 * Each entry names a tag that a surface must treat as a warning, together with
 * the plain phrase it shows the reader in place of the raw tag text.
 */

import type { AddressTagSeverity } from './AddressTagSeverity.js';

/**
 * One classified tag: the exact stored text, how serious it is, and the plain
 * phrase a surface shows the user.
 */
export interface IAddressTagSeverityEntry {
    /**
     * Exact stored tag text, matched case-insensitively. These tags are written
     * only by the backend's ingestion sources, so the casing here mirrors the
     * constants those sources export.
     */
    tag: string;

    /** How seriously a consumer should treat the tag. */
    severity: AddressTagSeverity;

    /**
     * Plain phrase naming what the tag asserts and who asserted it. The tag text
     * on its own (`usdt:frozen`) reads as jargon, so this is what a surface puts
     * in a tooltip or a screen-reader label instead.
     */
    label: string;
}
