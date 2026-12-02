/**
 * @fileoverview Barrel for request geography: the region header's name and
 * the helpers that turn Cloudflare's country and region headers into codes
 * every component reads the same way.
 */

export { REGION_HEADER } from './REGION_HEADER.js';
export { REGION_CODE_PATTERN } from './REGION_CODE_PATTERN.js';
export { normalizeCountryCode } from './normalizeCountryCode.js';
export { normalizeRegionCode } from './normalizeRegionCode.js';
