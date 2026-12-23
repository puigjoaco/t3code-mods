import { createSidebarLayoutAtoms } from "@t3tools/client-runtime/state/sidebar-layout";
import { runAtomCommand, type AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type SidebarLayout,
  type SidebarLayoutApplyResult,
  type SidebarLayoutOperation,
  SidebarLayoutError,
} from "@t3tools/contracts/sidebarLayout";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { connectionAtomRuntime } from "../connection/runtime";
import { optimisticCollectionLayout } from "../components/sidebar/sidebarCollections.logic";
import { randomUUID } from "../lib/utils";

export const sidebarCollectionEnvironment = createSidebarLayoutAtoms(connectionAtomRuntime);

interface PendingCollectionAction {
  requestId: string;
  operations: readonly SidebarLayoutOperation[];
}
interface CollectionOptimism {
  confirmed: SidebarLayout | null;
  pending: readonly PendingCollectionAction[];
}
const collectionOptimism = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<CollectionOptimism>({ confirmed: null, pending: [] }),
);

export const sidebarCollectionState = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const remote = AsyncResult.getOrElse(
      get(sidebarCollectionEnvironment.layout(environmentId)),
      () => null,
    );
    const optimistic = get(collectionOptimism(environmentId));
    if (remote === null)
      return { layout: null, operations: [] as readonly SidebarLayoutOperation[] };
    const base =
      optimistic.confirmed && optimistic.confirmed.revision > remote.revision
        ? optimistic.confirmed
        : remote;
    return {
      layout: optimistic.pending.reduce(
        (layout, action) => optimisticCollectionLayout(layout, action.operations),
        base,
      ),
      operations: optimistic.pending.flatMap((action) => action.operations),
    };
  }),
);

const queues = new WeakMap<AtomRegistry.AtomRegistry, Map<EnvironmentId, Promise<unknown>>>();

function latestCollectionLayout(registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) {
  const remote = AsyncResult.getOrElse(
    registry.get(sidebarCollectionEnvironment.layout(environmentId)),
    () => null,
  );
  const confirmed = registry.get(collectionOptimism(environmentId)).confirmed;
  return remote && confirmed && confirmed.revision > remote.revision ? confirmed : remote;
}

export function applySidebarCollectionAction(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  operations: readonly SidebarLayoutOperation[],
  expectedRevision?: number,
): Promise<AtomCommandResult<SidebarLayoutApplyResult, unknown>> {
  const requestId = randomUUID();
  const state = collectionOptimism(environmentId);
  if (
    expectedRevision !== undefined &&
    (latestCollectionLayout(registry, environmentId)?.revision !== expectedRevision ||
      registry.get(state).pending.length > 0)
  ) {
    return Promise.resolve(
      AsyncResult.failure(
        Cause.fail(
          new SidebarLayoutError({
            code: "revision_conflict",
            message: "The sidebar has changed. This action can no longer be undone.",
          }),
        ),
      ),
    );
  }
  registry.set(state, {
    ...registry.get(state),
    pending: [...registry.get(state).pending, { requestId, operations }],
  });
  let queue = queues.get(registry);
  if (!queue) {
    queue = new Map();
    queues.set(registry, queue);
  }
  const run = async (): Promise<AtomCommandResult<SidebarLayoutApplyResult, unknown>> => {
    const current = latestCollectionLayout(registry, environmentId);
    const result: AtomCommandResult<SidebarLayoutApplyResult, unknown> =
      current === null || (expectedRevision !== undefined && current.revision !== expectedRevision)
        ? AsyncResult.failure(
            Cause.fail(
              new SidebarLayoutError({
                code: "revision_conflict",
                message: "The sidebar has changed. This action can no longer be undone.",
              }),
            ),
          )
        : await runAtomCommand(
            registry,
            sidebarCollectionEnvironment.apply,
            {
              environmentId,
              input: {
                expectedRevision: expectedRevision ?? current.revision,
                clientRequestId: requestId,
                operations,
              },
            },
            { reportFailure: false, reportDefect: false },
          );
    const next = registry.get(state);
    registry.set(state, {
      confirmed:
        result._tag === "Success" && current
          ? { ...optimisticCollectionLayout(current, operations), revision: result.value.revision }
          : next.confirmed,
      pending: next.pending.filter((action) => action.requestId !== requestId),
    });
    return result;
  };
  const pending = (queue.get(environmentId) ?? Promise.resolve()).then(run, run);
  queue.set(environmentId, pending);
  void pending.then(() => {
    if (queue.get(environmentId) === pending) queue.delete(environmentId);
  });
  return pending;
}

export const sidebarCollectionStyleKey = "sidebar-collections-style-v1";
export const sidebarCollectionStyleSchema = Schema.Literals(["normal", "rail", "bracket"]);
export type SidebarCollectionStyle = typeof sidebarCollectionStyleSchema.Type;
