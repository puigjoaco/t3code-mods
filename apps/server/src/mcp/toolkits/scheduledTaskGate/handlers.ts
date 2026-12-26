import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ScheduledTaskGateToolkit } from "./tools.ts";

const failed = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

// T3 runs the gate with /bin/sh and no approval, so only a full-access caller may set it.
export const layer = McpToolAccess.toLayer(ScheduledTaskGateToolkit, {
  t3_scheduled_task_gate: McpToolAccess.writesEnvironment(
    ({ scheduledTaskId, gateScript }, check) =>
      Effect.gen(function* () {
        const tasks = yield* ScheduledTaskService.ScheduledTaskService;
        const task = yield* tasks.find(scheduledTaskId).pipe(Effect.mapError(failed));
        if (task === null) {
          return yield* new OrchestratorMcpFailure({
            code: "task_not_found",
            message: `Scheduled task ${scheduledTaskId} was not found.`,
          });
        }
        // Webhook runs never check a gate, and Settings offers none for them.
        if (gateScript !== null && task.schedule.type === "webhook") {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Webhook runs do not check a gate. Only timed schedules can have one.",
          });
        }
        yield* check;
        // The stored task as it is. The save keeps what it is not given, such as the bound thread.
        const { task: saved } = yield* tasks
          .upsert({
            id: task.id,
            requireExisting: true,
            title: task.title,
            prompt: task.prompt,
            enabled: task.enabled,
            schedule: task.schedule,
            projectId: task.projectId,
            workspaceStrategy: task.workspaceStrategy,
            modelSelection: task.modelSelection,
            runtimeMode: task.runtimeMode,
            interactionMode: task.interactionMode,
            createdBy: task.createdBy,
            creationSource: task.creationSource,
            gateScript,
          })
          .pipe(Effect.mapError(failed));
        return { scheduledTaskId: saved.id, gateScript: saved.gateScript ?? null };
      }),
  ),
});
