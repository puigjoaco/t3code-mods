import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  SidebarLayoutError,
  type SidebarCollection,
  type SidebarLayoutOperation,
  type SidebarProjectPlacement,
} from "@t3tools/contracts/sidebarLayout";

export interface SidebarLayoutModel {
  groups: SidebarCollection[];
  placements: SidebarProjectPlacement[];
  projectOrder: ProjectId[];
}
export function orderedSidebarProjects<
  A extends {
    readonly projectId: ProjectId;
    readonly sidebarOrderKey?: string | null | undefined;
    readonly createdAt: string;
  },
>(rows: readonly A[]): A[] {
  return rows.toSorted((a, b) =>
    a.sidebarOrderKey == null
      ? b.sidebarOrderKey == null
        ? b.createdAt.localeCompare(a.createdAt) || a.projectId.localeCompare(b.projectId)
        : -1
      : b.sidebarOrderKey == null
        ? 1
        : a.sidebarOrderKey.localeCompare(b.sidebarOrderKey) ||
          a.projectId.localeCompare(b.projectId),
  );
}
const fail = (message: string) => {
  throw new SidebarLayoutError({ code: "invalid_operation", message });
};
const normalizedCollectionName = (name: string) => name.trim().normalize("NFC");
const nameKey = (name: string) => normalizedCollectionName(name).toLowerCase().normalize("NFC");
const key = (index: number) => String(index).padStart(12, "0");
const siblings = (model: SidebarLayoutModel, parentId: string | null) =>
  model.groups
    .filter((row) => row.parentId === parentId)
    .toSorted((a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id))
    .map((row) => row.id);
const projectSiblings = (model: SidebarLayoutModel, groupId: string | null) =>
  model.projectOrder.filter(
    (id) => model.placements.find((row) => row.projectId === id)?.groupId === groupId,
  );
const group = (model: SidebarLayoutModel, id: string) =>
  model.groups.find((row) => row.id === id) ?? fail(`Group '${id}' does not exist.`);
