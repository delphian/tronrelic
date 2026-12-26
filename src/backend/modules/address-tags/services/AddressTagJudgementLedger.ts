/**
 * @fileoverview The address judgement ledger: why tags were added, removed, or
 * left alone, one append-only ledger per address.
 *
 * Without a record of past reasoning, an agent that finds a weak signal adds a
 * tag, the next agent finds the same weak signal against it and removes it, and
 * the tag flips back and forth. The ledger gives the next investigator the
 * earlier decision and the evidence behind it, so a decision is reversed only
 * when the new investigator has evidence the earlier one did not consider.
 *
 * The ledger also records every tag change automatically, through
 * `recordChange`, which the tag service calls. Those entries say what happened
 * and when; the judgements beside them say why.
 *
 * The rule is advisory: the ledger refuses malformed entries but never refuses
 * a decision because it contradicts an earlier one. The AI tool descriptions
 * tell agents how to use it.
 *
 * The ledger is admin-only. It is not on the `'address-tags'` registry service,
 * and its AI tools are classified so the MCP endpoint never offers them to
 * ordinary members.
 */

import type {
    AddressTagJudgementConfidence,
    AddressTagJudgementDecision,
    AddressTagJudgementEvidenceKind,
    IAddressTagJudgement,
    IAddressTagJudgementAuthor,
    IAddressTagJudgementEvidence,
    IAddressTagJudgementInput,
    IAddressTagJudgementLedger,
    IAddressTagJudgementPage,
    IAddressTagJudgementProposal,
    IAddressTagJudgementQuery,
    IAddressTagRecordedChange,
    IDatabaseService,
    ISystemLogService
} from '@/types';
import {
    ADDRESS_TAG_JUDGEMENT_CONFIDENCES,
    ADDRESS_TAG_JUDGEMENT_DECISIONS,
    ADDRESS_TAG_JUDGEMENT_EVIDENCE_KINDS,
    ADDRESS_TAG_JUDGEMENT_LIMITS
} from '@/types';
import { isBase58Address, toVerifiedBase58 } from '../../../lib/tron-address.js';
import { AddressTagJudgementStore } from './AddressTagJudgementStore.js';
import { describeRecordedChange } from './describeRecordedChange.js';
import type { IAddressTagChangeRecorder } from './IAddressTagChangeRecorder.js';
import { requireTagText } from './requireTagText.js';

/** A TRON transaction hash: 64 hexadecimal characters. */
const TRANSACTION_HASH_PATTERN = /^[0-9a-fA-F]{64}$/;

/** Decisions that say something about specific tags, so they must name at least one. */
const DECISIONS_NEEDING_TAGS: readonly AddressTagJudgementDecision[] = ['assert', 'withdraw'];

/**
 * A judgement the ledger refused, with a message the author can correct from.
 * The HTTP layer maps it to a 400 and the AI tools to an input error, so a
 * caller can tell a bad entry from a storage failure.
 */
export class AddressTagJudgementInputError extends Error {}

/** What the ledger needs from the module. */
export interface IAddressTagJudgementLedgerDependencies {
    /** Core database service the ledger is stored through. */
    database: IDatabaseService;
    /** Module-scoped logger, so each append is filed under `tronrelic:address-tags`. */
    logger: ISystemLogService;
}

/**
 * Validates judgements and stores them through the append-only store.
 *
 * The module constructs one instance in `init()` and hands the same instance
 * to the tag service, the admin controller, the AI tools, and the curation
 * types.
 */
export class AddressTagJudgementLedger implements IAddressTagJudgementLedger, IAddressTagChangeRecorder {
    private readonly store: AddressTagJudgementStore;
    private readonly logger: ISystemLogService;

    /**
     * @param deps - The database the ledger is stored in and the module logger.
     */
    constructor(deps: IAddressTagJudgementLedgerDependencies) {
        this.store = new AddressTagJudgementStore(deps.database);
        this.logger = deps.logger;
    }

    /**
     * Create the ledger's indexes. Called from the module's `init()`.
     */
    public async ensureIndexes(): Promise<void> {
        await this.store.ensureIndexes();
    }

