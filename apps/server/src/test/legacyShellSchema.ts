// Wire shapes from boring-manual-order (fb830df1506103639dc4b3d7edf6525adce578e3).
// Keep the project shape frozen so compatibility regressions fail decoding.
import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  ProjectId,
  TrimmedNonEmptyString,
  NonNegativeInt,
} from "@t3tools/contracts/baseSchemas";
import { RepositoryIdentity, ThreadEnvMode } from "@t3tools/contracts/environment";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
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

export const LegacyProjectUpdate = Schema.Struct({
  kind: Schema.Literal("project.updated"),
  sequence: NonNegativeInt,
  project: OrchestrationProjectShell,
});
