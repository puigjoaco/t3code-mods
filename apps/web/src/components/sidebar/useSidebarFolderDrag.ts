import {
  closestCenter,
  getClientRect,
  pointerWithin,
  type AutoScrollOptions,
  type ClientRect,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import type { Coordinates } from "@dnd-kit/utilities";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useEffect, useRef, useState, type RefObject } from "react";
import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { projectEnvironment } from "../../state/projects";
import { readEnvironmentScope } from "../../state/session";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import type { Project } from "../../types";
import { useUiStateStore } from "../../uiStateStore";
import type { SidebarSection } from "../Sidebar.logic";
import type { createSidebarListMotion } from "../Sidebar.motion";
import type { SidebarPointerSensor } from "../Sidebar.pointer";
import {
  collectionDragRows,
  finishSidebarCollectionDrag,
  sidebarCollectionCollision,
} from "./sidebarCollectionDrag";
import { folderCollection } from "./sidebarCollections.logic";
import { orderProjectsByManualOrder, replaceVisibleProjectOrder } from "./projectOrder.logic";
import { folderThreadKeys } from "./sidebarFolderOrder.logic";
import { sidebarFolderRowId } from "./SidebarProjectFolderHeader";
import type { SidebarFolder, SidebarFolders } from "./useSidebarFolders";

type SensorOptions = ConstructorParameters<typeof SidebarPointerSensor>[0]["options"];

function sameProjectFolderSection(source: SidebarProjectSnapshot, target: SidebarProjectSnapshot) {
  return (
    source.archived === target.archived && (source.archived || source.pinned === target.pinned)
  );
}