    /**
     * Check an entry the way `appendJudgement` would, including that every
     * superseded id is an entry on the same address, without writing it.
     *
     * @param input - The entry to check, possibly straight from a request body or a model.
     * @returns The entry as it would be stored: trimmed, de-duplicated, and normalized.
     */
    public async validateJudgement(input: IAddressTagJudgementInput): Promise<IAddressTagJudgementInput> {
        const raw = (input ?? {}) as unknown as Record<string, unknown>;
        const address = requireAddress(raw.address, 'address');
        const decision = requireOneOf(raw.decision, 'decision', ADDRESS_TAG_JUDGEMENT_DECISIONS);
        const tags = requireTags(raw.tags);
        if (DECISIONS_NEEDING_TAGS.includes(decision) && tags.length === 0) {
            throw new AddressTagJudgementInputError(`Invalid tags: a ${decision} judgement must name at least one tag`);
        }
        const supersedes = requireIdList(raw.supersedes);
        const existing = new Set(await this.store.findExistingIds(address, supersedes));
        const missing = supersedes.filter((id) => !existing.has(id));
        if (missing.length > 0) {
            throw new AddressTagJudgementInputError(`Invalid supersedes: no judgement on ${address} has id ${missing.join(', ')}`);
        }
        return {
            address,
            tags,
            decision,
            reasoning: requireText(raw.reasoning, 'reasoning', ADDRESS_TAG_JUDGEMENT_LIMITS.reasoningMaxLength),
            evidence: requireEvidence(raw.evidence),
            confidence: requireOneOf<AddressTagJudgementConfidence>(raw.confidence, 'confidence', ADDRESS_TAG_JUDGEMENT_CONFIDENCES),
            supersedes
        };
    }

    /**
     * Validate an entry and add it to its address's ledger, logging one info
     * line so the module's Logs tab shows who wrote what decision.
     *
     * @param input - What the author wrote.
     * @param author - Who wrote it, from the trusted request or tool-call context.
     * @param proposal - The curator's decision, when the entry comes from a proposed tag change.
     * @returns The stored entry with its id and time.
     */
    public async appendJudgement(
        input: IAddressTagJudgementInput,
        author: IAddressTagJudgementAuthor,
        proposal?: IAddressTagJudgementProposal
    ): Promise<IAddressTagJudgement> {
        const valid = await this.validateJudgement(input);
        const stored = await this.store.insert({
            address: valid.address,
            tags: valid.tags ?? [],
            decision: valid.decision,
            reasoning: valid.reasoning,
            evidence: valid.evidence ?? [],
            confidence: valid.confidence,
            supersedes: valid.supersedes ?? [],
            author: requireAuthor(author),
            ...(proposal ? { proposal } : {})
        }, new Date());
        this.logger.info(
            {
                judgementId: stored.id,
                address: stored.address,
                tags: stored.tags,
                decision: stored.decision,
                confidence: stored.confidence,
                supersedes: stored.supersedes,
                author: stored.author,
                ...(proposal ? { proposal } : {})
            },
            'Address tag judgement recorded'
        );
        return stored;
    }

    /**
     * Record one tag change that has already happened.
     *
     * It skips `validateJudgement` on purpose. The tag service has validated
     * the tag, and it accepts an address on its shape alone, so refusing a bad
     * checksum here would leave a stored tag with no record of its change. No
     * log line is written, because the tag service already logs its changes.
     *
     * @param address - The address whose tag changed.
     * @param change - What happened.
     * @param author - The admin, machine source, or job that changed it.
     * @param at - When the tag was written, so the entry carries the same time.
     */
    public async recordChange(address: string, change: IAddressTagRecordedChange, author: IAddressTagJudgementAuthor, at: Date): Promise<void> {
        await this.store.insert({
            address,
            // A rename is filed under both texts, so filtering the ledger by
            // either one finds it.
            tags: change.previousTag === undefined ? [change.tag] : [change.previousTag, change.tag],
            decision: 'change',
            reasoning: describeRecordedChange(change),
            evidence: [],
            supersedes: [],
            author,
            change
        }, at);
    }

