import { subscribeSidebarLayout } from "@t3tools/client-runtime/rpc";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { connectionAtomRuntime } from "../connection/runtime";

const scheduler = createAtomCommandScheduler();
const layout = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:sidebar-layout",
  idleTtlMs: 0,
  subscribe: (_input: Record<string, never>) => subscribeSidebarLayout(),
});

/** The server's project groups. The web sidebar subscribes only in project-folder mode. */
export const sidebarCollectionEnvironment = {
  layout: (environmentId: EnvironmentId) => layout({ environmentId, input: {} }),
  apply: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:sidebar-layout:apply",
    tag: WS_METHODS.sidebarLayoutApply,
    scheduler,
    concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
  }),
};
