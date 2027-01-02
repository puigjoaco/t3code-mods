import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { Project } from "@t3tools/contracts/project";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";

import type { ServerSettingsService } from "../serverSettings.ts";

/**
 * Threads a task opens start on the project's saved default model, not on the calling thread's, which
 * stays without one: `projectDefault` would then give the first listed model. Bound runs ignore the
 * stored model, but the task may be unbound later.
 */
export const usesProjectDefault = Effect.fnUntraced(function* <R>(
  projectDefault: Effect.Effect<ModelSelection, OrchestratorMcpFailure, R>,
  serverSettings: Pick<ServerSettingsService["Service"], "getSettings">,
  project: Project,
) {
  const hasNoDefault = yield* serverSettings.getSettings.pipe(
    Effect.map(
      (settings) =>
        resolveProjectSettings(settings, project.id, project).settings.defaultModelSelection ===
        null,
    ),
    // `projectDefault` reads the same settings and reports the failure.
    Effect.orElseSucceed(() => false),
  );
  if (hasNoDefault) return false;
  return yield* projectDefault.pipe(
    Effect.as(true),
    Effect.catchIf(
      (error) => error.code === "invalid_request",
      () => Effect.succeed(false),
    ),
  );
});
