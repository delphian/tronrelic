/**
 * @file curation-module.test.ts
 *
 * Covers the curation module's two-phase lifecycle (init prepares, run mounts +
 * publishes), the CurationService held-item lifecycle (register / hold / decide /
 * edit, disabled-owner blocking, live-preview resolution), and the auto-approve
 * AsyncLocalStorage context's liveness scoping.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type {
    ContentDescriptorFeature,
    IContentClassification,
    IContentSink,
    ICurationItem,
    ICurationType,
    IHookRegistry,
    IMenuService,
    ISyndicationService,
    ISystemLogService
} from '@/types';
import { CurationModule } from '../CurationModule.js';
import { CurationService } from '../services/curation-service.js';
import { CurationQueue } from '../services/curation-queue.js';
import { CurationSinkDefaults } from '../services/curation-sink-defaults.js';
import { runWithCurationAutoApprove, shouldAutoApproveCuration } from '../services/curation-auto-approve-context.js';
import { createMockDatabaseService } from '../../../tests/vitest/mocks/database-service.js';
import { createMockServiceRegistry } from '../../../tests/vitest/mocks/service-registry.js';
import { ContentRegistry, CONTENT_TYPES_SERVICE } from '../../../services/content-registry.js';
import { ContentRouter, CONTENT_ROUTER_SERVICE } from '../../../services/content-router.js';
import { ClassificationGate, AllowAllRoutingPolicy } from '../../../services/content-routing-gate.js';
import { HOOKS } from '../../../hooks/registry.js';

/** Minimal logger that swallows every level and returns itself for `child()`. */
function createMockLogger(): ISystemLogService {
    const logger = {
        info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(),
        child: vi.fn(() => logger)
    };
    return logger as unknown as ISystemLogService;
}

/** Minimal menu service whose `create` records the admin nav registration. */
function createMockMenuService(): IMenuService {
    return { create: vi.fn(async () => ({ _id: 'menu-curation' })) } as unknown as IMenuService;
}

/**
 * Minimal hook registry whose `invoke` is a spy — lets a test assert curation
 * fired the `content.published` seam on approval without wiring the real
 * registry. `register`/`snapshot`/`disposeForPlugin` are inert stubs.
 */
function createMockHookRegistry(): IHookRegistry {
    return {
        invoke: vi.fn(async () => undefined),
        register: vi.fn(() => () => undefined),
        snapshot: vi.fn(() => ({ phases: [] })),
        disposeForPlugin: vi.fn()
    } as unknown as IHookRegistry;
}

/** Build a declarative curation type whose seams are spies, overridable per test. */
function spyCurationType(over: Partial<ICurationType> = {}): ICurationType {
    return {
        typeId: 'x-poster:tweet',
        label: 'Tweet',
        describe: vi.fn(async (ref: Record<string, unknown>) => ({ body: `draft ${String(ref.postId ?? '')}` })),
        decisionStatus: { approved: 'published', rejected: 'rejected' },
        applyEdit: vi.fn(async () => undefined),
        ...over
    };
}

describe('CurationModule', () => {
    let module: CurationModule;
    let mockApp: { use: ReturnType<typeof vi.fn> };
    let mockRegistry: ReturnType<typeof createMockServiceRegistry>;
    let mockMenu: IMenuService;
    let contentRouter: ContentRouter;

    beforeEach(async () => {
        module = new CurationModule();
        mockApp = { use: vi.fn() };
        contentRouter = new ContentRouter(new ClassificationGate(new AllowAllRoutingPolicy()), createMockLogger());
        mockRegistry = createMockServiceRegistry({
            [CONTENT_TYPES_SERVICE]: new ContentRegistry(createMockLogger()),
            [CONTENT_ROUTER_SERVICE]: contentRouter
        });
        mockMenu = createMockMenuService();
        await module.init({
            database: createMockDatabaseService(),
            hookRegistry: createMockHookRegistry(),
            serviceRegistry: mockRegistry,
            menuService: mockMenu,
            app: mockApp as never
        });
    });

    describe('metadata', () => {
        it('identifies as the curation module', () => {
            expect(module.metadata.id).toBe('curation');
            expect(module.metadata.name).toBe('Curation');
            expect(module.metadata.version).toBe('1.0.0');
        });
    });

    describe('lifecycle', () => {
        it('does not mount routes or publish the service during init()', () => {
            expect(mockApp.use).not.toHaveBeenCalled();
            expect(mockRegistry.get('curation')).toBeUndefined();
        });

        it('mounts the admin router, publishes the service, and registers the nav item during run()', async () => {
            await module.run();
            expect(mockApp.use).toHaveBeenCalledWith('/api/admin/system/curation', expect.any(Function));
            expect(mockRegistry.get('curation')).toBeDefined();
            expect(mockMenu.create).toHaveBeenCalledWith(expect.objectContaining({ url: '/system/curation' }));
        });

        it('registers the admin-only Pending, History, Database, and Logs tab nodes in the curation namespace during run()', async () => {
            await module.run();
            for (const tab of ['pending', 'history', 'database', 'logs']) {
                expect(mockMenu.create).toHaveBeenCalledWith(expect.objectContaining({
                    namespace: 'curation',
                    url: `/system/curation?tab=${tab}`,
                    requiresAdmin: true
                }));
            }
        });

        it('registers the curation gate sink on the content router during run()', async () => {
            await module.run();

            const gate = contentRouter.list().find((sink) => sink.id === 'curation:gate');
            expect(gate).toBeDefined();
            // A gate holds anything: empty accepts, narrowest reach.
            expect(gate?.accepts).toEqual([]);
            expect(gate?.reach).toEqual({ egress: 'internal', audience: 'admin' });
        });

        it('throws when run() is called before init()', async () => {
            await expect(new CurationModule().run()).rejects.toThrow();
        });
    });
});

