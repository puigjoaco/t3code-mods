import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import {
  SidebarLayoutDetails,
  SidebarLayoutApplyInput,
  SidebarLayoutApplyResult,
} from "@t3tools/contracts/sidebarLayout";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as SidebarLayoutService from "../../../sidebarLayout/SidebarLayoutService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    SidebarLayoutService.SidebarLayoutService,
    ThreadManagementService.ThreadManagementService,
    McpInvocationContext.McpInvocationContext,
  ],
};
const read = Tool.make("t3_sidebar_layout_read", {
  ...shared,
  description:
    "Read this server's project groups, revision and project placements. Groups appear only in the Boring sidebar (group by project). Read before applying a batch; ids are identity, names are labels.",
  parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
  success: Schema.Struct({ environmentId: EnvironmentId, ...SidebarLayoutDetails.fields }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const apply = Tool.make("t3_sidebar_layout_apply", {
  ...shared,
  description:
    "Atomically edit project groups in the Boring sidebar only. Pass the read revision and a fresh clientRequestId; retry identical content with the same id. Supports createGroup (optional id), renameGroup, moveGroup, deleteGroup (promotes contents), placeProject (groupId:null removes membership), reorderGroups and reorderProjects. Names are sibling-unique; depth is two. beforeId/afterId must name a destination sibling; omitted appends. Reorder ids are a subset: hidden siblings stay in place. reorderProjects without groupId restores the global shared project order. Returns affected ids and an inverse batch; undo uses returned revision, inverse operations, and a fresh request id. Never pins, archives, deletes projects or moves files.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...SidebarLayoutApplyInput.fields,
  }),
  success: SidebarLayoutApplyResult,
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true);
export const SidebarLayoutToolkit = Toolkit.make(read, apply);
