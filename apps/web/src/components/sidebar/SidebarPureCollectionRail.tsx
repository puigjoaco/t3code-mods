import { CollectionAttention, type OpenCollectionThread } from "./SidebarCollectionAttention";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ChevronRightIcon } from "lucide-react";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { useUiStateStore } from "../../uiStateStore";
import { msg, useMessages } from "gt-react";
import { useDndContext } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { sidebarFolderRowId } from "./SidebarProjectFolderHeader";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { CollectionFolder, SidebarCollectionNode } from "./sidebarCollections.logic";
import {
  collectionKey,
  collectionProjectCount,
  collectionThreadSummary,
} from "./sidebarCollections.logic";
import type { RailSectionRenderer } from "./SidebarCollectionRail";
import { observeResize } from "../../lib/observeResize";

type Node = SidebarCollectionNode;
type Closed = { node: Node; parent: Node | null };

function railSegments(nodes: readonly Node[], isExpanded: (node: Node) => boolean) {
  const segments: { node: Node; labels: Node[]; before: Closed[] }[] = [];
  let run: Closed[] = [];
  for (const node of nodes) {
    if (!isExpanded(node)) {
      run.push({ node, parent: null });
      continue;
    }
    let first = true;
    if (node.folders.length) {
      segments.push({ node, labels: [node], before: run });
      run = [];
      first = false;
    }
    for (const child of node.children) {
      if (!isExpanded(child) || !child.folders.length) {
        run.push({ node: child, parent: node });
        continue;
      }
      segments.push({ node: child, labels: first ? [node, child] : [child], before: run });
      run = [];
      first = false;
    }
    if (first) {
      const childKeys = new Set(
        node.children.map((child) => collectionKey(child.environmentId, child.collection.id)),
      );
      const childStart = run.findIndex((entry) =>
        childKeys.has(collectionKey(entry.node.environmentId, entry.node.collection.id)),
      );
      run.splice(childStart < 0 ? run.length : childStart, 0, { node, parent: null });
    }
  }
  return { segments, trailing: run };
}