describe('CurationService', () => {
    /**
     * Build a curation service over a fresh mock database. An optional hook
     * registry lets a test assert the `content.published` seam fires on approval.
     */
    function makeService(hookRegistry?: IHookRegistry): CurationService {
        const logger = createMockLogger();
        const queue = new CurationQueue(logger, createMockDatabaseService());
        return new CurationService(logger, queue, new ContentRegistry(logger), undefined, undefined, hookRegistry);
    }

    it('registers types and reports them', () => {
        const service = makeService();
        const type = spyCurationType();
        service.registerType(type, 'x-poster');

        expect(service.hasType('x-poster:tweet')).toBe(true);
        expect(service.getType('x-poster:tweet')).toBe(type);
        expect(service.listTypes()).toEqual([{ typeId: 'x-poster:tweet', label: 'Tweet', providerId: 'x-poster' }]);
    });

    it('holds an effect: caches the preview from describe() and stores it pending', async () => {
        const service = makeService();
        const type = spyCurationType();
        service.registerType(type, 'x-poster');

        const item = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' }, source: 'ai-tool:x-post-tweet' });

        expect(item.status).toBe('pending');
        expect(item.preview.body).toBe('draft p1');
        expect(item.providerId).toBe('x-poster');
        expect(item.source).toBe('ai-tool:x-post-tweet');
        expect(type.describe).toHaveBeenCalledWith({ postId: 'p1' });
        expect(await service.countPending()).toBe(1);
    });

    describe('getChanges', () => {
        const changeSet = { baseline: 'approved' as const, changes: [], unchangedFields: ['Title'] };

        it('asks the owning type to compare a pending item with its live version', async () => {
            const service = makeService();
            const describeChanges = vi.fn(async () => changeSet);
            service.registerType(spyCurationType({ describeChanges }), 'x-poster');
            const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

            expect(await service.getChanges(held.id)).toEqual(changeSet);
            expect(describeChanges).toHaveBeenCalledWith({ postId: 'p1' });
        });

        it('returns null for a type that cannot compare versions', async () => {
            const service = makeService();
            service.registerType(spyCurationType(), 'x-poster');
            const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

            expect(await service.getChanges(held.id)).toBeNull();
        });

        it('returns null for a decided item, whose history keeps its frozen snapshot', async () => {
            const service = makeService();
            const describeChanges = vi.fn(async () => changeSet);
            service.registerType(spyCurationType({ describeChanges }), 'x-poster');
            const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });
            await service.reject(held.id, 'admin-1');
            // The rejection itself compares once, to freeze the record.
            const callsAfterDecision = describeChanges.mock.calls.length;

            expect(await service.getChanges(held.id)).toBeNull();
            expect(describeChanges.mock.calls.length).toBe(callsAfterDecision);
        });

        it('freezes the comparison into the decision record, taken before the commit', async () => {
            // Approving managed content makes the edit the live version, so a
            // comparison taken after the commit would always be empty.
            const service = makeService();
            const order: string[] = [];
            const describeChanges = vi.fn(async () => { order.push('compare'); return changeSet; });
            const applyEdit = vi.fn(async () => { order.push('commit'); });
            service.registerType(spyCurationType({ describeChanges, applyEdit }), 'x-poster');
            const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

            const decided = await service.approve(held.id, 'admin-1');

            expect(decided?.changes).toEqual(changeSet);
            expect(order).toEqual(['compare', 'commit']);
            const { items: [record] } = await service.listHistory({ limit: 25, skip: 0 });
            expect(record.changes).toEqual(changeSet);
        });

        it('records a rejection\'s comparison too, so history shows what was turned down', async () => {
            const service = makeService();
            service.registerType(spyCurationType({ describeChanges: vi.fn(async () => changeSet) }), 'x-poster');
            const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

            const decided = await service.reject(held.id, 'admin-1');

            expect(decided?.changes).toEqual(changeSet);
        });

        it('still records the decision when the decision-time comparison fails', async () => {
            const service = makeService();
            service.registerType(spyCurationType({ describeChanges: vi.fn(async () => { throw new Error('boom'); }) }), 'x-poster');
            const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

            const decided = await service.approve(held.id, 'admin-1');

            expect(decided?.status).toBe('approved');
            expect(decided?.changes).toBeUndefined();
        });

        it('returns null instead of failing when the comparison throws', async () => {
            const service = makeService();
            service.registerType(spyCurationType({ describeChanges: vi.fn(async () => { throw new Error('boom'); }) }), 'x-poster');
            const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

            expect(await service.getChanges(held.id)).toBeNull();
        });
    });

    it('throws when holding for an unregistered type', async () => {
        const service = makeService();
        await expect(service.hold({ typeId: 'nope:thing', ref: {} })).rejects.toThrow(/nope:thing/);
    });

    it('approve records the decision then commits via applyEdit', async () => {
        const service = makeService();
        const type = spyCurationType();
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

        const decided = await service.approve(held.id, 'admin-1');

        expect(decided?.status).toBe('approved');
        expect(decided?.decidedBy).toBe('admin-1');
        expect(type.applyEdit).toHaveBeenCalledWith({ postId: 'p1' }, { status: 'published' }, { actorId: 'admin-1' });
        expect(await service.countPending()).toBe(0);
    });

    it('reject records the decision then commits via applyEdit', async () => {
        const service = makeService();
        const type = spyCurationType();
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: {} });

        const decided = await service.reject(held.id, 'admin-1');

        expect(decided?.status).toBe('rejected');
        expect(type.applyEdit).toHaveBeenCalledWith({}, { status: 'rejected' }, { actorId: 'admin-1' });
    });

    it('fires content.published on approval with the type, ref, and decision-time descriptor', async () => {
        const hookRegistry = createMockHookRegistry();
        const service = makeService(hookRegistry);
        service.registerType(spyCurationType(), 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

        await service.approve(held.id, 'admin-1');

        expect(hookRegistry.invoke).toHaveBeenCalledWith(
            HOOKS.content.published,
            { typeId: 'x-poster:tweet', ref: { postId: 'p1' }, descriptor: { body: 'draft p1' } }
        );
    });

    it('does not fire content.published on rejection', async () => {
        const hookRegistry = createMockHookRegistry();
        const service = makeService(hookRegistry);
        service.registerType(spyCurationType(), 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

        await service.reject(held.id, 'admin-1');

        expect(hookRegistry.invoke).not.toHaveBeenCalled();
    });

    it('does not fire content.published when the type declares no approved status word', async () => {
        // A sink-carried type omits decisionStatus.approved: approval commits no
        // canonical content synchronously (commit() is a no-op), so the hook must
        // stay silent — the "went live" moment is the async sink delivery instead.
        const hookRegistry = createMockHookRegistry();
        const service = makeService(hookRegistry);
        service.registerType(spyCurationType({ decisionStatus: { rejected: 'rejected' } }), 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

        await service.approve(held.id, 'admin-1');

        expect(hookRegistry.invoke).not.toHaveBeenCalled();
    });

    /**
     * Guards the leak where approving a configuration change, such as a saved
     * prompt edit, handed its descriptor to every unfiltered hook-bound prompt.
     */
    it('does not fire content.published when the type declares announcesPublication: false', async () => {
        const hookRegistry = createMockHookRegistry();
        const service = makeService(hookRegistry);
        const type = spyCurationType({ announcesPublication: false });
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

        await service.approve(held.id, 'admin-1');

        expect(type.applyEdit).toHaveBeenCalledWith({ postId: 'p1' }, { status: 'published' }, { actorId: 'admin-1' });
        expect(hookRegistry.invoke).not.toHaveBeenCalled();
    });

    /**
     * Guards the bypass where the service token approved an item whose type
     * grants something only a signed-in admin may grant.
     */
    it('refuses an approval without a signed-in curator when the type requires one, leaving the item pending', async () => {
        const service = makeService();
        const type = spyCurationType({ requiresSignedInCurator: true });
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

        await expect(service.approve(held.id)).rejects.toThrow(/signed-in admin/);
        await expect(service.approve(held.id, 'system:policy-auto-approve')).rejects.toThrow(/signed-in admin/);

        expect(type.applyEdit).not.toHaveBeenCalled();
        expect((await service.get(held.id))?.status).toBe('pending');

        const decided = await service.approve(held.id, 'admin-1');
        expect(decided?.status).toBe('approved');
    });

    it('still lets the service token reject an item whose type requires a signed-in curator', async () => {
        const service = makeService();
        const type = spyCurationType({ requiresSignedInCurator: true });
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

        const decided = await service.reject(held.id);

        expect(decided?.status).toBe('rejected');
        expect(type.applyEdit).toHaveBeenCalledWith({ postId: 'p1' }, { status: 'rejected' }, { actorId: undefined });
    });

    it('skips the auto-approve bypass for a type that requires a signed-in curator', async () => {
        const service = makeService();
        const type = spyCurationType({ requiresSignedInCurator: true });
        service.registerType(type, 'x-poster');

        const held = await runWithCurationAutoApprove(true, () => service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } }));

        expect(held.status).toBe('pending');
        expect(type.applyEdit).not.toHaveBeenCalled();
    });

    it('omits the approve transition when the type declares no approved status word', async () => {
        const service = makeService();
        // A type that declares only a rejection word: with no `approved` word,
        // approval writes nothing; rejection writes its word.
        const applyEdit = vi.fn(async () => undefined);
        const type = spyCurationType({
            decisionStatus: { rejected: 'rejected' },
            applyEdit
        });
        service.registerType(type, 'x-poster');

        const approvedHeld = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'a' } });
        const approved = await service.approve(approvedHeld.id, 'admin-1');
        expect(approved?.status).toBe('approved');
        // No `approved` word declared → no transition written on approval.
        expect(applyEdit).not.toHaveBeenCalled();

        const rejectedHeld = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'b' } });
        await service.reject(rejectedHeld.id, 'admin-1');
        expect(applyEdit).toHaveBeenCalledWith({ postId: 'b' }, { status: 'rejected' }, { actorId: 'admin-1' });
    });

    it('blocks a decision when the owning type is unregistered, leaving the item pending', async () => {
        const service = makeService();
        const type = spyCurationType();
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: {} });

        service.unregisterType('x-poster:tweet');
        const decided = await service.approve(held.id, 'admin-1');

        expect(decided).toBeNull();
        expect(type.applyEdit).not.toHaveBeenCalled();
        expect(await service.countPending()).toBe(1); // not lost — waits for the owner to return
    });

    it('dismisses an item whose owning type is unregistered, recording who and why without calling the owner', async () => {
        const hookRegistry = createMockHookRegistry();
        const service = makeService(hookRegistry);
        const type = spyCurationType();
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });

        service.unregisterType('x-poster:tweet');
        const dismissed = await service.dismiss(held.id, 'admin-1', "Owning provider 'x-poster' is not registered");

        expect(dismissed?.status).toBe('dismissed');
        expect(dismissed?.decidedBy).toBe('admin-1');
        expect(dismissed?.dismissReason).toBe("Owning provider 'x-poster' is not registered");
        expect(type.applyEdit).not.toHaveBeenCalled();
        expect(hookRegistry.invoke).not.toHaveBeenCalled();
        expect(await service.countPending()).toBe(0);

        // The dismissal stays on the audit trail alongside approvals and rejections.
        const { items: history } = await service.listHistory({ limit: 25, skip: 0 });
        expect(history.map((item) => item.id)).toEqual([held.id]);
        expect(history[0].dismissReason).toBe("Owning provider 'x-poster' is not registered");
    });

    it('refuses to dismiss an item whose owning type is registered, leaving it pending', async () => {
        const service = makeService();
        const type = spyCurationType();
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: {} });

        const dismissed = await service.dismiss(held.id, 'admin-1', 'not needed');

        expect(dismissed).toBeNull();
        expect(type.applyEdit).not.toHaveBeenCalled();
        expect(await service.countPending()).toBe(1);
    });

    it('returns null when dismissing an item that is already decided', async () => {
        const service = makeService();
        service.registerType(spyCurationType(), 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: {} });
        await service.reject(held.id, 'admin-1');

        service.unregisterType('x-poster:tweet');

        expect(await service.dismiss(held.id, 'admin-2', 'late')).toBeNull();
        expect((await service.get(held.id))?.status).toBe('rejected');
    });

    it('surfaces a failed commit to the caller while leaving the decision recorded', async () => {
        const service = makeService();
        const type = spyCurationType({ applyEdit: vi.fn(async () => { throw new Error('publish failed'); }) });
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: {} });

        // The commit failure propagates so the curator is not shown a false success...
        await expect(service.approve(held.id, 'admin-1')).rejects.toThrow('publish failed');
        // ...but the decision still stands — the item has left the pending queue.
        expect(await service.countPending()).toBe(0);
    });

    it('resolves a live preview for pending items in listPending and get', async () => {
        const service = makeService();
        let stored = 'v1';
        const type = spyCurationType({ describe: vi.fn(async () => ({ body: stored })) });
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });
        expect(held.preview.body).toBe('v1');

        // The provider's record changes out of band; the cached snapshot is stale.
        stored = 'v2';
        expect((await service.listPending())[0].preview.body).toBe('v2');
        expect((await service.get(held.id))?.preview.body).toBe('v2');
    });

    it('edit falls back to the patched body when re-describe fails', async () => {
        const service = makeService();
        let calls = 0;
        const type = spyCurationType({
            describe: vi.fn(async () => {
                calls += 1;
                if (calls === 1) {
                    return { body: 'original', editable: true }; // hold-time snapshot
                }
                throw new Error('describe boom'); // re-describe after the edit
            }),
            applyEdit: vi.fn(async () => undefined)
        });
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: {} });

        const updated = await service.edit(held.id, { body: 'edited' }, 'admin-1');

        expect(type.applyEdit).toHaveBeenCalledOnce();
        // The edit applied; a failed re-describe must not report failure — fall
        // back to the patched body so the snapshot still advances.
        expect(updated?.preview.body).toBe('edited');
    });

    it('edit applies the patch through the type, then re-derives and re-caches the preview', async () => {
        const service = makeService();
        // Simulate the owning plugin's record: applyEdit mutates it, describe reads it.
        let stored = 'original';
        const type = spyCurationType({
            describe: vi.fn(async () => ({ body: stored, editable: true })),
            applyEdit: vi.fn(async (_ref, patch) => { if (typeof patch.body === 'string') stored = patch.body; })
        });
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } });
        expect(held.preview.body).toBe('original');

        const updated = await service.edit(held.id, { body: 'edited' }, 'admin-1');

        // applyEdit now receives the opaque ref (content self-mutation), not the curation envelope.
        expect(type.applyEdit).toHaveBeenCalledWith(expect.objectContaining({ postId: 'p1' }), { body: 'edited' }, { actorId: 'admin-1' });
        expect(updated?.preview.body).toBe('edited');
        // The cached snapshot is refreshed too, so the disabled-owner fallback is current.
        expect((await service.get(held.id))?.preview.body).toBe('edited');
        expect(await service.countPending()).toBe(1); // edit does not decide the item
    });

    // Removed: "edit returns null for a type that is not editable". Under the
    // collapsed contract applyEdit is required on every curation type, so a
    // non-editable type (missing applyEdit) is no longer representable.
});

