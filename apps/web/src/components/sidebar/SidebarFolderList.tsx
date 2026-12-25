import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { cloneElement, type ComponentProps, type ReactElement } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { Project } from "../../types";
import {
  collectionRowId,
  folderCollection,
  type CollectionFolder,
} from "./sidebarCollections.logic";
import { threadRowKey } from "./sidebarFolderOrder.logic";
import {
  SidebarCollectionFolderSettledLoader,
  SidebarProjectCollections,
} from "./SidebarProjectCollections";
import { SidebarProjectFolder } from "./SidebarProjectFolder";
import { type SidebarProjectFolderHeader, sidebarFolderRowId } from "./SidebarProjectFolderHeader";
import { SidebarSettledThreadLink } from "./SidebarSettledThreadLink";
import type { SortableThreadRow } from "./SidebarThreadRow";
import type { SidebarFolder, SidebarFolders } from "./useSidebarFolders";

const NO_THREADS: readonly EnvironmentThreadShell[] = [];

/** Boring mode's folders with their threads, inside the groups the user made. */
export function SidebarFolderList(props: {
  sidebarFolders: SidebarFolders;
  folders: readonly SidebarFolder[];
  threads: readonly EnvironmentThreadShell[];
  projects: readonly Project[];
  projectDisplayNameByKey: ReadonlyMap<string, string>;
  routeThreadKey: string | null;
  sortingThread: boolean;
  revealRowClassName: string;
  renderThread: (
    thread: EnvironmentThreadShell,
    folderRow: string,
  ) => ReactElement<ComponentProps<typeof SortableThreadRow>>;
  onToggleShowAll: (projectKey: string) => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onContextMenu: ComponentProps<typeof SidebarProjectFolderHeader>["onContextMenu"];
  onOpenThread: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const { folders, revealRowClassName, routeThreadKey, sortingThread } = props;
  const { controller, grouped, toggleFolder, view } = props.sidebarFolders;
  const folderByKey = new Map(folders.map((folder) => [folder.group.projectKey, folder] as const));
  const toggle = useStableCallback((group: SidebarProjectSnapshot) => {
    const folder = folderByKey.get(group.projectKey);
    if (folder) toggleFolder(folder);
  });
  const renderFolder = ({ group }: CollectionFolder) => {
    const folder = folderByKey.get(group.projectKey);
    if (folder === undefined) return null;
    const rowId = sidebarFolderRowId(group.projectKey);
    const showMore = !folder.collapsed && folder.hiddenThreads.length > 0;
    const location = folderCollection(group, controller.layouts);
    return (
      <SidebarProjectFolder
        key={rowId}
        group={folder.group}
        collapsed={folder.collapsed}
        hiddenThreads={folder.settled && folder.collapsed ? NO_THREADS : folder.hiddenThreads}
        navigationParent={
          location ? collectionRowId(location.environmentId, location.id) : undefined
        }
        sortableDisabled={folders.length < 2 && !grouped}
        onToggle={toggle}
        onNewThread={props.onNewThread}
        onContextMenu={props.onContextMenu}
      >
        {folder.settled ? (
          <>
            <SidebarCollectionFolderSettledLoader folder={folder} />
            {folder.threads.map((thread) => (
              <SidebarSettledThreadLink
                key={threadRowKey(thread)}
                thread={thread}
                projectDisplayName={
                  props.projectDisplayNameByKey.get(
                    `${thread.environmentId}:${thread.projectId}`,
                  ) ?? group.displayName
                }
                isActive={routeThreadKey === threadRowKey(thread)}
                onOpen={props.onOpenThread}
              />
            ))}
          </>
        ) : (
          <SortableContext
            items={folder.threads.map(threadRowKey)}
            strategy={verticalListSortingStrategy}
          >
            {folder.threads.map((thread) => {
              const row = props.renderThread(thread, rowId);
              // Rows hold still in folders, except while one moves within its own.
              return sortingThread ? cloneElement(row, { contextDrag: false }) : row;
            })}
          </SortableContext>
        )}
        {showMore || folder.canShowLess ? (
          <li className="list-none">
            <button
              type="button"
              data-sidebar-row={`${rowId}:more`}
              data-sidebar-parent={rowId}
              onClick={() => props.onToggleShowAll(group.projectKey)}
              className={revealRowClassName}
            >
              <ChevronDownIcon
                aria-hidden
                className={cn("size-4 shrink-0", !showMore && "rotate-180")}
              />
              {showMore
                ? gt`${plural(
                    { count: folder.hiddenThreads.length },
                    {
                      one: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                      other: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                    },
                  )}`
                : gt`Show less`}
            </button>
          </li>
        ) : null}
      </SidebarProjectFolder>
    );
  };
  return (
    <SortableContext
      items={folders.map((folder) => sidebarFolderRowId(folder.group.projectKey))}
      strategy={verticalListSortingStrategy}
    >
      <SidebarProjectCollections
        controller={controller}
        tree={view}
        looseFolders={
          grouped
            ? folders.filter(
                ({ group }) =>
                  view.openFolderKeys.has(group.projectKey) &&
                  folderCollection(group, controller.layouts) === null,
              )
            : folders
        }
        threads={props.threads}
        projects={props.projects}
        openThread={(thread) => props.onOpenThread(scopeThreadRef(thread.environmentId, thread.id))}
        renderFolder={renderFolder}
      />
    </SortableContext>
  );
}
