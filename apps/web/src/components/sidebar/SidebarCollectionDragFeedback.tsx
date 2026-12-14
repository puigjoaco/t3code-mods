import { useDndContext, useDndMonitor, useDroppable } from "@dnd-kit/core";
import { msg, useMessages } from "gt-react";
import { useEffect, type Dispatch, type SetStateAction } from "react";
import type { SidebarCollectionsController } from "../../hooks/useSidebarCollections";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { cn } from "../../lib/utils";
import { collectionRowId, folderCollection } from "./sidebarCollections.logic";

function ExitTarget({ id }: { id: string }) {
  const resolve = useMessages();
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <div
      ref={setNodeRef}
      data-collection-exit=""
      data-collection-drop={id}
      className={cn(
        "flex h-8 shrink-0 items-center rounded-md border border-dashed px-2 text-xs",
        isOver
          ? "border-primary bg-primary text-primary-foreground"
          : "border-sidebar-border text-sidebar-muted-foreground",
      )}
    >
      {resolve(msg("Remove from group"))}
    </div>
  );
}

export function CollectionDragFeedback({
  controller,
  setHovered,
}: {
  controller: SidebarCollectionsController;
  setHovered: Dispatch<SetStateAction<readonly string[]>>;
}) {
  const resolve = useMessages();
  const { active, collisions } = useDndContext();
  const data = active?.data.current;
  const folder: SidebarProjectSnapshot | undefined =
    data?.kind === "folder" ? data.folder : undefined;
  const location = folder && folderCollection(folder, controller.layouts);
  const exit =
    location && controller.writable.has(location.environmentId)
      ? collectionRowId(location.environmentId, null)
      : null;
  const collision = collisions?.[0];
  const drop = collision?.data?.collectionDropValid ? collision.data : null;
  const expand = drop?.expand;
  const clear = () => setHovered((ids) => (ids.length ? [] : ids));
  useDndMonitor({ onDragEnd: clear, onDragCancel: clear });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A short dwell opens a drop target without changing saved expansion preferences.
  useEffect(() => {
    if (typeof expand !== "string") return;
    const timer = window.setTimeout(() => {
      setHovered((ids) => (ids.includes(expand) ? ids : [...ids, expand]));
    }, 550);
    return () => window.clearTimeout(timer);
  }, [expand, setHovered]);
  if (!active || (!exit && !drop)) return null;
  const path = drop?.path ?? resolve(msg("Ungrouped"));
  const target = drop?.anchor ? `${path} › ${drop.anchor}` : path;
  const hint =
    drop?.collectionDropAfter === true
      ? resolve(msg`After ${{ target }}`)
      : drop?.collectionDropAfter === false
        ? resolve(msg`Before ${{ target }}`)
        : target;
  return (
    <li className="pointer-events-none sticky bottom-1 z-30 flex min-h-9 list-none items-center gap-2 rounded-md bg-sidebar px-1 py-0.5 text-xs shadow-sm">
      {exit ? <ExitTarget id={exit} /> : null}
      {drop && collision?.id !== exit ? (
        <span
          data-collection-destination=""
          className="min-w-0 flex-1 text-sidebar-foreground wrap-anywhere"
          dir="auto"
        >
          {hint}
        </span>
      ) : null}
    </li>
  );
}
