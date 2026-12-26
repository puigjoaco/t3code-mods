import { ScheduledTaskId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const gate = Tool.make("t3_scheduled_task_gate", {
  description:
    "Only if the user asks: set or clear (null) an existing scheduled task's gate, a shell command run before each scheduled run; the run starts only if it exits 0. Changes nothing else.",
  parameters: Schema.Struct({
    scheduledTaskId: ScheduledTaskId,
    gateScript: Schema.NullOr(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    scheduledTaskId: ScheduledTaskId,
    gateScript: Schema.NullOr(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    ScheduledTaskService.ScheduledTaskService,
    ThreadManagementService.ThreadManagementService,
    McpInvocationContext.McpInvocationContext,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true);

export const ScheduledTaskGateToolkit = Toolkit.make(gate);
