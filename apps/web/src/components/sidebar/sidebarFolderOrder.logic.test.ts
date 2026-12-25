import {
  activeThreadSortKey,
  sortActiveThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import { describe, expect, it, vi } from "vite-plus/test";
import { planSidebarThreadDrop } from "../Sidebar.logic";
import { resolveSidebarFolderDropTarget } from "./sidebarFolderOrder.logic";

describe("resolveSidebarFolderDropTarget", () => {
  // Folder A holds a1..a3 and folder B holds b1..b2, interleaved in the Active order.
  const activeOrder = ["a1", "b1", "a2", "b2", "a3"];
  const folderA = ["a1", "a2", "a3"];
  const drop = (activeKey: string, overKey: string, folderKeys = folderA) =>
    resolveSidebarFolderDropTarget({
      folderKeys,
      activeOrder,
      pinnedOrder: ["p1"],
      activeKey,
      overKey,
    });

  it("moves a thread next to its new folder neighbour and leaves other folders alone", () => {
    expect(drop("a3", "a1")).toEqual({
      section: "active",
      pinnedOrder: ["p1"],
      activeOrder: ["a3", "a1", "b1", "a2", "b2"],
      rows: ["a3", "a1", "b1", "a2", "b2"],
      group: null,
    });
    expect(drop("a1", "a3")?.activeOrder).toEqual(["b1", "a2", "b2", "a3", "a1"]);
    expect(drop("a1", "a2")?.activeOrder).toEqual(["b1", "a2", "b2", "a1", "a3"]);
  });

  it("refuses a drop on another folder's thread or on itself", () => {
    expect(drop("a1", "b1")).toBeNull();
    expect(drop("a1", "a1")).toBeNull();
    expect(drop("b1", "a1")).toBeNull();
  });

  it("plans one key write that keeps the new order within the folder", () => {
    // Unarranged rows carry implied keys, newest first.
    const activeKeysById = new Map(
      activeOrder.map((key, index) => [
        key,
        activeThreadSortKey({
          createdAt: new Date(Date.UTC(2026, 2, 9, 10 - index)).toISOString(),
        }),
      ]),
    );
    const target = drop("a3", "a1")!;
    const plan = planSidebarThreadDrop({
      activeKey: "a3",
      activeSection: "active",
      target,
      pinnedOrder: ["p1"],
      pinnedKeysById: new Map(),
      activeOrder,
      activeKeysById,
      reorderableKeys: new Set(activeOrder),
    });
    expect(plan.kind).toBe("move-active");
    if (plan.kind !== "move-active") return;
    expect(plan.unpin || plan.unsettle || plan.unsnooze).toBe(false);
    expect(plan.assignments).toHaveLength(1);
    expect(plan.assignments[0]!.id).toBe("a3");
    expect(plan.assignments[0]!.orderKey < activeKeysById.get("a1")!).toBe(true);
  });

  it("keeps a new thread above one dragged to the top of its folder", () => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-03-09T10:30:00.000Z"));
    const rows = activeOrder.map((key, index) => ({
      id: key,
      createdAt: new Date(Date.UTC(2026, 2, 9, 10 - index)).toISOString(),
      activeOrderKey: null as string | null,
    }));
    const plan = planSidebarThreadDrop({
      activeKey: "a3",
      activeSection: "active",
      target: drop("a3", "a1")!,
      pinnedOrder: ["p1"],
      pinnedKeysById: new Map(),
      activeOrder,
      activeKeysById: new Map(rows.map((row) => [row.id, activeThreadSortKey(row)])),
      reorderableKeys: new Set(activeOrder),
    });
    expect(plan.kind).toBe("move-active");
    if (plan.kind !== "move-active") return;
    const keys = new Map(plan.assignments.map(({ id, orderKey }) => [id, orderKey]));
    const moved = rows.map((row) => ({ ...row, activeOrderKey: keys.get(row.id) ?? null }));
    const created = { id: "a-new", createdAt: "2026-03-09T11:00:00.000Z", activeOrderKey: null };
    expect(
      sortActiveThreadsByOrderKey([...moved, created])
        .map((row) => row.id)
        .filter((id) => id.startsWith("a")),
    ).toEqual(["a-new", "a3", "a1", "a2"]);
  });
});

describe("new threads above dropped ones", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 10, 20, 10, minute)).toISOString();
  type Row = { id: string; createdAt: string; activeOrderKey?: string | null };
  const sortedIds = (rows: readonly Row[]) =>
    sortActiveThreadsByOrderKey(rows).map((row) => row.id);
  const plan = (
    rows: readonly Row[],
    activeKey: string,
    activeOrder: readonly string[],
    activeSection: "active" | "pinned" = "active",
  ) =>
    planSidebarThreadDrop({
      activeKey,
      activeSection,
      target: { section: "active", pinnedOrder: [], activeOrder },
      pinnedOrder: activeSection === "pinned" ? [activeKey] : [],
      pinnedKeysById: new Map(),
      activeOrder: sortedIds(
        rows.filter((row) => activeSection === "active" || row.id !== activeKey),
      ),
      activeKeysById: new Map(rows.map((row) => [row.id, activeThreadSortKey(row)])),
      reorderableKeys: new Set(rows.map((row) => row.id)),
    });
  const apply = (rows: readonly Row[], result: ReturnType<typeof planSidebarThreadDrop>) => {
    expect(result.kind).toBe("move-active");
    if (result.kind !== "move-active") return rows;
    const keys = new Map(result.assignments.map(({ id, orderKey }) => [id, orderKey]));
    return rows.map((row) =>
      keys.has(row.id) ? { ...row, activeOrderKey: keys.get(row.id)! } : row,
    );
  };
  const a = { id: "a", createdAt: at(30) };
  const b = { id: "b", createdAt: at(20) };
  const created = { id: "new", createdAt: at(40) };

  it("keeps a new Active thread above one unpinned onto the top", () => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(Date.parse(at(35)));
    const pinned = { id: "p", createdAt: at(0) };
    const moved = apply([a, b, pinned], plan([a, b, pinned], "p", ["p", "a", "b"], "pinned"));
    expect(sortedIds([...moved, created])).toEqual(["new", "p", "a", "b"]);
  });
});