function orderGroups(model: SidebarLayoutModel, ids: readonly string[]) {
  model.groups = model.groups.map((row) =>
    ids.includes(row.id) ? { ...row, orderKey: key(ids.indexOf(row.id)) } : row,
  );
}
function relative(
  ids: readonly string[],
  id: string,
  position: { beforeId?: string | undefined; afterId?: string | undefined },
) {
  if (position.beforeId !== undefined && position.afterId !== undefined)
    fail("Use either beforeId or afterId.");
  const remaining = ids.filter((value) => value !== id);
  const anchor = position.beforeId ?? position.afterId;
  if (anchor === id) fail("An item cannot be its own neighbor.");
  const index = anchor === undefined ? remaining.length : remaining.indexOf(anchor);
  if (index < 0) fail("The neighbor must be a sibling at the destination.");
  remaining.splice(index + (position.afterId === undefined ? 0 : 1), 0, id);
  return remaining;
}
function subsetOrder<A extends string>(existing: readonly A[], requested: readonly A[]): A[] {
  if (
    new Set(requested).size !== requested.length ||
    requested.some((id) => !existing.includes(id))
  )
    fail("Reorder ids must be distinct siblings.");
  let index = 0;
  const included = new Set(requested);
  return existing.map((id) => (included.has(id) ? requested[index++]! : id));
}
function orderProjects(model: SidebarLayoutModel, ids: readonly ProjectId[]) {
  let index = 0;
  const included = new Set(ids);
  model.projectOrder = model.projectOrder.map((id) => (included.has(id) ? ids[index++]! : id));
}
function validateSidebarLayout(model: SidebarLayoutModel) {
  if (model.groups.length > 256) fail("At most 256 sidebar groups are supported.");
  const names = new Set<string>();
  for (const row of model.groups) {
    if (!row.name || row.name.length > 128) fail("Group names must contain 1–128 characters.");
    if (row.parentId !== null) {
      const parent = group(model, row.parentId);
      if (parent.id === row.id || parent.parentId !== null)
        fail("Sidebar groups support only two levels, without cycles.");
    }
    const identity = JSON.stringify([row.parentId, nameKey(row.name)]);
    if (names.has(identity))
      throw new SidebarLayoutError({
        code: "name_conflict",
        message: `A sibling group named '${row.name}' already exists.`,
        conflictingName: row.name,
      });
    names.add(identity);
  }
  for (const row of model.placements) if (row.groupId !== null) group(model, row.groupId);
}
function inverseDifference(
  before: SidebarLayoutModel,
  after: SidebarLayoutModel,
): SidebarLayoutOperation[] {
  const inverse: SidebarLayoutOperation[] = [];
  for (const row of before.groups.toSorted(
    (a, b) => Number(a.parentId !== null) - Number(b.parentId !== null),
  )) {
    const current = after.groups.find((value) => value.id === row.id);
    if (current === undefined)
      inverse.push({ type: "createGroup", id: row.id, parentId: row.parentId, name: row.name });
    else {
      if (current.parentId !== row.parentId)
        inverse.push({ type: "moveGroup", id: row.id, parentId: row.parentId });
      if (current.name !== row.name)
        inverse.push({ type: "renameGroup", id: row.id, name: row.name });
    }
  }
  for (const row of before.placements)
    if (
      after.placements.find((value) => value.projectId === row.projectId)?.groupId !== row.groupId
    )
      inverse.push({ type: "placeProject", projectId: row.projectId, groupId: row.groupId });
  for (const row of after.groups.toSorted(
    (a, b) => Number(b.parentId !== null) - Number(a.parentId !== null),
  ))
    if (!before.groups.some((value) => value.id === row.id))
      inverse.push({ type: "deleteGroup", id: row.id });
  for (const parentId of new Set([null, ...before.groups.map((row) => row.parentId)])) {
    const ids = siblings(before, parentId);
    if (ids.length > 0 && JSON.stringify(ids) !== JSON.stringify(siblings(after, parentId)))
      inverse.push({ type: "reorderGroups", parentId, ids });
  }
  if (
    JSON.stringify(before.placements) !== JSON.stringify(after.placements) ||
    JSON.stringify(before.projectOrder) !== JSON.stringify(after.projectOrder)
  ) {
    inverse.push({ type: "reorderProjects", ids: before.projectOrder });
  }
  return inverse;
}
export function applySidebarLayoutOperations(
  initial: SidebarLayoutModel,
  operations: readonly SidebarLayoutOperation[],
  createId: () => string,
) {
  const model: SidebarLayoutModel = structuredClone(initial);
  for (const op of operations) {
    switch (op.type) {
      case "createGroup": {
        const id = op.id ?? createId();
        if (model.groups.some((row) => row.id === id)) fail(`Group '${id}' already exists.`);
        const ids = relative(siblings(model, op.parentId), id, op);
        model.groups.push({
          id,
          name: normalizedCollectionName(op.name),
          parentId: op.parentId,
          orderKey: key(ids.length),
        });
        orderGroups(model, ids);
        break;
      }
      case "renameGroup": {
        group(model, op.id);
        model.groups = model.groups.map((row) =>
          row.id === op.id ? { ...row, name: normalizedCollectionName(op.name) } : row,
        );
        break;
      }
      case "moveGroup": {
        group(model, op.id);
        const ids = relative(siblings(model, op.parentId), op.id, op);
        model.groups = model.groups.map((row) =>
          row.id === op.id ? { ...row, parentId: op.parentId } : row,
        );
        orderGroups(model, ids);
        break;
      }
      case "deleteGroup": {
        const removed = group(model, op.id);
        const children = siblings(model, op.id);
        const destination = siblings(model, removed.parentId).filter((id) => id !== op.id);
        for (const childId of children) {
          const child = group(model, childId);
          if (destination.some((id) => nameKey(group(model, id).name) === nameKey(child.name)))
            throw new SidebarLayoutError({
              code: "promoted_name_conflict",
              message: `A group named '${child.name}' already exists at the destination; rename it first.`,
              conflictingName: child.name,
            });
        }
        const ids = siblings(model, removed.parentId).flatMap((id) =>
          id === op.id ? children : [id],
        );
        model.groups = model.groups
          .filter((row) => row.id !== op.id)
          .map((row) => (row.parentId === op.id ? { ...row, parentId: removed.parentId } : row));
        model.placements = model.placements.map((row) =>
          row.groupId === op.id ? { ...row, groupId: removed.parentId } : row,
        );
        orderGroups(model, ids);
        break;
      }
      case "placeProject": {
        if (!model.projectOrder.includes(op.projectId))
          fail(`Project '${op.projectId}' does not exist on this environment.`);
        const ids = relative(projectSiblings(model, op.groupId), op.projectId, op) as ProjectId[];
        model.placements = model.placements.map((row) =>
          row.projectId === op.projectId ? { ...row, groupId: op.groupId } : row,
        );
        // Keep all other projects in place, including archived and pinned siblings.
        const order = model.projectOrder.filter((id) => id !== op.projectId);
        const position = ids.indexOf(op.projectId);
        const next = ids[position + 1];
        const previous = ids[position - 1];
        const index =
          next !== undefined
            ? order.indexOf(next)
            : previous !== undefined
              ? order.indexOf(previous) + 1
              : order.length;
        order.splice(index, 0, op.projectId);
        model.projectOrder = order;
        break;
      }
      case "reorderGroups":
        orderGroups(model, subsetOrder(siblings(model, op.parentId), op.ids));
        break;
      case "reorderProjects":
        orderProjects(
          model,
          subsetOrder(
            op.groupId === undefined ? model.projectOrder : projectSiblings(model, op.groupId),
            op.ids,
          ),
        );
        break;
    }
  }
  validateSidebarLayout(model);
  return { model, inverse: inverseDifference(initial, model) };
}
