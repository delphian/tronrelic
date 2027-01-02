# Central Curation Queue

One core admin surface for every effect held for human review before it takes hold — drafted tweets, generated images, any future reviewable content. Lives in the [`curation` module](../../src/backend/modules/curation/README.md) and is published as the `'curation'` service.

## Why This Matters

Without it, every plugin that needs human review re-implements its own approval queue and its own review UI — `trp-x-poster` held drafted tweets in a private collection reviewed from its own History tab. Operators then hunt across plugins for things to approve, and each queue re-solves the same problem unevenly. Centralizing gives one inbox and, crucially, turns `forcesCuratorReview` from an honor-system boolean into a **verifiable binding**: the governor relaxes a tool's gates only while a real curation type backs the claim. The pattern mirrors CMS editorial queues (Drupal Content Moderation, Sanity's separate workflow-metadata document).

## How It Works

Core owns only the **decision** (held → approved / rejected) and the **envelope**; the owning content type owns the payload, the preview, and what approval *does*. The envelope is a pointer, never the payload: it stores an opaque `ref` (e.g. `{ postId }`) the type resolves back to its own record, plus a cached `preview` used only as the disabled-owner fallback. While the owner is registered the queue renders from a live `describe()`, so the snapshot never goes stale.

A provider **persists its record first, then holds a pointer to it** — never the payload. The `ref` is opaque to core, but for a reviewable item it must resolve to a durable record: the queue re-runs `describe()` live, a curator edits the body, and a decision writes a status word — none of which a self-contained value `ref` could carry. This is what distinguishes curation from a fire-and-forget pipeline like [notifications](./system-notifications.md), which inlines its whole payload in the `ref` (`{ title, body }`) because nothing re-reads or edits it. The propose path is the shape: write a `pending` row, then `hold({ ref: { postId } })`.

