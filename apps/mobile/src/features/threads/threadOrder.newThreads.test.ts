import {
  activeThreadSortKey,
  sortActiveThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import { createThreadMovePlanner, type OrderRow } from "./threadOrder";

describe("createThreadMovePlanner new threads", () => {
  it("keeps a thread created later above one moved to the top", () => {
    const row = (id: string, createdAt: string): OrderRow => ({
      id: id as OrderRow["id"],
      environmentId: "env" as OrderRow["environmentId"],
      pinOrderKey: null,
      activeOrderKey: null,
      createdAt,
      unsettledAt: null,
      pinnedAt: null,
    });
    const a = row("a", "2026-11-20T10:30:00.000Z");
    const b = row("b", "2026-11-20T10:20:00.000Z");
    // The move happens at 10:35, before "new" is created.
    vi.useFakeTimers({ now: Date.parse("2026-11-20T10:35:00.000Z") });
    let plan;
    try {
      plan = createThreadMovePlanner({
        ordered: [a, b],
        section: "active",
        reorderableEnvironmentIds: new Set(["env" as EnvironmentId]),
      })("env:b", "up");
    } finally {
      vi.useRealTimers();
    }
    expect(plan).toHaveLength(1);
    const moved = { ...b, activeOrderKey: plan![0]!.orderKey };
    expect(activeThreadSortKey(moved) < activeThreadSortKey(a)).toBe(true);
    const created = row("new", "2026-11-20T10:40:00.000Z");
    expect(sortActiveThreadsByOrderKey([a, moved, created]).map((thread) => thread.id)).toEqual([
      "new",
      "b",
      "a",
    ]);
  });
});