/**
 * The history keeps every decision forever, so it is read one page at a time
 * and filtered by decision and type. These tests store decided envelopes
 * directly, with fixed decision times, so the order the pages come back in is
 * known rather than depending on how fast decisions ran.
 */
describe('CurationService history paging', () => {
    /** Reference instant the sample decisions are spaced back from. */
    const NOW = Date.parse('2026-11-17T12:00:00.000Z');

    /**
     * Build a decided envelope `minutesAgo` minutes before {@link NOW}.
     *
     * @param id - The envelope id, which the assertions compare.
     * @param minutesAgo - How long before the reference instant it was decided.
     * @param over - Fields that differ from an approved tweet.
     * @returns The envelope.
     */
    function decided(id: string, minutesAgo: number, over: Partial<ICurationItem> = {}): ICurationItem {
        return {
            id,
            typeId: 'x-poster:tweet',
            providerId: 'x-poster',
            ref: { postId: id },
            preview: { title: id },
            status: 'approved',
            createdAt: new Date(NOW - (minutesAgo + 60) * 60_000),
            decidedAt: new Date(NOW - minutesAgo * 60_000),
            ...over
        };
    }

    /**
     * Build a service over a queue seeded with five decisions across three
     * types, plus one pending item that the history must never list.
     *
     * @returns The service, for paging calls.
     */
    async function makeHistoryService(): Promise<CurationService> {
        const logger = createMockLogger();
        const queue = new CurationQueue(logger, createMockDatabaseService());
        const seed: ICurationItem[] = [
            decided('a', 1),
            decided('b', 2, { status: 'rejected' }),
            decided('c', 3, { typeId: 'core:page', providerId: 'pages' }),
            decided('d', 4, { typeId: 'removed:thing', providerId: 'removed', status: 'dismissed' }),
            decided('e', 5),
            { ...decided('p', 0, { typeId: 'pending:only', status: 'pending' }), decidedAt: undefined }
        ];
        for (const item of seed) {
            await queue.insert(item);
        }
        return new CurationService(logger, queue, new ContentRegistry(logger));
    }

    it('pages the decided items newest decision first and counts every match', async () => {
        const service = await makeHistoryService();

        const first = await service.listHistory({ limit: 2, skip: 0 });
        const second = await service.listHistory({ limit: 2, skip: 2 });
        const last = await service.listHistory({ limit: 2, skip: 4 });

        expect(first.items.map((item) => item.id)).toEqual(['a', 'b']);
        expect(second.items.map((item) => item.id)).toEqual(['c', 'd']);
        expect(last.items.map((item) => item.id)).toEqual(['e']);
        expect([first.total, second.total, last.total]).toEqual([5, 5, 5]);
    });

    it('bounds a page size the caller did not validate', async () => {
        const service = await makeHistoryService();

        const page = await service.listHistory({ limit: 0, skip: -3 });

        expect(page.items.map((item) => item.id)).toEqual(['a']);
    });

    it('filters by decision, counting only the matches', async () => {
        const service = await makeHistoryService();

        const page = await service.listHistory({ limit: 25, skip: 0, decision: 'approved' });

        expect(page.items.map((item) => item.id)).toEqual(['a', 'c', 'e']);
        expect(page.total).toBe(3);
    });

    it('filters by type and decision together', async () => {
        const service = await makeHistoryService();

        const page = await service.listHistory({ limit: 25, skip: 0, decision: 'approved', typeId: 'x-poster:tweet' });

        expect(page.items.map((item) => item.id)).toEqual(['a', 'e']);
        expect(page.total).toBe(2);
    });

    it('offers every decided type for the filter, labelled from the registry and unaffected by the filters', async () => {
        const service = await makeHistoryService();
        service.registerType(spyCurationType(), 'x-poster');

        const page = await service.listHistory({ limit: 1, skip: 0, decision: 'dismissed' });

        // The pending item's type is left out; a removed type keeps its id as its label.
        expect(page.types).toEqual([
            { typeId: 'core:page', label: 'core:page' },
            { typeId: 'removed:thing', label: 'removed:thing' },
            { typeId: 'x-poster:tweet', label: 'Tweet' }
        ]);
    });

    it('overlays live delivery state onto the returned page only', async () => {
        const logger = createMockLogger();
        const queue = new CurationQueue(logger, createMockDatabaseService());
        await queue.insert(decided('a', 1, { sinks: [{ sinkId: 'blog:site', status: 'pending' }] }));
        await queue.insert(decided('b', 2, { sinks: [{ sinkId: 'blog:site', status: 'pending' }] }));
        const service = new CurationService(logger, queue, new ContentRegistry(logger));
        const getLegsForOrigins = vi.fn(async () => ({
            a: [{ legId: 'leg-a', originId: 'a', originKind: 'curation', sinkId: 'blog:site', status: 'delivered', attempts: 1, maxAttempts: 5 }]
        }));
        service.setSyndicationResolver(() => ({ getLegsForOrigins }) as unknown as ISyndicationService);

        const page = await service.listHistory({ limit: 1, skip: 0 });

        expect(getLegsForOrigins).toHaveBeenCalledWith(['a']);
        expect(page.items[0].sinks).toEqual([{ sinkId: 'blog:site', status: 'delivered' }]);
    });
});

