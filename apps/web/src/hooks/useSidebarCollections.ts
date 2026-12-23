import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SidebarLayoutOperation } from "@t3tools/contracts/sidebarLayout";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { msg, useMessages } from "gt-react";
import { useContext, useState } from "react";
import * as Schema from "effect/Schema";
import { environmentAtomList } from "../state/environmentAtomList";
import {
  applySidebarCollectionAction,
  sidebarCollectionState,
  sidebarCollectionStyleKey,
  sidebarCollectionStyleSchema,
} from "../state/sidebarCollections";
import { useEnvironmentIdentities } from "../state/environments";
import { useEnvironmentsWithScope } from "../state/session";
import { useLocalStorage } from "./useLocalStorage";
import { showThreadUndoNotice } from "./showThreadUndoNotice";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  collectionKey,
  collectionNameConflict,
  collectionSiblings,
  type SidebarCollectionLayouts,
} from "../components/sidebar/sidebarCollections.logic";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { randomUUID } from "../lib/utils";

const states = environmentAtomList("web-sidebar-collections", sidebarCollectionState);
const collapsedSchema = Schema.Record(Schema.String, Schema.Boolean);

function collectionFailureMessage(error: unknown, resolve: ReturnType<typeof useMessages>) {
  if (typeof error === "object" && error !== null && "code" in error) {
    if (error.code === "name_conflict")
      return resolve(msg("A group with that name already exists"));
    if (error.code === "promoted_name_conflict" && "conflictingName" in error) {
      return resolve(
        msg`A group named “${{ name: String(error.conflictingName) }}” already exists at that level; rename it first`,
      );
    }
    if (error.code === "revision_conflict")
      return resolve(msg("The sidebar has changed. Try again."));
  }
  return thrownErrorMessage(error, resolve) ?? resolve(msg("An error occurred."));
}

export function useSidebarCollections(
  enabled: boolean,
  excludedEnvironmentIds: ReadonlySet<EnvironmentId>,
) {
  const environments = useEnvironmentIdentities();
  const writable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const values = useAtomValue(
    states(enabled ? environments.map((entry) => entry.environmentId).join("\n") : ""),
  );
  const registry = useContext(RegistryContext);
  const resolve = useMessages();
  const [collapsed, setCollapsed] = useLocalStorage(
    "sidebar-collections-collapsed-v1",
    {},
    collapsedSchema,
  );
  const [style, setStyle] = useLocalStorage(
    sidebarCollectionStyleKey,
    "normal",
    sidebarCollectionStyleSchema,
  );
  const [editor, setEditor] = useState<{
    environmentId: EnvironmentId;
    id: string;
    parentId: string | null;
    name: string;
    creating: boolean;
    projectIds?: readonly import("@t3tools/contracts/baseSchemas").ProjectId[];
  } | null>(null);
  const [picker, setPicker] = useState<{ environmentId: EnvironmentId; id: string } | null>(null);
  const layouts: SidebarCollectionLayouts = new Map(
    enabled
      ? environments.flatMap(({ environmentId }, index) =>
          excludedEnvironmentIds.has(environmentId)
            ? []
            : [[environmentId, values[index]?.layout ?? null] as const],
        )
      : [],
  );
  const applyOne = async (
    environmentId: EnvironmentId,
    operations: readonly SidebarLayoutOperation[],
    batch: string,
  ): Promise<Parameters<typeof showThreadUndoNotice>[0] | null> => {
    if (!writable.has(environmentId)) return null;
    const deletion = operations.length === 1 && operations[0]?.type === "deleteGroup";
    const movement =
      operations.length > 0 &&
      operations.every(
        (op) =>
          op.type === "placeProject" ||
          op.type === "moveGroup" ||
          op.type === "reorderGroups" ||
          op.type === "reorderProjects",
      );
    const claim = deletion || movement ? ThreadUndo.begin("sidebar-layout", environmentId) : null;
    const result = await applySidebarCollectionAction(registry, environmentId, operations);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: resolve(msg("Could not update sidebar groups")),
          description: collectionFailureMessage(squashAtomCommandFailure(result), resolve),
        }),
      );
    }
    if (!claim || result._tag !== "Success" || result.value.inverse.length === 0) {
      claim?.finish();
      return null;
    }
    return {
      action: deletion ? "GroupDeleted" : "SidebarMoved",
      claim,
      ...(movement ? { batch } : {}),
      failureTitle: deletion
        ? resolve(msg("Could not restore group"))
        : resolve(msg("Could not undo move")),
      undo: async () => {
        const restored = await applySidebarCollectionAction(
          registry,
          environmentId,
          result.value.inverse,
          result.value.revision,
        );
        if (restored._tag === "Failure" && !isAtomCommandInterrupted(restored))
          throw new Error(collectionFailureMessage(squashAtomCommandFailure(restored), resolve));
        return restored;
      },
    };
  };
  const applyPlans = async (
    plans: readonly {
      environmentId: EnvironmentId;
      operations: readonly SidebarLayoutOperation[];
    }[],
  ) => {
    const batch = randomUUID();
    const results = await Promise.all(
      plans.map(({ environmentId, operations }) => applyOne(environmentId, operations, batch)),
    );
    const [first, ...rest] = results.filter((entry) => entry !== null);
    if (first) showThreadUndoNotice(first, ...rest);
  };
  const apply = (environmentId: EnvironmentId, operations: readonly SidebarLayoutOperation[]) =>
    applyPlans([{ environmentId, operations }]);
  const remove = async (environmentId: EnvironmentId, id: string) => {
    const layout = layouts.get(environmentId);
    const collection = layout?.groups.find((entry) => entry.id === id);
    const conflict =
      layout && collection
        ? collectionSiblings(layout, id).find((child) =>
            collectionNameConflict(layout, collection.parentId, child.name, id),
          )
        : null;
    if (conflict) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: resolve(msg("Could not update sidebar groups")),
          description: resolve(
            msg`A group named “${{ name: conflict.name }}” already exists at that level; rename it first`,
          ),
        }),
      );
      return;
    }
    await apply(environmentId, [{ type: "deleteGroup", id }]);
  };
  const create = (
    environmentId: EnvironmentId,
    parentId: string | null = null,
    projectIds?: readonly import("@t3tools/contracts/baseSchemas").ProjectId[],
  ) => {
    if (!writable.has(environmentId) || !layouts.get(environmentId)) return;
    if (parentId !== null)
      setCollapsed((current) => ({ ...current, [collectionKey(environmentId, parentId)]: false }));
    setEditor({
      environmentId,
      id: randomUUID(),
      parentId,
      name: resolve(msg("New group")),
      creating: true,
      ...(projectIds ? { projectIds } : {}),
    });
  };
  return {
    layouts,
    style,
    setStyle,
    writable,
    environments,
    collapsed,
    setCollapsed,
    editor,
    setEditor,
    picker,
    setPicker,
    apply,
    applyPlans,
    remove,
    create,
    pendingOperations: new Map(
      environments.map((entry, index) => [entry.environmentId, values[index]?.operations ?? []]),
    ),
  };
}

export type SidebarCollectionsController = ReturnType<typeof useSidebarCollections>;
