import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { orderProjectsByLocalOrder } from "../components/sidebar/projectOrder.logic";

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

export async function seedProjectOrder(input: {
  readonly ready: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly projectIds: readonly ProjectId[] | null;
  readonly attempts: Map<string, "pending" | "seeded">;
  readonly save: () => Promise<{ readonly _tag: string }>;
}) {
  const { environmentId, attempts } = input;
  if (
    !input.ready ||
    environmentId === null ||
    !input.projectIds?.length ||
    attempts.has(environmentId)
  )
    return;
  attempts.set(environmentId, "pending");
  try {
    const result = await input.save();
    if (result._tag === "Success") {
      attempts.set(environmentId, "seeded");
      return;
    }
  } catch {
    // Transport failures can reject; leave migration available for the next render or reconnect.
  }
  attempts.delete(environmentId);
}