describe('CurationService sink selection', () => {
    /** Build a publish-kind sink with a spy `deliver` for fan-out assertions. */
    function makePublishSink(
        id: string,
        accepts: ContentDescriptorFeature[],
        reach: IContentClassification,
        deliver: IContentSink['deliver']
    ): IContentSink {
        return { id, kind: 'publish', accepts, reach, deliver };
    }

    /**
     * Build a curation service wired with a real content router (seeded with the
     * given sinks) and a real defaults store, both over one mock database.
     */
    function makeSinkService(sinks: IContentSink[]): { service: CurationService } {
        const logger = createMockLogger();
        const db = createMockDatabaseService();
        const queue = new CurationQueue(logger, db);
        const router = new ContentRouter(new ClassificationGate(new AllowAllRoutingPolicy()), logger);
        for (const sink of sinks) {
            router.register(sink, 'core');
        }
        const defaults = new CurationSinkDefaults(logger, db);
        const service = new CurationService(logger, queue, new ContentRegistry(logger), router, defaults);
        return { service };
    }

    /** A sinks-enabled type rendering a body; ceiling overridable per test. */
    function postType(over: Partial<ICurationType> = {}): ICurationType {
        return spyCurationType({
            typeId: 'media:post',
            label: 'Media Post',
            publishesToSinks: true,
            describe: vi.fn(async () => ({ body: 'hello world' })),
            ...over
        });
    }

    it('lists eligible publish sinks for a sinks-enabled type', async () => {
        const sink = makePublishSink('core:internal-publish', ['body'], { egress: 'internal', audience: 'admin' }, vi.fn(async () => undefined));
        const { service } = makeSinkService([sink]);
        service.registerType(postType(), 'media');
        const held = await service.hold({ typeId: 'media:post', ref: {} });

        const eligible = await service.listEligibleSinks(held.id);
        expect(eligible.map((d) => d.sinkId)).toEqual(['core:internal-publish']);
        expect(eligible[0].defaultSelected).toBe(false);
    });

    it('lists no sinks for a type that does not publish to sinks', async () => {
        const sink = makePublishSink('core:internal-publish', ['body'], { egress: 'internal', audience: 'admin' }, vi.fn());
        const { service } = makeSinkService([sink]);
        service.registerType(spyCurationType(), 'x-poster'); // no publishesToSinks
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: {} });

        expect(await service.listEligibleSinks(held.id)).toEqual([]);
    });

    it('excludes a publish sink whose reach exceeds the type ceiling (gate bounds the picker)', async () => {
        const external = makePublishSink('x:tweet', ['body'], { egress: 'external', audience: 'public' }, vi.fn());
        const { service } = makeSinkService([external]);
        service.registerType(postType(), 'media'); // no classification → restrictive {internal,admin} ceiling
        const held = await service.hold({ typeId: 'media:post', ref: {} });

        expect(await service.listEligibleSinks(held.id)).toEqual([]);
    });

    it('includes an external publish sink once the type raises its classification ceiling', async () => {
        const external = makePublishSink('x:tweet', ['body'], { egress: 'external', audience: 'public' }, vi.fn());
        const { service } = makeSinkService([external]);
        service.registerType(postType({ classification: { egress: 'external', audience: 'public' } }), 'media');
        const held = await service.hold({ typeId: 'media:post', ref: {} });

        expect((await service.listEligibleSinks(held.id)).map((d) => d.sinkId)).toEqual(['x:tweet']);
    });

    it('excludes a publish sink whose required feature is absent (structural floor)', async () => {
        const mediaSink = makePublishSink('core:media', ['media'], { egress: 'internal', audience: 'admin' }, vi.fn());
        const { service } = makeSinkService([mediaSink]);
        service.registerType(postType(), 'media'); // body present, no media
        const held = await service.hold({ typeId: 'media:post', ref: {} });

        expect(await service.listEligibleSinks(held.id)).toEqual([]);
    });

    it('approve fans out to the selected sink and records the outcome', async () => {
        const deliver = vi.fn(async () => undefined);
        const sink = makePublishSink('core:internal-publish', ['body'], { egress: 'internal', audience: 'admin' }, deliver);
        const { service } = makeSinkService([sink]);
        const type = postType();
        service.registerType(type, 'media');
        const held = await service.hold({ typeId: 'media:post', ref: {} });

        const decided = await service.approve(held.id, 'admin-1', [{ sinkId: 'core:internal-publish' }]);

        expect(deliver).toHaveBeenCalledOnce();
        expect(decided?.sinks).toEqual([{ sinkId: 'core:internal-publish', status: 'delivered' }]);
        // The outcomes are persisted on the item.
        expect((await service.get(held.id))?.sinks).toEqual([{ sinkId: 'core:internal-publish', status: 'delivered' }]);
    });

    it('records a failed sink without blocking the decision or its commit', async () => {
        const deliver = vi.fn(async () => { throw new Error('boom'); });
        const sink = makePublishSink('core:internal-publish', ['body'], { egress: 'internal', audience: 'admin' }, deliver);
        const { service } = makeSinkService([sink]);
        const type = postType();
        service.registerType(type, 'media');
        const held = await service.hold({ typeId: 'media:post', ref: {} });

        const decided = await service.approve(held.id, 'admin-1', [{ sinkId: 'core:internal-publish' }]);

        expect(decided?.status).toBe('approved');
        expect(decided?.sinks?.[0]).toMatchObject({ sinkId: 'core:internal-publish', status: 'failed', error: 'boom' });
        expect(type.applyEdit).toHaveBeenCalledOnce(); // the decision still commits
    });

    it('records a refused sink distinctly from a failure (sink declined, decision still commits)', async () => {
        // A returned refusal — not a throw — is the sink's settled "will not render this",
        // recorded as `refused` with the reason verbatim rather than as a `failed` error.
        const deliver = vi.fn(async () => ({ refused: true as const, reason: 'cannot render this faithfully' }));
        const sink = makePublishSink('core:internal-publish', ['body'], { egress: 'internal', audience: 'admin' }, deliver);
        const { service } = makeSinkService([sink]);
        const type = postType();
        service.registerType(type, 'media');
        const held = await service.hold({ typeId: 'media:post', ref: {} });

        const decided = await service.approve(held.id, 'admin-1', [{ sinkId: 'core:internal-publish' }]);

        expect(decided?.status).toBe('approved');
        expect(decided?.sinks?.[0]).toMatchObject({
            sinkId: 'core:internal-publish',
            status: 'refused',
            reason: 'cannot render this faithfully'
        });
        expect(decided?.sinks?.[0]).not.toHaveProperty('error'); // a refusal is not a failure
        expect(type.applyEdit).toHaveBeenCalledOnce(); // a refusal does not undo the decision
    });

    it('sends nothing to a selected sink when the commit fails, and records the sink as not sent', async () => {
        // The owning type refuses the approval at commit, as managed content
        // does for a superseded hold. Delivering first would publish content
        // the platform never made live.
        const deliver = vi.fn(async () => undefined);
        const sink = makePublishSink('core:internal-publish', ['body'], { egress: 'internal', audience: 'admin' }, deliver);
        const { service } = makeSinkService([sink]);
        const type = postType({ applyEdit: vi.fn(async () => { throw new Error('superseded'); }) });
        service.registerType(type, 'media');
        const held = await service.hold({ typeId: 'media:post', ref: {} });

        await expect(service.approve(held.id, 'admin-1', [{ sinkId: 'core:internal-publish' }])).rejects.toThrow('superseded');

        expect(deliver).not.toHaveBeenCalled();
        expect((await service.get(held.id))?.sinks).toEqual([
            { sinkId: 'core:internal-publish', status: 'failed', error: 'The approval did not commit, so nothing was sent' }
        ]);
    });

    it('rejects an ineligible sink before recording the decision (item stays pending)', async () => {
        const sink = makePublishSink('core:internal-publish', ['body'], { egress: 'internal', audience: 'admin' }, vi.fn());
        const { service } = makeSinkService([sink]);
        const type = postType();
        service.registerType(type, 'media');
        const held = await service.hold({ typeId: 'media:post', ref: {} });

        await expect(service.approve(held.id, 'admin-1', [{ sinkId: 'core:nonexistent' }])).rejects.toThrow(/not an eligible publish sink/);
        expect(type.applyEdit).not.toHaveBeenCalled();
        expect(await service.countPending()).toBe(1);
    });

    it('pre-selects a sink saved as the type default', async () => {
        const sink = makePublishSink('core:internal-publish', ['body'], { egress: 'internal', audience: 'admin' }, vi.fn());
        const { service } = makeSinkService([sink]);
        service.registerType(postType(), 'media');
        await service.setSinkDefaults('media:post', ['core:internal-publish']);
        const held = await service.hold({ typeId: 'media:post', ref: {} });

        const eligible = await service.listEligibleSinks(held.id);
        expect(eligible[0]).toMatchObject({ sinkId: 'core:internal-publish', defaultSelected: true });
        expect(await service.getSinkDefaults('media:post')).toEqual(['core:internal-publish']);
    });

    it('blocks an empty approval when the item has an eligible publish sink', async () => {
        const sink = makePublishSink('core:internal-publish', ['body'], { egress: 'internal', audience: 'admin' }, vi.fn());
        const { service } = makeSinkService([sink]);
        const type = postType();
        service.registerType(type, 'media');
        const held = await service.hold({ typeId: 'media:post', ref: {} });

        // A sinks-enabled item with an eligible sink must target at least
        // one — approving with none would record the decision while publishing
        // nowhere. The item stays pending for a real selection.
        await expect(service.approve(held.id, 'admin-1')).rejects.toThrow(/at least one/i);
        expect(type.applyEdit).not.toHaveBeenCalled();
        expect(await service.countPending()).toBe(1);
    });

    it('allows an empty approval when no publish sink is eligible (no deadlock)', async () => {
        // publishesToSinks, but no sink registered → zero eligible, so the
        // guard does not fire and approval routes nowhere (the only outcome).
        const { service } = makeSinkService([]);
        service.registerType(postType(), 'media');
        const held = await service.hold({ typeId: 'media:post', ref: {} });

        const decided = await service.approve(held.id, 'admin-1');
        expect(decided?.status).toBe('approved');
        expect(decided?.sinks).toBeUndefined();
    });

    describe('an item that is already live', () => {
        const sink = makePublishSink('core:internal-publish', ['body'], { egress: 'internal', audience: 'admin' }, vi.fn(async () => undefined));

        it('offers no sinks and reports that approval only updates the live version', async () => {
            const { service } = makeSinkService([sink]);
            const updatesLiveItem = vi.fn(async () => true);
            service.registerType(postType({ updatesLiveItem }), 'media');
            const held = await service.hold({ typeId: 'media:post', ref: { id: 'p1' } });

            expect(await service.getSinkChoices(held.id)).toEqual({ sinks: [], updatesLiveItem: true });
            expect(updatesLiveItem).toHaveBeenCalledWith({ id: 'p1' });
        });

        it('approves with no sink selected and sends nothing', async () => {
            const deliver = vi.fn(async () => undefined);
            const { service } = makeSinkService([{ ...sink, deliver }]);
            const type = postType({ updatesLiveItem: async () => true });
            service.registerType(type, 'media');
            const held = await service.hold({ typeId: 'media:post', ref: {} });

            const decided = await service.approve(held.id, 'admin-1');

            expect(decided?.status).toBe('approved');
            expect(decided?.sinks).toBeUndefined();
            expect(type.applyEdit).toHaveBeenCalledOnce();
            expect(deliver).not.toHaveBeenCalled();
        });

        /** Guards against a review page opened before the item went live reposting it. */
        it('refuses a sink selection before recording the decision', async () => {
            const { service } = makeSinkService([sink]);
            const type = postType({ updatesLiveItem: async () => true });
            service.registerType(type, 'media');
            const held = await service.hold({ typeId: 'media:post', ref: {} });

            await expect(service.approve(held.id, 'admin-1', [{ sinkId: 'core:internal-publish' }])).rejects.toThrow(/already live/);
            expect(type.applyEdit).not.toHaveBeenCalled();
            expect(await service.countPending()).toBe(1);
        });

        it('leaves the item pending when the type cannot say whether it is live', async () => {
            const { service } = makeSinkService([sink]);
            const type = postType({ updatesLiveItem: async () => { throw new Error('store down'); } });
            service.registerType(type, 'media');
            const held = await service.hold({ typeId: 'media:post', ref: {} });

            await expect(service.approve(held.id, 'admin-1', [{ sinkId: 'core:internal-publish' }])).rejects.toThrow('store down');
            expect(type.applyEdit).not.toHaveBeenCalled();
            expect(await service.countPending()).toBe(1);
        });

        it('still requires a sink for an item that has never been live', async () => {
            const { service } = makeSinkService([sink]);
            service.registerType(postType({ updatesLiveItem: async () => false }), 'media');
            const held = await service.hold({ typeId: 'media:post', ref: {} });

            const choices = await service.getSinkChoices(held.id);
            expect(choices.updatesLiveItem).toBe(false);
            expect(choices.sinks.map((choice) => choice.sinkId)).toEqual(['core:internal-publish']);
            await expect(service.approve(held.id, 'admin-1')).rejects.toThrow(/at least one/i);
        });
    });

    it('does not block an empty approval for a classic (non-sink) type', async () => {
        // An eligible sink exists in the router, but the type does not publish to
        // sinks, so the guard must not fire — a classic approve is one effect.
        const sink = makePublishSink('core:internal-publish', ['body'], { egress: 'internal', audience: 'admin' }, vi.fn());
        const { service } = makeSinkService([sink]);
        const type = spyCurationType(); // typeId x-poster:tweet, not publishesToSinks
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: {} });

        const decided = await service.approve(held.id, 'admin-1');
        expect(decided?.status).toBe('approved');
        expect(type.applyEdit).toHaveBeenCalledOnce();
    });

    it('rejects a sink selection supplied for a classic (non-sink) type', async () => {
        // A classic type has zero eligible sinks, so any supplied sink is
        // invalid — the service fails fast before recording rather than silently
        // dropping the selection and approving anyway.
        const sink = makePublishSink('core:internal-publish', ['body'], { egress: 'internal', audience: 'admin' }, vi.fn());
        const { service } = makeSinkService([sink]);
        const type = spyCurationType(); // not publishesToSinks
        service.registerType(type, 'x-poster');
        const held = await service.hold({ typeId: 'x-poster:tweet', ref: {} });

        await expect(service.approve(held.id, 'admin-1', [{ sinkId: 'core:internal-publish' }]))
            .rejects.toThrow(/not an eligible publish sink/);
        expect(type.applyEdit).not.toHaveBeenCalled();
        expect(await service.countPending()).toBe(1);
    });

    it('does not auto-approve a sinks-routed type — it waits for an explicit sink selection', async () => {
        // Regression: an interactive `auto-approve` policy bypass supplies no
        // sink selection, so auto-approving a publishesToSinks type
        // would route to zero sinks while marking the effect published. The hold
        // must instead leave the item pending for a human to pick sinks.
        const sink = makePublishSink('core:internal-publish', ['body'], { egress: 'internal', audience: 'admin' }, vi.fn());
        const { service } = makeSinkService([sink]);
        const type = postType();
        service.registerType(type, 'media');

        const held = await runWithCurationAutoApprove(true, () => service.hold({ typeId: 'media:post', ref: {} }));

        expect(held.status).toBe('pending');
        expect(type.applyEdit).not.toHaveBeenCalled();
        expect(await service.countPending()).toBe(1);
    });

    it('still auto-approves a non-sinks type under the same bypass (the guard is specific to routed types)', async () => {
        const { service } = makeSinkService([]);
        const type = spyCurationType(); // no publishesToSinks
        service.registerType(type, 'x-poster');

        const held = await runWithCurationAutoApprove(true, () => service.hold({ typeId: 'x-poster:tweet', ref: { postId: 'p1' } }));

        expect(held.status).toBe('approved');
        expect(type.applyEdit).toHaveBeenCalledOnce();
        expect(await service.countPending()).toBe(0);
    });
});

describe('curation auto-approve context', () => {
    it('reports no auto-approval outside a governed scope', () => {
        expect(shouldAutoApproveCuration()).toBe(false);
    });

    it('clears the auto-approve scope once the governed execution settles, so a detached handler cannot auto-approve', async () => {
        // Models the timeout race: the governed call (fn) settles while a
        // handler continuation keeps running and only holds its effect
        // afterward. The detached continuation shares the same async context,
        // so it must observe the scope as no longer live.
        let detachedSawAutoApprove: boolean | null = null;
        let releaseDetached: (() => void) | null = null;
        const detached = new Promise<void>((resolve) => { releaseDetached = resolve; });

        await runWithCurationAutoApprove(true, async () => {
            // Inside the live scope, auto-approve is in effect.
            expect(shouldAutoApproveCuration()).toBe(true);
            // A continuation that resolves only after fn returns — a handler
            // that outran the governor's timeout.
            void detached.then(() => { detachedSawAutoApprove = shouldAutoApproveCuration(); });
            // fn settles now (as if runWithTimeout rejected on timeout).
        });

        // Now let the detached continuation run, after the governed call returned.
        releaseDetached!();
        await detached;
        await Promise.resolve();

        expect(detachedSawAutoApprove).toBe(false);
    });
});