function rectContainsPoint(
  rect: Pick<ClientRect, "left" | "right" | "top" | "bottom">,
  { x, y }: Coordinates,
) {
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

function sortProjectsManually() {
  if (getClientSettings().sidebarProjectSortOrder !== "manual") {
    void updateClientSettings({ sidebarProjectSortOrder: "manual" });
  }
}

/** Boring mode's drags: a folder or a group in the list, and a thread within its folder. */
export function useSidebarFolderDrag(input: {
  readonly sidebarFolders: SidebarFolders;
  readonly projectFolders: readonly SidebarFolder[] | null;
  readonly dragState: {
    readonly activeSection: SidebarSection;
    readonly contextDrag: boolean;
    readonly overCaptain: boolean;
    readonly overFolder: boolean;
  } | null;
  readonly pointerSensorOptions: SensorOptions & Required<Pick<SensorOptions, "onMove" | "onDrop">>;
  readonly contextDragKeyRef: RefObject<string | null>;
  readonly dragSensorRef: RefObject<SidebarPointerSensor | null>;
  readonly threadListRef: RefObject<HTMLElement | null>;
  readonly listMotionRef: RefObject<ReturnType<typeof createSidebarListMotion> | null>;
}) {
  const {
    sidebarFolders,
    projectFolders,
    dragState,
    pointerSensorOptions,
    contextDragKeyRef,
    dragSensorRef,
    threadListRef,
    listMotionRef,
  } = input;
  const { controller, view } = sidebarFolders;
  const [dragged, setDragged] = useState<string | null>(null);
  const releasePointRef = useRef<Coordinates | null>(null);
  const folderByRow = new Map(
    projectFolders?.map(({ group }) => [sidebarFolderRowId(group.projectKey), group] as const),
  );
  /** The rows that drag here. Thread rows keep the list's own handlers. */
  const dragRows = new Set([
    ...folderByRow.keys(),
    ...collectionDragRows(controller.layouts).keys(),
  ]);
  const draggedRowLeft = dragged !== null && !dragRows.has(dragged);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the dnd-kit drag sensor when the dragged folder or group leaves the list
  useEffect(() => {
    if (draggedRowLeft) dragSensorRef.current?.cancel();
  }, [draggedRowLeft, dragSensorRef]);
  // A rail redraws its captions with its groups, so its rows jump to their new places.
  const railLayout = controller.style === "normal" ? null : view.layoutKey;
  const [rail, setRail] = useState({ layout: railLayout, redraws: 0 });
  if (rail.layout !== railLayout) {
    setRail({ layout: railLayout, redraws: rail.redraws + (railLayout === null ? 0 : 1) });
  }
  const insideViewport = (point: Coordinates) => {
    const bounds = threadListRef.current
      ?.closest('[data-slot="scroll-area-viewport"]')
      ?.getBoundingClientRect();
    return bounds !== undefined && rectContainsPoint(bounds, point);
  };
  return {
    sidebarFolders,
    projectFolders,
    threadListRef,
    folderByRow,
    dragRows,
    insideViewport,
    isDragging: dragged !== null,
    isSortingPinned: dragState?.activeSection === "pinned",
    isSortingThread:
      projectFolders !== null &&
      dragState?.activeSection === "active" &&
      !dragState.contextDrag &&
      !dragState.overCaptain &&
      !dragState.overFolder,
    /** Rows jump instead of sliding whenever this changes. */
    stillKey: (layoutKey: string) => `${rail.redraws}:${dragged === null ? "" : layoutKey}`,
    start: (row: string) => {
      listMotionRef.current?.suspend();
      releasePointRef.current = null;
      setDragged(row);
    },
    takeReleasePoint: () => {
      const point = releasePointRef.current;
      releasePointRef.current = null;
      return point;
    },
    // Only a thread sets the context drag key; folders and groups never leave the list.
    sensorOptions: {
      ...pointerSensorOptions,
      onFinish: (started: boolean) => {
        pointerSensorOptions.onFinish(started);
        if (started) setDragged(null);
      },
      onMove: (point: Coordinates) =>
        contextDragKeyRef.current !== null && pointerSensorOptions.onMove(point),
      onDrop: (point: Coordinates) => {
        if (contextDragKeyRef.current !== null) return pointerSensorOptions.onDrop(point);
        // dnd-kit's last target can predate the pointer release.
        releasePointRef.current = insideViewport(point) ? point : null;
        return releasePointRef.current === null;
      },
    },
  };
}

/** What boring mode changes in the thread list's DndContext, given the list's own handlers. */
export function useSidebarFolderDnd(
  drag: ReturnType<typeof useSidebarFolderDrag>,
  list: {
    readonly projects: readonly Project[];
    readonly autoScroll: AutoScrollOptions;
    readonly collisionDetection: CollisionDetection;
    readonly modifiers: readonly Modifier[];
    readonly onDragStart: (event: DragStartEvent) => void;
    readonly onDragEnd: (event: DragEndEvent) => void;
  },
) {
  const { projectFolders, threadListRef, folderByRow, dragRows, insideViewport } = drag;
  const { controller, view } = drag.sidebarFolders;
  const reorderProjectSidebar = useOrchestrationCommand(projectEnvironment.reorderSidebar);
  // Pinned threads sit above the folders and sort with the list's own handlers.
  if (projectFolders === null || drag.isSortingPinned) return null;

  // Pinned folders, archived ones and those on servers without groups keep the project order.
  const reorderFolder = (source: SidebarProjectSnapshot, point: Coordinates) => {
    const isSibling = (folder: SidebarProjectSnapshot) =>
      sameProjectFolderSection(source, folder) &&
      folderCollection(folder, controller.layouts) === null;
    // The preview displaces other folders, so hit-test their untransformed slots.
    const row = [
      ...(threadListRef.current?.querySelectorAll<HTMLElement>("[data-sidebar-folder-group]") ??
        []),
    ].find((element) => {
      const folder = folderByRow.get(element.dataset.sidebarFolderGroup!);
      return (
        folder !== undefined &&
        isSibling(folder) &&
        !element.closest('[inert], [hidden], [aria-hidden="true"]') &&
        rectContainsPoint(getClientRect(element, { ignoreTransform: true }), point)
      );
    });
    const target = row && folderByRow.get(row.dataset.sidebarFolderGroup!);
    if (!target || target === source) return;
    const visible = [...folderByRow.values()].filter(
      (folder) => view.openFolderKeys.has(folder.projectKey) && isSibling(folder),
    );
    const from = visible.indexOf(source);
    const to = visible.indexOf(target);
    if (from < 0 || to < 0) return;
    const current = orderProjectsByManualOrder({
      projects: list.projects,
      projectOrder: useUiStateStore.getState().projectOrder,
    });
    useUiStateStore.getState().reorderProjects(visible, from, to);
    const reordered = replaceVisibleProjectOrder(
      current,
      visible.flatMap((group) => group.memberProjects.map((project) => project.physicalProjectKey)),
      useUiStateStore.getState().projectOrder,
    );
    for (const environmentId of new Set(
      source.memberProjects.map((project) => project.environmentId),
    )) {
      const members = reordered.filter((project) => project.environmentId === environmentId);
      if (members.length === 0 || members.some((project) => project.sidebarOrderKey === undefined))
        continue;
      if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) continue;
      void reorderProjectSidebar({
        environmentId,
        input: {
          projectId: members[0]!.id,
          projectIds: members.map((project) => project.id),
        },
      });
    }
    sortProjectsManually();
  };

  const collisionDetection: CollisionDetection = (args) => {
    const collisions = sidebarCollectionCollision(
      args,
      controller,
      folderByRow,
      threadListRef.current,
    );
    if (collisions !== null) return collisions;
    const activeKey = String(args.active.id);
    const source = folderByRow.get(activeKey);
    const rowKeys = source ? undefined : folderThreadKeys(projectFolders, activeKey);
    if (!source && !rowKeys) return list.collisionDetection(args);
    // A sortable target keeps the dragged row translated even in a gap.
    const stay = [{ id: args.active.id }];
    if (source && !(args.pointerCoordinates && insideViewport(args.pointerCoordinates)))
      return stay;
    const detect = source ? pointerWithin : closestCenter;
    const found = detect({
      ...args,
      droppableContainers: args.droppableContainers.filter(({ id }) => {
        if (!source) return rowKeys?.includes(String(id));
        const target = folderByRow.get(String(id));
        return target !== undefined && sameProjectFolderSection(source, target);
      }),
    });
    return found.length === 0 ? stay : found;
  };
  const modifier: Modifier = (args) =>
    args.active && dragRows.has(String(args.active.id))
      ? restrictToVerticalAxis(args)
      : list.modifiers.reduce(
          (transform, modify) => modify({ ...args, transform }),
          args.transform,
        );
  return {
    autoScroll: drag.isDragging || drag.isSortingThread ? list.autoScroll : false,
    collisionDetection,
    modifiers: [modifier],
    onDragStart: (event: DragStartEvent) => {
      const row = String(event.active.id);
      if (dragRows.has(row)) drag.start(row);
      else list.onDragStart(event);
    },
    onDragOver: () => {},
    onDragEnd: (event: DragEndEvent) => {
      const row = String(event.active.id);
      if (!dragRows.has(row)) return list.onDragEnd(event);
      const point = drag.takeReleasePoint();
      const source = folderByRow.get(row);
      const drop = finishSidebarCollectionDrag(
        event,
        controller,
        folderByRow,
        point,
        threadListRef.current,
      );
      if (!source) return;
      if (drop === "applied") sortProjectsManually();
      else if (drop === "unhandled" && point) reorderFolder(source, point);
    },
  };
}
