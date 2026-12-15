import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadActivity } from "@t3tools/client-runtime/state/thread-inbox";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { ContextMenuSource, ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useResizeDrag } from "../../hooks/useResizeDrag";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { useUiStateStore } from "../../uiStateStore";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { resolveSidebarRowAccessibility, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import {
  RelativeTimeLabel,
  resolveThreadStatusPresentation,
  TopStatusIcon,
} from "./SidebarThreadRow";

const DEFAULT_HEIGHT = 40;
const MIN_HEIGHT = 20;
const MAX_HEIGHT = 70;
const PAGE_SIZE = 60;
const clampHeight = (value: number) =>
  Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(value)));

interface ActivityProps {
  pinned: readonly EnvironmentThreadShell[];
  active: readonly EnvironmentThreadShell[];
  observation: Parameters<typeof threadActivity<EnvironmentThreadShell>>[1];
  currentKey: string | null;
  projectNames: ReadonlyMap<string, string>;
  projects: ReadonlyMap<string, ProjectFaviconProject>;
  iconFallbacks: ReadonlyMap<string, readonly ProjectFaviconProject[]>;
  onContextMenu: (
    ref: ScopedThreadRef,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
  onOpen: (ref: ScopedThreadRef) => void;
}

function ActivityRow(props: {
  thread: EnvironmentThreadShell;
  isActive: boolean;
  projectName: string | null;
  project: ProjectFaviconProject | undefined;
  iconFallbacks: readonly ProjectFaviconProject[] | undefined;
  onContextMenu: ActivityProps["onContextMenu"];
  returnedAt: number | undefined;
  onOpen: ActivityProps["onOpen"];
}) {
  const gt = useGT();
  const { thread, isActive, returnedAt } = props;
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const key = scopedThreadKey(ref);
  const visited = useUiStateStore((state) => state.threadLastVisitedAtById[key]);
  const seen = {
    ...thread,
    lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, visited),
  };
  const unread = hasUnseenCompletion(seen);
  const status = resolveThreadStatusPresentation(gt, {
    status: resolveThreadListRowStatus(seen),
    goal: thread.goal?.status === "active",
    unread,
    woke: false,
  });
  const accessibility = resolveSidebarRowAccessibility({
    title: thread.title,
    statusLabel: status?.label ?? null,
    projectDisplayName: props.projectName,
    isActive,
  });

  return (
    <SharedTooltipTrigger
      label={accessibility.label}
      side="right"
      render={
        <button
          type="button"
          data-testid={returnedAt === undefined ? "sidebar-working-row" : "sidebar-activity-row"}
          aria-label={accessibility.label}
          aria-current={accessibility.current}
          className={cn(
            "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2.5 text-left text-sm text-sidebar-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            isActive && "bg-sidebar-row-active",
            unread && "font-medium",
          )}
          onClick={() => props.onOpen(ref)}
          onKeyDown={openContextMenuFromKeyboard}
          onContextMenu={(event) => {
            event.preventDefault();
            props.onContextMenu(
              ref,
              { x: event.clientX, y: event.clientY },
              contextMenuSourceOf(event),
            );
          }}
        />
      }
    >
      {props.project ? (
        <ProjectFavicon
          project={props.project}
          fallbackProjects={props.iconFallbacks ?? []}
          defer
          className="size-3.5 shrink-0 opacity-60"
        />
      ) : (
        <span aria-hidden className="size-3.5 shrink-0" />
      )}
      <span dir={textDirection(thread.title)} className="min-w-0 flex-1 truncate">
        {thread.title}
      </span>
      {status && <TopStatusIcon icon={status.icon} className={cn("size-3.5", status.className)} />}
      <span className="shrink-0 text-xs text-sidebar-muted-foreground tabular-nums">
        <RelativeTimeLabel
          timestamp={
            returnedAt === undefined
              ? resolveThreadActivityTimestamp(thread)
              : new Date(returnedAt).toISOString()
          }
        />
      </span>
    </SharedTooltipTrigger>
  );
}

