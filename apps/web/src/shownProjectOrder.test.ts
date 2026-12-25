import { expect, it } from "vite-plus/test";

import {
  legacyProjectCwdPreferenceKey,
  parsePersistedState,
  reorderProjects,
} from "./uiStateStore";

const saved = (...projectOrder: string[]) => parsePersistedState({ projectOrder });
const group = (workspaceRoot: string, ...environments: string[]) => ({
  memberProjects: environments.map((env) => ({
    physicalProjectKey: `${env}:${workspaceRoot}`,
    workspaceRoot,
  })),
});
const single = (key: string) => ({
  memberProjects: [{ physicalProjectKey: key, workspaceRoot: key }],
});

it("moves grouped project members together, above a project that is offline", () => {
  const groups = [group("a", "local", "remote"), group("b", "local"), group("c", "local")];
  expect(reorderProjects(saved("offline"), groups, 0, 2).projectOrder).toEqual([
    "local:b",
    "local:c",
    "local:a",
    "remote:a",
    "offline",
  ]);
});

it("saves projects shown first without a saved place where they were shown", () => {
  const state = saved("offline", "s1", "s2");
  const groups = ["new", "s1", "s2"].map(single);
  // A new project is listed above the saved ones.
  const reorder = (from: number, to: number) =>
    reorderProjects(state, groups, from, to).projectOrder;
  expect(reorder(2, 1)).toEqual(["offline", "new", "s2", "s1"]);
  expect(reorder(0, 1)).toEqual(["offline", "s1", "new", "s2"]);
  expect(reorder(2, 0)).toEqual(["offline", "s2", "new", "s1"]);
});

it("matches a legacy path to the remaining environment before moving the folder", () => {
  const state = saved("local:x", "offline", legacyProjectCwdPreferenceKey("x"), "local:y");
  const groups = [group("x", "local"), group("x", "remote"), group("y", "local")];
  expect(reorderProjects(state, groups, 0, 2).projectOrder).toEqual([
    "remote:x",
    "offline",
    "local:y",
    "local:x",
  ]);
});

it("keeps a hidden project's saved place when other projects move", () => {
  const state = saved("a", "offline-b", "c", "d");
  expect(reorderProjects(state, ["a", "c", "d"].map(single), 2, 1).projectOrder).toEqual([
    "a",
    "offline-b",
    "d",
    "c",
  ]);
});
