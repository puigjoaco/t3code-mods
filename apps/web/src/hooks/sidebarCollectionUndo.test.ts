import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { showThreadUndoNotice, useThreadUndoNotice } from "./showThreadUndoNotice";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

const undoable = (target: Parameters<typeof ThreadUndo.begin>[0], id: string) => ({
  claim: ThreadUndo.begin(target, id),
  undo: vi.fn(async () => AsyncResult.success(undefined)),
  failureTitle: "Restore failed",
});

it("offers a merged folder move once for all servers and keeps other actions separate", async () => {
  const unpinned = { action: "Unpinned" as const, ...undoable("pin", "env/thread") };
  showThreadUndoNotice(unpinned);
  const counts: number[] = [];
  const unsubscribe = useThreadUndoNotice.subscribe(({ notice }) => {
    if (notice?.action === "SidebarMoved") counts.push(notice.count);
  });
  const move = { action: "SidebarMoved" as const, batch: "one-drag" };
  const local = { ...move, ...undoable("sidebar-layout", "local") };
  const remote = { ...move, ...undoable("sidebar-layout", "remote") };
  showThreadUndoNotice(local, remote);
  unsubscribe();
  expect(counts).toEqual([2]);
  await useThreadUndoNotice.getState().notice?.undo();
  expect(local.undo).toHaveBeenCalledOnce();
  expect(remote.undo).toHaveBeenCalledOnce();
  expect(unpinned.undo).not.toHaveBeenCalled();
  expect(useThreadUndoNotice.getState().notice?.action).toBe("Unpinned");
});
