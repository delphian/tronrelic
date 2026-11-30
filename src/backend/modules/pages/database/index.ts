/**
 * Pages module database models and interfaces.
 *
 * File and inventory schemas live in the Files module — see
 * `src/backend/modules/files/database/`.
 */
export type { IPageDocument, IPageVersionDocument } from './IPageDocument.js';
export type { IPageSettingsDocument } from './IPageSettingsDocument.js';
export { DEFAULT_PAGE_SETTINGS } from './IPageSettingsDocument.js';
export { PAGE_TRANSLATION_VALUES_COLLECTION } from './PAGE_TRANSLATION_VALUES_COLLECTION.js';
export type { IPageStructureRootDocument } from './IPageStructureRootDocument.js';
export { PAGE_STRUCTURE_ROOTS_COLLECTION } from './PAGE_STRUCTURE_ROOTS_COLLECTION.js';
