/**
 * @fileoverview The most items one address-tags service call accepts.
 *
 * The service refuses a larger batch, which bounds the work behind the public
 * `/api/address-tags/by-address` endpoint. In-process callers that can name
 * more addresses than this, such as the counterparty check, split their
 * lookups with `getTagsByAddressesInBatches` instead of reading the number
 * from the service's error message.
 */

/** The most addresses, tags, or pairs one address-tags service call accepts. */
export const ADDRESS_TAG_BATCH_LIMIT = 1000;