function RailRun({
  run,
  trailing = false,
  renderSection,
  open,
  openThread,
  threads,
}: {
  run: readonly Closed[];
  threads: readonly EnvironmentThreadShell[];
  trailing?: boolean;
  renderSection: RailSectionRenderer;
  open: (node: Node) => void;
  openThread: OpenCollectionThread;
}) {
  const resolve = useMessages();
  const { active } = useDndContext();
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const localVisited = useUiStateStore((state) => state.threadLastVisitedAtById);
  const summaries = run.map(({ node }) => collectionThreadSummary(node, threads));
  const activity = summaries.map((members) =>
    resolveSidebarFolderDot(
      members.map((thread) => ({
        ...thread,
        lastVisitedAt: resolveThreadLastVisitedAt(
          thread.lastVisitedAt,
          localVisited[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
        ),
      })),
    ),
  );
  return (
    <li data-pure-rail="run" data-trailing={trailing}>
      <ul role="presentation">
        {run.map(({ node }, index) => (
          <li
            key={collectionKey(node.environmentId, node.collection.id)}
            data-pure-rail={trailing ? "name" : "bead"}
            data-group-label={`${node.collection.name} ${collectionProjectCount(node)}`}
            onMouseEnter={() => setActiveKey(collectionKey(node.environmentId, node.collection.id))}
            onFocusCapture={() =>
              setActiveKey(collectionKey(node.environmentId, node.collection.id))
            }
          >
            <ul role="presentation">{renderSection(node, undefined, true)}</ul>
            {!active && activeKey === collectionKey(node.environmentId, node.collection.id) ? (
              <div data-pure-rail="card">
                {run.map((entry, row) => (
                  <div key={collectionKey(entry.node.environmentId, entry.node.collection.id)}>
                    {entry.parent && entry.parent !== run[row - 1]?.parent ? (
                      <div className="px-2 pt-1 pb-1 text-2xs font-semibold text-sidebar-muted-foreground">
                        {entry.parent.collection.name}
                      </div>
                    ) : null}
                    <div className="flex min-w-0 items-center gap-1">
                      <button
                        type="button"
                        data-selected={row === index}
                        data-nested={entry.parent !== null}
                        aria-label={resolve(
                          msg`Open ${{ name: `${entry.node.collection.name} ${collectionProjectCount(entry.node)}` }}`,
                        )}
                        className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-1.5 rounded px-2 py-1 text-left text-xs hover:bg-sidebar-row-hover focus-visible:outline-2 focus-visible:outline-ring data-[selected=true]:bg-sidebar-row-hover data-[nested=true]:ps-3"
                        onClick={() => open(entry.node)}
                      >
                        <span className="min-w-0 flex-1 truncate">
                          {entry.node.collection.name}
                        </span>
                        {activity[row] ? (
                          <i aria-hidden data-pure-rail="card-dot" data-activity={activity[row]} />
                        ) : null}
                        <span className="text-sidebar-muted-foreground tabular-nums">
                          {collectionProjectCount(entry.node)}
                        </span>
                        <ChevronRightIcon
                          aria-hidden
                          className="size-3 shrink-0 text-sidebar-muted-foreground"
                        />
                      </button>
                      <CollectionAttention threads={summaries[row]!} open={openThread} />
                    </div>
                    {entry.node.children.length ? (
                      <div className="px-2 pb-1 text-2xs text-sidebar-muted-foreground">
                        {entry.node.children
                          .map(
                            (child) => `${child.collection.name} ${collectionProjectCount(child)}`,
                          )
                          .join(" · ")}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </li>
  );
}

export function SidebarPureCollectionRail({
  nodes,
  isExpanded,
  renderSection,
  renderFolder,
  open,
  openThread,
  loose,
  threads,
}: {
  nodes: readonly Node[];
  isExpanded: (node: Node) => boolean;
  renderSection: RailSectionRenderer;
  renderFolder: (folder: CollectionFolder) => ReactNode;
  open: (node: Node) => void;
  openThread: OpenCollectionThread;
  loose: readonly CollectionFolder[];
  threads: readonly EnvironmentThreadShell[];
}) {
  const ref = useRef<HTMLUListElement>(null);
  const { segments, trailing } = railSegments(nodes, isExpanded);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Position the rail against group bounds before paint; resizing a group also covers expanded thread rows, without scroll listeners or per-row observers.
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const measure = () => {
      const origin = root.getBoundingClientRect().top;
      const groups = [...root.querySelectorAll<HTMLElement>('[data-pure-rail="segment"]')];
      const labels = groups.map((group) =>
        group.querySelector<HTMLElement>('[data-pure-rail="labels"]')!,
      );
      const metrics = groups.map((group, index) => {
        const projects = group.querySelector<HTMLElement>('[data-pure-rail="projects"]')!;
        const bounds = projects.getBoundingClientRect();
        const label = labels[index]!;
        const buttons = label.querySelectorAll<HTMLElement>('[data-rail-part="label"]');
        label.style.removeProperty("max-height");
        label.style.removeProperty("height");
        for (const button of buttons) button.style.removeProperty("max-height");
        return {
          start: projects.firstElementChild!.getBoundingClientRect().top - origin + 3,
          end: bounds.bottom - origin - 3,
          length: label.offsetHeight,
          minimum: Math.max(
            buttons.length * 14 + (buttons.length - 1) * 10,
            label.querySelector<HTMLElement>('[data-rail-part="editor"]')?.offsetHeight ?? 0,
          ),
        };
      });
      metrics.forEach((metric, index) => {
        const next = metrics[index + 1];
        if (next)
          metric.length = Math.min(
            metric.length,
            Math.max(metric.minimum, next.start - metric.start - 8),
          );
      });
      for (let index = 0; index < groups.length; index++) {
        const group = groups[index]!;
        const next = metrics[index]!;
        const previous = metrics[index - 1];
        if (previous) next.start = Math.max(next.start, previous.start + previous.minimum + 6);
        const run = group.previousElementSibling;
        if (!(run instanceof HTMLElement) || run.dataset.pureRail !== "run") continue;
        const beads = [...run.querySelectorAll<HTMLElement>('[data-pure-rail="bead"]')];
        const editors = beads.filter((bead) => bead.querySelector('[data-rail-part="editor"]'));
        const regular = beads.filter((bead) => !editors.includes(bead));
        for (const bead of editors) bead.hidden = false;
        const editorHeight = editors.reduce(
          (height, bead) =>
            height + bead.querySelector<HTMLElement>('[data-rail-part="editor"]')!.offsetHeight,
          0,
        );
        const minimumRun = editorHeight || 20;
        const limit = next.end - next.minimum - 4;
        if (previous && limit - (previous.start + previous.length + 8) < minimumRun) {
          previous.length = Math.max(
            previous.minimum,
            Math.min(previous.length, limit - minimumRun - previous.start - 8),
          );
        }
        const low = previous ? previous.start + previous.length + 8 : 0;
        const high = next.start - 3;

        const slots = Math.max(
          editors.length ? 0 : 1,
          Math.min(regular.length, Math.floor((limit - low - editorHeight) / 20)),
        );
        const height = slots * 20 + editorHeight;
        const top = Math.max(low, high - height);
        run.style.top = `${top}px`;
        let offset = 0;
        let regularIndex = 0;
        beads.forEach((bead) => {
          const editing = editors.includes(bead);
          const beadIndex = regularIndex;
          if (!editing) regularIndex += 1;
          bead.hidden = !editing && beadIndex >= slots;
          bead.style.top = `${offset}px`;
          if (!bead.hidden)
            offset += editing
              ? bead.querySelector<HTMLElement>('[data-rail-part="editor"]')!.offsetHeight
              : 20;
          const overflow = !editing && beadIndex === slots - 1 && slots < regular.length;
          bead.toggleAttribute("data-overflow", overflow);
          bead.dataset.more = `+${regular.length - slots + 1}`;
          const button = bead.querySelector<HTMLElement>('[data-rail-part="label"]');
          button?.setAttribute(
            "aria-label",
            overflow
              ? regular
                  .slice(beadIndex)
                  .map((entry) => entry.dataset.groupLabel)
                  .join(", ")
              : (bead.dataset.groupLabel ?? ""),
          );
        });
        next.start = Math.max(next.start, top + height + 4);
        if (metrics[index + 1])
          next.length = Math.min(
            next.length,
            Math.max(next.minimum, metrics[index + 1]!.start - next.start - 6),
          );
        if (previous) previous.end = Math.min(previous.end, top - 4);
      }
      metrics.forEach((metric, index) => {
        const group = groups[index]!;
        const next = metrics[index + 1];
        const followingRun = group.nextElementSibling;
        const runTop =
          followingRun instanceof HTMLElement && followingRun.dataset.pureRail === "run"
            ? Number.parseFloat(followingRun.style.top)
            : Infinity;
        const room = Math.max(
          metric.minimum,
          Math.min(next?.start ?? Infinity, runTop) - metric.start - 6,
        );
        labels[index]!.style.top = `${metric.start}px`;
        const buttons = [
          ...labels[index]!.querySelectorAll<HTMLElement>('[data-rail-part="label"]'),
        ];
        const natural = buttons.map((button) => Math.max(0, button.offsetHeight - 14));
        const total = natural.reduce((sum, height) => sum + height, 0);
        const available = Math.max(
          14 * buttons.length,
          Math.min(metric.length, room) - (buttons.length - 1) * 10,
        );
        buttons.forEach((button, buttonIndex) => {
          button.style.maxHeight = `${14 + ((available - 14 * buttons.length) * natural[buttonIndex]!) / Math.max(1, total)}px`;
        });
        const track = group.querySelector<HTMLElement>('[data-pure-rail="line"]')!;
        track.style.top = `${metric.start}px`;
        track.style.height = `${Math.max(0, metric.end - metric.start)}px`;
      });
      const tail = root.querySelector<HTMLElement>('[data-pure-rail="run"][data-trailing="true"]');
      let end =
        metrics.at(-1)?.end ??
        (root.lastElementChild === tail
          ? (tail?.previousElementSibling?.getBoundingClientRect().bottom ?? origin) - origin
          : 0);
      if (tail) {
        end = Math.max(
          end + (groups.length || loose.length ? 14 : 0),
          (metrics.at(-1)?.start ?? 0) + (metrics.at(-1)?.length ?? -6) + 6,
        );
        tail.style.top = `${end}px`;
        for (const name of tail.querySelectorAll<HTMLElement>('[data-pure-rail="name"]')) {
          name.style.top = `${end - Number.parseFloat(tail.style.top)}px`;
          end += name.offsetHeight + 6;
        }
      }
      // Names and labels are out of the flow, so the scroll content can end above them. A menu opened
      // past its end counts as scrolled away and stays hidden: the content must reach the last one.
      const last = metrics.at(-1);
      const content = root.closest<HTMLElement>('[data-slot="sidebar-content"]');
      content?.style.setProperty(
        "--rail-end",
        `${origin - content.getBoundingClientRect().top + Math.max(end, last ? last.start + last.length : 0)}px`,
      );
    };
    measure();
    return observeResize(
      [root, ...root.querySelectorAll<HTMLElement>('[data-pure-rail="projects"]')],
      measure,
    );
  });
  return (
    <ul ref={ref} role="presentation" data-pure-rail="root">
      {loose.map(renderFolder)}
      {segments.map((segment) => (
        <RailSegment
          key={collectionKey(segment.node.environmentId, segment.node.collection.id)}
          segment={segment}
          renderSection={renderSection}
          renderFolder={renderFolder}
          open={open}
          openThread={openThread}
          threads={threads}
        />
      ))}
      {trailing.length ? (
        <RailRun
          run={trailing}
          trailing
          renderSection={renderSection}
          open={open}
          openThread={openThread}
          threads={threads}
        />
      ) : null}
    </ul>
  );
}

function RailSegment({
  segment,
  renderSection,
  renderFolder,
  open,
  openThread,
  threads,
}: {
  segment: ReturnType<typeof railSegments>["segments"][number];
  threads: readonly EnvironmentThreadShell[];
  renderSection: RailSectionRenderer;
  renderFolder: (folder: CollectionFolder) => ReactNode;
  open: (node: Node) => void;
  openThread: OpenCollectionThread;
}) {
  return (
    <>
      {segment.before.length ? (
        <RailRun
          run={segment.before}
          renderSection={renderSection}
          open={open}
          openThread={openThread}
          threads={threads}
        />
      ) : null}
      <li data-pure-rail="segment">
        <ul role="presentation" data-pure-rail="labels">
          {segment.labels.map((node) => renderSection(node, undefined, true))}
        </ul>
        <ul role="presentation" data-pure-rail="projects">
          <SortableContext
            items={segment.node.folders.map((folder) =>
              sidebarFolderRowId(folder.group.projectKey),
            )}
            strategy={verticalListSortingStrategy}
          >
            {segment.node.folders.map(renderFolder)}
          </SortableContext>
        </ul>
        <span aria-hidden data-pure-rail="line" />
      </li>
    </>
  );
}
