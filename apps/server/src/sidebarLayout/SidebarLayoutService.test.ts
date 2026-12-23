import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as DateTime from "effect/DateTime";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { CommandId, EventId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  SidebarLayoutApplyInput,
  SidebarLayoutOperation,
} from "@t3tools/contracts/sidebarLayout";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as SidebarLayoutService from "./SidebarLayoutService.ts";
import * as SidebarLayoutStore from "./SidebarLayoutStore.ts";

const layerTest = SidebarLayoutService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(ProjectStore.layer, OrchestrationEventStore.layer, RuntimeLayer.layerEventSink),
  ),
  Layer.provideMerge(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer)),
);
const a = ProjectId.make("a"),
  b = ProjectId.make("b"),
  c = ProjectId.make("c"),
  d = ProjectId.make("d");
const seedProjects = Effect.gen(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  for (const [index, projectId] of [a, b, c, d].entries()) {
    yield* projects.apply({
      sequence: index + 1,
      eventId: EventId.make(`create:${projectId}`),
      commandId: null,
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: "2026-12-06T00:00:00.000Z",
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: projectId,
        workspaceRoot: `/tmp/${projectId}`,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
    });
  }
});
const program = <E, R>(
  run: (service: SidebarLayoutService.SidebarLayoutService["Service"]) => Effect.Effect<void, E, R>,
) =>
  Effect.gen(function* () {
    yield* seedProjects;
    yield* run(yield* SidebarLayoutService.SidebarLayoutService);
  }).pipe(Effect.provide(layerTest));
const batch = (
  service: SidebarLayoutService.SidebarLayoutService["Service"],
  clientRequestId: string,
  operations: readonly SidebarLayoutOperation[],
) =>
  Effect.flatMap(service.snapshot, ({ revision }) =>
    service.apply({ expectedRevision: revision, clientRequestId, operations }),
  );

it.effect(
  "validates normalized sibling names, depth, cycles and unknown project destinations atomically",
  () =>
    program((service) =>
      Effect.gen(function* () {
        yield* batch(service, "start", [
          { type: "createGroup", id: "legal", parentId: null, name: "  Légal  " },
          { type: "createGroup", id: "active", parentId: "legal", name: "Active" },
        ]);
        assert.equal((yield* service.snapshot).groups.find((g) => g.id === "legal")?.name, "Légal");
        for (const operations of [
          [{ type: "createGroup", parentId: null, name: "LÉGAL" }],
          [{ type: "createGroup", parentId: "active", name: "Third" }],
          [{ type: "moveGroup", id: "legal", parentId: "active" }],
          [{ type: "renameGroup", id: "legal", name: " " }],
          [{ type: "placeProject", projectId: a, groupId: "missing" }],
          [{ type: "placeProject", projectId: ProjectId.make("foreign"), groupId: "legal" }],
        ] satisfies SidebarLayoutOperation[][]) {
          const before = yield* service.snapshot;
          yield* batch(service, `invalid:${JSON.stringify(operations)}`, operations).pipe(
            Effect.flip,
          );
          assert.deepEqual(yield* service.snapshot, before);
        }
        yield* batch(service, "same-different-parent", [
          { type: "createGroup", parentId: null, name: "Active" },
        ]);
      }),
    ),
);

it.effect(
  "rejects promotion clashes without deleting and restores a deleted tree through its inverse batch",
  () =>
    program((service) =>
      Effect.gen(function* () {
        yield* batch(service, "start", [
          { type: "createGroup", id: "parent", parentId: null, name: "Parent" },
          { type: "createGroup", id: "child", parentId: "parent", name: "Child" },
          { type: "createGroup", id: "clash", parentId: null, name: "CHILD" },
          { type: "placeProject", projectId: a, groupId: "parent" },
          { type: "placeProject", projectId: b, groupId: "child" },
        ]);
        const before = yield* service.snapshot;
        const clash = yield* batch(service, "clash", [{ type: "deleteGroup", id: "parent" }]).pipe(
          Effect.flip,
        );
        assert.equal(clash.code, "promoted_name_conflict");
        assert.deepEqual(yield* service.snapshot, before);
        yield* batch(service, "rename", [{ type: "renameGroup", id: "clash", name: "Other" }]);
        const original = yield* service.snapshot;
        const result = yield* batch(service, "delete", [{ type: "deleteGroup", id: "parent" }]);
        assert.equal(
          (yield* service.snapshot).groups.find((g) => g.id === "child")?.parentId,
          null,
        );
        assert.equal(
          (yield* service.snapshot).placements.find((p) => p.projectId === a)?.groupId,
          null,
        );
        yield* service.apply({
          expectedRevision: result.revision,
          clientRequestId: "undo",
          operations: result.inverse,
        });
        const restored = yield* service.snapshot;
        assert.deepEqual(
          restored.groups.toSorted((x, y) => x.id.localeCompare(y.id)),
          original.groups.toSorted((x, y) => x.id.localeCompare(y.id)),
        );
        assert.deepEqual(restored.placements, original.placements);
        const stale = yield* service
          .apply({
            expectedRevision: result.revision,
            clientRequestId: "stale-undo",
            operations: result.inverse,
          })
          .pipe(Effect.flip);
        assert.equal(stale.code, "revision_conflict");
      }),
    ),
);

