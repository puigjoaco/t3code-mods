import { useDndContext, useDroppable } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, SidebarLayoutOperation } from "@t3tools/contracts";
import { EllipsisIcon, PlusIcon } from "lucide-react";
import { msg, useMessages } from "gt-react";
import { useRef, useState, type ReactNode } from "react";
import type { SidebarCollectionsController } from "../../hooks/useSidebarCollections";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { Project } from "../../types";
import { cn } from "../../lib/utils";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { useUiStateStore } from "../../uiStateStore";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader, SectionHeaderStatus } from "../ui/collapsible-section-header";
import { Input } from "../ui/input";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../ui/menu";
import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogPanel } from "../ui/dialog";
import { Checkbox } from "../ui/checkbox";
import {
  collectionDropOperations,
  collectionKey,
  collectionNameConflict,
  collectionRowId,
  collectionSiblings,
  collectionThreadSummary,
  collectionTree,
  projectCollection,
  type SidebarCollectionNode,
} from "./sidebarCollections.logic";

export interface CollectionFolderView {
  group: SidebarProjectSnapshot;
  threads: readonly EnvironmentThreadShell[];
  collapsed: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  canShowLess: boolean;
}

export function useSidebarCollectionTree(input: {
  controller: SidebarCollectionsController;
  folders: readonly CollectionFolderView[] | null;
  threads: readonly EnvironmentThreadShell[];
  routeThreadKey: string | null;
}) {
  const { controller, routeThreadKey } = input;
  const [suppressedReveal, setSuppressedReveal] = useState<{
    route: string | null;
    ids: readonly string[];
  }>({ route: null, ids: [] });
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
  const tree = collectionTree(input.folders ?? [], layouts);
  const route = input.threads.find(
    (thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === routeThreadKey,
  );
  const selectedCollection = route
    ? projectCollection(controller.layouts.get(route.environmentId), route.projectId)
    : null;
  const isExpanded = (node: SidebarCollectionNode<CollectionFolderView>) => {
    const key = collectionKey(node.environmentId, node.collection.id);
    const selected =
      route?.environmentId === node.environmentId &&
      (selectedCollection === node.collection.id ||
        node.children.some((child) => child.collection.id === selectedCollection));
    const reveal =
      selected &&
      !(suppressedReveal.route === routeThreadKey && suppressedReveal.ids.includes(key));
    return (
      controller.collapsed[key] !== true ||
      reveal ||
      (editor?.environmentId === node.environmentId && editor.id === node.collection.id)
    );
  };
  const toggle = (node: SidebarCollectionNode<CollectionFolderView>) => {
    const key = collectionKey(node.environmentId, node.collection.id);
    const expanded = isExpanded(node);
    controller.setCollapsed((current) => ({ ...current, [key]: expanded }));
    setSuppressedReveal((current) => ({
      route: routeThreadKey,
      ids: expanded
        ? [...(current.route === routeThreadKey ? current.ids : []), key]
        : (current.route === routeThreadKey ? current.ids : []).filter((id) => id !== key),
    }));
  };
  const visibleFolders = [
    ...tree.loose,
    ...tree.collections.flatMap((node) =>
      isExpanded(node)
        ? [
            ...node.folders,
            ...node.children.flatMap((child) => (isExpanded(child) ? child.folders : [])),
          ]
        : [],
    ),
  ];
  const layoutKey = [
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
  return { tree, isExpanded, toggle, visibleFolders, layoutKey };
}

type CollectionTreeView = ReturnType<typeof useSidebarCollectionTree>;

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
    <div className="min-w-0 flex-1 px-2 py-1">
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
}: {
  node: SidebarCollectionNode<CollectionFolderView>;
  controller: SidebarCollectionsController;
  view: CollectionTreeView;
  threads: readonly EnvironmentThreadShell[];
  renderFolder: (folder: CollectionFolderView) => ReactNode;
}) {
  const resolve = useMessages();
  const { collisions } = useDndContext();
  const rowId = collectionRowId(node.environmentId, node.collection.id);
  const writable = controller.writable.has(node.environmentId);
  const {
    setDraggableNodeRef,
    setDroppableNodeRef,
    setActivatorNodeRef,
    listeners,
    attributes,
    transform,
    transition,
    isDragging,
    isOver,
  } = useSortable({
    id: rowId,
    data: { kind: "collection", environmentId: node.environmentId, id: node.collection.id },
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
  return (
    <li
      ref={setDraggableNodeRef}
      data-sidebar-collection-group={rowId}
      className={cn(
        "mt-2 list-none",
        isDragging && "relative z-20 rounded-md bg-sidebar shadow-lg",
      )}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      <div
        ref={setDroppableNodeRef}
        data-collection-drop={rowId}
        className="group/collection relative flex min-w-0 items-center"
      >
        {editing ? (
          <CollectionNameEditor key={controller.editor!.id} controller={controller} />
        ) : (
          <>
            <CollapsibleSectionHeader
              {...attributes}
              {...listeners}
              ref={setActivatorNodeRef}
              data-sidebar-row={rowId}
              data-sidebar-parent={
                node.collection.parentId
                  ? collectionRowId(node.environmentId, node.collection.parentId)
                  : undefined
              }
              expanded={expanded}
              tone={isOver && validDrop ? "accent" : "muted"}
              onClick={() => view.toggle(node)}
              accessory={
                !expanded && allThreads.length > 0 ? (
                  <SectionHeaderStatus>{allThreads.length}</SectionHeaderStatus>
                ) : undefined
              }
            >
              {node.collection.name}
            </CollapsibleSectionHeader>
            {!expanded && dot ? (
              <span
                aria-label={resolve(msg("Group has activity"))}
                className={cn(
                  "absolute right-14 size-1.5 rounded-full",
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
            {writable ? (
              <span className="absolute right-6 opacity-0 group-hover/collection:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={resolve(
                          msg`Group actions for ${{ name: node.collection.name }}`,
                        )}
                        data-sidebar-action-for={rowId}
                      />
                    }
                  >
                    <EllipsisIcon aria-hidden />
                  </MenuTrigger>
                  <MenuPopup align="start" data-testid="sidebar-collection-menu">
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
                      onClick={() => void controller.remove(node.environmentId, node.collection.id)}
                    >
                      {resolve(msg("Delete group"))}
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              </span>
            ) : null}
            {isOver && validDrop ? (
              <span className="pointer-events-none absolute right-8 -top-4 rounded bg-primary px-2 py-0.5 text-xs text-primary-foreground">
                {node.collection.name}
              </span>
            ) : null}
          </>
        )}
      </div>
      {expanded ? (
        <ul role="presentation" className="flex flex-col gap-px">
          {node.folders.map(renderFolder)}
          {node.children.length > 0 ? (
            <li className="list-none ps-3">
              <ul role="presentation">
                <SortableContext
                  items={node.children.map((child) =>
                    collectionRowId(child.environmentId, child.collection.id),
                  )}
                  strategy={verticalListSortingStrategy}
                >
                  {node.children.map((child) => (
                    <CollectionSection
                      key={child.collection.id}
                      node={child}
                      controller={controller}
                      view={view}
                      threads={threads}
                      renderFolder={renderFolder}
                    />
                  ))}
                </SortableContext>
              </ul>
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

function LooseCollectionTarget({
  environmentId,
  controller,
}: {
  environmentId: EnvironmentId;
  controller: SidebarCollectionsController;
}) {
  const resolve = useMessages();
  const { active } = useDndContext();
  const source = active?.data.current;
  const valid =
    source &&
    (source.kind === "folder" || source.kind === "collection") &&
    collectionDropOperations({
      source: source as Parameters<typeof collectionDropOperations>[0]["source"],
      target: { kind: "collection", environmentId, id: null },
      layouts: controller.layouts,
      after: false,
    }) !== null;
  const rowId = collectionRowId(environmentId, null);
  const { setNodeRef, isOver } = useDroppable({
    id: rowId,
    disabled: !valid || !controller.writable.has(environmentId),
    data: { kind: "collection", environmentId, id: null },
  });
  const environment = controller.environments.find(
    (entry) => entry.environmentId === environmentId,
  );
  return (
    <li
      ref={setNodeRef}
      data-collection-drop={rowId}
      className={cn(
        "my-1 flex h-6 list-none items-center rounded-md px-2 text-xs",
        isOver ? "bg-primary/10 text-primary" : "text-sidebar-muted-foreground",
      )}
    >
      {active && valid ? (
        <>
          {source.kind === "collection"
            ? resolve(msg("Top level"))
            : resolve(msg("Remove from group"))}
          {controller.layouts.size > 1 ? ` · ${environment?.label ?? environmentId}` : ""}
        </>
      ) : null}
    </li>
  );
}

export function SidebarProjectCollections({
  controller,
  view,
  threads,
  projects,
  renderFolder,
}: {
  controller: SidebarCollectionsController;
  view: CollectionTreeView;
  threads: readonly EnvironmentThreadShell[];
  projects: readonly Project[];
  renderFolder: (folder: CollectionFolderView) => ReactNode;
}) {
  const resolve = useMessages();
  const supported = [...controller.layouts].filter(([, layout]) => layout !== null);
  if (supported.length === 0) return <>{view.tree.loose.map(renderFolder)}</>;
  const pinned = view.tree.loose.filter((folder) => folder.group.pinned && !folder.group.archived);
  const loose = view.tree.loose.filter((folder) => !folder.group.pinned || folder.group.archived);
  return (
    <>
      {pinned.map(renderFolder)}
      {/* Loose folders already accept drops; the empty target only holds space when none remain. */}
      {supported
        .filter(
          ([environmentId, layout]) =>
            layout !== null &&
            layout.groups.length > 0 &&
            !loose.some(
              (folder) =>
                !folder.group.archived &&
                folder.group.memberProjectRefs.some((ref) => ref.environmentId === environmentId),
            ),
        )
        .map(([environmentId]) => (
          <LooseCollectionTarget
            key={environmentId}
            environmentId={environmentId}
            controller={controller}
          />
        ))}
      {loose.map(renderFolder)}
      <SortableContext
        items={view.tree.collections.map((node) =>
          collectionRowId(node.environmentId, node.collection.id),
        )}
        strategy={verticalListSortingStrategy}
      >
        {view.tree.collections.map((node) => (
          <CollectionSection
            key={collectionKey(node.environmentId, node.collection.id)}
            node={node}
            controller={controller}
            view={view}
            threads={threads}
            renderFolder={renderFolder}
          />
        ))}
      </SortableContext>
      {supported.some(([id]) => controller.writable.has(id)) ? (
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
