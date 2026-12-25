import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { legacyProjectCwdPreferenceKey } from "../../uiStateStore";
import { orderProjectsByManualOrder, replaceVisibleProjectOrder } from "./projectOrder.logic";

describe("orderProjectsByManualOrder", () => {
  const project = (environmentId: string, workspaceRoot: string, createdAt: string) => ({
    environmentId: EnvironmentId.make(environmentId),
    workspaceRoot,
    createdAt,
  });
  const keyOf = (item: ReturnType<typeof project>) => `${item.environmentId}:${item.workspaceRoot}`;
  const saved1 = project("local", "/work/saved-1", "2026-11-01T00:00:00.000Z");
  const saved2 = project("local", "/work/saved-2", "2026-11-02T00:00:00.000Z");
  const saved3 = project("local", "/work/saved-3", "2026-11-03T00:00:00.000Z");
  const added = project("local", "/work/added", "2026-11-20T00:00:00.000Z");
  const addedLater = project("local", "/work/added-later", "2026-11-21T00:00:00.000Z");
  const projectOrder = [saved3, saved1, saved2].map(keyOf);

  it("puts a project with no saved place first and shifts saved ones down in order", () => {
    // The server lists projects oldest first, so a new one arrives last.
    const ordered = orderProjectsByManualOrder({
      projects: [saved1, saved2, saved3, added],
      projectOrder,
    });
    expect(ordered.map(keyOf)).toEqual([added, saved3, saved1, saved2].map(keyOf));
    expect(
      orderProjectsByManualOrder({
        projects: [saved1, added, saved2, saved3, addedLater],
        projectOrder,
      }).map(keyOf),
    ).toEqual([addedLater, added, saved3, saved1, saved2].map(keyOf));
  });

  it("counts a legacy folder preference as a saved place", () => {
    expect(
      orderProjectsByManualOrder({
        projects: [saved1, saved2, added],
        projectOrder: [legacyProjectCwdPreferenceKey("/work/saved-2"), keyOf(saved1)],
      }).map(keyOf),
    ).toEqual([added, saved2, saved1].map(keyOf));
  });

  it("leaves a folder in place when a new project joins it", () => {
    const remoteCopy = project("remote", "/work/saved-1", "2026-11-22T00:00:00.000Z");
    const ordered = orderProjectsByManualOrder({
      projects: [saved1, saved2, saved3, added, remoteCopy],
      projectOrder,
      groupKey: (item) => item.workspaceRoot,
    });
    // Folders take the place of their first member, so saved-1's folder keeps its place.
    expect(ordered.map(keyOf)).toEqual([added, saved3, saved1, saved2, remoteCopy].map(keyOf));
    // Without the grouping key the copy counts as a new project of its own.
    expect(orderProjectsByManualOrder({ projects: [saved1, remoteCopy], projectOrder })[0]).toBe(
      remoteCopy,
    );
  });

  it("keeps the server positions of filtered projects when the local order was empty", () => {
    const projects = [saved1, saved2, saved3, added].map((p, i) => ({
      ...p,
      sidebarOrderKey: String(i),
    }));
    const current = orderProjectsByManualOrder({ projects, projectOrder: [] });
    const swapped = replaceVisibleProjectOrder(
      current,
      [keyOf(saved1), keyOf(added)],
      [keyOf(added), keyOf(saved1)],
    );
    expect(swapped.map(keyOf)).toEqual([added, saved2, saved3, saved1].map(keyOf));
    const legacy = [saved1, saved1, saved2];
    expect(
      replaceVisibleProjectOrder(
        legacy,
        [keyOf(saved1), keyOf(saved2)],
        [keyOf(saved2), keyOf(saved1)],
      ),
    ).toEqual(legacy);
  });

  it("lists every project newest first before any is arranged", () => {
    expect(
      orderProjectsByManualOrder({ projects: [saved1, added, saved2], projectOrder: [] }).map(
        keyOf,
      ),
    ).toEqual([added, saved2, saved1].map(keyOf));
  });
});
