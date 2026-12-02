/**
 * @fileoverview Public API of the sanctions module.
 */

export { SanctionsModule, SANCTIONS_SERVICE_NAME } from './SanctionsModule.js';
export type { ISanctionsModuleDependencies } from './SanctionsModule.js';
export { SanctionsService } from './services/sanctions.service.js';
export type { ISanctionsSettingsPatch } from './services/sanctions.service.js';
