import { useMessages } from "gt-react";
import { useEffect } from "react";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { projectEnvironment } from "../state/projects";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../state/session";
import { projectOrderMigration, seedProjectOrder } from "./projectOrderMigration";

import {
  orderProjectsByManualOrder,
  sortSidebarV2ProjectGroups,
} from "../components/Sidebar.logic";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import {
  useEnvironmentIdentities,
  usePrimaryEnvironmentId,
  useEnvironment,
} from "../state/environments";
import { useDelegatedUnderParent, useProjects, useQuietThreadShells } from "../state/entities";
import { useUiStateStore } from "../uiStateStore";
import { useClientSettings } from "./useSettings";

const migrationAttempts = new Map<string, "pending" | "seeded">();

export function useSidebarProjectGroups() {
  const projects = useProjects();
  // Activity order lags a running thread's streaming ticks until its next
  // real change; reading every tick re-rendered the whole sidebar with it.
  const threads = useQuietThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const sortOrder = useClientSettings((s) => s.sidebarProjectSortOrder);
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const environments = useEnvironmentIdentities();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolve = useMessages();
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
  const orderedProjects = orderProjectsByManualOrder({
    projects,
    projectOrder,
    groupKey: (project) =>
      deriveLogicalProjectKeyFromSettings(project, groupingSettings, {
        groupScratchProjects: true,
      }),
  });
  const labels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const unsortedGroups = buildSidebarProjectSnapshots(
    {
      projects: sortOrder === "manual" ? orderedProjects : projects,
      groupScratchProjects: true,
      settings: groupingSettings,
      primaryEnvironmentId,
      resolveEnvironmentLabel: (environmentId) => labels.get(environmentId) ?? null,
    },
    resolve,
  );
  return sortSidebarV2ProjectGroups(unsortedGroups, threads, sortOrder, delegatedUnderParent);
}
