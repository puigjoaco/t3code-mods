import type {
  EnvironmentId,
  ProjectId,
  SidebarCollection,
  SidebarLayout,
  SidebarLayoutOperation,
} from "@t3tools/contracts";
import type { ProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectSnapshots,
  sidebarProjectFolderKey,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import type { Project } from "../../types";
import type { MessageResolver } from "../../i18n/messages";

export type SidebarCollectionLayouts = ReadonlyMap<EnvironmentId, SidebarLayout | null>;
export const collectionKey = (environmentId: EnvironmentId, id: string | null) =>
  JSON.stringify([environmentId, id]);
export const collectionRowId = (environmentId: EnvironmentId, id: string | null) =>
  `collection:${collectionKey(environmentId, id)}`;

export function collectionSiblings(layout: SidebarLayout, parentId: string | null) {
  return layout.groups
    .filter((entry) => entry.parentId === parentId)
    .toSorted((a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id));
}

export function collectionPaths(layout: SidebarLayout) {
  return collectionSiblings(layout, null).flatMap((entry) => [
    { ...entry, path: entry.name },
    ...collectionSiblings(layout, entry.id).map((child) => ({
      ...child,
      path: `${entry.name} › ${child.name}`,
    })),
  ]);
}

export function projectCollection(layout: SidebarLayout | null | undefined, projectId: ProjectId) {
  return layout?.placements.find((entry) => entry.projectId === projectId)?.groupId ?? null;
}

function collectionPlacements(layouts: SidebarCollectionLayouts) {
  return new Map(
    [...layouts].flatMap(
      ([environmentId, layout]) =>
        layout?.placements.map(
          (entry) => [collectionKey(environmentId, entry.projectId), entry.groupId] as const,
        ) ?? [],
    ),
  );
}

export function folderCollection(
  folder: SidebarProjectSnapshot,
  layouts: SidebarCollectionLayouts,
  placements?: ReadonlyMap<string, string | null>,
) {
  if (folder.pinned || folder.archived) return null;
  const member = folder.memberProjectRefs[0];
  if (!member) return null;
  const id = placements
    ? (placements.get(collectionKey(member.environmentId, member.projectId)) ?? null)
    : projectCollection(layouts.get(member.environmentId), member.projectId);
  return id === null ? null : { environmentId: member.environmentId, id };
}

// Partition physical projects first, so repository merging cannot pull another collection's
// checkouts into the same folder. Keep the normal sidebar's scope/filter keys untouched.
export function collectionProjectFolders(input: {
  groups: readonly SidebarProjectSnapshot[];
  projects: readonly Project[];
  layouts: SidebarCollectionLayouts;
  settings: ProjectGroupingSettings;
  primaryEnvironmentId: EnvironmentId | null;
  resolveEnvironmentLabel: (id: EnvironmentId) => string | null;
  resolve: MessageResolver;
  pendingOperations?: ReadonlyMap<EnvironmentId, readonly SidebarLayoutOperation[]>;
}) {
  const placements = collectionPlacements(input.layouts);
  const projectRanks = new Map<string, number>();
  for (const [environmentId, layout] of input.layouts) {
    const projects = input.projects.filter((project) => project.environmentId === environmentId);
    const ordered = projects.toSorted(
      (a, b) =>
        (a.sidebarOrderKey == null
          ? b.sidebarOrderKey == null
            ? b.createdAt.localeCompare(a.createdAt)
            : -1
          : b.sidebarOrderKey == null
            ? 1
            : a.sidebarOrderKey.localeCompare(b.sidebarOrderKey)) || a.id.localeCompare(b.id),
    );
    let ids = ordered.map((project) => project.id);
    const membership = new Map(layout?.placements.map((entry) => [entry.projectId, entry.groupId]));
    for (const op of input.pendingOperations?.get(environmentId) ?? []) {
      if (op.type !== "placeProject") continue;
      membership.set(op.projectId, op.groupId);
      const others = ids.filter((id) => id !== op.projectId);
      const siblingIds = others.filter((id) => (membership.get(id) ?? null) === op.groupId);
      const anchor = op.beforeId ?? op.afterId ?? siblingIds.at(-1);
      const index = anchor ? others.indexOf(anchor) : others.length;
      others.splice(
        Math.max(0, index) + (anchor && op.beforeId === undefined ? 1 : 0),
        0,
        op.projectId,
      );
      ids = others;
    }
    ids.forEach((id, index) => projectRanks.set(collectionKey(environmentId, id), index));
  }
  const rank = new Map(
    input.groups.flatMap((entry, index) =>
      entry.memberProjectRefs.map(
        (ref) => [collectionKey(ref.environmentId, ref.projectId), index] as const,
      ),
    ),
  );
  const buckets = new Map<string, Project[]>();
  for (const project of input.projects) {
    if (!rank.has(collectionKey(project.environmentId, project.id))) continue;
    const id = placements.get(collectionKey(project.environmentId, project.id)) ?? null;
    if (id !== null && project.archivedAt != null) continue;
    const bucket = id === null ? "loose" : collectionKey(project.environmentId, id);
    const members = buckets.get(bucket) ?? [];
    members.push(project);
    buckets.set(bucket, members);
  }
  const folders = [...buckets].flatMap(([bucket, projects]) =>
    buildSidebarProjectSnapshots(
      {
        ...input,
        projects,
        groupScratchProjects: true,
      },
      input.resolve,
    ).map((folder) => ({
      ...folder,
      memberProjectRefs: folder.memberProjectRefs.toSorted(
        (a, b) =>
          (projectRanks.get(collectionKey(a.environmentId, a.projectId)) ?? 0) -
          (projectRanks.get(collectionKey(b.environmentId, b.projectId)) ?? 0),
      ),
      ...(bucket === "loose" ? {} : { folderKey: `${folder.projectKey}:collection:${bucket}` }),
    })),
  );
  const folderRanks = new Map(
    folders.map((folder) => [
      sidebarProjectFolderKey(folder),
      Math.min(
        ...folder.memberProjectRefs.map(
          (ref) => projectRanks.get(collectionKey(ref.environmentId, ref.projectId)) ?? 0,
        ),
      ),
    ]),
  );
  const locations = new Map(
    folders.map((folder) => [
      sidebarProjectFolderKey(folder),
      folderCollection(folder, input.layouts, placements),
    ]),
  );
  const collectionRanks = new Map(
    [...input.layouts].flatMap(([environmentId, layout]) =>
      layout
        ? collectionPaths(layout).map(
            (entry, index) => [collectionKey(environmentId, entry.id), index] as const,
          )
        : [],
    ),
  );
  return folders.toSorted((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const ac = locations.get(sidebarProjectFolderKey(a)) ?? null;
    const bc = locations.get(sidebarProjectFolderKey(b)) ?? null;
    if (ac && bc) {
      const byCollection =
        ac.environmentId.localeCompare(bc.environmentId) ||
        (collectionRanks.get(collectionKey(ac.environmentId, ac.id)) ?? 0) -
          (collectionRanks.get(collectionKey(bc.environmentId, bc.id)) ?? 0);
      return (
        byCollection ||
        (folderRanks.get(sidebarProjectFolderKey(a)) ?? 0) -
          (folderRanks.get(sidebarProjectFolderKey(b)) ?? 0)
      );
    }
    if (ac !== null || bc !== null) return ac ? 1 : -1;
    if (
      !ac &&
      !bc &&
      a.environmentId === b.environmentId &&
      input.pendingOperations
        ?.get(a.environmentId)
        ?.some(
          (op) =>
            op.type === "placeProject" &&
            op.groupId === null &&
            (op.beforeId !== undefined || op.afterId !== undefined),
        )
    )
      return (
        (folderRanks.get(sidebarProjectFolderKey(a)) ?? 0) -
        (folderRanks.get(sidebarProjectFolderKey(b)) ?? 0)
      );
    return (
      (rank.get(collectionKey(a.environmentId, a.id)) ?? 0) -
      (rank.get(collectionKey(b.environmentId, b.id)) ?? 0)
    );
  });
}

export interface SidebarCollectionNode<F> {
  collection: SidebarCollection;
  environmentId: EnvironmentId;
  folders: F[];
  children: SidebarCollectionNode<F>[];
}

export function collectionTree<F extends { group: SidebarProjectSnapshot }>(
  folders: readonly F[],
  layouts: SidebarCollectionLayouts,
) {
  const placements = collectionPlacements(layouts);
  const byCollection = new Map<string, F[]>();
  const loose: F[] = [];
  for (const folder of folders) {
    const location = folderCollection(folder.group, layouts, placements);
    if (!location) {
      loose.push(folder);
      continue;
    }
    const key = collectionKey(location.environmentId, location.id);
    const list = byCollection.get(key) ?? [];
    list.push(folder);
    byCollection.set(key, list);
  }
  const collections = [...layouts].flatMap(([environmentId, layout]) => {
    if (!layout) return [];
    const node = (entry: SidebarCollection): SidebarCollectionNode<F> => ({
      collection: entry,
      environmentId,
      folders: byCollection.get(collectionKey(environmentId, entry.id)) ?? [],
      children: collectionSiblings(layout, entry.id).map((child) => ({
        collection: child,
        environmentId,
        folders: byCollection.get(collectionKey(environmentId, child.id)) ?? [],
        children: [],
      })),
    });
    return collectionSiblings(layout, null).map(node);
  });
  return { loose, collections };
}

export function collectionThreadSummary<
  F extends { group: SidebarProjectSnapshot },
  T extends { environmentId: EnvironmentId; projectId: ProjectId; id: string },
>(node: SidebarCollectionNode<F>, threads: readonly T[]) {
  const refs = new Set(
    [...node.folders, ...node.children.flatMap((child) => child.folders)].flatMap((folder) =>
      folder.group.memberProjectRefs.map((ref) => collectionKey(ref.environmentId, ref.projectId)),
    ),
  );
  return [
    ...new Map(
      threads
        .filter((thread) => refs.has(collectionKey(thread.environmentId, thread.projectId)))
        .map((thread) => [collectionKey(thread.environmentId, thread.id), thread]),
    ).values(),
  ];
}

export function validCollectionParent(layout: SidebarLayout, id: string, parentId: string | null) {
  const source = layout.groups.find((entry) => entry.id === id);
  if (!source || id === parentId) return false;
  if (parentId === null) return true;
  return (
    layout.groups.some((entry) => entry.id === parentId && entry.parentId === null) &&
    !layout.groups.some((entry) => entry.parentId === id)
  );
}

export function collectionNameConflict(
  layout: SidebarLayout,
  parentId: string | null,
  name: string,
  id?: string,
) {
  const key = (value: string) => value.trim().normalize("NFC").toLowerCase().normalize("NFC");
  return layout.groups.some(
    (entry) => entry.id !== id && entry.parentId === parentId && key(entry.name) === key(name),
  );
}

function relativeIds(
  ids: readonly string[],
  id: string,
  op: { beforeId?: string | undefined; afterId?: string | undefined },
) {
  const result = ids.filter((value) => value !== id);
  const anchor = op.beforeId ?? op.afterId;
  const index = anchor === undefined ? result.length : result.indexOf(anchor);
  result.splice(Math.max(0, index) + (op.afterId === undefined ? 0 : 1), 0, id);
  return result;
}

/** Projects keep their server order; optimistic ordering uses the same relative neighbors. */
export function optimisticCollectionLayout(
  layout: SidebarLayout,
  operations: readonly SidebarLayoutOperation[],
): SidebarLayout {
  let groups = [...layout.groups];
  let placements = [...layout.placements];
  const order = (ids: readonly string[]) => {
    const ranks = new Map(ids.map((id, index) => [id, String(index).padStart(12, "0")]));
    groups = groups.map((entry) =>
      ranks.has(entry.id) ? { ...entry, orderKey: ranks.get(entry.id)! } : entry,
    );
  };
  for (const op of operations) {
    switch (op.type) {
      case "createGroup": {
        if (!op.id || groups.some((entry) => entry.id === op.id)) break;
        const ids = relativeIds(
          collectionSiblings({ ...layout, groups }, op.parentId).map((entry) => entry.id),
          op.id,
          op,
        );
        groups.push({
          id: op.id,
          name: op.name.trim().normalize("NFC"),
          parentId: op.parentId,
          orderKey: "0",
        });
        order(ids);
        break;
      }
      case "renameGroup":
        groups = groups.map((entry) =>
          entry.id === op.id ? { ...entry, name: op.name.trim().normalize("NFC") } : entry,
        );
        break;
      case "moveGroup": {
        const ids = relativeIds(
          collectionSiblings({ ...layout, groups }, op.parentId).map((entry) => entry.id),
          op.id,
          op,
        );
        groups = groups.map((entry) =>
          entry.id === op.id ? { ...entry, parentId: op.parentId } : entry,
        );
        order(ids);
        break;
      }
      case "deleteGroup": {
        const removed = groups.find((entry) => entry.id === op.id);
        if (!removed) break;
        const children = collectionSiblings({ ...layout, groups }, op.id);
        const ids = collectionSiblings({ ...layout, groups }, removed.parentId).flatMap((entry) =>
          entry.id === op.id ? children.map((child) => child.id) : [entry.id],
        );
        groups = groups
          .filter((entry) => entry.id !== op.id)
          .map((entry) =>
            entry.parentId === op.id ? { ...entry, parentId: removed.parentId } : entry,
          );
        placements = placements.map((entry) =>
          entry.groupId === op.id ? { ...entry, groupId: removed.parentId } : entry,
        );
        order(ids);
        break;
      }
      case "placeProject":
        placements = [
          ...placements.filter((entry) => entry.projectId !== op.projectId),
          { projectId: op.projectId, groupId: op.groupId },
        ];
        break;
      case "reorderGroups":
        order(op.ids);
        break;
      case "reorderProjects":
        break;
    }
  }
  return { revision: layout.revision + 1, groups, placements };
}

export type CollectionDragTarget =
  | { kind: "collection"; environmentId: EnvironmentId; id: string | null }
  | { kind: "folder"; folder: SidebarProjectSnapshot };

export function collectionDropOperations(input: {
  source:
    | { kind: "collection"; environmentId: EnvironmentId; id: string }
    | { kind: "folder"; folder: SidebarProjectSnapshot };
  target: CollectionDragTarget;
  layouts: SidebarCollectionLayouts;
  after: boolean;
  nest?: boolean;
}): { environmentId: EnvironmentId; operations: SidebarLayoutOperation[] } | null {
  const { source, target, layouts, after } = input;
  if (source.kind === "collection") {
    if (
      target.kind !== "collection" ||
      source.environmentId !== target.environmentId ||
      source.id === target.id
    )
      return null;
    const layout = layouts.get(source.environmentId);
    const dragged = layout?.groups.find((entry) => entry.id === source.id);
    const destination = layout?.groups.find((entry) => entry.id === target.id);
    if (!layout || !dragged) return null;
    // Title edges place the group beside the target; the middle nests it inside.
    const beside = destination !== undefined && !input.nest;
    const parentId = target.id === null ? null : beside ? destination.parentId : target.id;
    if (!validCollectionParent(layout, source.id, parentId)) return null;
    if (collectionNameConflict(layout, parentId, dragged.name, dragged.id)) return null;
    return {
      environmentId: source.environmentId,
      operations: [
        {
          type: "moveGroup",
          id: source.id,
          parentId,
          ...(beside ? (after ? { afterId: destination.id } : { beforeId: destination.id }) : {}),
        },
      ],
    };
  }
  if (source.folder.pinned || source.folder.archived) return null;
  const destination =
    target.kind === "collection" ? target : folderCollection(target.folder, layouts);
  const environmentId =
    target.kind === "collection"
      ? target.environmentId
      : target.folder.memberProjectRefs[0]?.environmentId;
  if (!environmentId || !layouts.get(environmentId)) return null;
  if (
    target.kind === "folder" &&
    (target.folder.pinned ||
      target.folder.archived ||
      sidebarProjectFolderKey(source.folder) === sidebarProjectFolderKey(target.folder))
  )
    return null;
  const members = source.folder.memberProjectRefs.filter(
    (ref) => ref.environmentId === environmentId,
  );
  if (
    members.length === 0 ||
    (target.kind === "folder" && members.length !== source.folder.memberProjectRefs.length)
  )
    return null;
  const targetMembers =
    target.kind === "folder"
      ? target.folder.memberProjectRefs.filter((ref) => ref.environmentId === environmentId)
      : [];
  const anchor = (after ? targetMembers.at(-1) : targetMembers[0])?.projectId;
  const ordered = after ? members.toReversed() : members;
  return {
    environmentId,
    operations: ordered.map((ref) => ({
      type: "placeProject",
      projectId: ref.projectId,
      groupId: destination?.id ?? null,
      ...(anchor ? (after ? { afterId: anchor } : { beforeId: anchor }) : {}),
    })),
  };
}

export function collectionDropPlans(input: Parameters<typeof collectionDropOperations>[0]) {
  const { source, target } = input;
  if (source.kind !== "folder" || target.kind !== "folder") {
    const plan = collectionDropOperations(input);
    return plan ? [plan] : [];
  }
  return [...new Set(source.folder.memberProjectRefs.map((ref) => ref.environmentId))].flatMap(
    (environmentId) => {
      const plan = collectionDropOperations({
        ...input,
        source: {
          kind: "folder",
          folder: {
            ...source.folder,
            memberProjectRefs: source.folder.memberProjectRefs.filter(
              (ref) => ref.environmentId === environmentId,
            ),
          },
        },
        target: {
          kind: "folder",
          folder: {
            ...target.folder,
            memberProjectRefs: target.folder.memberProjectRefs.filter(
              (ref) => ref.environmentId === environmentId,
            ),
          },
        },
      });
      return plan ? [plan] : [];
    },
  );
}

export function collectionRailRuns<T>(nodes: readonly T[], isExpanded: (node: T) => boolean) {
  const runs: { collapsed: T[]; open: T | null }[] = [];
  let collapsed: T[] = [];
  for (const node of nodes) {
    if (!isExpanded(node)) collapsed.push(node);
    else {
      runs.push({ collapsed, open: node });
      collapsed = [];
    }
  }
  if (collapsed.length > 0) runs.push({ collapsed, open: null });
  return runs;
}

export function collectionRailCaptionFlow(
  entries: readonly { top: number; height: number; minHeight?: number }[],
  listEnd: number,
) {
  const minimums = entries.map((entry) => entry.minHeight ?? 16);
  const latest = new Array<number>(entries.length);
  let limit = listEnd - 4;
  for (let index = entries.length - 1; index >= 0; index--) {
    latest[index] = limit - minimums[index]!;
    limit = latest[index]! - 4;
  }
  let end = -Infinity;
  return entries.map((entry, index) => {
    const top = Math.max(end + 4, Math.min(entry.top, latest[index]!));
    const height = Math.max(
      minimums[index]!,
      Math.min(entry.height, (latest[index + 1] ?? listEnd) - top - 4),
    );
    end = top + height;
    return { top, height };
  });
}

export function collectionRailCaptionPlan(
  closed: readonly number[],
  open: readonly number[],
  available: number,
  moreWidth = 28,
) {
  const width = (values: readonly number[]) =>
    values.reduce((sum, value) => sum + value, 0) + Math.max(0, values.length - 1) * 5;
  const openWidth = width(open);
  const gap = closed.length > 0 && open.length > 0 ? 5 : 0;
  if (width(closed) + openWidth + gap <= available)
    return { mode: "all" as const, leafOnly: false };
  if (closed.length > 1 && closed[0]! + 5 + moreWidth + openWidth + gap <= available)
    return { mode: "first" as const, leafOnly: false };
  return {
    mode: "none" as const,
    leafOnly: open.length > 1 && moreWidth + openWidth + gap > available,
  };
}
