import {
  getClientRect,
  useDndContext,
  useDndMonitor,
  pointerWithin,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import { hasSortableData, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useState } from "react";
import type { SidebarCollectionsController } from "../../hooks/useSidebarCollections";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  collectionDropOperations,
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

export function sidebarCollectionCollision(
  args: Parameters<CollisionDetection>[0],
  layouts: SidebarCollectionLayouts,
  folders: ReadonlyMap<string, SidebarProjectSnapshot>,
) {
  const rows = collectionDragRows(layouts);
  const source = dragSource(String(args.active.id), rows, folders, layouts);
  if (!source) return null;
  const droppableRects = new Map(args.droppableRects);
  const insertionAfter = new Map<string | number, boolean | undefined>();
  for (const container of args.droppableContainers) {
    if (!rows.has(String(container.id))) continue;
    const title = [
      ...(container.node.current?.querySelectorAll<HTMLElement>("[data-collection-drop]") ?? []),
    ].find((element) => element.dataset.collectionDrop === String(container.id));
    if (!title || !visibleCollectionDrop(title)) {
      droppableRects.delete(container.id);
      continue;
    }
    const bounds = args.droppableRects.get(container.id);
    if (bounds) {
      const titleBounds = title.getBoundingClientRect();
      const sectionBounds = container.node.current!.getBoundingClientRect();
      const top = bounds.top + titleBounds.top - sectionBounds.top;
      const left = bounds.left + titleBounds.left - sectionBounds.left;
      droppableRects.set(container.id, {
        ...bounds,
        top,
        left,
        height: titleBounds.height,
        width: titleBounds.width,
        right: left + titleBounds.width,
        bottom: top + titleBounds.height,
      });
    }
  }
  const collisions = pointerWithin({
    ...args,
    droppableRects,
    droppableContainers: args.droppableContainers.filter(({ id }) => {
      const folder = folders.get(String(id));
      const target: CollectionDragTarget | undefined =
        rows.get(String(id)) ?? (folder ? { kind: "folder", folder } : undefined);
      const rect = droppableRects.get(id);
      const fraction =
        rect && args.pointerCoordinates ? (args.pointerCoordinates.y - rect.top) / rect.height : 0;
      if (!target || !rect) return false;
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
      const operation = plans[0]?.operations[0];
      insertionAfter.set(
        id,
        operation && "afterId" in operation && operation.afterId !== undefined
          ? true
          : operation && "beforeId" in operation && operation.beforeId !== undefined
            ? false
            : undefined,
      );
      return plans.length > 0;
    }),
  }).map((collision) => ({
    ...collision,
    data: {
      ...collision.data,
      collectionDropValid: true,
      collectionDropAfter: insertionAfter.get(collision.id),
    },
  }));
  return collisions.length === 0 ? [{ id: args.active.id }] : collisions;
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
    if (!visibleCollectionDrop(element)) continue;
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
