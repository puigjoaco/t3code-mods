import { CollectionDragFeedback } from "./SidebarCollectionDragFeedback";
import { CollectionAttention, type OpenCollectionThread } from "./SidebarCollectionAttention";
import { useDndContext } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { PROJECT_FOLDER_PREVIEW_COUNT } from "@t3tools/client-runtime/state/thread-list";
import type { SidebarLayoutOperation } from "@t3tools/contracts/sidebarLayout";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  CornerDownRightIcon,
  EllipsisIcon,
  PlusIcon,
} from "lucide-react";
import { msg, useMessages } from "gt-react";
import { useRef, useState, type ReactNode } from "react";
import type { SidebarCollectionsController } from "../../hooks/useSidebarCollections";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { Project } from "../../types";
import { cn } from "../../lib/utils";
import {
  animateSidebarLayoutChanges,
  resolveSidebarFolderDot,
  resolveThreadLastVisitedAt,
} from "../Sidebar.logic";
import { sidebarFolderRowId } from "./SidebarProjectFolderHeader";
import type { SidebarFolder } from "./useSidebarFolders";
import { useSidebarCollectionSortable } from "./sidebarCollectionDrag";
import { useUiStateStore } from "../../uiStateStore";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../../state/olderSettledShelf";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../ui/menu";
import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogPanel } from "../ui/dialog";
import { Checkbox } from "../ui/checkbox";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import {
  CollectionRailSections,
  CollectionRailCaption,
  CollectionRailRoot,
  type RailSectionRenderer,
} from "./SidebarCollectionRail";
import { SidebarPureCollectionRail } from "./SidebarPureCollectionRail";
import { SidebarCollectionStyleMenu } from "./SidebarCollectionStyleMenu";
import {
  collectionKey,
  collectionNameConflict,
  collectionRowId,
  collectionSiblings,
  collectionThreadSummary,
  collectionProjectCount,
  collectionTree,
  projectCollection,
  type CollectionFolder,
  type SidebarCollectionNode,
} from "./sidebarCollections.logic";

export function SidebarCollectionFolderSettledLoader({ folder }: { folder: SidebarFolder }) {
  const scopes = [...new Set(folder.group.memberProjectRefs.map((ref) => ref.environmentId))].map(
    (environmentId) => ({
      environmentId,
      projectIds: folder.group.memberProjectRefs.flatMap((ref) =>
        ref.environmentId === environmentId ? [ref.projectId] : [],
      ),
    }),
  );
  const threads = [...folder.threads, ...folder.hiddenThreads];
  const shelf = useOlderSettledShelf({
    scopes,
    expanded: !folder.collapsed,
    visibleCount: PROJECT_FOLDER_PREVIEW_COUNT,
  });
  useOlderSettledShelfGrowth(shelf, threads.filter(shelf.isListed));
  return null;
}