export function SidebarActivityPane(props: ActivityProps) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useLocalStorage(
    "t3code:sidebar:activity-collapsed",
    false,
    Schema.Boolean,
  );
  const [savedHeight, setHeight] = useLocalStorage(
    "t3code:sidebar:activity-height",
    DEFAULT_HEIGHT,
    Schema.Finite,
  );
  const height = clampHeight(savedHeight);
  const [showWorking, setShowWorking] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const { ready, working, times } = threadActivity(
    [...props.active, ...props.pinned],
    props.observation,
  );
  const onOpen = useStableCallback(props.onOpen);
  const { ref: handleRef, ...resize } = useResizeDrag<HTMLDivElement>((event) => {
    const pane = event.currentTarget.parentElement;
    const available = pane?.parentElement?.clientHeight;
    if (!pane || !available) return null;
    const unit = available / 100;
    return {
      edge: "bottom",
      size: pane.getBoundingClientRect().height,
      bounds: { min: MIN_HEIGHT * unit, max: MAX_HEIGHT * unit },
      resize(size) {
        pane.style.height = `${size / unit}%`;
        return size;
      },
      finish(size, moved) {
        const value = moved ? clampHeight(size / unit) : height;
        pane.style.height = `${value}%`;
        if (moved) setHeight(value);
      },
      cleanup(committed) {
        if (!committed) pane.style.height = `${height}%`;
      },
    };
  });
  if (showWorking && working.length === 0) setShowWorking(false);
  if (ready.length + working.length === 0) return null;

  const row = (thread: EnvironmentThreadShell) => {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const projectKey = `${thread.environmentId}:${thread.projectId}`;
    return (
      <ActivityRow
        key={key}
        thread={thread}
        isActive={props.currentKey === key}
        returnedAt={times.get(thread)}
        projectName={props.projectNames.get(projectKey) ?? null}
        project={props.projects.get(projectKey)}
        iconFallbacks={props.iconFallbacks.get(projectKey)}
        onContextMenu={props.onContextMenu}
        onOpen={onOpen}
      />
    );
  };
  const activity = gt`Activity`;
  const workingLabel = gt({ context: "sidebar section" })`Working`;
  const handleLabel = gt`Resize activity`;
  const workingExpanded = !collapsed && showWorking && working.length > 0;
  const control =
    "flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
  return (
    <section
      aria-label={activity}
      className="flex shrink-0 flex-col px-(--sidebar-content-inset)"
      style={{ height: collapsed ? undefined : `${height}%` }}
    >
      <div className="flex shrink-0 items-center justify-between gap-1 pb-1">
        <button
          type="button"
          className={control}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0", collapsed && "-rotate-90")}
          />
          <span className="truncate">{activity}</span>
          <span className="tabular-nums">{ready.length}</span>
        </button>
        {working.length > 0 && (
          <button
            type="button"
            className={cn(control, "bg-sidebar-row-hover")}
            aria-expanded={workingExpanded}
            onClick={() => {
              if (collapsed) setCollapsed(false);
              setShowWorking(!workingExpanded);
            }}
          >
            <TopStatusIcon icon="working" className="size-3 text-info-foreground" />
            <span className="truncate">{workingLabel}</span>
            <span className="tabular-nums">{working.length}</span>
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3 shrink-0", !workingExpanded && "-rotate-90")}
            />
          </button>
        )}
      </div>
      {!collapsed && (
        <>
          {workingExpanded && (
            <div
              aria-label={workingLabel}
              role="group"
              className={cn(
                "min-h-0 overflow-y-auto overscroll-contain border-b border-sidebar-border [overflow-anchor:none]",
                ready.length > 0 && "max-h-[42%]",
              )}
            >
              {working.map(row)}
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]">
            {ready.length === 0 && !workingExpanded && (
              <p className="px-2 py-3 text-center text-xs text-sidebar-muted-foreground">
                {gt`All threads are working`}
              </p>
            )}
            {ready.slice(0, limit).map(row)}
            {ready.length > limit && (
              <button
                type="button"
                className={control}
                onClick={() => setLimit(limit + PAGE_SIZE)}
              >{gt`Show more`}</button>
            )}
          </div>
          <div
            ref={handleRef}
            onPointerDown={resize.onPointerDown}
            onPointerMove={resize.onPointerMove}
            onPointerUp={resize.onPointerUp}
            onPointerCancel={resize.onPointerCancel}
            onLostPointerCapture={resize.onLostPointerCapture}
            role="separator"
            aria-label={handleLabel}
            aria-orientation="horizontal"
            aria-valuemin={MIN_HEIGHT}
            aria-valuemax={MAX_HEIGHT}
            aria-valuenow={height}
            tabIndex={0}
            className="group flex h-3 shrink-0 cursor-row-resize touch-none items-center justify-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onDoubleClick={() => setHeight(DEFAULT_HEIGHT)}
            onKeyDown={(event) => {
              const next = {
                ArrowDown: height + 5,
                ArrowUp: height - 5,
                Home: MIN_HEIGHT,
                End: MAX_HEIGHT,
              }[event.key];
              if (typeof next !== "number") return;
              event.preventDefault();
              event.stopPropagation();
              setHeight(clampHeight(next));
            }}
          >
            <span className="h-px w-full bg-sidebar-border" />
            <span className="absolute h-1 w-8 rounded-full bg-sidebar-muted-foreground/40 group-hover:bg-sidebar-foreground/70" />
          </div>
        </>
      )}
    </section>
  );
}
