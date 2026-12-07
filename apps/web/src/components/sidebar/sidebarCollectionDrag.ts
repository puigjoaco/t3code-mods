import {
  getClientRect,
  pointerWithin,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import type { SidebarCollectionsController } from "../../hooks/useSidebarCollections";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  collectionDropOperations,
  collectionDropPlans,
  collectionRowId,
  type CollectionDragTarget,
  type SidebarCollectionLayouts,
} from "./sidebarCollections.logic";

type CollectionDragSource = Parameters<typeof collectionDropOperations>[0]["source"];

export function collectionDragRows(layouts: SidebarCollectionLayouts) {
  return new Map(
    [...layouts].flatMap(([environmentId, layout]) =>
      layout
        ? [
            { environmentId, id: null },
            ...layout.groups.map((entry) => ({ environmentId, id: entry.id })),
          ].map(
            (entry) =>
              [
                collectionRowId(environmentId, entry.id),
                { kind: "collection" as const, ...entry },
              ] as const,
          )
        : [],
    ),
  );
}

function dragSource(
  id: string,
  rows: ReturnType<typeof collectionDragRows>,
  folders: ReadonlyMap<string, SidebarProjectSnapshot>,
  layouts: SidebarCollectionLayouts,
): CollectionDragSource | null {
  const collection = rows.get(id);
  if (collection?.id) return { ...collection, id: collection.id };
  const folder = folders.get(id);
  return folder &&
    !folder.pinned &&
    !folder.archived &&
    folder.memberProjectRefs.some((ref) => layouts.get(ref.environmentId))
    ? { kind: "folder", folder }
    : null;
}

export function sidebarCollectionCollision(
  args: Parameters<CollisionDetection>[0],
  layouts: SidebarCollectionLayouts,
  folders: ReadonlyMap<string, SidebarProjectSnapshot>,
) {
  const rows = collectionDragRows(layouts);
  const source = dragSource(String(args.active.id), rows, folders, layouts);
  if (!source) return null;
  return pointerWithin({
    ...args,
    droppableContainers: args.droppableContainers.filter(({ id }) => {
      const folder = folders.get(String(id));
      const target: CollectionDragTarget | undefined =
        rows.get(String(id)) ?? (folder ? { kind: "folder", folder } : undefined);
      const rect = args.droppableRects.get(id);
      const fraction =
        rect && args.pointerCoordinates ? (args.pointerCoordinates.y - rect.top) / rect.height : 0;
      return (
        target !== undefined &&
        collectionDropPlans({
          source,
          target,
          layouts,
          after: fraction > 0.5,
          nest:
            source.kind === "collection" &&
            target.kind === "collection" &&
            fraction > 0.25 &&
            fraction < 0.75,
        }).length > 0
      );
    }),
  }).map((collision) => ({
    ...collision,
    data: { ...collision.data, collectionDropValid: true },
  }));
}

export function finishSidebarCollectionDrag(
  event: DragEndEvent,
  controller: SidebarCollectionsController,
  folders: ReadonlyMap<string, SidebarProjectSnapshot>,
  point: { x: number; y: number } | null,
  list: HTMLElement | null,
) {
  const rows = collectionDragRows(controller.layouts);
  const source = dragSource(String(event.active.id), rows, folders, controller.layouts);
  if (!source) return "unhandled";
  if (!point || !list) return "unchanged";
  const candidates = list.querySelectorAll<HTMLElement>(
    "[data-collection-drop], [data-sidebar-folder-group]",
  );
  for (const element of candidates) {
    const id = element.dataset.collectionDrop ?? element.dataset.sidebarFolderGroup ?? "";
    if (id === String(event.active.id)) continue;
    const measured = element.getBoundingClientRect();
    const sortable = element.closest<HTMLElement>(
      "[data-sidebar-folder-group], [data-sidebar-collection-group]",
    );
    const translated = sortable?.getBoundingClientRect();
    const untransformed = sortable ? getClientRect(sortable, { ignoreTransform: true }) : measured;
    const bounds = {
      left: untransformed.left + measured.left - (translated?.left ?? measured.left),
      top: untransformed.top + measured.top - (translated?.top ?? measured.top),
      width: measured.width,
      height: measured.height,
    };
    if (
      point.x < bounds.left ||
      point.x >= bounds.left + bounds.width ||
      point.y < bounds.top ||
      point.y >= bounds.top + bounds.height
    )
      continue;
    const folder = folders.get(id);
    const target = rows.get(id) ?? (folder ? { kind: "folder" as const, folder } : undefined);
    if (!target) continue;
    const fraction = (point.y - bounds.top) / bounds.height;
    const plans = collectionDropPlans({
      source,
      target,
      layouts: controller.layouts,
      after: fraction > 0.5,
      nest:
        source.kind === "collection" &&
        target.kind === "collection" &&
        fraction > 0.25 &&
        fraction < 0.75,
    });
    if (plans.length === 0) continue;
    for (const plan of plans) void controller.apply(plan.environmentId, plan.operations);
    return "applied";
  }
  return "unchanged";
}
