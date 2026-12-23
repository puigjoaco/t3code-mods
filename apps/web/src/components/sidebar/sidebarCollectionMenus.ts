import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { msg } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";
import type { SidebarCollectionsController } from "../../hooks/useSidebarCollections";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { collectionPaths, projectCollection } from "./sidebarCollections.logic";

const actionId = (environmentId: EnvironmentId, action: string, id: string | null = null) =>
  `sidebar-collection:${JSON.stringify([environmentId, action, id])}`;

export function sidebarCollectionProjectMenu(
  controller: SidebarCollectionsController,
  folder: SidebarProjectSnapshot,
  resolve: MessageResolver,
): ContextMenuItem[] {
  if (folder.archived) return [];
  const environments = [...new Set(folder.memberProjectRefs.map((ref) => ref.environmentId))];
  return environments.flatMap((environmentId) => {
    const layout = controller.layouts.get(environmentId);
    if (!layout || !controller.writable.has(environmentId)) return [];
    const members = folder.memberProjectRefs.filter((ref) => ref.environmentId === environmentId);
    const entries: ContextMenuItem[] = [
      {
        id: actionId(environmentId, "move-menu"),
        label: resolve(msg("Move to group")),
        children: collectionPaths(layout).map((entry) => ({
          id: actionId(environmentId, "place", entry.id),
          label: entry.path,
          checked: members.every((ref) => projectCollection(layout, ref.projectId) === entry.id),
        })),
        disabled: layout.groups.length === 0,
      },
      ...(members.some((ref) => projectCollection(layout, ref.projectId) !== null)
        ? [{ id: actionId(environmentId, "place"), label: resolve(msg("Remove from group")) }]
        : []),
      { id: actionId(environmentId, "create"), label: resolve(msg("New group…")) },
      {
        id: actionId(environmentId, "style-menu"),
        label: resolve(msg("Style")),
        children: [
          {
            id: actionId(environmentId, "style", "normal"),
            label: resolve(msg("Normal")),
            checked: controller.style === "normal",
          },
          {
            id: actionId(environmentId, "style", "rail"),
            label: resolve(msg("Rail")),
            checked: controller.style === "rail",
          },
          {
            id: actionId(environmentId, "style", "bracket"),
            label: resolve(msg("Rail with bracket")),
            checked: controller.style === "bracket",
          },
        ],
      },
      {
        id: actionId(environmentId, "subgroup-menu"),
        label: resolve(msg("New subgroup in")),
        disabled: !layout.groups.some((entry) => entry.parentId === null),
        children: collectionPaths(layout)
          .filter((entry) => entry.parentId === null)
          .map((entry) => ({ id: actionId(environmentId, "create", entry.id), label: entry.name })),
      },
    ];
    if (environments.length === 1)
      return [{ ...entries[0]!, separatorBefore: true }, ...entries.slice(1)];
    return [
      {
        id: actionId(environmentId, "environment-menu"),
        label:
          controller.environments.find((entry) => entry.environmentId === environmentId)?.label ??
          environmentId,
        separatorBefore: true,
        children: entries,
      },
    ];
  });
}

export function handleSidebarCollectionProjectMenu(
  controller: SidebarCollectionsController,
  folder: SidebarProjectSnapshot,
  action: string | null,
) {
  if (!action?.startsWith("sidebar-collection:")) return false;
  const [environmentId, kind, id] = JSON.parse(action.slice("sidebar-collection:".length)) as [
    EnvironmentId,
    string,
    string | null,
  ];
  if (kind === "style" && (id === "normal" || id === "rail" || id === "bracket")) {
    controller.setStyle(id);
    return true;
  }
  const projects = folder.memberProjectRefs
    .filter((ref) => ref.environmentId === environmentId)
    .map((ref) => ref.projectId);
  if (kind === "create") controller.create(environmentId, id, projects);
  if (kind === "place")
    void controller.apply(
      environmentId,
      projects.map((projectId) => ({ type: "placeProject", projectId, groupId: id })),
    );
  return true;
}
