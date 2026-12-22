/**
 * @fileoverview Admin HTTP layer for address tags — the mutating surface plus
 * the management-table search, gated to the admin group.
 *
 * Thin wrapper by design: validates only the envelope (arrays present and
 * well-typed), then delegates to the service, which owns all business logic.
 * The `requireAdmin` gate (admin-group session or `ADMIN_API_TOKEN`) is
 * applied at mount time by the module.
 */

import type { Request, Response } from 'express';
import type { IAddressTagCreateInput, IAddressTagPair, IAddressTagRename, IAddressTagService, ISystemLogService } from '@/types';
import { actorFromAdminRequest } from '../../../services/content-actor.js';

/**
 * Controller exposing create, rename, delete, and paged search over tag
 * assignments.
 */
export class AddressTagsAdminController {
    /**
     * @param service - The central tag service all handlers delegate to.
     * @param logger - Module-scoped logger for failure diagnostics.
     */
    constructor(
        private readonly service: IAddressTagService,
        private readonly logger: ISystemLogService
    ) {}

    /**
     * GET /tags?search=&limit=&skip= — paged assignment search for the
     * `/system/address-tags` table.
     */
    searchTags = async (req: Request, res: Response): Promise<void> => {
        try {
            const search = typeof req.query.search === 'string' ? req.query.search : undefined;
            const limit = req.query.limit ? Number(req.query.limit) : undefined;
            const skip = req.query.skip ? Number(req.query.skip) : undefined;
            res.json({ tags: await this.service.searchTags({ search, limit, skip }) });
        } catch (error) {
            this.fail(res, error, 'Failed to search address tags');
        }
    };

    /**
     * GET /summary?limit= — the tag vocabulary with per-tag address counts and
     * the collection-wide totals, backing the summary panel on the Tags tab.
     *
     * Admin-gated alongside the rest of this controller rather than sitting on
     * the public read surface, because a count per tag describes the whole
     * collection: it would tell any visitor how many addresses the deployment
     * holds under `ofac:sdn` without their needing to find one.
     */
    getSummary = async (req: Request, res: Response): Promise<void> => {
        try {
            const limit = req.query.limit ? Number(req.query.limit) : undefined;
            res.json({ summary: await this.service.getTagSummary({ limit }) });
        } catch (error) {
            this.fail(res, error, 'Failed to summarize address tags');
        }
    };

    /**
     * GET /addresses?search=&limit=&skip= — address-oriented search backing the
     * `/system/address-tags` table, where one row is one address carrying all
     * of its tags. `limit`/`skip` count addresses, so a page never splits an
     * address's tag list across the boundary.
     */
    searchAddresses = async (req: Request, res: Response): Promise<void> => {
        try {
            const search = typeof req.query.search === 'string' ? req.query.search : undefined;
            const limit = req.query.limit ? Number(req.query.limit) : undefined;
            const skip = req.query.skip ? Number(req.query.skip) : undefined;
            res.json({ addresses: await this.service.searchAddresses({ search, limit, skip }) });
        } catch (error) {
            this.fail(res, error, 'Failed to search tagged addresses');
        }
    };

    /**
     * POST /tags — create assignments, or change the expiry of ones already
     * there. Body: `{ tags: IAddressTagCreateInput[] }`, with `observedAt` as
     * an ISO string.
     */
    createTags = async (req: Request, res: Response): Promise<void> => {
        try {
            const tags = requireCreateInputs(req.body?.tags);
            if (!tags) {
                res.status(400).json({
                    error: 'Body must be { tags: [{ address, tag, expiresAfterDays?: number or null, observedAt?: ISO date string }] }'
                });
                return;
            }
            res.status(201).json({
                tags: await this.service.createTags(tags, actorFromAdminRequest(req).id)
            });
        } catch (error) {
            this.fail(res, error, 'Failed to create address tags');
        }
    };

    /**
     * PATCH /tags — rename assignments. Body: `{ renames: IAddressTagRename[] }`.
     */
    updateTags = async (req: Request, res: Response): Promise<void> => {
        try {
            const renames = requirePairArray(req.body?.renames, ['address', 'oldTag', 'newTag']);
            if (!renames) {
                res.status(400).json({ error: 'Body must be { renames: [{ address, oldTag, newTag }] }' });
                return;
            }
            res.json({
                tags: await this.service.updateTags(renames as unknown as IAddressTagRename[], actorFromAdminRequest(req).id)
            });
        } catch (error) {
            this.fail(res, error, 'Failed to rename address tags');
        }
    };

