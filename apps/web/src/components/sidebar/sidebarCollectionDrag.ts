import {
  getClientRect,
  useDndContext,
  useDndMonitor,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import { hasSortableData, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useState } from "react";
import type { SidebarCollectionsController } from "../../hooks/useSidebarCollections";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  collectionDropOperations,
  collectionPaths,
  folderCollection,
  collectionDropPlans,
  collectionRowId,
  type CollectionDragTarget,
  type SidebarCollectionLayouts,
} from "./sidebarCollections.logic";

// A title can accept a drop from another sortable list without belonging to the source list.
export function useSidebarCollectionSortable(input: Parameters<typeof useSortable>[0]) {
  const { active, over, collisions } = useDndContext();
  const drop = collisions?.find((collision) => collision.id === over?.id)?.data;
  const sortable = useSortable({
    ...input,
    strategy: (args) => {
      if (drop?.collectionDropValid !== true) return verticalListSortingStrategy(args);
      const after = drop.collectionDropAfter;
      const sameList =
        hasSortableData(active) &&
        hasSortableData(over) &&
        active.data.current.sortable.containerId === over.data.current.sortable.containerId;
      const overIndex =
        sameList && typeof after === "boolean"
          ? args.overIndex - (args.activeIndex < args.overIndex ? 1 : 0) + (after ? 1 : 0)
          : args.activeIndex;
      return verticalListSortingStrategy({ ...args, overIndex });
    },
  });
  const [delta, setDelta] = useState({ x: 0, y: 0 });
  const reset = (event: Pick<DragEndEvent, "active">) => {
    if (event.active.id === input.id) setDelta({ x: 0, y: 0 });
  };
  useDndMonitor({
    onDragMove: (event) => {
      if (event.active.id === input.id) setDelta(event.delta);
    },
    onDragEnd: reset,
    onDragCancel: reset,
  });
  return {
    ...sortable,
    insertAfter:
      sortable.isOver && drop?.collectionDropValid
        ? (drop.collectionDropAfter as boolean | undefined)
        : undefined,
    transform:
      sortable.isDragging && sortable.transform === null
        ? { ...delta, scaleX: 1, scaleY: 1 }
        : sortable.transform,
  };
}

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

function visibleCollectionDrop(element: HTMLElement) {
  return (
    !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
    getComputedStyle(element).visibility === "visible" &&
    element.getClientRects().length > 0
  );
}

type Point = { x: number; y: number };
type FolderMap = ReadonlyMap<string, SidebarProjectSnapshot>;

function dropBounds(element: HTMLElement) {
  const sortable = element.closest<HTMLElement>(
    "[data-sidebar-folder-group], [data-sidebar-collection-group]",
  );
  if (!sortable) return element.getBoundingClientRect();
  const bounds = getClientRect(sortable, { ignoreTransform: true });
  if (sortable === element) return bounds;
  const title = element.getBoundingClientRect();
  const section = sortable.getBoundingClientRect();
  return {
    left: bounds.left + title.left - section.left,
    top: bounds.top + title.top - section.top,
    width: title.width,
    height: title.height,
  };
}

// Use the same untransformed slot for the preview and the actual pointer release.
// The release can land ahead of dnd-kit's last collision or after a group opens.
function collectionDropAt(
  activeId: string,
  controller: SidebarCollectionsController,
  folders: FolderMap,
  point: Point | null,
  list: HTMLElement | null,
) {
  const { layouts, writable } = controller;
  const rows = collectionDragRows(layouts);
  const source = dragSource(activeId, rows, folders, layouts);
  if (!source) return null;
  if (!point || !list) return "unchanged";
  const exit = list.querySelector<HTMLElement>("[data-collection-exit]");
  const candidates = list.querySelectorAll<HTMLElement>(
    "[data-collection-drop]:not([data-collection-exit]), [data-sidebar-folder-group]",
  );
  for (const element of exit ? [exit, ...candidates] : candidates) {
    const id = element.dataset.collectionDrop ?? element.dataset.sidebarFolderGroup ?? "";
    if (id === activeId) continue;
    const bounds = dropBounds(element);
    if (
      point.x < bounds.left ||
      point.x >= bounds.left + bounds.width ||
      point.y < bounds.top ||
      point.y >= bounds.top + bounds.height ||
      !visibleCollectionDrop(element)
    )
      continue;
    const folder = folders.get(id);
    const target: CollectionDragTarget | undefined =
      rows.get(id) ?? (folder ? { kind: "folder", folder } : undefined);
    if (!target) continue;
    const fraction = (point.y - bounds.top) / bounds.height;
    const plans = collectionDropPlans({
      source,
      target,
      layouts,
      after: fraction > 0.5,
      nest:
        source.kind === "collection" &&
        target.kind === "collection" &&
        fraction > 0.25 &&
        fraction < 0.75,
    });
    const op = plans[0]?.operations[0];
    if (!op || plans.some((plan) => !writable.has(plan.environmentId))) continue;
    const after =
      "afterId" in op && op.afterId !== undefined
        ? true
        : "beforeId" in op && op.beforeId !== undefined
          ? false
          : undefined;
    const destination =
      target.kind === "collection" ? target : folderCollection(target.folder, layouts);
    const layout = destination && layouts.get(destination.environmentId);
    const path = layout
      ? collectionPaths(layout).find((entry) => entry.id === destination.id)?.path
      : undefined;
    return {
      id,
      plans,
      after,
      path,
      anchor: target.kind === "folder" ? target.folder.displayName : undefined,
      expand:
        source.kind === "folder" && target.kind === "collection" && target.id
          ? collectionRowId(target.environmentId, target.id)
          : undefined,
    };
  }
  return "unchanged";
}

export function sidebarCollectionCollision(
  args: Parameters<CollisionDetection>[0],
  controller: SidebarCollectionsController,
  folders: FolderMap,
  list: HTMLElement | null,
) {
  const drop = collectionDropAt(
    String(args.active.id),
    controller,
    folders,
    args.pointerCoordinates,
    list,
  );
  if (drop === null) return null;
  if (drop === "unchanged") return [{ id: args.active.id }];
  return [
    {
      id: drop.id,
      data: {
        collectionDropValid: true,
        collectionDropAfter: drop.after,
        path: drop.path,
        anchor: drop.anchor,
        expand: drop.expand,
      },
    },
  ];
}

export function finishSidebarCollectionDrag(
  event: DragEndEvent,
  controller: SidebarCollectionsController,
  folders: FolderMap,
  point: Point | null,
  list: HTMLElement | null,
) {
  const drop = collectionDropAt(String(event.active.id), controller, folders, point, list);
  if (drop === null) return "unhandled";
  if (drop === "unchanged") return "unchanged";
  void controller.applyPlans(drop.plans);
  return "applied";
}
