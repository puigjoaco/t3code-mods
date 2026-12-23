import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as SidebarLayoutService from "../../../sidebarLayout/SidebarLayoutService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { SidebarLayoutToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(SidebarLayoutToolkit, {
  t3_sidebar_layout_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const environmentId = (yield* McpInvocationContext.McpInvocationContext).environmentId;
      const details = yield* (yield* SidebarLayoutService.SidebarLayoutService)
        .read()
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
          ),
        );
      return { environmentId, ...details };
    }),
  ),
  t3_sidebar_layout_apply: McpToolAccess.writesEnvironment((input, check) =>
    Effect.gen(function* () {
      yield* check;
      return yield* (yield* SidebarLayoutService.SidebarLayoutService).apply(input).pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: error.code === "storage_error" ? "orchestration_error" : "invalid_request",
              message: error.message,
            }),
        ),
      );
    }),
  ),
});
