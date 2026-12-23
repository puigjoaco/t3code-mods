import * as EventSink from "../orchestration-v2/EventSink.ts";
import {
  type SidebarLayout,
  type SidebarLayoutDetails,
  type SidebarLayoutApplyInput,
  type SidebarLayoutApplyResult,
  SidebarLayoutError,
} from "@t3tools/contracts/sidebarLayout";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SidebarLayoutStore from "./SidebarLayoutStore.ts";

export class SidebarLayoutService extends Context.Service<
  SidebarLayoutService,
  {
    readonly snapshot: Effect.Effect<SidebarLayout, SidebarLayoutError>;
    readonly read: () => Effect.Effect<SidebarLayoutDetails, SidebarLayoutError>;
    readonly apply: (
      input: SidebarLayoutApplyInput,
    ) => Effect.Effect<SidebarLayoutApplyResult, SidebarLayoutError>;
    readonly subscribe: Stream.Stream<SidebarLayout, SidebarLayoutError>;
  }
>()("t3/sidebarLayout/SidebarLayoutService") {}
const isSidebarLayoutError = Schema.is(SidebarLayoutError);
const make = Effect.gen(function* () {
  const eventSink = yield* EventSink.EventSinkV2;
  const store = yield* SidebarLayoutStore.SidebarLayoutStore;
  const events = yield* OrchestrationEventStore.OrchestrationEventStore;
  const changes = yield* PubSub.sliding<void>(1);
  const apply = Effect.fn("SidebarLayoutService.apply")(function* (input: SidebarLayoutApplyInput) {
    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const committed = yield* eventSink.withProviderBatch(store.apply(input)).pipe(
          Effect.mapError((error) =>
            isSidebarLayoutError(error)
              ? error
              : new SidebarLayoutError({
                  code: "storage_error",
                  message: "Could not commit the sidebar layout.",
                }),
          ),
        );
        if (committed.changed) yield* PubSub.publish(changes, undefined);
        return committed.result;
      }),
    );
  });
  const read = Effect.fn("SidebarLayoutService.read")(function* () {
    const { layout, rows } = yield* store.snapshotWithProjects;
    const projects = new Map(rows.map((row) => [row.projectId, row]));
    const groups = new Map(layout.groups.map((row) => [row.id, row]));
    return {
      revision: layout.revision,
      groups: layout.groups.map((row) => ({
        ...row,
        path: row.parentId === null ? row.name : `${groups.get(row.parentId)?.name} › ${row.name}`,
        order: layout.groups
          .filter((sibling) => sibling.parentId === row.parentId)
          .toSorted((a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id))
          .findIndex((sibling) => sibling.id === row.id),
      })),
      placements: layout.placements.map((row) => {
        const project = projects.get(row.projectId)!;
        return {
          ...row,
          title: project.title,
          pinned: project.pinnedAt !== null,
          archived: project.archivedAt !== null,
        };
      }),
    };
  });
  const subscribe = Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* PubSub.subscribe(changes);
      const afterSequence = yield* events.latestApplicationSequence.pipe(
        Effect.tapError((cause) => Effect.logError("Failed to read sidebar event sequence", cause)),
        Effect.mapError(
          () =>
            new SidebarLayoutError({
              code: "storage_error",
              message: "Could not subscribe to sidebar changes.",
            }),
        ),
      );
      const projectChanges = events
        .streamProjectedApplicationEvents({
          afterSequence,
          filter: (event) =>
            "aggregateKind" in event &&
            event.aggregateKind === "project" &&
            event.type !== "project.meta-updated",
          project: (event) => ({ sequence: event.sequence }),
        })
        .pipe(
          Stream.mapError(
            () =>
              new SidebarLayoutError({
                code: "storage_error",
                message: "Could not subscribe to sidebar changes.",
              }),
          ),
        );
      return Stream.concat(
        Stream.fromEffect(store.snapshot),
        Stream.merge(Stream.fromSubscription(queue), projectChanges).pipe(
          Stream.mapEffect(() => store.snapshot),
        ),
      ).pipe(Stream.changesWith((a, b) => a.revision === b.revision));
    }),
  );
  return SidebarLayoutService.of({ snapshot: store.snapshot, read, apply, subscribe });
});
export const layer = Layer.effect(SidebarLayoutService, make).pipe(
  Layer.provide(SidebarLayoutStore.layer),
);
