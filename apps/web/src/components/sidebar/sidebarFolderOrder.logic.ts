import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { adjacentGroupMembers } from "@t3tools/client-runtime/state/thread-groups";
import { planSidebarThreadDrop, type resolveSidebarDropTarget } from "../Sidebar.logic";

export const threadRowKey = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/**
 * Boring mode: a drop within a project folder, as one move in the whole Active order.
 * The moved thread lands next to its new folder neighbour, so other folders keep their order.
 * Returns null when the target is not a thread of the same folder.
 */
export function resolveSidebarFolderDropTarget(input: {
  readonly folderKeys: readonly string[];
  readonly activeOrder: readonly string[];
  readonly pinnedOrder: readonly string[];
  readonly activeKey: string;
  readonly overKey: string;
}): ReturnType<typeof resolveSidebarDropTarget> {
  const { folderKeys, activeKey, overKey } = input;
  const from = folderKeys.indexOf(activeKey);
  const to = folderKeys.indexOf(overKey);
  if (from === -1 || to === -1 || from === to) return null;
  const folderOrder = folderKeys.filter((key) => key !== activeKey);
  folderOrder.splice(to, 0, activeKey);
  const activeOrder = input.activeOrder.filter((key) => key !== activeKey);
  const next = folderOrder[to + 1];
  const anchor = activeOrder.indexOf(next ?? folderOrder[to - 1]!);
  if (anchor === -1) return null;
  activeOrder.splice(next === undefined ? anchor + 1 : anchor, 0, activeKey);
  return {
    section: "active",
    pinnedOrder: input.pinnedOrder,
    activeOrder,
    rows: activeOrder,
    group: null,
  };
}

/** The keys of the folder rows that list `key`, or undefined for a row outside the folders. */
export function folderThreadKeys(
  folders: readonly { readonly threads: readonly EnvironmentThreadShell[] }[],
  key: string,
) {
  return folders
    .map((folder) => folder.threads.map(threadRowKey))
    .find((keys) => keys.includes(key));
}

/** What dropping a folder row on `overKey` does. Null when the drop changes nothing. */
export function planFolderThreadDrop(
  activeKey: string,
  overKey: string,
  list: Pick<
    Parameters<typeof planSidebarThreadDrop>[0],
    "activeKeysById" | "pinnedKeysById" | "reorderableKeys"
  > & {
    readonly projectFolders: Parameters<typeof folderThreadKeys>[0];
    readonly activeThreads: readonly EnvironmentThreadShell[];
    readonly pinnedKeys: readonly string[];
  },
) {
  const { projectFolders, activeThreads, pinnedKeys, ...keys } = list;
  const folderKeys = folderThreadKeys(projectFolders, activeKey);
  const threads = new Map(activeThreads.map((thread) => [threadRowKey(thread), thread] as const));
  const thread = threads.get(activeKey);
  if (folderKeys === undefined || thread === undefined) return null;
  const activeOrder = [...threads.keys()];
  const target = resolveSidebarFolderDropTarget({
    folderKeys,
    activeOrder,
    pinnedOrder: pinnedKeys,
    activeKey,
    overKey,
  });
  if (target === null) return null;
  // The list keeps a thread group's members together and above every other thread, so a drop it
  // would undo changes nothing. Rows of collapsed folders are not listed but hold their group's place.
  const order = target.activeOrder.map((key) => ({ key, group: threads.get(key)?.group }));
  const inFolder = ({ key }: { readonly key: string }) => folderKeys.includes(key);
  const listed = adjacentGroupMembers(order, true).filter(inFolder);
  if (order.filter(inFolder).some((row, index) => row !== listed[index])) return null;
  const plan = planSidebarThreadDrop({
    ...keys,
    activeKey,
    activeSection: "active",
    target,
    pinnedOrder: pinnedKeys,
    activeOrder,
  });
  return plan.kind === "none"
    ? null
    : { target, thread, source: "active" as const, group: undefined, plan };
}