it.effect(
  "durably deduplicates request ids, rejects changed content, and increments once per batch",
  () =>
    program((service) =>
      Effect.gen(function* () {
        const before = yield* service.snapshot;
        const input: SidebarLayoutApplyInput = {
          expectedRevision: before.revision,
          clientRequestId: "retry",
          operations: [
            { type: "createGroup", parentId: null, name: "Persistent" },
            { type: "createGroup", parentId: null, name: "Empty" },
          ],
        };
        const result = yield* service.apply(input);
        assert.equal(result.revision, before.revision + 1);
        yield* batch(service, "later", [
          { type: "renameGroup", id: result.affectedGroupIds[0]!, name: "Changed" },
        ]);
        // Reconstruct the store against the same database: the receipt is not an in-memory cache.
        const reopened = yield* SidebarLayoutStore.SidebarLayoutStore.pipe(
          Effect.provide(SidebarLayoutStore.layer),
        );
        assert.deepEqual((yield* reopened.apply(input)).result, result);
        const conflict = yield* service
          .apply({ ...input, expectedRevision: result.revision })
          .pipe(Effect.flip);
        assert.equal(conflict.code, "request_conflict");
      }),
    ),
);

it.effect(
  "preserves hidden siblings for relative moves and partial reorders, publishes existing shell order events",
  () =>
    program((service) =>
      Effect.gen(function* () {
        yield* batch(service, "start", [
          { type: "createGroup", id: "all", parentId: null, name: "All" },
          ...[a, b, c, d].map((projectId): SidebarLayoutOperation => ({
            type: "placeProject",
            projectId,
            groupId: "all",
          })),
        ]);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE projection_projects SET pinned_at = '2026-12-06T00:00:00.000Z', archived_at = '2026-12-06T00:00:00.000Z' WHERE project_id = ${b}`;
        const projects = yield* ProjectStore.ProjectStoreV2;
        const order = () =>
          projects
            .list()
            .pipe(
              Effect.map((rows) =>
                rows
                  .toSorted((x, y) =>
                    (x.sidebarOrderKey ?? "").localeCompare(y.sidebarOrderKey ?? ""),
                  )
                  .map((row) => row.projectId),
              ),
            );
        yield* batch(service, "move", [
          { type: "placeProject", projectId: d, groupId: "all", beforeId: c },
        ]);
        assert.deepEqual(yield* order(), [a, b, d, c]);
        yield* batch(service, "partial", [
          { type: "reorderProjects", groupId: "all", ids: [c, a] },
        ]);
        assert.deepEqual(yield* order(), [c, b, d, a]);
        assert.equal(
          (yield* service.snapshot).placements.find((p) => p.projectId === b)?.groupId,
          "all",
        );
        const details = yield* service.read();
        assert.deepEqual(
          details.placements.find((p) => p.projectId === b),
          { projectId: b, groupId: "all", title: b, pinned: true, archived: true },
        );
        const events = yield* OrchestrationEventStore.OrchestrationEventStore;
        const savedEvents = yield* Stream.runCollect(
          events.readApplicationEvents({
            afterSequence: 0,
            throughSequence: yield* events.latestApplicationSequence,
          }),
        );
        assert.isTrue(
          savedEvents.some(
            (event) => "aggregateKind" in event && event.type === "project.sidebar-ordered",
          ),
        );
        yield* sql`UPDATE projection_projects SET deleted_at = '2026-12-06T00:00:00.000Z' WHERE project_id = ${b}`;
        assert.isFalse((yield* service.snapshot).placements.some((p) => p.projectId === b));
        assert.equal(
          (yield* sql`SELECT * FROM personal_sidebar_placements WHERE project_id = ${b}`).length,
          0,
        );
      }),
    ),
);

it.effect(
  "subscribes with an initial snapshot and receives committed changes without polling",
  () =>
    Effect.gen(function* () {
      const service = yield* SidebarLayoutService.SidebarLayoutService;
      const snapshots: number[] = [];
      // The initial emission signals that the subscriber is registered before the mutation.
      const read = service.subscribe.pipe(
        Stream.take(2),
        Stream.runForEach((layout) =>
          Effect.gen(function* () {
            snapshots.push(layout.revision);
            if (snapshots.length === 1)
              yield* service.apply({
                expectedRevision: layout.revision,
                clientRequestId: "stream",
                operations: [{ type: "createGroup", parentId: null, name: "Live" }],
              });
          }),
        ),
        Effect.forkChild,
      );
      yield* Fiber.join(yield* read);
      assert.deepEqual(snapshots, [0, 1]);
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "moves and reorders groups, preserves omitted siblings, and reverses a compound batch",
  () =>
    program((service) =>
      Effect.gen(function* () {
        yield* batch(service, "tree", [
          { type: "createGroup", id: "a", parentId: null, name: "A" },
          { type: "createGroup", id: "hidden", parentId: null, name: "Hidden" },
          { type: "createGroup", id: "b", parentId: null, name: "B" },
          { type: "createGroup", id: "child", parentId: "a", name: "Child" },
        ]);
        const before = yield* service.snapshot;
        const result = yield* batch(service, "compound", [
          { type: "renameGroup", id: "b", name: "Renamed" },
          { type: "moveGroup", id: "child", parentId: "b" },
          { type: "reorderGroups", parentId: null, ids: ["b", "a"] },
          { type: "moveGroup", id: "a", parentId: "b", beforeId: "child" },
        ]);
        const current = yield* service.snapshot;
        assert.deepEqual(
          current.groups
            .filter((g) => g.parentId === "b")
            .toSorted((x, y) => x.orderKey.localeCompare(y.orderKey))
            .map((g) => g.id),
          ["a", "child"],
        );
        yield* service.apply({
          expectedRevision: result.revision,
          clientRequestId: "compound-undo",
          operations: result.inverse,
        });
        assert.deepEqual(
          (yield* service.snapshot).groups.toSorted((x, y) => x.id.localeCompare(y.id)),
          before.groups.toSorted((x, y) => x.id.localeCompare(y.id)),
        );
        for (const operation of [
          { type: "moveGroup", id: "a", parentId: null, beforeId: "child" },
          { type: "moveGroup", id: "a", parentId: null, beforeId: "b", afterId: "b" },
        ] satisfies SidebarLayoutOperation[])
          yield* batch(service, JSON.stringify(operation), [operation]).pipe(Effect.flip);
      }),
    ),
);

it.effect("notifies layout subscribers when a normal project deletion removes membership", () =>
  Effect.gen(function* () {
    yield* seedProjects;
    const service = yield* SidebarLayoutService.SidebarLayoutService;
    yield* batch(service, "membership", [
      { type: "createGroup", id: "collection", parentId: null, name: "Collection" },
      { type: "placeProject", projectId: a, groupId: "collection" },
    ]);
    const snapshots: number[] = [];
    const sink = yield* EventSink.EventSinkV2;
    const consume = yield* service.subscribe.pipe(
      Stream.take(2),
      Stream.runForEach((layout) =>
        Effect.gen(function* () {
          snapshots.push(layout.revision);
          if (snapshots.length === 1) {
            const now = yield* DateTime.now;
            yield* sink.commitProjectCommand({
              commandId: CommandId.make("delete-normal"),
              projectId: a,
              commandType: "project.delete",
              acceptedAt: now,
              event: {
                eventId: EventId.make("delete-normal"),
                commandId: CommandId.make("delete-normal"),
                aggregateKind: "project",
                aggregateId: a,
                occurredAt: DateTime.formatIso(now),
                causationEventId: null,
                correlationId: null,
                metadata: {},
                type: "project.deleted",
                payload: { projectId: a, deletedAt: DateTime.formatIso(now) },
              },
            });
          } else assert.isFalse(layout.placements.some((p) => p.projectId === a));
        }),
      ),
      Effect.forkChild,
    );
    yield* Fiber.join(consume);
    assert.equal(snapshots[1], snapshots[0]! + 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "rolls back groups, shared project order, event log and receipt together on a storage failure",
  () =>
    program((service) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const projects = yield* ProjectStore.ProjectStoreV2;
        const events = yield* OrchestrationEventStore.OrchestrationEventStore;
        const before = yield* service.snapshot;
        const orderBefore = (yield* projects.list()).map((p) => p.sidebarOrderKey);
        const sequence = yield* events.latestApplicationSequence;
        yield* sql`CREATE TEMP TRIGGER reject_sidebar_receipt BEFORE INSERT ON personal_sidebar_layout_receipts WHEN NEW.request_id = 'fail-receipt' BEGIN SELECT RAISE(ABORT, 'injected receipt failure'); END`;
        const input = {
          expectedRevision: before.revision,
          clientRequestId: "fail-receipt",
          operations: [
            { type: "createGroup", id: "rolled-back", parentId: null, name: "Rollback" },
            { type: "placeProject", projectId: a, groupId: "rolled-back" },
          ],
        } as const;
        const error = yield* service.apply(input).pipe(Effect.flip);
        assert.equal(error.code, "storage_error");
        assert.deepEqual(yield* service.snapshot, before);
        assert.deepEqual(
          (yield* projects.list()).map((p) => p.sidebarOrderKey),
          orderBefore,
        );
        assert.equal(yield* events.latestApplicationSequence, sequence);
        yield* sql`DROP TRIGGER reject_sidebar_receipt`;
        const retried = yield* service.apply(input);
        assert.equal(retried.revision, before.revision + 1);
      }),
    ),
);
