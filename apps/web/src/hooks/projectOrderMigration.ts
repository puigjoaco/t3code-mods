import type { EnvironmentId } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { orderProjectsByLocalOrder } from "../components/Sidebar.logic";

export function projectOrderMigration(input: {
  readonly hasDesktopBridge: boolean;
  readonly localEnvironmentEnabled: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly projects: readonly EnvironmentProject[];
  readonly projectOrder: readonly string[];
  readonly groupKey?: ((project: EnvironmentProject) => string) | undefined;
}) {
  if (
    !input.hasDesktopBridge ||
    !input.localEnvironmentEnabled ||
    input.environmentId === null ||
    input.environmentId !== input.primaryEnvironmentId ||
    input.projectOrder.length === 0
  )
    return null;
  const projects = input.projects.filter(
    (project) => project.environmentId === input.environmentId,
  );
  if (projects.length === 0 || projects.some((project) => project.sidebarOrderKey !== null))
    return null;
  return orderProjectsByLocalOrder({
    projects,
    projectOrder: input.projectOrder,
    groupKey: input.groupKey,
  }).map((project) => project.id);
}
