import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useEffect } from "react";

import { useProjects } from "../state/entities";
import { useEnvironment, usePrimaryEnvironmentId } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentScope } from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useUiStateStore } from "../uiStateStore";
import { projectOrderMigration, seedProjectOrder } from "./projectOrderMigration";
import { useClientSettings } from "./useSettings";

const migrationAttempts = new Map<string, "pending" | "seeded">();

/** Gives this desktop's server the project order saved before servers kept one. */
export function useProjectOrderMigration() {
  const projects = useProjects();
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const reorderSidebar = useOrchestrationCommand(projectEnvironment.reorderSidebar);
  const environment = useEnvironment(primaryEnvironmentId);
  const canOperate = useEnvironmentScope(primaryEnvironmentId, AuthOrchestrationOperateScope);
  const connected = environment?.connection.phase === "connected";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Migrate local desktop preferences to its server once; remote clients never seed.
  useEffect(() => {
    const projectIds = projectOrderMigration({
      hasDesktopBridge: typeof window !== "undefined" && window.desktopBridge !== undefined,
      localEnvironmentEnabled:
        typeof window !== "undefined" &&
        window.desktopBridge?.getLocalEnvironmentEnabled() === true,
      environmentId: primaryEnvironmentId,
      primaryEnvironmentId,
      projects,
      projectOrder,
      groupKey: (project) =>
        deriveLogicalProjectKeyFromSettings(project, groupingSettings, {
          groupScratchProjects: true,
        }),
    });
    if (!primaryEnvironmentId || !projectIds?.length) return;
    void seedProjectOrder({
      ready: canOperate && connected,
      environmentId: primaryEnvironmentId,
      projectIds,
      attempts: migrationAttempts,
      save: () =>
        reorderSidebar({
          environmentId: primaryEnvironmentId,
          input: {
            projectId: projectIds[0]!,
            projectIds,
            seedOnly: true,
          },
        }),
    });
  }, [
    projects,
    projectOrder,
    primaryEnvironmentId,
    reorderSidebar,
    groupingSettings,
    canOperate,
    connected,
  ]);
}
