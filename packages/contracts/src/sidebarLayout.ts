import * as Schema from "effect/Schema";
import { NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const SidebarCollectionId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const ParentId = Schema.NullOr(SidebarCollectionId);
export const SidebarCollection = Schema.Struct({
  id: SidebarCollectionId,
  parentId: ParentId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  orderKey: TrimmedNonEmptyString,
});
export type SidebarCollection = typeof SidebarCollection.Type;
export const SidebarProjectPlacement = Schema.Struct({ projectId: ProjectId, groupId: ParentId });
export type SidebarProjectPlacement = typeof SidebarProjectPlacement.Type;
export const SidebarLayout = Schema.Struct({
  revision: NonNegativeInt,
  groups: Schema.Array(SidebarCollection),
  placements: Schema.Array(SidebarProjectPlacement),
});
export type SidebarLayout = typeof SidebarLayout.Type;
export const SidebarLayoutDetails = Schema.Struct({
  revision: NonNegativeInt,
  groups: Schema.Array(
    Schema.Struct({ ...SidebarCollection.fields, path: Schema.String, order: NonNegativeInt }),
  ),
  placements: Schema.Array(
    Schema.Struct({
      ...SidebarProjectPlacement.fields,
      title: Schema.String,
      pinned: Schema.Boolean,
      archived: Schema.Boolean,
    }),
  ),
});
export type SidebarLayoutDetails = typeof SidebarLayoutDetails.Type;
const RelativePosition = {
  beforeId: Schema.optional(SidebarCollectionId),
  afterId: Schema.optional(SidebarCollectionId),
};
export const SidebarLayoutOperation = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("createGroup"),
    id: Schema.optional(SidebarCollectionId),
    name: Schema.String.check(Schema.isMaxLength(128)),
    parentId: ParentId,
    ...RelativePosition,
  }),
  Schema.Struct({
    type: Schema.Literal("renameGroup"),
    id: SidebarCollectionId,
    name: Schema.String.check(Schema.isMaxLength(128)),
  }),
  Schema.Struct({
    type: Schema.Literal("moveGroup"),
    id: SidebarCollectionId,
    parentId: ParentId,
    ...RelativePosition,
  }),
  Schema.Struct({ type: Schema.Literal("deleteGroup"), id: SidebarCollectionId }),
  Schema.Struct({
    type: Schema.Literal("placeProject"),
    projectId: ProjectId,
    groupId: ParentId,
    beforeId: Schema.optional(ProjectId),
    afterId: Schema.optional(ProjectId),
  }),
  Schema.Struct({
    type: Schema.Literal("reorderGroups"),
    parentId: ParentId,
    ids: Schema.Array(SidebarCollectionId),
  }),
  Schema.Struct({
    type: Schema.Literal("reorderProjects"),
    groupId: Schema.optional(ParentId),
    ids: Schema.Array(ProjectId),
  }),
]);
export type SidebarLayoutOperation = typeof SidebarLayoutOperation.Type;
export const SidebarLayoutApplyInput = Schema.Struct({
  expectedRevision: NonNegativeInt,
  clientRequestId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  operations: Schema.Array(SidebarLayoutOperation).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(65536),
  ),
});
export type SidebarLayoutApplyInput = typeof SidebarLayoutApplyInput.Type;
export const SidebarLayoutApplyResult = Schema.Struct({
  revision: NonNegativeInt,
  affectedGroupIds: Schema.Array(SidebarCollectionId),
  affectedProjectIds: Schema.Array(ProjectId),
  inverse: Schema.Array(SidebarLayoutOperation),
});
export type SidebarLayoutApplyResult = typeof SidebarLayoutApplyResult.Type;
export class SidebarLayoutError extends Schema.TaggedError<SidebarLayoutError>()(
  "SidebarLayoutError",
  {
    code: Schema.Literals([
      "invalid_operation",
      "name_conflict",
      "promoted_name_conflict",
      "revision_conflict",
      "request_conflict",
      "storage_error",
    ]),
    message: Schema.String,
    conflictingName: Schema.optional(Schema.String),
  },
) {}
