import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import { stableStringify } from "@t3tools/shared/relaySigning";
import { CommandId, EventId } from "@t3tools/contracts/baseSchemas";
import {
  SidebarLayout,
  SidebarLayoutApplyResult,
  SidebarLayoutError,
  SidebarLayoutApplyInput,
} from "@t3tools/contracts/sidebarLayout";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import { applySidebarLayoutOperations, orderedSidebarProjects } from "./SidebarLayoutModel.ts";

export class SidebarLayoutStore extends Context.Service<
  SidebarLayoutStore,
  {
    readonly snapshot: Effect.Effect<SidebarLayout, SidebarLayoutError>;
    readonly snapshotWithProjects: Effect.Effect<
      { layout: SidebarLayout; rows: ReadonlyArray<ProjectStore.ProjectRow> },
      SidebarLayoutError
    >;
    /** Run inside EventSink.withProviderBatch so the project order publishes after this transaction. */
    readonly apply: (
      input: SidebarLayoutApplyInput,
    ) => Effect.Effect<{ result: SidebarLayoutApplyResult; changed: boolean }, SidebarLayoutError>;
  }
>()("t3/sidebarLayout/SidebarLayoutStore") {}
const isSidebarLayoutError = Schema.is(SidebarLayoutError);
const decodeLayout = Schema.decodeUnknownEffect(SidebarLayout);
const encodeApplyInput = Schema.encodeEffect(SidebarLayoutApplyInput);
const decodeApplyResult = Schema.decodeEffect(Schema.fromJsonString(SidebarLayoutApplyResult));
const encodeApplyResult = Schema.encodeEffect(Schema.fromJsonString(SidebarLayoutApplyResult));
const storageError = (cause: unknown) =>
  isSidebarLayoutError(cause)
    ? cause
    : new SidebarLayoutError({
        code: "storage_error",
        message: "Could not save or read the sidebar layout.",
      });
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* sql`CREATE TABLE IF NOT EXISTS personal_sidebar_collections (id TEXT PRIMARY KEY, parent_id TEXT, name TEXT NOT NULL, order_key TEXT NOT NULL)`.pipe(
    Effect.orDie,
  );
  yield* sql`CREATE TABLE IF NOT EXISTS personal_sidebar_placements (project_id TEXT PRIMARY KEY, group_id TEXT NOT NULL)`.pipe(
    Effect.orDie,
  );
  yield* sql`CREATE TABLE IF NOT EXISTS personal_sidebar_layout_revision (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, suppress INTEGER NOT NULL DEFAULT 0)`.pipe(
    Effect.orDie,
  );
  yield* sql`INSERT OR IGNORE INTO personal_sidebar_layout_revision (id, revision) VALUES (1, 0)`.pipe(
    Effect.orDie,
  );
  yield* sql`CREATE TABLE IF NOT EXISTS personal_sidebar_layout_receipts (request_id TEXT PRIMARY KEY, request_json TEXT NOT NULL, result_json TEXT NOT NULL)`.pipe(
    Effect.orDie,
  );
  yield* sql`CREATE TRIGGER IF NOT EXISTS personal_sidebar_project_deleted AFTER UPDATE OF deleted_at ON projection_projects
    WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL
    BEGIN
      DELETE FROM personal_sidebar_placements WHERE project_id = NEW.project_id;
      UPDATE personal_sidebar_layout_revision SET revision = revision + 1 WHERE suppress = 0;
    END`.pipe(Effect.orDie);
  yield* sql`CREATE TRIGGER IF NOT EXISTS personal_sidebar_project_removed AFTER DELETE ON projection_projects
    BEGIN
      DELETE FROM personal_sidebar_placements WHERE project_id = OLD.project_id;
      UPDATE personal_sidebar_layout_revision SET revision = revision + 1 WHERE suppress = 0;
    END`.pipe(Effect.orDie);
  yield* sql`CREATE TRIGGER IF NOT EXISTS personal_sidebar_project_added AFTER INSERT ON projection_projects
    BEGIN UPDATE personal_sidebar_layout_revision SET revision = revision + 1 WHERE suppress = 0; END`.pipe(
    Effect.orDie,
  );
  yield* sql`CREATE TRIGGER IF NOT EXISTS personal_sidebar_project_order_inserted AFTER INSERT ON personal_project_sidebar_order
    BEGIN UPDATE personal_sidebar_layout_revision SET revision = revision + 1 WHERE suppress = 0; END`.pipe(
    Effect.orDie,
  );
  yield* sql`CREATE TRIGGER IF NOT EXISTS personal_sidebar_project_order_updated AFTER UPDATE OF order_key ON personal_project_sidebar_order
    WHEN NEW.order_key != OLD.order_key
    BEGIN UPDATE personal_sidebar_layout_revision SET revision = revision + 1 WHERE suppress = 0; END`.pipe(
    Effect.orDie,
  );

  const read = Effect.gen(function* () {
    const [meta] = yield* sql<{
      revision: number;
    }>`SELECT revision FROM personal_sidebar_layout_revision WHERE id = 1`;
    const groups =
      yield* sql`SELECT id, parent_id AS "parentId", name, order_key AS "orderKey" FROM personal_sidebar_collections ORDER BY parent_id, order_key, id`;
    const rows = orderedSidebarProjects(yield* projects.list());
    const placements = yield* sql<{
      projectId: string;
      groupId: string;
    }>`SELECT project_id AS "projectId", group_id AS "groupId" FROM personal_sidebar_placements`;
    return {
      layout: yield* decodeLayout({
        revision: meta!.revision,
        groups,
        placements: rows.map((row) => ({
          projectId: row.projectId,
          groupId: placements.find((p) => p.projectId === row.projectId)?.groupId ?? null,
        })),
      }),
      rows,
    };
  });
  const snapshot = sql.withTransaction(read).pipe(
    Effect.map(({ layout }) => layout),
    Effect.mapError(storageError),
  );
  const apply = Effect.fn("SidebarLayoutStore.apply")(function* (input: SidebarLayoutApplyInput) {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          // Canonical content makes retries independent of JSON property order.
          const requestJson = stableStringify(yield* encodeApplyInput(input));
          const [receipt] = yield* sql<{
            requestJson: string;
            resultJson: string;
          }>`SELECT request_json AS "requestJson", result_json AS "resultJson" FROM personal_sidebar_layout_receipts WHERE request_id = ${input.clientRequestId}`;
          if (receipt !== undefined) {
            if (receipt.requestJson !== requestJson)
              return yield* new SidebarLayoutError({
                code: "request_conflict",
                message: "This clientRequestId was already used for a different batch.",
              });
            return {
              result: yield* decodeApplyResult(receipt.resultJson),
              changed: false,
            };
          }
          const { layout, rows } = yield* read;
          if (layout.revision !== input.expectedRevision)
            return yield* new SidebarLayoutError({
              code: "revision_conflict",
              message: `Expected sidebar revision ${input.expectedRevision}; current revision is ${layout.revision}. Read the layout again.`,
            });
          const projectOrder = rows.map((row) => row.projectId);
          const operations = yield* Effect.forEach(input.operations, (operation) =>
            operation.type === "createGroup" && operation.id === undefined
              ? random.uuidV4().pipe(Effect.map((id) => ({ ...operation, id })))
              : Effect.succeed(operation),
          );
          const { model, inverse } = yield* Effect.try({
            try: () =>
              applySidebarLayoutOperations(
                { groups: [...layout.groups], placements: [...layout.placements], projectOrder },
                operations,
                () => {
                  throw new Error("Create operations must have ids.");
                },
              ),
            catch: storageError,
          });
          const result: SidebarLayoutApplyResult = {
            revision: layout.revision + 1,
            affectedGroupIds: [
              ...new Set(
                [...layout.groups, ...model.groups]
                  .filter(
                    (row) =>
                      stableStringify(layout.groups.find((g) => g.id === row.id)) !==
                      stableStringify(model.groups.find((g) => g.id === row.id)),
                  )
                  .map((row) => row.id),
              ),
            ],
            affectedProjectIds: model.placements
              .filter(
                (row) =>
                  layout.placements.find((p) => p.projectId === row.projectId)?.groupId !==
                    row.groupId ||
                  projectOrder.indexOf(row.projectId) !== model.projectOrder.indexOf(row.projectId),
              )
              .map((row) => row.projectId),
            inverse,
          };
          yield* sql`UPDATE personal_sidebar_layout_revision SET suppress = 1 WHERE id = 1`;
          yield* sql`DELETE FROM personal_sidebar_collections`;
          for (const row of model.groups)
            yield* sql`INSERT INTO personal_sidebar_collections (id, parent_id, name, order_key) VALUES (${row.id}, ${row.parentId}, ${row.name}, ${row.orderKey})`;
          yield* sql`DELETE FROM personal_sidebar_placements`;
          for (const row of model.placements)
            if (row.groupId !== null)
              yield* sql`INSERT INTO personal_sidebar_placements (project_id, group_id) VALUES (${row.projectId}, ${row.groupId})`;

          if (
            stableStringify(projectOrder) !== stableStringify(model.projectOrder) &&
            model.projectOrder[0] !== undefined
          ) {
            const now = yield* DateTime.now;
            const at = DateTime.formatIso(now);
            const projectId = model.projectOrder[0];
            const commandId = CommandId.make(`sidebar-layout:${yield* random.uuidV4()}`);
            yield* eventSink.commitProjectCommand({
              commandId,
              projectId,
              commandType: "project.sidebar.reorder",
              acceptedAt: now,
              event: {
                eventId: EventId.make(yield* random.uuidV4()),
                commandId,
                aggregateKind: "project",
                aggregateId: projectId,
                occurredAt: at,
                causationEventId: null,
                correlationId: null,
                metadata: {},
                type: "project.sidebar-ordered",
                payload: { projectId, projectIds: model.projectOrder },
              },
            });
          }
          yield* sql`UPDATE personal_sidebar_layout_revision SET revision = ${result.revision}, suppress = 0 WHERE id = 1`;
          const resultJson = yield* encodeApplyResult(result);
          yield* sql`INSERT INTO personal_sidebar_layout_receipts (request_id, request_json, result_json) VALUES (${input.clientRequestId}, ${requestJson}, ${resultJson})`;
          return { result, changed: true };
        }),
      )
      .pipe(Effect.mapError(storageError));
  });
  return SidebarLayoutStore.of({
    snapshot,
    snapshotWithProjects: sql.withTransaction(read).pipe(Effect.mapError(storageError)),
    apply,
  });
});
export const layer = Layer.effect(SidebarLayoutStore, make);
