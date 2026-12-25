import { assert, it } from "@effect/vitest";
import type { ApplicationStoredEvent } from "@t3tools/contracts/applicationEvent";
import { CommandId, EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import { projectCreatedEvent, projectEventBase } from "../../testkit/ProjectEventFixtures.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { makeShellChangeLog, shellReplayFromChanges } from "../orchestration-v2/ShellChangeLog.ts";
import {
  coalesceShellApplicationEvents,
  planShellResume,
  toShellApplicationEvent,
} from "../orchestration-v2/ShellStream.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { LegacyProjectUpdate } from "../test/legacyShellSchema.ts";
import { subscribeOrchestrationV2Shell } from "../ws.ts";
import { sidebarOrderedEvent } from "./SidebarOrder.ts";

const at = "2026-11-27T00:00:00.000Z";
const byOrder = <A extends { readonly sidebarOrderKey?: string | null | undefined }>(
  rows: ReadonlyArray<A>,
) => rows.toSorted((x, y) => (x.sidebarOrderKey ?? "").localeCompare(y.sidebarOrderKey ?? ""));

const layerTest = Layer.merge(OrchestrationEventStore.layer, ThreadViewers.layer).pipe(
  Layer.provideMerge(makeMcpTestBaseLayer({ prefix: "t3-sidebar-order-" })),
);

it.effect(
  "shares the last order atomically, seeds once, and ignores unknown or deleted projects",
  () =>
    Effect.gen(function* () {
      const projects = yield* ProjectStore.ProjectStoreV2;
      const [a, b, c] = ["order:a", "order:b", "order:c"].map((id) => ProjectId.make(id));
      assert(a !== undefined && b !== undefined && c !== undefined);
      let sequence = 0;
      const create = (projectId: ProjectId) =>
        projects.apply({ ...projectCreatedEvent(projectId, at), sequence: ++sequence });
      const remove = (projectId: ProjectId) =>
        projects.apply({
          ...projectEventBase(projectId, `deleted:${projectId}`, at),
          sequence: ++sequence,
          type: "project.deleted",
          payload: { projectId, deletedAt: at },
        });
      const order = (projectIds: ReadonlyArray<ProjectId>, seedOnly = false) =>
        projects.apply({
          ...projectEventBase(a, `order:${sequence}`, at),
          sequence: ++sequence,
          type: "project.sidebar-ordered",
          payload: { projectId: a, projectIds, seedOnly },
        });
      const saved = projects
        .listShells()
        .pipe(Effect.map((rows) => byOrder(rows).map((row) => row.id)));
      yield* create(a);
      yield* create(b);
      assert.isTrue((yield* projects.listShells()).every((row) => row.sidebarOrderKey === null));
      yield* order([b, a, b, ProjectId.make("missing")], true);
      assert.deepEqual(yield* saved, [b, a]);
      yield* order([a, b], true);
      assert.deepEqual(yield* saved, [b, a]);
      yield* order([a, b]);
      assert.deepEqual(yield* saved, [a, b]);
      yield* create(c);
      assert.isNull(Option.getOrThrow(yield* projects.get(c)).sidebarOrderKey);
      yield* remove(b);
      yield* order([b, c, a]);
      assert.deepEqual(yield* saved, [c, a]);
      // Even deleting every ordered project must never reopen automatic migration.
      yield* remove(a);
      yield* remove(c);
      const next = ProjectId.make("order:next");
      yield* create(next);
      yield* order([next], true);
      assert.isNull(Option.getOrThrow(yield* projects.get(next)).sidebarOrderKey);
    }).pipe(
      Effect.provide(ProjectStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
    ),
);

it.effect("records a sidebar order as one environment-wide event, outside project topology", () =>
  Effect.gen(function* () {
    const store = yield* ProjectStore.ProjectStoreV2;
    const service = yield* ProjectService.ProjectService;
    const first = ProjectId.make("reorder:first");
    const second = ProjectId.make("reorder:second");
    yield* store.apply({ ...projectCreatedEvent(first, at), sequence: 1 });
    yield* store.apply({ ...projectCreatedEvent(second, at), sequence: 2 });
    const command = {
      type: "project.sidebar.reorder" as const,
      commandId: CommandId.make("reorder"),
      projectId: first,
      projectIds: [second, first],
      seedOnly: true,
    };
    const event = sidebarOrderedEvent(command, EventId.make("event"), DateTime.makeUnsafe(at));
    assert.equal(event.type, "project.sidebar-ordered");
    assert.deepEqual(event.payload, {
      projectId: first,
      projectIds: [second, first],
      seedOnly: true,
    });

    const topology = yield* service.topologyRevision;
    const reordered = yield* service.reorderSidebar(command);
    assert.isString(reordered.sidebarOrderKey);
    assert.equal(yield* service.topologyRevision, topology);
    const saved = store.listShells().pipe(Effect.map((rows) => byOrder(rows).map(({ id }) => id)));
    assert.deepEqual(yield* saved, [second, first]);

    // A retry keeps the first result, and another command cannot reuse its id.
    yield* service.reorderSidebar({ ...command, projectIds: [first, second], seedOnly: false });
    assert.deepEqual(yield* saved, [second, first]);
    const reused = yield* service
      .reorderSidebar({ ...command, projectId: second })
      .pipe(Effect.flip);
    assert.equal(reused._tag, "ProjectOperationError");
    const unknown = yield* service
      .reorderSidebar({ ...command, projectId: ProjectId.make("reorder:unknown") })
      .pipe(Effect.flip);
    assert.equal(unknown._tag, "ProjectNotFoundError");
  }).pipe(Effect.provide(layerTest)),
);

const storedProjectEvent = (sequence: number, projectId: string, type: string) =>
  ({ sequence, aggregateKind: "project", aggregateId: projectId, type }) as ApplicationStoredEvent;

it("replays the change log's sidebar orders as coalescing the events does", () => {
  const types = ["project.sidebar-ordered", "project.meta-updated", "project.deleted"];
  const events = Array.from({ length: 60 }, (_, index) =>
    storedProjectEvent(
      index + 1,
      index % 2 === 0 ? "project:a" : "project:b",
      types[Math.floor(index / 2) % 3]!,
    ),
  );
  const log = makeShellChangeLog();
  log.record(events);
  for (const afterSequence of [0, 10, 54, 57, 59, 60]) {
    const { changes } = log.changesAfter(afterSequence)!;
    assert.deepEqual(
      shellReplayFromChanges(changes, afterSequence, new Set()),
      coalesceShellApplicationEvents(
        events.filter(({ sequence }) => sequence > afterSequence).map(toShellApplicationEvent),
      ),
    );
  }
});

it.effect("keeps a sidebar reorder when the anchor project is updated after it", () =>
  Effect.gen(function* () {
    const log = makeShellChangeLog();
    const project = "project:a";
    log.record([storedProjectEvent(100, project, "project.created")]);
    log.record([
      storedProjectEvent(101, project, "project.sidebar-ordered"),
      storedProjectEvent(102, project, "project.meta-updated"),
    ]);
    const resume = yield* planShellResume(
      {
        holdsCursor: () => true,
        prunedThroughSequence: Effect.succeed(0),
        getReplayStats: () => Effect.succeed({ eventCount: 2, rawPayloadBytes: 0 }),
        shellChangesAfter: (afterSequence) => Effect.sync(() => log.changesAfter(afterSequence)),
      },
      100,
      102,
    );
    assert(resume.kind === "changes");
    assert.deepEqual(shellReplayFromChanges(resume.changes, 100, new Set()), [
      storedProjectEvent(101, project, "project.sidebar-ordered"),
      storedProjectEvent(102, project, "project.meta-updated"),
    ]);
  }),
);

const decodeLegacyProjectUpdate = Schema.decodeUnknownEffect(LegacyProjectUpdate);

// The batching window closes on wall time; clients wait on queues rather than sleeps.
it.live("two live shell subscribers receive project and thread manual order changes", () =>
  Effect.gen(function* () {
    const store = yield* OrchestrationEventStore.OrchestrationEventStore;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:live-order");
    const projectId = ProjectId.make("project:live-order");
    const other = ProjectId.make("project:live-order-other");
    const now = DateTime.makeUnsafe(at);
    for (const id of [projectId, other]) {
      yield* projects.apply(yield* store.appendProjectEvent(projectCreatedEvent(id, at)));
    }
    const thread = makeThread(threadId, now, { projectId });
    let shell = {
      ...thread,
      pinOrderKey: null,
      activeOrderKey: null,
    } as unknown as OrchestrationV2ThreadShell;
    const afterSequence = yield* store.latestApplicationSequence;
    const queues = yield* Effect.forEach([0, 1], () =>
      Queue.unbounded<OrchestrationV2ShellStreamItem>(),
    );
    for (const queue of queues) {
      yield* subscribeOrchestrationV2Shell({ afterSequence, requestCompletionMarker: true }).pipe(
        Effect.flatMap((stream) =>
          Stream.runForEach(
            stream.pipe(Stream.filter((item) => item.kind !== "snapshot")),
            (item) => Queue.offer(queue, item),
          ),
        ),
        Effect.provideService(ThreadManagementService.ThreadManagementService, {
          ...threads,
          getThreadShell: () => Effect.sync(() => shell),
        }),
        Effect.forkScoped({ startImmediately: true }),
      );
    }
    for (const queue of queues) assert.equal((yield* Queue.take(queue)).kind, "synchronized");
    for (const [index, projectIds] of [
      [other, projectId],
      [projectId, other],
    ].entries()) {
      const event = yield* sql.withTransaction(
        Effect.gen(function* () {
          const saved = yield* store.appendProjectEvent({
            ...projectEventBase(projectId, `live-order:${index}`, at),
            type: "project.sidebar-ordered",
            payload: { projectId, projectIds, ...(index === 0 ? { seedOnly: true } : {}) },
          });
          yield* projects.apply(saved);
          return saved;
        }),
      );
      yield* store.publishCommitted([event]);
      for (const queue of queues) {
        const item = yield* Queue.take(queue);
        // An older client rejects unknown kinds, so the order travels in a project update.
        const legacy = yield* decodeLegacyProjectUpdate(JSON.parse(JSON.stringify(item)));
        assert.isFalse("sidebarOrderKey" in legacy.project);
        assert.isFalse("sidebarProjects" in legacy);
        assert(item.kind === "project.updated" && item.sidebarProjects !== undefined);
        assert.deepEqual(
          byOrder(item.sidebarProjects).map((project) => project.id),
          projectIds,
        );
      }
    }
    for (const [type, patch] of [
      ["thread.active-reordered", { activeOrderKey: "a" }],
      ["thread.pinned", { pinnedAt: now, pinOrderKey: "m" }],
      ["thread.pin-reordered", { pinOrderKey: "b" }],
    ] as const) {
      shell = Object.assign({}, shell, patch);
      const events = yield* store.appendAgentEvents({
        events: [
          {
            id: EventId.make(`live-order:${type}`),
            threadId,
            type,
            occurredAt: now,
            payload: { ...thread, ...patch },
          },
        ],
      });
      yield* store.publishCommitted(events);
      for (const queue of queues) {
        const item = yield* Queue.take(queue);
        assert(item.kind === "thread.updated");
        assert.equal(item.thread.activeOrderKey, shell.activeOrderKey);
        assert.equal(item.thread.pinOrderKey, shell.pinOrderKey);
      }
    }
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