    /**
     * POST /tags/delete — delete assignments. Body: `{ tags: IAddressTagPair[] }`.
     * A POST rather than DELETE because the operation carries a body payload.
     */
    deleteTags = async (req: Request, res: Response): Promise<void> => {
        try {
            const tags = requirePairArray(req.body?.tags, ['address', 'tag']);
            if (!tags) {
                res.status(400).json({ error: 'Body must be { tags: [{ address, tag }] }' });
                return;
            }
            res.json({
                deleted: await this.service.deleteTags(tags as unknown as IAddressTagPair[], actorFromAdminRequest(req).id)
            });
        } catch (error) {
            this.fail(res, error, 'Failed to delete address tags');
        }
    };

    /**
     * POST /tags/delete-by-tag — remove tags from every address carrying
     * them. Body: `{ tags: string[] }`. A POST because the operation carries
     * a body payload, and a route of its own rather than a flag on
     * `/tags/delete` because the two take different envelopes and a reader
     * of the audit log should see which one an operator used.
     */
    deleteTagsByTag = async (req: Request, res: Response): Promise<void> => {
        try {
            const tags = requireStringArray(req.body?.tags);
            if (!tags) {
                res.status(400).json({ error: 'Body must be { tags: [string] }' });
                return;
            }
            res.json(await this.service.deleteTagsByTag(tags, actorFromAdminRequest(req).id));
        } catch (error) {
            this.fail(res, error, 'Failed to delete address tags everywhere');
        }
    };

    /**
     * Map service validation throws to 400 and everything else to 500.
     *
     * @param res - Response to write the failure to.
     * @param error - The thrown error.
     * @param message - Log line describing which handler failed.
     */
    private fail(res: Response, error: unknown, message: string): void {
        const text = error instanceof Error ? error.message : 'Unknown error';
        if (/^Invalid|^Batch exceeds/.test(text)) {
            res.status(400).json({ error: text });
            return;
        }
        this.logger.error({ error }, message);
        res.status(500).json({ error: message });
    }
}

/**
 * Envelope check for a tag-value body: a non-empty array of strings. The
 * values themselves are validated by the service, which is where the tag
 * rules live.
 *
 * @param value - Raw body field.
 * @returns The array when structurally valid, otherwise null.
 */
function requireStringArray(value: unknown): string[] | null {
    if (!Array.isArray(value) || value.length === 0) {
        return null;
    }
    return value.every((item) => typeof item === 'string') ? (value as string[]) : null;
}

/**
 * Envelope check for a create body, turning the evidence date from the string
 * JSON carries into the `Date` the service works with. An unreadable date
 * becomes an invalid `Date`, which the service refuses with its own message.
 *
 * @param value - Raw body field.
 * @returns The create inputs when structurally valid, otherwise null.
 */
function requireCreateInputs(value: unknown): IAddressTagCreateInput[] | null {
    const items = requirePairArray(value, ['address', 'tag']) as Array<Record<string, unknown>> | null;
    const wellTyped = items !== null && items.every((item) =>
        (item.expiresAfterDays === undefined || item.expiresAfterDays === null || typeof item.expiresAfterDays === 'number')
        && (item.observedAt === undefined || typeof item.observedAt === 'string'));
    let inputs: IAddressTagCreateInput[] | null = null;
    if (items && wellTyped) {
        inputs = items.map((item) => ({
            address: item.address as string,
            tag: item.tag as string,
            ...(item.expiresAfterDays !== undefined ? { expiresAfterDays: item.expiresAfterDays as number | null } : {}),
            ...(item.observedAt !== undefined ? { observedAt: new Date(item.observedAt as string) } : {})
        }));
    }
    return inputs;
}

/**
 * Envelope check for mutation bodies: a non-empty array of objects whose
 * required keys are all strings. Field-level validation stays in the service.
 *
 * @param value - Raw body field.
 * @param keys - Keys each element must carry as strings.
 * @returns The array when structurally valid, otherwise null.
 */
function requirePairArray(value: unknown, keys: string[]): Record<string, string>[] | null {
    if (!Array.isArray(value) || value.length === 0) {
        return null;
    }
    for (const item of value) {
        if (typeof item !== 'object' || item === null) {
            return null;
        }
        for (const key of keys) {
            if (typeof (item as Record<string, unknown>)[key] !== 'string') {
                return null;
            }
        }
    }
    return value as Record<string, string>[];
}
