/**
 * @fileoverview Public API of the address-tags module.
 *
 * Bootstrap imports the module class; the service and controllers are
 * exported for tests. External consumers resolve the service through the
 * registry (`'address-tags'`), not through this barrel.
 */

export { AddressTagsModule } from './AddressTagsModule.js';
export type { IAddressTagsModuleDependencies } from './AddressTagsModule.js';
export { AddressTagService, ADDRESS_TAGS_COLLECTION, RESERVED_TAG_PREFIXES } from './services/address-tag.service.js';
export type { IAddressTagServiceDependencies } from './services/address-tag.service.js';
export { TagIngestionService } from './services/tag-ingestion.service.js';
export type {
    IAddressTagsSettings,
    IAddressTagsSettingsUpdate,
    ITagIngestionDependencies,
    ITagSourceRunState,
    ITagSourceStatus
} from './services/tag-ingestion.service.js';
export type { ILookupTagSource, ITagSource, ITagSourceResult, IVerifiableTagSource } from './sources/ITagSource.js';
export { AddressTagsUserController } from './api/address-tags-user.controller.js';
export { AddressTagsAdminController } from './api/address-tags-admin.controller.js';
export { AddressTagsSourcesController } from './api/address-tags-sources.controller.js';
export { AddressTagsJudgementsController } from './api/AddressTagsJudgementsController.js';
export { AddressTagJudgementLedger, AddressTagJudgementInputError } from './services/AddressTagJudgementLedger.js';
export { ADDRESS_TAG_JUDGEMENTS_COLLECTION } from './services/AddressTagJudgementStore.js';
export { AddressTagChangeProposalStore, ADDRESS_TAG_CHANGE_PROPOSALS_COLLECTION } from './services/AddressTagChangeProposalStore.js';
export { AddressTagLedgerProposalStore, ADDRESS_TAG_LEDGER_PROPOSALS_COLLECTION } from './services/AddressTagLedgerProposalStore.js';
export { TAG_CHANGE_CURATION_TYPE_ID } from './services/createTagChangeCurationType.js';
export { LEDGER_ENTRY_CURATION_TYPE_ID } from './services/createLedgerEntryCurationType.js';