A content type — an item the platform stores and publishes — must be [managed content](./system-content.md) and does not implement `ICurationType`; core registers its curation binding for it (see [Managed Content](#managed-content) below). The rest of this section describes `ICurationType` itself, which a provider implements to hold an effect that is not content, and which the older content types below still use until they migrate.

A provider registers an `ICurationType` and producers call `hold()`; the admin surface lists and decides. Core records the decision first (the queue's atomic gate), then commits the type's `decisionStatus` word through `applyEdit` — so a write failure leaves the item decided rather than re-opening a half-committed effect. A type whose plugin is disabled is unregistered, so its held items **block** on decision until the plugin returns; this is intentional, not data loss.

When the plugin is never coming back, because it was removed from the deployment, those items would block forever. An admin closes each one with **Dismiss** (`POST /curations/:id/dismiss`), which the Pending tab offers in place of Approve and Reject whenever the item's owner is not registered. A dismissal records the terminal status `dismissed`, the admin as `decidedBy`, and a `dismissReason` naming the missing provider, and it does nothing else: it never calls the owner, routes to no sink, and fires no `content.published`. Core refuses it while the owner is registered, so it cannot be used to skip an owner's own reject handling. A dismissed item stays in History like any other decision.

A decision mutates an item in place rather than deleting it, so the queue doubles as an audit trail. The admin page's **Pending** view is the live queue (`GET /curations`); its **History** view reads the decided items back (`GET /curations/history`), newest decision first, rendered read-only from each item's frozen `preview` snapshot — re-deriving a live `describe()` could misrepresent a past decision, so history keeps the snapshot it was decided on.

### Accountability Record

Every decision is a durable forensic record — the blame trail for an approved, routed effect — not a fire-and-forget action. Because the decision mutates the item in place, the decided envelope permanently captures **who** decided (`decidedBy`, the curator's Better Auth user id), **when** (`decidedAt`), **what produced it** (`source`, e.g. `ai-tool:propose-social-post`), the content **as approved** (the frozen `preview` — curator edits included, and it outlives the owning plugin being disabled), **what it changed** (the frozen `changes`, the comparison with the version live at decision time, recorded for any type with `describeChanges` and taken before the decision commits), and **where it went** (`sinks[]`, each selected sink with its settled outcome — `delivered` / `failed` / `refused` — carrying the error or refusal reason). The everything-is-a-sink model governs only *where a terminal effect executes* (routed legs versus a decision callback), never *whether it is recorded*: routing is the mechanism, this envelope is the audit, and both always exist.

Retention is permanent by design. `module_curation_curations` carries no TTL index, no cleanup job, and no delete route, and curation is a core module with no uninstall — a decided item is never pruned (deliberately unlike the [notifications audit](./system-notifications.md), which sets an `audit_ttl`). The trade is an unbounded collection; a bounded retention policy would be an explicit future addition, never a silent default. A frozen `changes` carries both versions of each changed text field, so a decided edit to a long page takes roughly twice the space of its preview alone.

### The Type Contract

An `ICurationType` is an [`IContentType`](./system-content-types.md) plus the decision semantics curation adds. The content half — `typeId`, `label`, `describe`, `applyEdit` — is inherited and shared with every pipeline; only the decision semantics are curation-specific, because only curation has an approve/reject lifecycle. A type declares those decisions declaratively: a required `decisionStatus` map names the status word for each outcome, and core commits the word through the type's inherited `applyEdit({ status })`. Core stays payload-agnostic — it only ever sees the generic `IContentDescriptor` (`title` / `body` / `media` / `fields` / `editable`). On register, the service mirrors the content facet into the central `'content-types'` registry so other pipelines discover the same type.

| Member | Role |
|---|---|
| `typeId` | Inherited. Namespaced `<provider>:<name>` (e.g. `traffic:bot-rule`); the binding key |
| `describe(ref)` | Inherited. Flatten the record into the generic descriptor; resolves cross-plugin URLs |
| `applyEdit(ref, patch)` | Inherited, required. The sole decision-commit seam plus a curator's inline `{ body }` edit; the type validates and owns the write |
| `decisionStatus` | Required. The originator's status word per decision: `{ approved?, rejected }`. `rejected` is required — rejection is intrinsic to review, and nothing else carries it. Declare `approved` when approval commits the type's own record synchronously (publish it, release it, mark it); omit it only for a type with no synchronous approval effect that relies entirely on routed sinks |
| `updatesLiveItem(ref)` | Optional. Whether the item is already live, asked only of a `publishesToSinks` type. When true, curation offers no sinks and refuses any that are sent. Managed content gets it from core. Throw when the answer is unknown, and the item stays pending |
| `announcesPublication` | Optional, default true. Set false when approval applies a change that is not published content, such as configuration. Curation then never fires `content.published` for the type, so reactors written for published content, including hook-bound saved prompts, never receive its descriptor. `traffic:bot-rule`, `ai-tools:saved-prompt-edit`, and `ai-tools:prompt-variable-edit` set it |
| `requiresSignedInCurator` | Optional. When true, only a decider with a Better Auth user id may approve: the controller answers the `ADMIN_API_TOKEN` service token with 403, the service refuses any decider that `isSignedInCuratorId` (from `@/types`) rejects before recording anything, and `hold()` skips the interactive auto-approve bypass. Rejection stays open. Set it when approval grants something only a signed-in admin may grant elsewhere; `ai-tools:saved-prompt-edit` and `ai-tools:prompt-variable-edit` set it |

Both `decisionStatus` and `applyEdit` are required on every curation type — the coherence guard rejects a type missing either at registration. There is no other commit seam: core writes the declared word through `applyEdit({ status })`, and no imperative post-decision callback exists. A type that needs a side effect on approval routes it through a [content-router publish sink](./system-content-routing.md#selecting-the-mandated-subset-at-the-gate), not through the binding. Core does fire one *observer* seam at the commit — `content.published` (see [system-hooks.md](./system-hooks.md)), when an approval synchronously commits canonical content (the type declared `decisionStatus.approved`) — a fan-out notification for downstream reactors (announce, index, cache) that cannot change the decision. It is a notification, not a commit callback.

`applyEdit` being unconditional also means a type is never "non-editable by omission" — the body's editability is signalled by the descriptor's `editable` flag, not by the method's presence.

Every `applyEdit` call carries a third argument, an `ICurationCommitContext` whose `actorId` names who caused the write: the curator for a decision, the editor for an inline edit, a `system:` id for the platform's own decisions, or nothing for the service token. A type uses it to attribute the write or to refuse one no person made.

A type that is not content may also implement `describeChanges` to show the reviewer a diff. Build it with `buildContentChangeSet` (`src/backend/services/`), the same helper managed content uses. `ai-tools:saved-prompt-edit` is the reference for a non-content type with a diff.

**Approval has two independent effects; a type may use either or both.** `decisionStatus.approved` commits the type's *own* record synchronously through `applyEdit`, the instant the decision commits — for a managed type such as `blog:post`, core makes the approved version live, so the canonical post exists before any downstream reactor (e.g. a syndicated announcement fired off `content.published`) can reference it. Curator-selected [publish sinks](./system-content-routing.md#selecting-the-mandated-subset-at-the-gate) additionally deliver the approved content to *external* surfaces (a channel, another site) through the durable syndication outbox. The two coexist safely: if a curator routes a self-publishing type to a sink that targets its own surface, the owning store makes it a no-op — the `blog:site` sink finds the slug already published and settles without duplicating. Declare `approved` when approval commits something of the type's own (publish a post, release an AI action, apply a moderation decision); omit it only for a type with no synchronous approval effect that relies entirely on routed sinks. When a self-published record must carry full fidelity to its own surface, pass the enrichment (a reserved slug, tags) through the descriptor's governed `fields`.

On approval, core commits the decision through `applyEdit` before it hands the content to any selected sink. A commit the type refuses, such as a managed item whose hold was superseded, therefore publishes nowhere, and its selected sinks are recorded as `failed` with the reason that nothing was sent.

A `publishesToSinks` type with any eligible sink must have at least one sink selected on approval: curation blocks an empty-selection approval at the service (mirrored by the picker's disabled Approve button), so a decision can never record while publishing nowhere. A type with zero eligible sinks — a classic type, or a sinks type whose transports are all disabled — approves to nowhere, the only available outcome, so the guard never deadlocks a queue.

An edit to an item that is already live also approves to nowhere. The syndication outbox suppresses a duplicate send only within one curation item, and every edit is a new curation item, so a sink chosen for an edit would post the whole item to that channel a second time. Curation therefore asks the type's `updatesLiveItem`, offers no sinks when it answers true, and refuses an approval that names any, which catches a review page opened before the item went live. If the check fails, the approval fails and the item stays pending.

### Managed Content

A [managed content](./system-content.md) type does not implement `ICurationType` at all. The core content service generates the binding for it — `decisionStatus: { approved: 'approved', rejected: 'rejected' }`, the type's own `publishesToSinks` (false when it does not set one), an `applyEdit` that forwards the decision back to the content service — and registers it here whenever curation is available. A managed type that sets `publishesToSinks` gets the same sink picker as any other sinks type, and the binding answers `updatesLiveItem` from the item's `hasApprovedVersion`, so the picker appears only until the item first goes live. Core decides when a managed item enters the queue (a non-curator changed a field the type declares as reviewed), and on approval the content service asks the author to promote its working version, so visitors keep seeing the last approved version until then. Managed items are read-only in this queue and are edited in their own editor, so every change passes through the core write path. The binding also answers `describeChanges`, so the review sheet shows what an edit changes compared with the live version above the full content; the comparison is described in [system-content.md](./system-content.md#showing-what-an-edit-changes). An older type without `describeChanges` shows the content alone. `core:page` is the first managed type, and the `trp-blog` plugin's `blog:post` is the plugin reference for one that publishes to sinks. `core:social-post` still implements `ICurationType` directly and must migrate; do not model new content types on it. (`memo-tracker:curated-memo` did too, until `trp-memo-tracker` was retired in favour of `trp-relics`, whose `relics:relic` is managed content.)

A translation of managed content proposed by a non-curator is held under one more core-registered type, `core:content-translation`, shared by every translatable type. It never publishes to sinks, keeps its hold per item and language rather than on the item's row, and forwards each decision to the translation service. For when a proposal is refused and what approving one does, see [system-content-translations.md](./system-content-translations.md#proposed-translations).

### The Verifiable Binding

An AI tool keeps `forcesCuratorReview: boolean` (the declaration) and adds `curationTypeId` (the verification). Three valid states:

| Capability | Governor behavior |
|---|---|
| Neither | Ordinary external tool — default-deny, parks for approval |
| `forcesCuratorReview: true` only | Legacy honor system — trusted on the tool's word (its own private queue) |
| `forcesCuratorReview: true` + `curationTypeId` | Honored **only while** that type is registered; re-tightens the moment the owner is disabled |

The governor resolves the binding live against the curation registry (`ToolPolicyEngine.setCurationResolver` → `CurationService.hasType`). Declaring `curationTypeId` without `forcesCuratorReview: true` is incoherent and rejected at tool registration.

### Auto-Approve Bypass

A held effect waits for a human by default — a curation-capable tool's `IToolPolicy.curation` defaults to `'require'`. An admin may override one tool to `'auto-approve'`: an explicit, audited bypass that releases its held effects without manual review. It is an operator decision, never a tool self-grant.

Auto-approve is honored **only on the interactive trigger path**, where an admin is already driving the query. A `scheduled`/`programmatic` run ignores it and falls back to a manual hold, so the "auto-approve + autonomous" corner — an external effect firing with no human anywhere — is structurally impossible. The governor decides at invoke time and carries the flag across the handler call through an `AsyncLocalStorage`; `hold()` reads it and approves the new item under the `system:policy-auto-approve` decider, so the audit separates a policy bypass from a curator's decision. Because the released effect is no longer human-gated, the tool's egress counts as *open* — flipping the bypass re-arms the lethal-trifecta banner from supervised to lethal. See [AI Tools Module README](../../src/backend/modules/ai-tools/README.md) for the governor wiring.

### Editing

The admin edits the neutral `body` text in a core modal; the write routes core → `CurationService.edit` → the type's `applyEdit` → the plugin's own record, then core re-derives and re-caches the preview. The type is the validation authority (x-poster enforces the ≤280 tweet limit and throws on violation). A type without `applyEdit` is not editable and shows no edit affordance. Rich per-type editors are a future extension on the same seam.

## Quick Reference

| Surface | Value |
|---|---|
| Service registry name | `'curation'` → `ICurationService` |
| Owned collection | `module_curation_curations` |
| Admin page | `/system/curation` |
| WebSocket signal | `curation:changed` (refetch cue) |
| Review bypass | `IToolPolicy.curation: 'require'` (default) \| `'auto-approve'` (interactive-only admin bypass) |
| REST | `GET /curations`, `GET /curations/count`, `GET /curations/history` (decided audit), `GET /curations/:id/changes` (comparison with the live version), `PATCH /curations/:id`, `POST /curations/:id/{approve,reject,dismiss}` under `/api/admin/system/curation` |
| Types | `@delphian/tronrelic-types` → `ICurationType` (extends `IContentType`), `ICurationItem`, `ICurationService`; the render shape is the shared `IContentDescriptor` (`ICurationPreview` is a retained alias) |

## Example

A provider registers its type and routes held effects in:

```typescript
// On init, via the registry (watch covers boot-order + churn). `traffic:bot-rule`
// is the reference type: a proposed analytics rule that takes effect only once approved.
context.services.watch<ICurationService>('curation', {
    onAvailable: (curation) => curation.registerType({
        typeId: 'traffic:bot-rule',
        label: 'Bot Rule',
        describe: async (ref) => ({ title: (await rules.get(String(ref.ruleId)))?.name }),
        // Declarative decision bookkeeping — core writes the mapped word via applyEdit.
        decisionStatus: { approved: 'active', rejected: 'rejected' },
        applyEdit: (ref, patch) => rules.apply(String(ref.ruleId), patch)  // maps a { status } transition onto the rule
    }, providerId)
});

// The tool's handler holds the effect rather than performing it:
await curation.hold({ typeId: 'traffic:bot-rule', ref: { ruleId }, source: 'ai-tool:traffic-propose-bot-rule' });
```

## Further Reading

- [system-content-types.md](./system-content-types.md) — the central content registry; `ICurationType` is an `IContentType` plus curation's declarative `decisionStatus`
- [system-ai-tools.md](./system-ai-tools.md) — the AI tool standard; `forcesCuratorReview` and the capability vocabulary the binding hardens
- [Curation Module README](../../src/backend/modules/curation/README.md) — the module that owns the curation service, queue, and `/system/curation` admin surface
- [AI Tools Module README](../../src/backend/modules/ai-tools/README.md) — the governor that verifies a tool's `curationTypeId` against the curation service
- [trp-x-poster README](../../src/plugins/trp-x-poster/README.md) — the `x-poster:account` content-router publish sink approved content fans out to
- [plugins-service-registry.md](../plugins/plugins-service-registry.md) — `watch()` vs `get()` for registering a type and discovering `'curation'`