    /**
     * Read one address's ledger, newest entry first, with each entry on the
     * page marked when a later entry revised it. Entries from rejected
     * proposals are left out unless asked for, and `total` counts only what
     * the query can return.
     *
     * An address with a wrong checksum is refused only when nothing matches.
     * `recordChange` can file an entry under one, and that entry must stay
     * readable. Without a match the text is most likely mistyped or invented,
     * and an empty page would read as "nothing was ever decided here".
     *
     * @param query - The address, an optional tag filter, whether to include
     *   rejected proposals, and the page window.
     * @returns The page, its total, and which of its entries were superseded.
     */
    public async getJudgements(query: IAddressTagJudgementQuery): Promise<IAddressTagJudgementPage> {
        const raw = (query ?? {}) as unknown as Record<string, unknown>;
        const text = typeof raw.address === 'string' ? raw.address.trim() : '';
        const checksumFails = isBase58Address(text) && toVerifiedBase58(text) === null;
        const address = checksumFails ? text : requireAddress(raw.address, 'address');
        const tag = raw.tag === undefined || raw.tag === null || raw.tag === ''
            ? undefined
            : wrapTagError(() => requireTagText(String(raw.tag), { allowReserved: true }));
        const limit = clampWhole(raw.limit, ADDRESS_TAG_JUDGEMENT_LIMITS.pageDefault, 1, ADDRESS_TAG_JUDGEMENT_LIMITS.pageMax);
        const skip = clampWhole(raw.skip, 0, 0, Number.MAX_SAFE_INTEGER);
        const page = await this.store.findPage(address, tag, raw.includeRejected === true, limit, skip);
        if (checksumFails && page.total === 0) {
            requireAddress(raw.address, 'address');
        }
        const supersededBy = await this.store.findSuperseding(address, page.judgements.map((judgement) => judgement.id));
        return { address, judgements: page.judgements, total: page.total, supersededBy };
    }
}

/**
 * Validate an address and return it in base58. The checksum is verified,
 * which is stricter than the tag service's shape check, because a ledger entry
 * is kept for good and one filed under a mistyped address could never be found.
 */
function requireAddress(value: unknown, field: string): string {
    const base58 = typeof value === 'string' ? toVerifiedBase58(value.trim()) : null;
    if (!base58) {
        throw new AddressTagJudgementInputError(`Invalid ${field}: must be a checksum-valid TRON address, base58 (T…) or hex (41…)`);
    }
    return base58;
}

/** Validate a value against a fixed list, so a decision or level outside the type is refused. */
function requireOneOf<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
    if (typeof value !== 'string' || !allowed.includes(value as T)) {
        throw new AddressTagJudgementInputError(`Invalid ${field}: must be one of ${allowed.join(', ')}`);
    }
    return value as T;
}

/** Validate required free text: trimmed, non-empty, and within its length limit. */
function requireText(value: unknown, field: string, maxLength: number): string {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed.length === 0 || trimmed.length > maxLength) {
        throw new AddressTagJudgementInputError(`Invalid ${field}: must be 1 to ${maxLength} characters of text`);
    }
    return trimmed;
}

/**
 * Validate the tags a judgement concerns through the module's one tag-text
 * rule. Reserved machine-source tags are allowed, because the reasoning about
 * a `usdt:` or `ofac:` tag is exactly what an investigator needs to record.
 */
function requireTags(value: unknown): string[] {
    let tags: string[] = [];
    if (value !== undefined && value !== null) {
        if (!Array.isArray(value) || value.length > ADDRESS_TAG_JUDGEMENT_LIMITS.tagsMax) {
            throw new AddressTagJudgementInputError(`Invalid tags: must be a list of at most ${ADDRESS_TAG_JUDGEMENT_LIMITS.tagsMax} tags`);
        }
        tags = [...new Set(value.map((tag) => wrapTagError(() => requireTagText(typeof tag === 'string' ? tag : '', { allowReserved: true }))))];
    }
    return tags;
}

/** Validate a list of earlier judgement ids, dropping duplicates. */
function requireIdList(value: unknown): string[] {
    let ids: string[] = [];
    if (value !== undefined && value !== null) {
        if (!Array.isArray(value) || value.length > ADDRESS_TAG_JUDGEMENT_LIMITS.supersedesMax) {
            throw new AddressTagJudgementInputError(`Invalid supersedes: must be a list of at most ${ADDRESS_TAG_JUDGEMENT_LIMITS.supersedesMax} judgement ids`);
        }
        ids = [...new Set(value.map((id) => (typeof id === 'string' ? id.trim() : '')))];
        if (ids.some((id) => id.length === 0 || id.length > 64)) {
            throw new AddressTagJudgementInputError('Invalid supersedes: each entry must be the id of an earlier judgement');
        }
    }
    return ids;
}

/** Validate the evidence list, checking each reference against the shape its kind requires. */
function requireEvidence(value: unknown): IAddressTagJudgementEvidence[] {
    let evidence: IAddressTagJudgementEvidence[] = [];
    if (value !== undefined && value !== null) {
        if (!Array.isArray(value) || value.length > ADDRESS_TAG_JUDGEMENT_LIMITS.evidenceMax) {
            throw new AddressTagJudgementInputError(`Invalid evidence: must be a list of at most ${ADDRESS_TAG_JUDGEMENT_LIMITS.evidenceMax} items`);
        }
        evidence = value.map((item, index) => requireEvidenceItem(item, index));
    }
    return evidence;
}

