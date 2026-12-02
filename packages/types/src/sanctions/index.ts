/**
 * @fileoverview Barrel for the sanctions domain: the settings, the decision
 * for one request, the starting lists, and the pure rule every component
 * shares so they reach the same answer about one visitor.
 */

export type { ISanctionsPublicConfig } from './ISanctionsPublicConfig.js';
export type { ISanctionsSettings } from './ISanctionsSettings.js';
export type { ISanctionsState } from './ISanctionsState.js';
export type { ISanctionsService } from './ISanctionsService.js';
export type { SanctionsReason } from './SanctionsReason.js';

export { DEFAULT_SANCTIONED_COUNTRIES } from './DEFAULT_SANCTIONED_COUNTRIES.js';
export { DEFAULT_SANCTIONED_REGIONS } from './DEFAULT_SANCTIONED_REGIONS.js';
export { resolveSanctionsState } from './resolveSanctionsState.js';
export { SANCTIONS_LOG_LIMITS } from './SANCTIONS_LOG_LIMITS.js';
