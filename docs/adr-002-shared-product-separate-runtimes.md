# ADR-002: Shared product core, separate runtime editions

**Status:** Accepted architectural direction; implementation remains staged (sequencing amended 2026-11-28)
**Date:** 2026-10-15; amended 2026-11-28
**Context for:** Local PMX Canvas, the self-hosted Bun + SQLite edition (first deployed on an Amp Box), and potential later managed hosted editions (ChatGPT Sites, standalone Cloudflare)
**Relationship:** Narrows [ADR-001](adr-001-bun-only-runtime.md) to the local and self-hosted Bun runtimes; does not replace it

## Context

The [product vision](product-vision-2026-09.md#likely-repository-structure-shared-product-separate-runtimes)
keeps local PMX usable offline while adding hosted editions in stages. Boards, mutation
rules, context compilation and renderers should remain one product across those editions.
Sharing source code must not imply shared live state or a cloud dependency for local users.

Today's application couples product behavior to Bun, synchronous SQLite, process-wide state
and import-time wiring. Moving those modules into packages would not establish runtime
independence. Conversely, separate product forks would duplicate rules and let editions drift.
The architecture must separate runtime ownership without introducing distributed transactions
between closely related board, context and relation operations.

## Decision

1. **Keep one modular product in one repository.** Reuse product rules and contracts across
   editions. Establish package boundaries from demonstrated reuse, not a speculative folder
   split. Shared contracts and rules must not depend on runtime entrypoints or concrete
   storage; remote clients must not import local execution machinery.
2. **Give each edition an explicit composition root.** Local, self-hosted (Amp Box / single-workspace server), and any later managed hosted entrypoints construct their dependencies and own startup, shutdown and recovery.
   Importing shared code must not install global listeners or start local services.
3. **Keep runtime capabilities behind explicit boundaries.** Authentication supplies a caller
   and grants to shared permission rules. Persistence, temporary session services and external
   effects belong to runtime adapters. Files, network fetches, subprocess MCP, builds and
   browser automation are capabilities, not assumptions of the shared core. Document unsupported
   behavior per edition; preserve distinct iframe sandbox and host-protocol requirements.
   **2026-11-28 boundary note:** Both local and self-hosted editions run on Bun and synchronous
   `bun:sqlite`. Keep the persistence boundary cleanly separated (`canvas-persistence.ts`), but do
   not introduce speculative async storage abstractions, multi-tenant partitioning, or Cloudflare
   Workers shims until a non-SQLite or multi-tenant edition is actually scheduled.
4. **Keep ownership explicit.** Requests target a workspace, board and caller independently
   of a viewer's navigation. Durable board state and audit records have different lifetimes
   from presence, connections, timers and waits. Every supported writer follows the relevant
   mutation policy and commit guarantees defined in the vision.
5. **Share three contracts:** operation requests/results, the workbench request/event/asset
   protocol, and the editable board archive. MCP adapts product operations to supported host
   capabilities; common registration code does not establish support for every resource,
   subscription or embedded application on every host.
6. **Separate editions, not every domain into a service.** Keep board, context and relation
   consistency together initially. A separate deployment needs a concrete security,
   execution-lifetime, scaling or failure-isolation reason. Package boundaries alone do not
   justify network boundaries.
7. **Preserve independent editions.** Local retains Bun, SQLite and offline-capable local
   features without hosted credentials or cloud dependencies. Self-hosted single-workspace
   deployments (starting on an Amp Box) share the same Bun + SQLite runtime with explicit auth,
   remote MCP access, and upload-backed files where no local workspace exists. Any later managed
   hosted edition owns its own storage and operational integrations. Boards move through
   deliberate export/import copies, not automatic synchronization. Local is not a thin client.

## Consequences

- Shared fixes can reach all editions, but each runtime needs contract and lifecycle checks.
  Host support and platform limits must be verified on the actual platform, not inferred from
  a portable build or simulated asynchronous storage.
- ADR-001's rejection of a Node dual-build remains valid for the local distribution. This
  decision permits runtime-neutral product code and hosted adapters, not compatibility shims.
- Policy parity does not require every local SDK method to become asynchronous. Durable
  completion across asynchronous storage is a separate contract; any SDK API change needs
  its own versioned decision rather than a second permanent command implementation.
- Exact packages, interfaces, storage mechanisms, journal schema and archive version/upgrade
  policy remain scoped implementation decisions. This ADR does not select services or promise
  indefinite format compatibility.

## Alternatives considered

- **Separate product forks per edition:** simpler initial porting, but duplicated permission,
  revision and context behavior would drift. Rejected in favor of shared product rules.
- **Microservices for boards, context and relations:** independent deployment at the cost of
  network failures and cross-service consistency. Rejected without a demonstrated need.
- **Package migration first:** creates release and import churn without proving isolation.
  Rejected in favor of extracting a complete working slice first.
- **Hosted backend required by local PMX:** reduces runtime variants by sacrificing offline
  ownership and existing local workflows. Rejected by the product vision.

## 2026-11-28 sequencing amendment

The first hosted runtime is now the **self-hosted Bun + SQLite edition deployed on an Amp Box**
for the maintainer, delivered in stages: (A) server/state refactor checkpoint ([Plan 021](plans/plan-021-decompose-server-and-canvas-state.md) Phase 1 + C1 + C2), (B) personal always-on Box with Sign in with Amp, remote agent tokens, and upload-backed files, (C) independent viewer navigation plus per-board permissions and per-user pins/briefs (live read-only sharing and comments), and (D) transactional change journal plus compare-and-set conflicts and authorized replay for a second concurrent writer. Multi-tenant hosting, ChatGPT Sites, and Cloudflare Workers remain potential future options and are explicitly not designed for now. Local single-user PMX Canvas must keep working identically to today.

**Agent access amendment, 2026-12-02.** [Hosted OAuth MCP](product-vision-2026-09.md#start-an-agent-from-the-board) replaces manual bearer writer tokens, one-time claim codes and device pairing for all personal Box agents, whether launched from the board or connected directly. OAuth identifies the person who authorized the client; the Box enforces their current workspace and board grants, role and agent switch on every MCP operation. The single-process Bun host still uses writer tokens. The offline workbench is unchanged.

**Browser identity amendment, 2026-12-22.** The original Amp-only stage above is historical. [Hosted sign-in](product-vision-2026-09.md#hosted-sign-in-and-access) supports Amp, GitHub, both together or standalone custom OIDC. This changes neither local offline use nor the separate authorization required for agents.

## Delivery and revisit gates

Owner acceptance remains first. Curation-effect runs and reruns are deferred to
[plan 019](plans/plan-019-post-0.9-roadmap.md) step 6 (2026-10-19); preceding work is not
evaluation-gated. Release and runtime-verification gates remain unchanged. Fix demonstrated
defects narrowly; this ADR does not authorize a broad refactor, deployment or release.

When the second runtime needs extraction, prove one read/edit/commit/reconnect slice with a
browser and agent conflict, a lost-response retry, persistence failure, restart, independent
board navigation and an unreadable linked source. Verify isolated runtime instances and the
installed local offline path. Prove the slice on the target platform before expanding the port;
package the boundaries once they are established.

Revisit deployment boundaries when measured requirements justify separate security, scaling
or execution lifetimes. Revisit adapter boundaries if a verified platform constraint cannot
preserve the shared product guarantees. Neither trigger automatically authorizes product forks
or a cloud dependency for local operation; changes require a new explicit decision.
