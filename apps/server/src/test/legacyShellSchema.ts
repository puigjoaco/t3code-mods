// Wire shapes from boring-manual-order (fb830df1506103639dc4b3d7edf6525adce578e3).
// Keep the project and stream shapes frozen so compatibility regressions fail decoding.
import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  NonNegativeInt,
} from "@t3tools/contracts/baseSchemas";
import { RepositoryIdentity, ThreadEnvMode } from "@t3tools/contracts/environment";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  OrchestrationV2ThreadShellSnapshot,
  OrchestrationV2OlderSettledThreads,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  ProjectScript,
  ProjectTrackedFolders,
  ReceivedProjectIcon,
} from "@t3tools/contracts/project";

const OrchestrationProjectShell = Schema.Struct({
  id: ProjectId,
  title: TrimmedNonEmptyString,
  // Set once someone renames the project. A folder-default title can equal the
  // repository name, so grouped labels need this to tell a chosen name apart.
  hasCustomTitle: Schema.optional(Schema.Boolean),
  workspaceRoot: TrimmedNonEmptyString,
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  defaultModelSelection: Schema.NullOr(ModelSelection),
  defaultThreadEnvMode: Schema.optional(Schema.NullOr(ThreadEnvMode)),
  // Opt-in because background sync performs network I/O and may move the checkout.
  autoPull: Schema.optional(Schema.Boolean),
  faviconPath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  projectIcon: Schema.optional(Schema.NullOr(ReceivedProjectIcon)),
  scripts: Schema.Array(ProjectScript),
  // Absent from older servers; that means a single-folder project.
  trackedFolders: Schema.optional(ProjectTrackedFolders),
  // Pinned projects lead project pickers; archived ones leave them. Optional so older servers decode.
  pinnedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  archivedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

const OrchestrationV2ShellSnapshot = Schema.Struct({
  ...OrchestrationV2ThreadShellSnapshot.fields,
  projects: Schema.Array(OrchestrationProjectShell),
  olderSettled: Schema.optionalKey(OrchestrationV2OlderSettledThreads),
});

export const LegacyShellStreamItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("synchronized"),
  }),
  /**
   * The only item of a resume the server cannot replay when the client asked for
   * `httpSnapshotFallback`: load the HTTP snapshot and subscribe again from its cursor.
   */
  Schema.Struct({
    kind: Schema.Literal("snapshot-required"),
  }),
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshot: OrchestrationV2ShellSnapshot,
    resolvedRepositoryIdentityRoots: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    kind: Schema.Literal("project.updated"),
    sequence: NonNegativeInt,
    project: OrchestrationProjectShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("project.removed"),
    sequence: NonNegativeInt,
    projectId: ProjectId,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread.updated"),
    sequence: NonNegativeInt,
    location: Schema.Literals(["active", "archive"]),
    thread: OrchestrationV2ThreadShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread.removed"),
    sequence: NonNegativeInt,
    location: Schema.Literals(["active", "archive"]),
    threadId: ThreadId,
  }),
]);
