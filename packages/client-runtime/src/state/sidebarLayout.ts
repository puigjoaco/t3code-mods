import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { subscribeSidebarLayout } from "../rpc/client.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentSubscriptionAtomFamily,
} from "./runtime.ts";

/** @public Integration seam for the web sidebar, which subscribes only in project-folder mode. */
export function createSidebarLayoutAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const layout = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:sidebar-layout",
    idleTtlMs: 0,
    subscribe: (_input: Record<string, never>, _environmentId: EnvironmentId) =>
      subscribeSidebarLayout(),
  });
  return {
    layout: (environmentId: EnvironmentId) => layout({ environmentId, input: {} }),
    apply: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sidebar-layout:apply",
      tag: WS_METHODS.sidebarLayoutApply,
      scheduler,
      concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
    }),
  };
}
