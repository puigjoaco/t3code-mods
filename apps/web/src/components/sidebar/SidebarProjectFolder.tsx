import { CSS } from "@dnd-kit/utilities";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "~/lib/utils";
import { animateSidebarLayoutChanges } from "../Sidebar.logic";
import { useSidebarCollectionSortable } from "./sidebarCollectionDrag";
import { SidebarProjectFolderHeader, sidebarFolderRowId } from "./SidebarProjectFolderHeader";

const noop = () => {};

/** A folder that sorts as a whole: its header, which is the drag handle, and its rows. */
export function SidebarProjectFolder({
  sortableDisabled,
  children,
  ...header
}: Omit<
  ComponentProps<typeof SidebarProjectFolderHeader>,
  "onDragProject" | "draggedProject" | "onDropProject"
> & {
  sortableDisabled: boolean;
  children: ReactNode;
}) {
  const { group } = header;
  const rowId = sidebarFolderRowId(group.projectKey);
  const { listeners, setNodeRef, transform, transition, isDragging, insertAfter } =
    useSidebarCollectionSortable({
      id: rowId,
      data: { kind: "folder", folder: group },
      disabled: sortableDisabled,
      animateLayoutChanges: animateSidebarLayoutChanges,
    });
  return (
    <li
      ref={setNodeRef}
      data-sidebar-folder-group={rowId}
      data-insertion={insertAfter === undefined ? undefined : insertAfter ? "after" : "before"}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      onPointerDown={(event) => {
        // The new-thread button and the thread rows sit in the folder too.
        if (event.target instanceof Element && event.target.closest("[data-project-folder]"))
          listeners?.onPointerDown?.(event);
      }}
      className={cn(
        "relative mt-2 list-none first:mt-0",
        insertAfter === true &&
          "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-primary",
        insertAfter === false &&
          "before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:bg-primary",
        isDragging &&
          "z-20 rounded-(--control-radius) bg-sidebar shadow-lg [&_:where([data-project-folder])]:bg-sidebar-row-active",
      )}
    >
      <ul role="presentation" className="flex flex-col gap-px">
        <SidebarProjectFolderHeader
          {...header}
          onDragProject={undefined}
          draggedProject={undefined}
          onDropProject={noop}
        />
        {children}
      </ul>
    </li>
  );
}