export function useSidebarCollectionTree(input: {
  controller: SidebarCollectionsController;
  groups: readonly SidebarProjectSnapshot[];
  threads: readonly EnvironmentThreadShell[];
  routeThreadKey: string | null;
}) {
  const { controller, routeThreadKey } = input;
  const pendingFocus = useRef<string | null>(null);
  const [suppressedReveal, setSuppressedReveal] = useState<{
    route: string | null;
    ids: readonly string[];
  }>({ route: null, ids: [] });
  const [focus, setFocus] = useState<{ key: string; route: string | null } | null>(null);
  const [hovered, setHovered] = useState<readonly string[]>([]);
  if (suppressedReveal.route !== routeThreadKey)
    setSuppressedReveal({ route: routeThreadKey, ids: [] });
  const layouts = new Map(controller.layouts);
  const editor = controller.editor;
  if (editor?.creating) {
    const layout = layouts.get(editor.environmentId);
    if (layout && !layout.groups.some((entry) => entry.id === editor.id))
      layouts.set(editor.environmentId, {
        ...layout,
        groups: [
          ...layout.groups,
          { id: editor.id, parentId: editor.parentId, name: editor.name, orderKey: "zzzz" },
        ],
      });
  }
  const fullTree = collectionTree(
    input.groups.map((group) => ({ group })),
    layouts,
  );
  const focused =
    focus &&
    fullTree.collections
      .flatMap((node) => [node, ...node.children])
      .find((node) => collectionKey(node.environmentId, node.collection.id) === focus.key);
  const tree = focused ? { loose: [], collections: [focused] } : fullTree;
  const route = input.threads.find(
    (thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === routeThreadKey,
  );
  const selectedCollection = route
    ? projectCollection(controller.layouts.get(route.environmentId), route.projectId)
    : null;
  const editingOutside =
    editor &&
    focused &&
    (editor.environmentId !== focused.environmentId ||
      (editor.id !== focused.collection.id && editor.parentId !== focused.collection.id));
  if (focus && (!focused || editingOutside)) setFocus(null);
  else if (focus && focused && focus.route !== routeThreadKey) {
    const belongs =
      route?.environmentId === focused.environmentId &&
      (selectedCollection === focused.collection.id ||
        focused.children.some((child) => child.collection.id === selectedCollection));
    setFocus(belongs ? { ...focus, route: routeThreadKey } : null);
  }
  const isExpanded = (node: SidebarCollectionNode) => {
    const key = collectionKey(node.environmentId, node.collection.id);
    const selected =
      route?.environmentId === node.environmentId &&
      (selectedCollection === node.collection.id ||
        node.children.some((child) => child.collection.id === selectedCollection));
    const reveal =
      selected &&
      !(suppressedReveal.route === routeThreadKey && suppressedReveal.ids.includes(key));
    return (
      key === focus?.key ||
      hovered.includes(collectionRowId(node.environmentId, node.collection.id)) ||
      controller.collapsed[key] !== true ||
      reveal ||
      (editor?.environmentId === node.environmentId && editor.id === node.collection.id)
    );
  };
  const toggle = (node: SidebarCollectionNode) => {
    const key = collectionKey(node.environmentId, node.collection.id);
    if (key === focus?.key) {
      setFocus(null);
      return;
    }
    const expanded = isExpanded(node);
    const row = collectionRowId(node.environmentId, node.collection.id);
    if (
      controller.style !== "normal" &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement.dataset.sidebarRow === row
    )
      pendingFocus.current = row;
    controller.setCollapsed((current) => ({ ...current, [key]: expanded }));
    setSuppressedReveal((current) => ({
      route: routeThreadKey,
      ids: expanded
        ? [...(current.route === routeThreadKey ? current.ids : []), key]
        : (current.route === routeThreadKey ? current.ids : []).filter((id) => id !== key),
    }));
  };
  const openFolderKeys = new Set(
    [
      ...tree.loose,
      ...tree.collections.flatMap((node) =>
        isExpanded(node)
          ? [
              ...node.folders,
              ...node.children.flatMap((child) => (isExpanded(child) ? child.folders : [])),
            ]
          : [],
      ),
    ].map((folder) => folder.group.projectKey),
  );
  const layoutKey = [
    controller.style,
    ...[...controller.layouts].map(
      ([environmentId, layout]) => `${environmentId}:${layout?.revision ?? ""}`,
    ),
    ...tree.collections.flatMap((node) =>
      [node, ...node.children].map(
        (entry) =>
          `${collectionKey(entry.environmentId, entry.collection.id)}:${isExpanded(entry)}`,
      ),
    ),
    editor?.id ?? "",
  ].join("\n");
  const restoreFocus = (rowId: string, element: HTMLButtonElement) => {
    if (pendingFocus.current !== rowId) return;
    pendingFocus.current = null;
    element.focus({ preventScroll: true });
  };
  return {
    tree,
    isExpanded,
    toggle,
    /** Every folder, in the order the groups list them. */
    groups: [
      ...fullTree.loose,
      ...fullTree.collections.flatMap((node) => [
        ...node.folders,
        ...node.children.flatMap((child) => child.folders),
      ]),
    ].map((folder) => folder.group),
    /** The folders no closed or unfocused group hides. */
    openFolderKeys,
    layoutKey,
    restoreFocus,
    setHovered,
    focused,
    allowReveal: () => setSuppressedReveal({ route: routeThreadKey, ids: [] }),
    focusGroup: (node: typeof focused) =>
      setFocus(
        node
          ? { key: collectionKey(node.environmentId, node.collection.id), route: routeThreadKey }
          : null,
      ),
  };
}

type CollectionTreeView = ReturnType<typeof useSidebarCollectionTree> & {
  openThread: OpenCollectionThread;
};

function CollectionNameEditor({ controller }: { controller: SidebarCollectionsController }) {
  const editor = controller.editor!;
  const resolve = useMessages();
  const [name, setName] = useState(editor.name);
  const [error, setError] = useState<string | null>(null);
  const finished = useRef(false);
  const save = () => {
    if (finished.current) return;
    const layout = controller.layouts.get(editor.environmentId);
    if (!layout) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError(resolve(msg("Enter a group name")));
      return;
    }
    if (
      collectionNameConflict(
        layout,
        editor.parentId,
        trimmed,
        editor.creating ? undefined : editor.id,
      )
    ) {
      setError(resolve(msg("A group with that name already exists")));
      return;
    }
    finished.current = true;
    const operations: SidebarLayoutOperation[] = editor.creating
      ? [
          { type: "createGroup", id: editor.id, parentId: editor.parentId, name: trimmed },
          ...(editor.projectIds ?? []).map((projectId) => ({
            type: "placeProject" as const,
            projectId,
            groupId: editor.id,
          })),
        ]
      : [{ type: "renameGroup", id: editor.id, name: trimmed }];
    controller.setEditor(null);
    void controller.apply(editor.environmentId, operations);
  };
  return (
    <div
      data-rail-part={controller.style !== "normal" ? "editor" : undefined}
      className="min-w-0 flex-1 px-2 py-1"
    >
      <Input
        size="compact"
        aria-label={resolve(msg("Group name"))}
        aria-invalid={error !== null}
        maxLength={128}
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setError(null);
        }}
        ref={(node) => {
          node?.focus();
          node?.select();
        }}
        onBlur={save}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") {
            event.preventDefault();
            save();
          }
          if (event.key === "Escape") {
            event.preventDefault();
            finished.current = true;
            controller.setEditor(null);
          }
        }}
      />
      {error ? (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function CollectionSection({
  node,
  controller,
  view,
  threads,
  renderFolder,
  spaced,
  railPrefix,
  railInline = false,
  railChildren,
}: {
  node: SidebarCollectionNode;
  controller: SidebarCollectionsController;
  view: CollectionTreeView;
  threads: readonly EnvironmentThreadShell[];
  renderFolder: (folder: CollectionFolder) => ReactNode;
  spaced: boolean;
  railPrefix?: ReactNode;
  railInline?: boolean;
  railChildren?: readonly SidebarCollectionNode[] | undefined;
}) {
  const resolve = useMessages();
  const { collisions } = useDndContext();
  const rowId = collectionRowId(node.environmentId, node.collection.id);
  const writable = controller.writable.has(node.environmentId);
  const {
    setNodeRef,
    setActivatorNodeRef,
    listeners,
    attributes,
    transform,
    transition,
    isDragging,
    isOver,
    insertAfter,
  } = useSidebarCollectionSortable({
    id: rowId,
    data: { kind: "collection", environmentId: node.environmentId, id: node.collection.id },
    animateLayoutChanges: animateSidebarLayoutChanges,
    disabled: {
      draggable: !writable || controller.editor?.id === node.collection.id,
      droppable: !writable,
    },
  });
  const expanded = view.isExpanded(node);
  const localVisited = useUiStateStore((state) => state.threadLastVisitedAtById);
  const allThreads = collectionThreadSummary(node, threads);
  const dot = resolveSidebarFolderDot(
    allThreads.map((thread) => ({
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        localVisited[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
      ),
    })),
  );
  const validDrop = collisions?.some(
    (collision) => collision.id === rowId && collision.data?.collectionDropValid === true,
  );
  const editing =
    controller.editor?.environmentId === node.environmentId &&
    controller.editor.id === node.collection.id;
  const layout = controller.layouts.get(node.environmentId);
  const siblings = layout ? collectionSiblings(layout, node.collection.parentId) : [];
  const index = siblings.findIndex((entry) => entry.id === node.collection.id);
  const move = (offset: number) => {
    const neighbor = siblings[index + offset];
    if (neighbor)
      void controller.apply(node.environmentId, [
        {
          type: "moveGroup",
          id: node.collection.id,
          parentId: node.collection.parentId,
          ...(offset < 0 ? { beforeId: neighbor.id } : { afterId: neighbor.id }),
        },
      ]);
  };
  const rail = controller.style !== "normal";
  const children = railChildren ?? node.children;
  const count = collectionProjectCount(node);
  const deferCaption =
    controller.style === "bracket" &&
    expanded &&
    node.folders.length === 0 &&
    children.length > 0 &&
    !editing;
  const label = (
    <button
      type="button"
      {...attributes}
      {...listeners}
      ref={(element) => {
        setActivatorNodeRef(element);
        if (element) view.restoreFocus(rowId, element);
      }}
      data-sidebar-row={rowId}
      data-sidebar-parent={
        node.collection.parentId && view.focused !== node
          ? collectionRowId(node.environmentId, node.collection.parentId)
          : undefined
      }
      data-rail-part={rail ? "label" : undefined}
      data-rail-root-group={rail && node.collection.parentId === null ? true : undefined}
      aria-label={rail ? `${node.collection.name}${expanded ? "" : ` ${count}`}` : undefined}
      aria-expanded={expanded}
      className={cn(
        "flex h-8 min-w-0 w-full cursor-pointer items-center gap-2 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        node.collection.parentId === null
          ? "text-sm font-semibold text-sidebar-foreground"
          : "text-2xs font-semibold uppercase tracking-wider text-sidebar-muted-foreground",
        isOver && validDrop && "text-primary",
      )}
      onClick={(event) => {
        if (event.currentTarget.closest('[data-pure-rail="bead"][data-overflow]')) return;
        view.toggle(node);
      }}
    >
      {controller.style === "rail" ? (
        <i
          aria-hidden
          data-pure-rail="mark"
          data-parent={node.children.length > 0}
          data-activity={dot ?? undefined}
        />
      ) : null}
      <span className="min-w-0 flex-1 truncate">
        {controller.style === "bracket" &&
        expanded &&
        node.collection.parentId &&
        view.focused !== node ? (
          <CornerDownRightIcon aria-hidden className="me-1 inline size-3" />
        ) : null}
        {node.collection.name}
      </span>
      {!expanded && count > 0 ? (
        <span className="shrink-0 text-xs font-normal tabular-nums text-sidebar-muted-foreground">
          {count}
        </span>
      ) : null}
      <ChevronDownIcon
        aria-hidden
        className={cn(
          "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
          !expanded && "-rotate-90",
        )}
      />
    </button>
  );
  const header = (
    <div
      data-collection-drop={rowId}
      data-rail-part={rail ? "control" : undefined}
      className={cn(
        "group/collection relative flex min-w-0 items-center",
        !rail && "rounded-(--control-radius) hover:bg-sidebar-row-hover",
        insertAfter === true &&
          "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-primary",
        insertAfter === false &&
          "before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:bg-primary",
      )}
    >
      {editing ? (
        <CollectionNameEditor key={controller.editor!.id} controller={controller} />
      ) : (
        <>
          {controller.style === "rail" && expanded ? (
            <Tooltip>
              <TooltipTrigger render={label} />
              <TooltipPopup side="left" className="pointer-events-none">
                {view.focused === node
                  ? resolve(msg("Show all projects"))
                  : resolve(msg`Collapse ${{ path: node.collection.name }}`)}
              </TooltipPopup>
            </Tooltip>
          ) : (
            label
          )}
          {!expanded && controller.style !== "rail" ? (
            <CollectionAttention threads={allThreads} open={view.openThread} />
          ) : null}
          {!expanded && dot ? (
            <span
              data-rail-part={rail ? "dot" : undefined}
              aria-label={resolve(msg("Group has activity"))}
              className={cn(
                "size-1.5 shrink-0 rounded-full group-has-[[data-collection-attention]]/collection:hidden",
                dot === "attention"
                  ? "bg-warning"
                  : dot === "failed"
                    ? "bg-error"
                    : dot === "unread"
                      ? "bg-success"
                      : "bg-info",
              )}
            />
          ) : null}
          {
            <span
              data-rail-part={rail ? "menu" : undefined}
              className={cn(
                "absolute right-6 opacity-0 group-hover/collection:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100",
                !rail && !expanded && "static shrink-0",
              )}
            >
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size={rail ? "icon-tiny" : "icon-xs"}
                      variant="ghost-muted"
                      aria-label={resolve(msg`Group actions for ${{ name: node.collection.name }}`)}
                      data-sidebar-action-for={rowId}
                    />
                  }
                >
                  <EllipsisIcon aria-hidden />
                </MenuTrigger>
                <MenuPopup align="start" data-testid="sidebar-collection-menu">
                  <MenuItem onClick={() => view.focusGroup(view.focused === node ? null : node)}>
                    {view.focused === node
                      ? resolve(msg("Show all projects"))
                      : resolve(msg("Focus group"))}
                  </MenuItem>
                  <SidebarCollectionStyleMenu controller={controller} />
                  {writable ? (
                    <>
                      <MenuItem
                        onClick={() =>
                          controller.setEditor({
                            environmentId: node.environmentId,
                            ...node.collection,
                            creating: false,
                          })
                        }
                      >
                        {resolve(msg("Rename"))}
                      </MenuItem>
                      {node.collection.parentId === null ? (
                        <MenuItem
                          onClick={() => controller.create(node.environmentId, node.collection.id)}
                        >
                          {resolve(msg("New subgroup…"))}
                        </MenuItem>
                      ) : null}
                      <MenuItem
                        onClick={() =>
                          controller.setPicker({
                            environmentId: node.environmentId,
                            id: node.collection.id,
                          })
                        }
                      >
                        {resolve(msg("Add projects…"))}
                      </MenuItem>
                      <MenuItem disabled={index <= 0} onClick={() => move(-1)}>
                        {resolve(msg("Move up"))}
                      </MenuItem>
                      <MenuItem
                        disabled={index < 0 || index === siblings.length - 1}
                        onClick={() => move(1)}
                      >
                        {resolve(msg("Move down"))}
                      </MenuItem>
                      <MenuItem
                        variant="destructive"
                        onClick={() =>
                          void controller.remove(node.environmentId, node.collection.id)
                        }
                      >
                        {resolve(msg("Delete group"))}
                      </MenuItem>
                    </>
                  ) : null}
                </MenuPopup>
              </Menu>
            </span>
          }
        </>
      )}
    </div>
  );
  const renderRailSection = (
    entry: SidebarCollectionNode,
    prefix?: ReactNode,
    inline = false,
    children?: readonly SidebarCollectionNode[],
  ): ReactNode => (
    <CollectionSection
      key={collectionKey(entry.environmentId, entry.collection.id)}
      node={entry}
      controller={controller}
      view={view}
      threads={threads}
      renderFolder={renderFolder}
      spaced={false}
      railPrefix={prefix}
      railInline={inline}
      railChildren={children}
    />
  );
  return (
    <li
      ref={setNodeRef}
      data-sidebar-collection-group={rowId}
      className={cn(
        "list-none",
        !rail &&
          (node.collection.parentId === null
            ? cn(spaced ? "mt-5" : "mt-1", "first:mt-0")
            : spaced
              ? "mt-3"
              : "mt-0"),
        isDragging && "relative z-20 rounded-md bg-sidebar shadow-lg",
      )}
      data-rail-part={rail ? "section" : undefined}
      data-rail-inline={railInline || undefined}
      data-rail-expanded={rail ? expanded : undefined}
      data-rail-subgroup={rail ? node.collection.parentId !== null : undefined}
      data-rail-parent={rail && children.length > 0 ? true : undefined}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      {rail && expanded && !railInline ? <span aria-hidden data-rail-part="track" /> : null}
      {rail ? (
        railInline ? (
          header
        ) : deferCaption ? null : (
          <CollectionRailCaption>
            {railPrefix}
            {header}
          </CollectionRailCaption>
        )
      ) : (
        header
      )}
      {expanded && !railInline ? (
        <ul
          role="presentation"
          data-rail-part={rail ? "body" : undefined}
          className={rail ? undefined : "flex flex-col gap-px"}
        >
          <SortableContext
            items={node.folders.map((folder) => sidebarFolderRowId(folder.group.projectKey))}
            strategy={verticalListSortingStrategy}
          >
            {node.folders.map(renderFolder)}
          </SortableContext>
          {children.length > 0 ? (
            <li className="list-none">
              <ul role="presentation">
                <SortableContext
                  items={node.children.map((child) =>
                    collectionRowId(child.environmentId, child.collection.id),
                  )}
                  strategy={verticalListSortingStrategy}
                >
                  {controller.style !== "normal" ? (
                    <CollectionRailSections
                      style={controller.style}
                      nodes={children}
                      isExpanded={view.isExpanded}
                      renderSection={renderRailSection}
                      prefix={
                        deferCaption ? (
                          <>
                            {railPrefix}
                            {header}
                          </>
                        ) : undefined
                      }
                    />
                  ) : (
                    node.children.map((child, childIndex) => (
                      <CollectionSection
                        key={child.collection.id}
                        node={child}
                        controller={controller}
                        view={view}
                        threads={threads}
                        renderFolder={renderFolder}
                        spaced={
                          childIndex === 0
                            ? node.folders.length > 0
                            : view.isExpanded(child) ||
                              view.isExpanded(node.children[childIndex - 1]!)
                        }
                      />
                    ))
                  )}
                </SortableContext>
              </ul>
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

export function SidebarProjectCollections({
  controller,
  tree,
  looseFolders,
  threads,
  projects,
  openThread,
  renderFolder,
}: {
  controller: SidebarCollectionsController;
  tree: ReturnType<typeof useSidebarCollectionTree>;
  looseFolders: readonly CollectionFolder[];
  threads: readonly EnvironmentThreadShell[];
  projects: readonly Project[];
  openThread: OpenCollectionThread;
  renderFolder: (folder: CollectionFolder) => ReactNode;
}) {
  const resolve = useMessages();
  const supported = [...controller.layouts].filter(([, layout]) => layout !== null);
  if (supported.length === 0) return <>{looseFolders.map(renderFolder)}</>;
  const view: CollectionTreeView = {
    ...tree,
    openThread: (thread) => {
      tree.allowReveal();
      openThread(thread);
    },
  };
  const pinned = looseFolders.filter((folder) => folder.group.pinned && !folder.group.archived);
  const loose = looseFolders.filter((folder) => !folder.group.pinned || folder.group.archived);
  const focusedThreads = view.focused && new Set(collectionThreadSummary(view.focused, threads));
  const renderSection: RailSectionRenderer = (node, prefix, inline = false, children) => (
    <CollectionSection
      key={collectionKey(node.environmentId, node.collection.id)}
      node={node}
      controller={controller}
      view={view}
      threads={threads}
      renderFolder={renderFolder}
      spaced={false}
      railPrefix={prefix}
      railInline={inline}
      railChildren={children}
    />
  );
  return (
    <>
      {focusedThreads ? (
        <li className="flex list-none items-center justify-between gap-1 px-2">
          <Button size="xs" variant="ghost-muted" onClick={() => view.focusGroup(null)}>
            <ArrowLeftIcon aria-hidden />
            {resolve(msg("Show all projects"))}
          </Button>
          <CollectionAttention
            threads={threads.filter((thread) => !thread.pinnedAt && !focusedThreads.has(thread))}
            open={(thread) => {
              view.focusGroup(null);
              view.openThread(thread);
            }}
          />
        </li>
      ) : null}
      {pinned.map(renderFolder)}
      {controller.style !== "normal" ? (
        <CollectionRailRoot
          style={controller.style}
          insetTop={loose.length === 0 ? pinned.length === 0 : pinned.length > 0}
        >
          {controller.style === "rail" ? (
            <SortableContext
              items={view.tree.collections.flatMap((node) =>
                [node, ...node.children].map((entry) =>
                  collectionRowId(entry.environmentId, entry.collection.id),
                ),
              )}
              strategy={verticalListSortingStrategy}
            >
              <SidebarPureCollectionRail
                nodes={view.tree.collections}
                isExpanded={view.isExpanded}
                renderSection={renderSection}
                renderFolder={renderFolder}
                loose={loose}
                threads={threads}
                openThread={view.openThread}
                open={(node) => {
                  if (!view.isExpanded(node)) view.toggle(node);
                }}
              />
            </SortableContext>
          ) : (
            <>
              {loose.map(renderFolder)}
              <SortableContext
                items={view.tree.collections.map((node) =>
                  collectionRowId(node.environmentId, node.collection.id),
                )}
                strategy={verticalListSortingStrategy}
              >
                <CollectionRailSections
                  style={controller.style}
                  nodes={view.tree.collections}
                  isExpanded={view.isExpanded}
                  renderSection={renderSection}
                />
              </SortableContext>
            </>
          )}
        </CollectionRailRoot>
      ) : (
        <>
          {loose.map(renderFolder)}
          <SortableContext
            items={view.tree.collections.map((node) =>
              collectionRowId(node.environmentId, node.collection.id),
            )}
            strategy={verticalListSortingStrategy}
          >
            {view.tree.collections.map((node, index) => (
              <CollectionSection
                key={collectionKey(node.environmentId, node.collection.id)}
                node={node}
                controller={controller}
                view={view}
                threads={threads}
                renderFolder={renderFolder}
                spaced={
                  view.isExpanded(node) ||
                  (index === 0
                    ? pinned.length + loose.length > 0
                    : view.isExpanded(view.tree.collections[index - 1]!))
                }
              />
            ))}
          </SortableContext>
        </>
      )}
      <CollectionDragFeedback controller={controller} setHovered={view.setHovered} />
      {!view.focused && supported.some(([id]) => controller.writable.has(id)) ? (
        <li className="mt-2 list-none px-2">
          {supported.length === 1 ? (
            <Button
              variant="ghost-muted"
              size="xs"
              onClick={() => controller.create(supported[0]![0])}
            >
              <PlusIcon aria-hidden />
              {resolve(msg("New group…"))}
            </Button>
          ) : (
            <Menu>
              <MenuTrigger render={<Button variant="ghost-muted" size="xs" />}>
                <PlusIcon aria-hidden />
                {resolve(msg("New group…"))}
              </MenuTrigger>
              <MenuPopup align="start" data-testid="sidebar-collection-menu">
                {supported
                  .filter(([id]) => controller.writable.has(id))
                  .map(([id]) => (
                    <MenuItem key={id} onClick={() => controller.create(id)}>
                      {controller.environments.find((entry) => entry.environmentId === id)?.label ??
                        id}
                    </MenuItem>
                  ))}
              </MenuPopup>
            </Menu>
          )}
        </li>
      ) : null}
      <CollectionProjectPicker controller={controller} projects={projects} />
    </>
  );
}

function CollectionProjectPicker({
  controller,
  projects,
}: {
  controller: SidebarCollectionsController;
  projects: readonly Project[];
}) {
  const resolve = useMessages();
  const [search, setSearch] = useState("");
  const picker = controller.picker;
  const layout = picker ? controller.layouts.get(picker.environmentId) : null;
  const collection = layout?.groups.find((entry) => entry.id === picker?.id);
  const available = projects
    .filter(
      (project) =>
        project.environmentId === picker?.environmentId &&
        project.archivedAt == null &&
        `${project.title} ${project.workspaceRoot}`
          .toLocaleLowerCase()
          .includes(search.toLocaleLowerCase()),
    )
    .toSorted((a, b) => a.title.localeCompare(b.title));
  return (
    <Dialog
      open={picker !== null && collection !== undefined}
      onOpenChange={(open) => {
        if (!open) {
          controller.setPicker(null);
          setSearch("");
        }
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{resolve(msg("Add projects…"))}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <Input
            type="search"
            aria-label={resolve(msg("Search projects"))}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <div className="max-h-80 space-y-1 overflow-y-auto">
            {available.map((project) => (
              <label
                key={project.id}
                className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-sidebar-row-hover"
              >
                <Checkbox
                  checked={projectCollection(layout, project.id) === picker?.id}
                  onCheckedChange={(checked) => {
                    if (picker)
                      void controller.apply(picker.environmentId, [
                        {
                          type: "placeProject",
                          projectId: project.id,
                          groupId: checked ? picker.id : null,
                        },
                      ]);
                  }}
                />
                <span className="min-w-0">
                  <span className="block truncate text-sm">{project.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {project.workspaceRoot}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
