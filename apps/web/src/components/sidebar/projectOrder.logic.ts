import {
  deriveLogicalProjectKeyFromSettings,
  getProjectOrderKey,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";

import { legacyProjectCwdPreferenceKey } from "../../uiStateStore";
import { orderItemsByPreferredIds } from "../Sidebar.logic";

/**
 * Manual project order. Saved projects keep their saved order. A project whose group has no
 * saved member is new, so it leads, newest first, and every saved project shifts down.
 * Pass the grouping key so a project that joins an existing folder leaves that folder in place.
 */
export function orderProjectsByLocalOrder<
  TProject extends Pick<EnvironmentProject, "environmentId" | "workspaceRoot" | "createdAt">,
>(input: {
  readonly projects: readonly TProject[];
  readonly projectOrder: readonly string[];
  readonly groupKey?: ((project: TProject) => string) | undefined;
}): TProject[] {
  const preferenceIds = (project: TProject) => [
    getProjectOrderKey(project),
    legacyProjectCwdPreferenceKey(project.workspaceRoot),
  ];
  const ordered = orderItemsByPreferredIds({
    items: input.projects,
    preferredIds: input.projectOrder,
    getId: getProjectOrderKey,
    getPreferenceIds: preferenceIds,
  });
  const groupKey = input.groupKey ?? getProjectOrderKey;
  const saved = new Set(input.projectOrder);
  const savedGroups = new Set(
    ordered.filter((project) => preferenceIds(project).some((id) => saved.has(id))).map(groupKey),
  );
  const newestByGroup = new Map<string, number>();
  const firstIndexByGroup = new Map<string, number>();
  for (const [index, project] of ordered.entries()) {
    const group = groupKey(project);
    if (savedGroups.has(group)) continue;
    const createdAt = Date.parse(project.createdAt);
    newestByGroup.set(
      group,
      Math.max(newestByGroup.get(group) ?? 0, Number.isFinite(createdAt) ? createdAt : 0),
    );
    if (!firstIndexByGroup.has(group)) firstIndexByGroup.set(group, index);
  }
  if (newestByGroup.size === 0) return ordered;
  const fresh = ordered
    .filter((project) => newestByGroup.has(groupKey(project)))
    .toSorted((left, right) => {
      const leftGroup = groupKey(left);
      const rightGroup = groupKey(right);
      return (
        newestByGroup.get(rightGroup)! - newestByGroup.get(leftGroup)! ||
        firstIndexByGroup.get(leftGroup)! - firstIndexByGroup.get(rightGroup)!
      );
    });
  return [...fresh, ...ordered.filter((project) => !newestByGroup.has(groupKey(project)))];
}

export function orderProjectsByManualOrder<
  TProject extends Pick<EnvironmentProject, "environmentId" | "workspaceRoot" | "createdAt"> & {
    readonly sidebarOrderKey?: string | null | undefined;
  },
>(input: {
  readonly projects: readonly TProject[];
  readonly projectOrder: readonly string[];
  readonly groupKey?: ((project: TProject) => string) | undefined;
}): TProject[] {
  const ordered = orderProjectsByLocalOrder(input);
  const environments = new Set(input.projects.map((project) => project.environmentId));
  for (const environmentId of environments) {
    const projects = input.projects.filter((project) => project.environmentId === environmentId);
    // Missing fields identify older servers. Their local preferences still work.
    if (projects.some((project) => project.sidebarOrderKey === undefined)) continue;
    const projectOrder = projects
      .filter((project) => project.sidebarOrderKey != null)
      .toSorted((a, b) =>
        a.sidebarOrderKey! < b.sidebarOrderKey!
          ? -1
          : a.sidebarOrderKey! > b.sidebarOrderKey!
            ? 1
            : 0,
      )
      .map(getProjectOrderKey);
    const shared = orderProjectsByLocalOrder({ ...input, projects, projectOrder });
    let index = 0;
    for (let slot = 0; slot < ordered.length; slot++) {
      if (ordered[slot]!.environmentId === environmentId) ordered[slot] = shared[index++]!;
    }
  }
  return ordered;
}

// A server reorder replaces its full list. Only refill slots visible in this section.
export function replaceVisibleProjectOrder<
  T extends Pick<EnvironmentProject, "environmentId" | "workspaceRoot">,
>(current: readonly T[], visibleKeys: readonly string[], saved: readonly string[]): T[] {
  const visible = new Set(visibleKeys);
  const slots = current.filter((p) => visible.has(getProjectOrderKey(p)));
  const byKey = new Map(slots.map((p) => [getProjectOrderKey(p), p]));
  const ordered = saved.flatMap((key) => byKey.get(key) ?? []);
  if (ordered.length !== slots.length) return [...current];
  let index = 0;
  return current.map((project) =>
    byKey.has(getProjectOrderKey(project)) ? ordered[index++]! : project,
  );
}

/** The `sharedOrder` that puts projects where their server, or else this device, keeps them. */
export function sharedProjectOrder(
  settings: ProjectGroupingSettings | undefined,
  options?: { readonly groupScratchProjects?: boolean },
) {
  return (projects: readonly EnvironmentProject[], projectOrder: readonly string[]) =>
    orderProjectsByManualOrder<EnvironmentProject>({
      projects,
      projectOrder,
      groupKey:
        settings && ((project) => deriveLogicalProjectKeyFromSettings(project, settings, options)),
    });
}
