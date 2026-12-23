import { assert, it } from "@effect/vitest";
import { EventId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectStore from "./ProjectStore.ts";

it.layer(ProjectStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))(
  "ProjectStoreV2",
  (it) => {
    it.effect(
      "shares the last order atomically, seeds once, and ignores unknown or deleted projects",
      () =>
        Effect.gen(function* () {
          const projects = yield* ProjectStore.ProjectStoreV2;
          const at = "2026-11-27T00:00:00.000Z";
          const a = ProjectId.make("order:a"),
            b = ProjectId.make("order:b"),
            c = ProjectId.make("order:c");
          let sequence = 0;
          const base = () => ({
            sequence: ++sequence,
            eventId: EventId.make(`order:${sequence}`),
            aggregateKind: "project" as const,
            aggregateId: a,
            occurredAt: at,
            commandId: null,
            causationEventId: null,
            correlationId: null,
            metadata: {},
          });
          const create = (projectId: ProjectId) =>
            projects.apply({
              ...base(),
              type: "project.created",
              payload: {
                projectId,
                title: projectId,
                workspaceRoot: `/tmp/${projectId}`,
                defaultModelSelection: null,
                scripts: [],
                createdAt: at,
                updatedAt: at,
              },
            });
          const order = (projectIds: ProjectId[], seedOnly = false) =>
            projects.apply({
              ...base(),
              type: "project.sidebar-ordered",
              payload: { projectId: a, projectIds, seedOnly },
            });
          const saved = () =>
            projects
              .listShells()
              .pipe(
                Effect.map((rows) =>
                  rows
                    .toSorted((x, y) =>
                      (x.sidebarOrderKey ?? "").localeCompare(y.sidebarOrderKey ?? ""),
                    )
                    .map((row) => row.id),
                ),
              );
          yield* create(a);
          yield* create(b);
          assert.isTrue(
            (yield* projects.listShells()).every((row) => row.sidebarOrderKey === null),
          );
          yield* order([b, a, b, ProjectId.make("missing")], true);
          assert.deepEqual(yield* saved(), [b, a]);
          yield* order([a, b], true);
          assert.deepEqual(yield* saved(), [b, a]);
          yield* order([a, b]);
          assert.deepEqual(yield* saved(), [a, b]);
          yield* create(c);
          assert.isNull(Option.getOrThrow(yield* projects.get(c)).sidebarOrderKey);
          yield* projects.apply({
            ...base(),
            type: "project.deleted",
            payload: { projectId: b, deletedAt: at },
          });
          yield* order([b, c, a]);
          assert.deepEqual(yield* saved(), [c, a]);
          // Even deleting every ordered project must never reopen automatic migration.
          for (const projectId of [a, c])
            yield* projects.apply({
              ...base(),
              type: "project.deleted",
              payload: { projectId, deletedAt: at },
            });
          const next = ProjectId.make("order:next");
          yield* create(next);
          yield* order([next], true);
          assert.isNull(Option.getOrThrow(yield* projects.get(next)).sidebarOrderKey);
        }),
    );

    it.effect("keeps pin and archive times and tracked folders across later updates", () =>
      Effect.gen(function* () {
        const projects = yield* ProjectStore.ProjectStoreV2;
        const projectId = ProjectId.make("project-organized");
        const at = "2026-03-24T00:00:00.000Z";
        const event = { aggregateKind: "project", aggregateId: projectId, occurredAt: at } as const;
        const meta = { commandId: null, causationEventId: null, correlationId: null, metadata: {} };
        const trackedFolders = [{ path: "/tmp/project-shared", name: "Shared" }];
        yield* projects.apply({
          ...event,
          ...meta,
          sequence: 1,
          eventId: EventId.make("event-organized-created"),
          type: "project.created",
          payload: {
            projectId,
            title: "Organized",
            workspaceRoot: "/tmp/project-organized",
            defaultModelSelection: null,
            scripts: [],
            createdAt: at,
            updatedAt: at,
          },
        });
        yield* projects.apply({
          ...event,
          ...meta,
          sequence: 2,
          eventId: EventId.make("event-organized-pinned"),
          type: "project.meta-updated",
          payload: { projectId, pinnedAt: at, archivedAt: at, trackedFolders, updatedAt: at },
        });
        yield* projects.apply({
          ...event,
          ...meta,
          sequence: 3,
          eventId: EventId.make("event-organized-renamed"),
          type: "project.meta-updated",
          payload: { projectId, title: "Renamed", updatedAt: at },
        });
        const project = Option.getOrNull(yield* projects.get(projectId));
        assert.strictEqual(project?.pinnedAt, at);
        assert.strictEqual(project?.archivedAt, at);
        assert.deepStrictEqual(project?.trackedFolders, trackedFolders);
      }),
    );

    it.effect(
      "finds a Windows workspace root in any letter case, preferring the exact spelling",
      () =>
        Effect.gen(function* () {
          const projects = yield* ProjectStore.ProjectStoreV2;
          const at = "2026-03-24T00:00:00.000Z";
          const create = (id: string, workspaceRoot: string, sequence: number) =>
            projects.apply({
              sequence,
              eventId: EventId.make(`event-case-${id}`),
              aggregateKind: "project",
              aggregateId: ProjectId.make(id),
              occurredAt: at,
              commandId: null,
              causationEventId: null,
              correlationId: null,
              metadata: {},
              type: "project.created",
              payload: {
                projectId: ProjectId.make(id),
                title: id,
                workspaceRoot,
                defaultModelSelection: null,
                scripts: [],
                createdAt: at,
                updatedAt: at,
              },
            });
          const owner = (workspaceRoot: string) =>
            projects
              .findActiveByWorkspaceRoot(workspaceRoot)
              .pipe(Effect.map((row) => Option.getOrNull(row)?.projectId ?? null));

          assert.strictEqual(yield* owner("C:\\Work\\Repo"), null);
          yield* create("case-drive", "C:\\Work\\Repo", 1);
          yield* create("case-unc", "\\\\server\\Share\\Repo", 2);
          yield* create("case-posix", "/tmp/Case-Repo", 3);
          assert.strictEqual(yield* owner("C:\\Work\\Repo"), "case-drive");
          assert.strictEqual(yield* owner("c:\\work\\repo"), "case-drive");
          assert.strictEqual(yield* owner("\\\\SERVER\\share\\repo"), "case-unc");
          assert.strictEqual(yield* owner("C:\\Work\\Other"), null);
          assert.strictEqual(yield* owner("/tmp/case-repo"), null);
          // Rows already stored in two spellings each keep their own exact match.
          yield* create("case-drive-lower", "c:\\work\\repo", 4);
          assert.strictEqual(yield* owner("c:\\work\\repo"), "case-drive-lower");
          assert.strictEqual(yield* owner("C:\\Work\\Repo"), "case-drive");
        }),
    );
  },
);
