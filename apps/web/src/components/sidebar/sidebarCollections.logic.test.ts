import {
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  type SidebarLayout,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { Project } from "../../types";
import {
  buildSidebarProjectSnapshots,
  getSidebarProjectSettingsKey,
  sidebarProjectFolderKey,
} from "../../sidebarProjectGrouping";
import { m } from "../../i18n/messages";
import { resolveProjectExpanded } from "../../uiStateStore";
import { groupSidebarThreadsByProject, sidebarFolderExpansionKeys } from "../Sidebar.logic";
import {
  collectionDropOperations,
  collectionDropPlans,
  collectionNameConflict,
  collectionPaths,
  collectionRailRuns,
  collectionRailCaptionFlow,
  collectionRailCaptionPlan,
  collectionProjectFolders,
  collectionThreadSummary,
  collectionTree,
  folderCollection,
  optimisticCollectionLayout,
  validCollectionParent,
} from "./sidebarCollections.logic";

const environmentId = EnvironmentId.make("local");
const remoteId = EnvironmentId.make("remote");
const settings = {
  sidebarProjectGroupingMode: "repository" as const,
  sidebarProjectGroupingOverrides: {},
};
const repositoryIdentity = {
  canonicalKey: "github.com/test/repo",
  locator: {
    source: "git-remote" as const,
    remoteName: "origin",
    remoteUrl: "https://github.com/test/repo.git",
  },
  provider: SourceControlProviderKind.make("github"),
  owner: "test",
  name: "repo",
  displayName: "repo",
};

function project(id: string, overrides: Partial<Project> = {}): Project {
  return {
    environmentId,
    id: ProjectId.make(id),
    title: id,
    workspaceRoot: `/work/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}
function layout(): {
  revision: number;
  groups: SidebarLayout["groups"];
  placements: SidebarLayout["placements"];
} {
  return {
    revision: 3,
    groups: [
      { id: "legal", name: "Legal", parentId: null, orderKey: "1" },
      { id: "active", name: "Active", parentId: "legal", orderKey: "1" },
      { id: "inactive", name: "Inactive", parentId: "legal", orderKey: "2" },
      { id: "clients", name: "Clients", parentId: null, orderKey: "2" },
    ],
    placements: [],
  };
}
const snapshots = (projects: readonly Project[]) =>
  buildSidebarProjectSnapshots({
    projects,
    settings,
    primaryEnvironmentId: environmentId,
    resolveEnvironmentLabel: () => null,
  });
function folders(projects: readonly Project[], sidebarLayout: SidebarLayout | null) {
  return collectionProjectFolders({
    projects,
    groups: snapshots(projects),
    layouts: new Map([[environmentId, sidebarLayout]]),
    settings,
    primaryEnvironmentId: environmentId,
    resolveEnvironmentLabel: () => null,
    resolve: m,
  });
}

describe("sidebar collection placement", () => {
  it.each(["unanchored loose move", "anchored group reorder"])(
    "keeps the loose area's activity order during an %s",
    (operation) => {
      const projects = [
        project("active", { sidebarOrderKey: "z" }),
        project("older", { sidebarOrderKey: "a" }),
        project("grouped-first", { sidebarOrderKey: "b" }),
        project("grouped-last", { sidebarOrderKey: "c" }),
      ];
      const initial = layout();
      initial.placements = projects.slice(2).map((entry) => ({
        projectId: entry.id,
        groupId: "legal",
      }));
      const entries = collectionProjectFolders({
        projects,
        groups: snapshots(projects),
        layouts: new Map([[environmentId, initial]]),
        settings,
        primaryEnvironmentId: environmentId,
        resolveEnvironmentLabel: () => null,
        resolve: m,
        pendingOperations: new Map([
          [
            environmentId,
            [
              operation === "unanchored loose move"
                ? { type: "placeProject", projectId: projects[0]!.id, groupId: null }
                : {
                    type: "placeProject",
                    projectId: projects[3]!.id,
                    groupId: "legal",
                    beforeId: projects[2]!.id,
                  },
            ],
          ],
        ]),
      });
      expect(entries.slice(0, 2).map((entry) => entry.id)).toEqual(
        projects.slice(0, 2).map((entry) => entry.id),
      );
      if (operation === "anchored group reorder")
        expect(entries.slice(2).map((entry) => entry.id)).toEqual([
          projects[3]!.id,
          projects[2]!.id,
        ]);
    },
  );
  it("orders groups by their stored sibling order, with projects before subgroups", () => {
    const initial = layout();
    const member = project("member");
    initial.placements = [{ projectId: member.id, groupId: "legal" }];
    const entries = folders([member], initial).map((group) => ({ group }));
    const tree = collectionTree(entries, new Map([[environmentId, initial]]));
    expect(tree.collections.map((node) => node.collection.id)).toEqual(["legal", "clients"]);
    expect(tree.collections[0]?.folders.map((entry) => entry.group.id)).toEqual([member.id]);
    expect(tree.collections[0]?.children.map((node) => node.collection.id)).toEqual([
      "active",
      "inactive",
    ]);
    expect(collectionPaths(initial).map((entry) => entry.path)).toEqual([
      "Legal",
      "Legal › Active",
      "Legal › Inactive",
      "Clients",
    ]);
  });

  it("keeps idle collection members while loose projects retain active-thread filtering", () => {
    const initial = layout();
    const idle = project("idle");
    initial.placements = [{ projectId: idle.id, groupId: "active" }];
    const layouts = new Map([[environmentId, initial]]);
    const shown = groupSidebarThreadsByProject(
      folders([idle, project("loose")], initial),
      [],
      (entry) => folderCollection(entry, layouts) !== null,
    );
    expect(shown.map((entry) => entry.group.id)).toEqual([idle.id]);
  });

  it("hides archived members without removing their stored membership", () => {
    const initial = layout();
    const archived = project("archived", { archivedAt: "2026-12-02T00:00:00.000Z" });
    initial.placements = [{ projectId: archived.id, groupId: "active" }];
    expect(folders([archived], initial)).toEqual([]);
    expect(initial.placements[0]?.groupId).toBe("active");
    expect(folders([{ ...archived, archivedAt: null }], initial)[0]?.id).toBe(archived.id);
  });

  it("lifts a pinned member and restores it to its group when unpinned", () => {
    const initial = layout();
    const pinned = project("pinned", { pinnedAt: "2026-12-02T00:00:00.000Z" });
    initial.placements = [{ projectId: pinned.id, groupId: "legal" }];
    const layouts = new Map([[environmentId, initial]]);
    expect(folderCollection(folders([pinned], initial)[0]!, layouts)).toBeNull();
    expect(
      folderCollection(folders([{ ...pinned, pinnedAt: null }], initial)[0]!, layouts)?.id,
    ).toBe("legal");
  });

  it("applies membership before repository merging, preserving merged member references", () => {
    const initial = layout();
    const projects = [
      project("a", { repositoryIdentity }),
      project("b", { repositoryIdentity }),
      project("c", { repositoryIdentity }),
    ];
    initial.placements = [
      { projectId: projects[0]!.id, groupId: "legal" },
      { projectId: projects[1]!.id, groupId: "legal" },
      { projectId: projects[2]!.id, groupId: "active" },
    ];
    const entries = folders(projects.toReversed(), initial);
    expect(entries).toHaveLength(2);
    const logicalProjectKey = snapshots(projects)[0]!.projectKey;
    expect(entries.map((entry) => entry.projectKey)).toEqual([
      logicalProjectKey,
      logicalProjectKey,
    ]);
    expect(entries.map((entry) => getSidebarProjectSettingsKey(entry, settings, projects))).toEqual(
      [logicalProjectKey, logicalProjectKey],
    );
    expect(entries.map((entry) => entry.memberProjectRefs.map((ref) => ref.projectId))).toEqual([
      [projects[0]!.id, projects[1]!.id],
      [projects[2]!.id],
    ]);
    const folderKeys = entries.map(sidebarProjectFolderKey);
    expect(new Set(folderKeys).size).toBe(2);
    expect(entries.map((entry) => sidebarFolderExpansionKeys(entry)[0])).toEqual(folderKeys);
    const expandedByKey = Object.fromEntries(
      sidebarFolderExpansionKeys(entries[0]!).map((key) => [key, false]),
    );
    expect(
      entries.map((entry) =>
        resolveProjectExpanded(expandedByKey, sidebarFolderExpansionKeys(entry)),
      ),
    ).toEqual([false, true]);
    expect(
      collectionDropOperations({
        source: { kind: "folder", folder: entries[1]! },
        target: { kind: "folder", folder: entries[0]! },
        layouts: new Map([[environmentId, initial]]),
        after: false,
      })?.operations,
    ).toEqual([
      {
        type: "placeProject",
        projectId: projects[2]!.id,
        groupId: "legal",
        beforeId: projects[0]!.id,
      },
    ]);
  });

  it("keeps manual order inside groups regardless of the source's activity order", () => {
    const initial = layout();
    const projects = [
      project("last", { sidebarOrderKey: "z" }),
      project("first", { sidebarOrderKey: "a" }),
    ];
    initial.placements = projects.map((entry) => ({ projectId: entry.id, groupId: "legal" }));
    expect(folders(projects, initial).map((entry) => entry.id)).toEqual([
      projects[1]!.id,
      projects[0]!.id,
    ]);
  });

  it("counts nested threads once, excluding unrelated projects and environments", () => {
    const initial = layout();
    const projects = [project("one"), project("two")];
    initial.placements = [
      { projectId: projects[0]!.id, groupId: "legal" },
      { projectId: projects[1]!.id, groupId: "active" },
    ];
    const node = collectionTree(
      folders(projects, initial).map((group) => ({ group })),
      new Map([[environmentId, initial]]),
    ).collections[0]!;
    const one = { environmentId, projectId: projects[0]!.id, id: "one" };
    const two = { environmentId, projectId: projects[1]!.id, id: "two" };
    expect(
      collectionThreadSummary(node, [
        one,
        one,
        two,
        { ...two, environmentId: remoteId },
        { ...one, projectId: ProjectId.make("elsewhere") },
      ]),
    ).toEqual([one, two]);
  });

  it("leaves older-server folders and repository keys unchanged", () => {
    const projects = [project("one")];
    expect(folders(projects, null)).toEqual(snapshots(projects));
    expect(
      collectionTree(
        folders(projects, null).map((group) => ({ group })),
        new Map([[environmentId, null]]),
      ).collections,
    ).toEqual([]);
  });
});

describe("collection drag and optimistic operations", () => {
  it("reorders a folder shared across servers relative to a neighbor on each server", () => {
    const entries = snapshots([
      project("a", { repositoryIdentity }),
      project("remote-a", { repositoryIdentity, environmentId: remoteId }),
      project("b", {
        repositoryIdentity: { ...repositoryIdentity, canonicalKey: "github.com/test/other" },
      }),
      project("remote-b", {
        repositoryIdentity: { ...repositoryIdentity, canonicalKey: "github.com/test/other" },
        environmentId: remoteId,
      }),
    ]);
    const plans = collectionDropPlans({
      source: { kind: "folder", folder: entries[0]! },
      target: { kind: "folder", folder: entries[1]! },
      layouts: new Map([
        [environmentId, layout()],
        [remoteId, layout()],
      ]),
      after: false,
    });
    expect(plans).toEqual([
      {
        environmentId,
        operations: [
          {
            type: "placeProject",
            projectId: ProjectId.make("a"),
            groupId: null,
            beforeId: ProjectId.make("b"),
          },
        ],
      },
      {
        environmentId: remoteId,
        operations: [
          {
            type: "placeProject",
            projectId: ProjectId.make("remote-a"),
            groupId: null,
            beforeId: ProjectId.make("remote-b"),
          },
        ],
      },
    ]);
  });

  it("distinguishes a sibling edge reorder from nesting on its title", () => {
    const initial = layout();
    const layouts = new Map([[environmentId, initial]]);
    const source = { kind: "collection" as const, environmentId, id: "clients" };
    const target = { kind: "collection" as const, environmentId, id: "legal" };
    expect(collectionDropOperations({ source, target, layouts, after: false })?.operations).toEqual(
      [{ type: "moveGroup", id: "clients", parentId: null, beforeId: "legal" }],
    );
    expect(
      collectionDropOperations({ source, target, layouts, after: false, nest: true })?.operations,
    ).toEqual([{ type: "moveGroup", id: "clients", parentId: "legal" }]);
    expect(
      collectionDropOperations({
        source: { ...source, id: "legal" },
        target: { ...target, id: "clients" },
        layouts,
        after: false,
        nest: true,
      }),
    ).toBeNull();
  });
  it("rejects depth three, cycles and parents with children becoming subgroups", () => {
    const initial = layout();
    expect(validCollectionParent(initial, "legal", "clients")).toBe(false);
    expect(validCollectionParent(initial, "active", "inactive")).toBe(false);
    expect(validCollectionParent(initial, "active", "active")).toBe(false);
    expect(validCollectionParent(initial, "active", "clients")).toBe(true);
    expect(validCollectionParent(initial, "active", null)).toBe(true);
  });

  it("matches normalized names among siblings only", () => {
    const initial = {
      ...layout(),
      groups: [...layout().groups, { id: "accent", name: "Café", parentId: null, orderKey: "3" }],
    };
    expect(collectionNameConflict(initial, null, " CAFÉ ")).toBe(true);
    expect(collectionNameConflict(initial, null, "Cafe\u0301")).toBe(true);
    expect(collectionNameConflict(initial, "legal", "Café")).toBe(false);
    expect(collectionNameConflict(initial, null, "Café", "accent")).toBe(false);
  });

  it("moves every merged checkout on the target server and rejects pinned/archived sources", () => {
    const initial = layout();
    const merged = snapshots([
      project("a", { repositoryIdentity }),
      project("b", { repositoryIdentity }),
      project("remote", { repositoryIdentity, environmentId: remoteId }),
    ])[0]!;
    const target = { kind: "collection" as const, environmentId, id: "active" };
    const layouts = new Map([[environmentId, initial]]);
    const plan = collectionDropOperations({
      source: { kind: "folder", folder: merged },
      target,
      layouts,
      after: false,
    });
    expect(plan?.operations).toEqual([
      { type: "placeProject", projectId: ProjectId.make("a"), groupId: "active" },
      { type: "placeProject", projectId: ProjectId.make("b"), groupId: "active" },
    ]);
    for (const folder of [
      { ...merged, pinned: true },
      { ...merged, archived: true },
    ]) {
      expect(
        collectionDropOperations({
          source: { kind: "folder", folder },
          target,
          layouts,
          after: false,
        }),
      ).toBeNull();
    }
    expect(
      collectionDropOperations({
        source: { kind: "folder", folder: merged },
        target: { ...target, environmentId: EnvironmentId.make("other") },
        layouts,
        after: false,
      }),
    ).toBeNull();
  });

  it("uses relative project neighbors so hidden siblings stay in server order", () => {
    const initial = layout();
    const projects = [project("a"), project("b")];
    initial.placements = projects.map((entry) => ({ projectId: entry.id, groupId: "legal" }));
    const entries = folders(projects, initial);
    expect(
      collectionDropOperations({
        source: { kind: "folder", folder: entries[1]! },
        target: { kind: "folder", folder: entries[0]! },
        layouts: new Map([[environmentId, initial]]),
        after: false,
      })?.operations,
    ).toEqual([
      {
        type: "placeProject",
        projectId: projects[1]!.id,
        groupId: "legal",
        beforeId: projects[0]!.id,
      },
    ]);
  });

  it("accepts the empty loose target and subgroup moves across parents or to the root", () => {
    const initial = layout();
    const member = project("member");
    initial.placements = [{ projectId: member.id, groupId: "active" }];
    const layouts = new Map([[environmentId, initial]]);
    expect(
      collectionDropOperations({
        source: { kind: "folder", folder: folders([member], initial)[0]! },
        target: { kind: "collection", environmentId, id: null },
        layouts,
        after: false,
      })?.operations,
    ).toEqual([{ type: "placeProject", projectId: member.id, groupId: null }]);
    expect(
      collectionDropOperations({
        source: { kind: "collection", environmentId, id: "active" },
        target: { kind: "collection", environmentId, id: "clients" },
        layouts,
        after: false,
        nest: true,
      })?.operations,
    ).toEqual([{ type: "moveGroup", id: "active", parentId: "clients" }]);
    expect(
      collectionDropOperations({
        source: { kind: "collection", environmentId, id: "active" },
        target: { kind: "collection", environmentId, id: "clients" },
        layouts,
        after: true,
      })?.operations,
    ).toEqual([{ type: "moveGroup", id: "active", parentId: null, afterId: "clients" }]);
    expect(
      collectionDropOperations({
        source: { kind: "collection", environmentId, id: "active" },
        target: { kind: "collection", environmentId, id: null },
        layouts,
        after: false,
      })?.operations,
    ).toEqual([{ type: "moveGroup", id: "active", parentId: null }]);
  });

  it("promotes direct contents in order when deleting and applies an inverse without mutating the input", () => {
    const initial = layout();
    const projectId = ProjectId.make("member");
    initial.placements = [{ projectId, groupId: "legal" }];
    const deleted = optimisticCollectionLayout(initial, [{ type: "deleteGroup", id: "legal" }]);
    expect(collectionPaths(deleted).map((entry) => entry.id)).toEqual([
      "active",
      "inactive",
      "clients",
    ]);
    expect(deleted.placements).toEqual([{ projectId, groupId: null }]);
    expect(initial.groups).toHaveLength(4);
    const restored = optimisticCollectionLayout(deleted, [
      { type: "createGroup", id: "legal", name: "Legal", parentId: null, beforeId: "active" },
      { type: "moveGroup", id: "active", parentId: "legal" },
      { type: "moveGroup", id: "inactive", parentId: "legal" },
      { type: "placeProject", projectId, groupId: "legal" },
    ]);
    expect(collectionPaths(restored).map((entry) => entry.path)).toEqual(
      collectionPaths(initial).map((entry) => entry.path),
    );
  });
});

describe("rail caption boundaries", () => {
  it("flows adjacent labels past short segments and clips only at the list end", () => {
    expect(
      collectionRailCaptionFlow(
        [
          { top: 100, height: 120 },
          { top: 150, height: 30 },
        ],
        400,
      ),
    ).toEqual([
      { top: 100, height: 120 },
      { top: 224, height: 30 },
    ]);
    expect(
      collectionRailCaptionFlow(
        [
          { top: 100, height: 120 },
          { top: 150, height: 30 },
        ],
        180,
      ),
    ).toEqual([
      { top: 100, height: 56 },
      { top: 160, height: 16 },
    ]);
  });
  it("reserves a reachable label for every later group in a dense rail", () => {
    const positions = collectionRailCaptionFlow(
      [
        { top: 12, height: 200 },
        { top: 53, height: 200 },
        { top: 94, height: 200 },
      ],
      400,
    );
    expect(positions.every((position) => position.height >= 16)).toBe(true);
    expect(positions.at(-1)!.top + positions.at(-1)!.height).toBeLessThanOrEqual(396);
  });
  it("shares one boundary for consecutive collapsed groups and preserves an ending run", () => {
    const nodes = ["closed-one", "closed-two", "open-one", "open-two", "closed-three"];
    expect(collectionRailRuns(nodes, (node) => node.startsWith("open"))).toEqual([
      { collapsed: ["closed-one", "closed-two"], open: "open-one" },
      { collapsed: [], open: "open-two" },
      { collapsed: ["closed-three"], open: null },
    ]);
    expect(collectionRailRuns([], () => true)).toEqual([]);
  });
  it("folds all collapsed groups before shortening an open path, then prefers its leaf", () => {
    expect(collectionRailCaptionPlan([80, 90], [60], 240)).toEqual({
      mode: "all",
      leafOnly: false,
    });
    expect(collectionRailCaptionPlan([80, 90, 100], [60], 180)).toEqual({
      mode: "first",
      leafOnly: false,
    });
    expect(collectionRailCaptionPlan([100, 90], [70, 60], 210)).toEqual({
      mode: "none",
      leafOnly: false,
    });
    expect(collectionRailCaptionPlan([100, 90], [130, 80], 210)).toEqual({
      mode: "none",
      leafOnly: true,
    });
    expect(collectionRailCaptionPlan([300], [80], 160)).toEqual({ mode: "none", leafOnly: false });
  });
});