/**
 * Validate one evidence item. A transaction hash is lower-cased and an address
 * converted to base58, so two authors citing the same thing store the same
 * reference and a later reader can match them.
 */
function requireEvidenceItem(item: unknown, index: number): IAddressTagJudgementEvidence {
    const raw = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    const field = `evidence[${index}]`;
    const kind = requireOneOf<AddressTagJudgementEvidenceKind>(raw.kind, `${field}.kind`, ADDRESS_TAG_JUDGEMENT_EVIDENCE_KINDS);
    let ref = requireText(raw.ref, `${field}.ref`, ADDRESS_TAG_JUDGEMENT_LIMITS.evidenceRefMaxLength);
    if (kind === 'transaction') {
        if (!TRANSACTION_HASH_PATTERN.test(ref)) {
            throw new AddressTagJudgementInputError(`Invalid ${field}.ref: a transaction reference must be its 64-character hex hash`);
        }
        ref = ref.toLowerCase();
    } else if (kind === 'address') {
        ref = requireAddress(ref, `${field}.ref`);
    } else if (kind === 'url') {
        ref = requireHttpUrl(ref, `${field}.ref`);
    }
    const note = raw.note === undefined || raw.note === null || (typeof raw.note === 'string' && raw.note.trim() === '')
        ? undefined
        : requireText(raw.note, `${field}.note`, ADDRESS_TAG_JUDGEMENT_LIMITS.evidenceNoteMaxLength);
    return { kind, ref, ...(note !== undefined ? { note } : {}) };
}

/**
 * Validate a URL reference, accepting only http and https so a stored link can
 * never run script when an admin opens it.
 *
 * The serialized form is measured against the reference limit a second time
 * because `URL` percent-encodes non-ASCII characters, which can turn input
 * inside the limit into a stored value past it. A tag-change proposal keeps the
 * value this returns and the ledger re-checks it when the curator decides,
 * which on an approval happens after the tag has already been written, so a url
 * accepted on its typed length alone would fail too late to refuse.
 *
 * @param value - The trimmed reference text, already within the raw input limit.
 * @param field - The evidence field name, so the caller can correct the right item.
 * @returns The serialized URL, which is what a later reader compares against.
 */
function requireHttpUrl(value: string, field: string): string {
    let parsed: URL | null = null;
    try {
        parsed = new URL(value);
    } catch {
        parsed = null;
    }
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
        throw new AddressTagJudgementInputError(`Invalid ${field}: a url reference must be an http or https address`);
    }
    const serialized = parsed.toString();
    if (serialized.length > ADDRESS_TAG_JUDGEMENT_LIMITS.evidenceRefMaxLength) {
        throw new AddressTagJudgementInputError(
            `Invalid ${field}: the url is ${serialized.length} characters once encoded, past the ${ADDRESS_TAG_JUDGEMENT_LIMITS.evidenceRefMaxLength}-character limit`
        );
    }
    return serialized;
}

/** Check the author the calling code supplied, so a wiring mistake cannot store an entry with no author. */
function requireAuthor(author: IAddressTagJudgementAuthor): IAddressTagJudgementAuthor {
    if (!author || (author.kind !== 'admin' && author.kind !== 'agent') || typeof author.id !== 'string' || author.id.length === 0) {
        throw new Error('A judgement needs an author with a kind of admin or agent and a non-empty id');
    }
    return { kind: author.kind, id: author.id, ...(author.trigger ? { trigger: author.trigger } : {}) };
}

/** Clamp an optional whole-number paging value into its range, falling back when absent or not a number. */
function clampWhole(value: unknown, fallback: number, min: number, max: number): number {
    const number = value === undefined || value === null || value === '' ? Number.NaN : Math.floor(Number(value));
    return Number.isFinite(number) ? Math.min(Math.max(number, min), max) : fallback;
}

/** Run the shared tag-text rule and turn its refusal into a ledger input error. */
function wrapTagError(check: () => string): string {
    let tag: string;
    try {
        tag = check();
    } catch (error) {
        throw new AddressTagJudgementInputError(error instanceof Error ? error.message : String(error));
    }
    return tag;
}
