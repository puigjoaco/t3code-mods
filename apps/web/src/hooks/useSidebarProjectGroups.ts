import { useMessages } from "gt-react";
import { useEffect, useRef } from "react";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { projectEnvironment } from "../state/projects";
import { projectOrderMigration } from "./projectOrderMigration";

import {
  orderProjectsByManualOrder,
  sortSidebarV2ProjectGroups,
} from "../components/Sidebar.logic";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../state/environments";
import { useDelegatedUnderParent, useProjects, useQuietThreadShells } from "../state/entities";
import { useUiStateStore } from "../uiStateStore";
import { useClientSettings } from "./useSettings";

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
  const seeded = useRef(new Set<string>());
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
    if (!primaryEnvironmentId || !projectIds?.length || seeded.current.has(primaryEnvironmentId))
      return;
    seeded.current.add(primaryEnvironmentId);
    void reorderSidebar({
      environmentId: primaryEnvironmentId,
      input: {
        projectId: projectIds[0]!,
        projectIds,
        seedOnly: true,
      },
    });
  }, [projects, projectOrder, primaryEnvironmentId, reorderSidebar, groupingSettings]);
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
