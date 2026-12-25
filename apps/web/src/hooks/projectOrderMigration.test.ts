import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { getProjectOrderKey } from "@t3tools/client-runtime/state/project-grouping";
import { orderProjectsByManualOrder } from "../components/sidebar/projectOrder.logic";
import { projectOrderMigration, seedProjectOrder } from "./projectOrderMigration";

const local = EnvironmentId.make("local"),
  remote = EnvironmentId.make("remote");
const project = (
  id: string,
  environmentId = local,
  sidebarOrderKey: string | null | undefined = null,
) =>
  ({
    id: ProjectId.make(id),
    environmentId,
    title: id,
    workspaceRoot: `/repo/${id}`,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-11-26T00:00:00Z",
    updatedAt: "2026-11-26T00:00:00Z",
    ...(sidebarOrderKey === undefined ? {} : { sidebarOrderKey }),
  }) satisfies EnvironmentProject;
const a = project("a"),
  b = project("b");
const saved = [getProjectOrderKey(b), getProjectOrderKey(a)];
const input = {
  hasDesktopBridge: true,
  localEnvironmentEnabled: true,
  environmentId: local,
  primaryEnvironmentId: local,
  projects: [a, b],
  projectOrder: saved,
};

describe("shared project order", () => {
  it("waits for authorization and connection, then retries a failed seed without concurrent saves", async () => {
    const attempts = new Map<string, "pending" | "seeded">();
    let calls = 0;
    let finish!: (result: { _tag: string }) => void;
    const save = () => {
      calls++;
      return new Promise<{ _tag: string }>((resolve) => {
        finish = resolve;
      });
    };
    const seed = (ready = true) =>
      seedProjectOrder({
        ready,
        environmentId: local,
        projectIds: [b.id, a.id],
        attempts,
        save,
      });
    await seed(false);
    expect(calls).toBe(0);
    const failed = seed();
    await seed();
    expect(calls).toBe(1);
    expect(attempts.get(local)).toBe("pending");
    finish({ _tag: "Failure" });
    await failed;
    expect(attempts.has(local)).toBe(false);
    const retried = seed();
    await seed();
    expect(calls).toBe(2);
    finish({ _tag: "Success" });
    await retried;
    expect(attempts.get(local)).toBe("seeded");
    await seed();
    expect(calls).toBe(2);
  });
  it("migrates only the enabled local primary desktop and preserves both saved formats", () => {
    expect(projectOrderMigration(input)).toEqual([b.id, a.id]);
    expect(
      projectOrderMigration({
        ...input,
        projectOrder: ["legacy-project-cwd:/repo/b", "legacy-project-cwd:/repo/a"],
      }),
    ).toEqual([b.id, a.id]);
    for (const change of [
      { hasDesktopBridge: false },
      { localEnvironmentEnabled: false },
      { environmentId: remote },
      { primaryEnvironmentId: null },
      { projectOrder: [] },
      { projects: [{ ...a, sidebarOrderKey: "0" }, b] },
      { projects: [{ ...project("a"), sidebarOrderKey: undefined }] },
    ]) {
      expect(projectOrderMigration({ ...input, ...change })).toBeNull();
    }
  });
  it("uses the server order despite stale local preferences and puts new groups first", () => {
    const projects = [
      { ...a, sidebarOrderKey: "1" },
      { ...b, sidebarOrderKey: "0" },
      { ...project("new"), createdAt: "2026-11-27T00:00:00Z" },
    ];
    expect(
      orderProjectsByManualOrder({
        projects,
        projectOrder: [getProjectOrderKey(a), getProjectOrderKey(b)],
      }).map((p) => p.id),
    ).toEqual(["new", "b", "a"]);
    const moved = projects.map((p) => ({
      ...p,
      sidebarOrderKey: p.id === "a" ? "0" : p.id === "b" ? "1" : null,
    }));
    expect(
      orderProjectsByManualOrder({ projects: moved, projectOrder: saved }).map((p) => p.id),
    ).toEqual(["new", "a", "b"]);
  });
  it("keeps each environment independent and honors legacy servers", () => {
    const oldA = { ...project("old-a", remote), sidebarOrderKey: undefined },
      oldB = { ...project("old-b", remote), sidebarOrderKey: undefined };
    expect(
      orderProjectsByManualOrder({
        projects: [{ ...a, sidebarOrderKey: "1" }, oldA, { ...b, sidebarOrderKey: "0" }, oldB],
        projectOrder: [getProjectOrderKey(oldB), getProjectOrderKey(oldA)],
      })
        .filter((p) => p.environmentId === local)
        .map((p) => p.id),
    ).toEqual(["b", "a"]);
    expect(
      orderProjectsByManualOrder({
        projects: [oldA, oldB],
        projectOrder: [getProjectOrderKey(oldB), getProjectOrderKey(oldA)],
      }).map((p) => p.id),
    ).toEqual(["old-b", "old-a"]);
  });
});
