/**
 * @fileoverview Public API of the frontend sanctions module, which renders the
 * `/system/sanctions` admin page.
 *
 * The decision rule itself is `resolveSanctionsState` in `@/types`, shared with
 * the backend, so nothing here decides who is restricted.
 *
 * @module modules/sanctions
 */

export { SettingsTab } from './components/admin';
export * from './api/client';
export { parseCodeList } from './lib/parseCodeList';
export type { IParsedCodeList } from './lib/parseCodeList';
export { describeSanctionsState } from './lib/describeSanctionsState';
export type { ISanctionsDecisionLabel } from './lib/describeSanctionsState';
