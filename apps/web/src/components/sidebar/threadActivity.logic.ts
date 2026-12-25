import {
  createInboxReturnTracker,
  sortWorkingThreadsBySend,
} from "@t3tools/client-runtime/state/thread-inbox";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { toSortableTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import * as DateTime from "effect/DateTime";

type TrackedThread = NonNullable<
  Parameters<ReturnType<typeof createInboxReturnTracker>["observe"]>[0]
>[number];

// Shells are immutable, so an unchanged row keeps its copy while others stream updates.
const unplacedThreads = new WeakMap<TrackedThread, TrackedThread>();

function withoutPlacement(thread: TrackedThread): TrackedThread {
  let unplaced = unplacedThreads.get(thread);
  if (unplaced === undefined) {
    unplaced = { ...thread, pinnedAt: null, activeOrderKey: null, activeOrderAt: null };
    unplacedThreads.set(thread, unplaced);
  }
  return unplaced;
}

/**
 * The inbox return tracker for the Activity pane, which ranks returns on their own: pinning or
 * moving a thread must not end its Working grace or its return. Keep one at module scope.
 */
export function createActivityReturnTracker() {
  const { subscribe, getSnapshot, observe } = createInboxReturnTracker();
  return {
    subscribe,
    getSnapshot,
    /** Pass the rendered `getSnapshot()` too, so a memoized caller observes again when it changes. */
    observe: (threads: readonly TrackedThread[], _snapshot?: number) =>
      observe(threads.map(withoutPlacement)),
  };
}

type ActivityThread = Parameters<typeof sortWorkingThreadsBySend>[0][number] &
  Pick<
    EnvironmentThreadShell,
    "unsettledAt" | "hasPendingApprovals" | "latestUserMessageAt" | "pendingUserInputAt"
  > & {
    source: Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest">;
  };

/** A second view of the same threads. Folder order, pins and group anchors never rank a return. */
export function threadActivity<T extends ActivityThread>(
  threads: readonly T[],
  observation: { isWorking: (thread: T) => boolean; returnedAt: (thread: T) => number | undefined },
) {
  const working: T[] = [];
  const ready: T[] = [];
  const times = new Map<T, number>();
  for (const thread of threads) {
    if (observation.isWorking(thread)) {
      working.push(thread);
      continue;
    }
    ready.push(thread);
    const approval = thread.hasPendingApprovals ? thread.source.pendingRuntimeRequest : null;
    const stamps = [
      thread.createdAt,
      thread.unsettledAt,
      thread.latestRun?.requestedAt,
      thread.latestRun?.completedAt,
      thread.latestUserMessageAt,
      thread.pendingUserInputAt,
    ].map((stamp) => toSortableTimestamp(stamp ?? undefined) ?? 0);
    times.set(
      thread,
      Math.max(
        ...stamps,
        approval
          ? DateTime.toEpochMillis(approval.createdAt)
          : (observation.returnedAt(thread) ?? 0),
      ),
    );
  }
  ready.sort(
    (left, right) =>
      times.get(right)! - times.get(left)! ||
      left.id.localeCompare(right.id) ||
      left.environmentId.localeCompare(right.environmentId),
  );
  return { ready, working: sortWorkingThreadsBySend(working), times };
}
