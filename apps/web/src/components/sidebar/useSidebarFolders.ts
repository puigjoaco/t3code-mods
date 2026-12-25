import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { PROJECT_FOLDER_PREVIEW_COUNT } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react";
import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarCollections } from "../../hooks/useSidebarCollections";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { usePrimaryEnvironmentId } from "../../state/environments";
import type { Project } from "../../types";
import { useUiStateStore } from "../../uiStateStore";
import { groupSidebarThreadsByProject, sidebarFolderExpansionKeys } from "../Sidebar.logic";
import { collectionProjectFolders, folderCollection } from "./sidebarCollections.logic";
import { threadRowKey } from "./sidebarFolderOrder.logic";
import { useSidebarCollectionTree } from "./SidebarProjectCollections";

type Threads = readonly EnvironmentThreadShell[];

export interface SidebarFolder {
  readonly group: SidebarProjectSnapshot;
  readonly collapsed: boolean;
  readonly threads: Threads;
  readonly hiddenThreads: Threads;
  readonly canShowLess: boolean;
  /** Its threads are settled ones, which only open. */
  readonly settled?: boolean;
}

export type FillSidebarFolders = (list: {
  readonly projectFolders: readonly SidebarFolder[];
  readonly settledThreads: Threads;
  readonly orderedThreads: Threads;
  readonly projectExpandedById: Readonly<Record<string, boolean>>;
  readonly showAllFolderKeys: ReadonlySet<string>;
}) => { projectFolders: SidebarFolder[]; orderedThreadKeys: string[] };

const NO_FOLDERS: readonly SidebarProjectSnapshot[] = [];

/** Lists a folder's settled threads, closed until the user opens it. */
function settledFolder(
  { group, collapsed: closed }: SidebarFolder,
  threads: Threads,
  list: Parameters<FillSidebarFolders>[0],
  routeThreadKey: string | null,
): SidebarFolder {
  const collapsed =
    closed ||
    !sidebarFolderExpansionKeys(group).some((key) => list.projectExpandedById[key] !== undefined);
  const showAll = !collapsed && list.showAllFolderKeys.has(group.projectKey);
  const previewCount = collapsed ? 0 : PROJECT_FOLDER_PREVIEW_COUNT;
  const isListed = (thread: EnvironmentThreadShell, index: number) =>
    index < previewCount || threadRowKey(thread) === routeThreadKey;
  const hidden = threads.filter((thread, index) => !isListed(thread, index));
  return {
    group,
    settled: true,
    collapsed,
    threads: showAll ? threads : threads.filter(isListed),
    hiddenThreads: showAll ? [] : hidden,
    canShowLess: showAll && hidden.length > 0,
  };
}

/**
 * Boring mode's project folders, in the groups the user made. It runs before the thread list, which
 * takes `threadListInput` in place of its own folders. Servers without groups keep those.
 */
export function useSidebarFolders(input: {
  readonly enabled: boolean;
  readonly excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly projects: readonly Project[];
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly scopeGroups: readonly SidebarProjectSnapshot[];
  readonly scopedProjectGroups: readonly SidebarProjectSnapshot[];
  readonly threads: Threads;
  readonly routeThreadKey: string | null;
}) {
  const { enabled, projectGroups, routeThreadKey, scopeGroups, scopedProjectGroups } = input;
  const messages = useMessages();
  const settings = useClientSettings(selectProjectGroupingSettings);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const controller = useSidebarCollections(enabled, input.excludedEnvironmentIds);
  const { layouts } = controller;
  const grouped = [...layouts.values()].some((layout) => layout !== null);
  const shownGroups =
    scopedProjectGroups.length === 0
      ? [...scopeGroups, ...projectGroups.filter((project) => project.archived)]
      : scopedProjectGroups;
  const folderGroups = !enabled
    ? NO_FOLDERS
    : grouped
      ? collectionProjectFolders({
          groups: shownGroups,
          projects: input.projects,
          layouts,
          pendingOperations: controller.pendingOperations,
          settings,
          primaryEnvironmentId,
          resolveEnvironmentLabel: (id) =>
            controller.environments.find((entry) => entry.environmentId === id)?.label ?? null,
          resolve: messages,
        })
      : shownGroups;
  const view = useSidebarCollectionTree({
    controller,
    groups: folderGroups,
    threads: input.threads,
    routeThreadKey,
  });

  const fillFolders: FillSidebarFolders = (list) => {
    // A grouped project keeps its folder when it has no active threads left.
    const idle = list.projectFolders.filter(
      (folder) =>
        folder.threads.length + folder.hiddenThreads.length === 0 &&
        folderCollection(folder.group, layouts) !== null,
    );
    const settledByFolder = new Map(
      groupSidebarThreadsByProject(
        idle.map((folder) => folder.group),
        list.settledThreads,
        () => true,
      ).map((folder) => [folder.group.projectKey, folder.threads] as const),
    );
    // The rows of a closed group are hidden, so the keyboard skips their threads.
    const closedKeys = new Set(
      list.projectFolders.flatMap((folder) =>
        view.openFolderKeys.has(folder.group.projectKey) ? [] : folder.threads.map(threadRowKey),
      ),
    );
    return {
      projectFolders: list.projectFolders.map((folder) => {
        const settled = settledByFolder.get(folder.group.projectKey);
        return settled ? settledFolder(folder, settled, list, routeThreadKey) : folder;
      }),
      orderedThreadKeys: list.orderedThreads
        .map(threadRowKey)
        .filter((key) => !closedKeys.has(key)),
    };
  };

  return {
    controller,
    view,
    /** Whether a server keeps groups, so the list shows them even when they are all empty. */
    grouped,
    threadListInput: grouped
      ? {
          folderGroups: view.groups,
          keepEmptyFolders: (group: SidebarProjectSnapshot) =>
            scopedProjectGroups.length > 0 ||
            (group.pinned && !group.archived) ||
            folderCollection(group, layouts) !== null,
          fillFolders,
        }
      : null,
    toggleFolder: (folder: SidebarFolder) =>
      useUiStateStore
        .getState()
        .setProjectExpanded(sidebarFolderExpansionKeys(folder.group), folder.collapsed),
  };
}

export type SidebarFolders = ReturnType<typeof useSidebarFolders>;
