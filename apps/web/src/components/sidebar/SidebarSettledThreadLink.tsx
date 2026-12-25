import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveSettledThreadTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import type { SidebarThreadSummary } from "../../types";
import { resolveSidebarRowAccessibility } from "../Sidebar.logic";
import { RelativeTimeLabel } from "./SidebarThreadRow";

/** A settled thread listed in a grouped project's folder. It only opens the thread. */
export function SidebarSettledThreadLink(props: {
  thread: SidebarThreadSummary;
  projectDisplayName: string;
  isActive: boolean;
  onOpen: (threadRef: ScopedThreadRef) => void;
}) {
  const { thread } = props;
  const accessibility = resolveSidebarRowAccessibility({
    title: thread.title,
    statusLabel: null,
    projectDisplayName: props.projectDisplayName,
    isActive: props.isActive,
  });
  return (
    <li className="list-none">
      <button
        type="button"
        data-testid="sidebar-folder-settled-link"
        aria-label={accessibility.label}
        aria-current={accessibility.current}
        onClick={() => props.onOpen(scopeThreadRef(thread.environmentId, thread.id))}
        className={cn(
          "flex h-9 w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-md px-2.5 ps-9 text-left text-secondary-label outline-none select-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.isActive && "bg-sidebar-row-active text-sidebar-foreground",
        )}
      >
        <span
          className="min-w-0 flex-1 truncate text-sm font-normal"
          dir={textDirection(thread.title)}
        >
          {thread.title}
        </span>
        <span className="shrink-0 text-xs tabular-nums">
          <RelativeTimeLabel timestamp={resolveSettledThreadTimestamp(thread)} />
        </span>
      </button>
    </li>
  );
}
