/**
 * Personal mod: one manual project order for every device. It is recorded as a project event and kept
 * in its own table, outside upstream's numbered migrations.
 */
import type { ApplicationProjectEvent } from "@t3tools/contracts/applicationEvent";
import type { EventId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectMutation } from "@t3tools/contracts/project";
import type { IdAllocatorV2 } from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import type { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import type { UnsequencedProjectEvent } from "../persistence/OrchestrationEventStore.ts";
import { orderedSidebarProjects } from "./SidebarLayoutModel.ts";

export type SidebarReorder = Extract<ProjectMutation, { readonly type: "project.sidebar.reorder" }>;
type SidebarOrdered = Extract<
  ApplicationProjectEvent,
  { readonly type: "project.sidebar-ordered" }
>;
/** Every project event a command plans; the order skips planning because no project state refuses it. */
export type PlannedProjectEvent = Exclude<
  UnsequencedProjectEvent,
  { readonly type: "project.sidebar-ordered" }
>;

export const sidebarOrderedEvent = (
  command: SidebarReorder,
  eventId: EventId,
  now: DateTime.Utc,
): Omit<SidebarOrdered, "sequence"> => ({
  type: "project.sidebar-ordered",
  eventId,
  aggregateKind: "project",
  aggregateId: command.projectId,
  occurredAt: DateTime.formatIso(now),
  commandId: command.commandId,
  causationEventId: null,
  correlationId: command.commandId,
  metadata: {},
  payload: {
    projectId: command.projectId,
    projectIds: command.projectIds,
    ...(command.seedOnly === undefined ? {} : { seedOnly: command.seedOnly }),
  },
});

export const commitSidebarOrder = Effect.fn("SidebarOrder.commit")(function* (
  eventSink: EventSinkV2["Service"],
  idAllocator: IdAllocatorV2["Service"],
  command: SidebarReorder,
) {
  const { commandId, projectId, type: commandType } = command;
  const now = yield* DateTime.now;
  const eventId = yield* idAllocator.allocate.event({ commandId });
  const { receipt } = yield* Effect.uninterruptible(
    eventSink.commitProjectCommand({
      commandId,
      projectId,
      commandType,
      acceptedAt: now,
      event: sidebarOrderedEvent(command, eventId, now),
    }),
  );
  if (receipt.projectId !== projectId || receipt.commandType !== commandType) {
    return yield* Effect.fail(
      `Command ${commandId} was already used by ${receipt.commandType} for ${receipt.projectId}.`,
    );
  }
});

/** Creates the order's table and returns how an order event changes it, inside its transaction. */
export const makeApplySidebarOrder = Effect.fn("SidebarOrder.makeApply")(function* (
  sql: SqlClient.SqlClient,
  list: ProjectStoreV2["Service"]["list"],
) {
  yield* sql`CREATE TABLE IF NOT EXISTS personal_project_sidebar_order (
    project_id TEXT PRIMARY KEY, order_key TEXT NOT NULL
  )`.pipe(Effect.orDie);
  return Effect.fn("SidebarOrder.apply")(function* (order: SidebarOrdered["payload"]) {
    if (order.seedOnly) {
      const initialized = yield* sql`SELECT 1 FROM personal_project_sidebar_order LIMIT 1`;
      if (initialized.length > 0) return;
    }
    const rows = yield* list();
    const active = new Set(rows.map((row) => row.projectId));
    const requested = new Set(order.projectIds.filter((id) => active.has(id)));
    if (requested.size === 0) return;
    const remaining = orderedSidebarProjects(rows.filter((row) => !requested.has(row.projectId)));
    yield* Effect.forEach(
      [...requested, ...remaining.map((row) => row.projectId)],
      (projectId, index) => sql`
        INSERT INTO personal_project_sidebar_order (project_id, order_key)
        VALUES (${projectId}, ${String(index).padStart(12, "0")})
        ON CONFLICT(project_id) DO UPDATE SET order_key = excluded.order_key
      `,
    );
  });
});

export const SIDEBAR_ORDER_KEY = "project:sidebar-order";

/** Every order event sends the whole order, so it must not replace a project's own update. */
export function shellChangeKey(
  stored:
    | { readonly aggregateKind: string; readonly aggregateId: string; readonly type: string }
    | { readonly event: { readonly threadId: string } },
): string {
  if (!("aggregateKind" in stored)) return `thread:${stored.event.threadId}`;
  return stored.type === "project.sidebar-ordered"
    ? SIDEBAR_ORDER_KEY
    : `project:${stored.aggregateId}`;
}

/** The whole order in one shell item; an older client reads only its `project`. */
export const sidebarOrderShellItem = Effect.fnUntraced(function* (
  projects: Pick<ProjectStoreV2["Service"], "listShells">,
  stored: { readonly sequence: number; readonly aggregateId: ProjectId },
) {
  const { sequence, aggregateId } = stored;
  const sidebarProjects = yield* projects.listShells();
  const project =
    sidebarProjects.find((candidate) => candidate.id === aggregateId) ?? sidebarProjects[0];
  return project === undefined
    ? { kind: "project.removed" as const, sequence, projectId: aggregateId }
    : { kind: "project.updated" as const, sequence, project, sidebarProjects };
});
