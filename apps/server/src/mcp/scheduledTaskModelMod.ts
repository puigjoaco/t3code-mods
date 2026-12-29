import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

/**
 * Threads a task opens start on the project's default model, not on whatever the calling thread runs
 * at that moment. Bound runs ignore the stored model, but the task may be unbound later. Without a
 * default (`invalid_request`), the calling thread's model stays.
 */
export const usesProjectDefault = <R>(
  projectDefault: Effect.Effect<ModelSelection, OrchestratorMcpFailure, R>,
) =>
  projectDefault.pipe(
    Effect.as(true),
    Effect.catchIf(
      (error) => error.code === "invalid_request",
      () => Effect.succeed(false),
    ),
  );
