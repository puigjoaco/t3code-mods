import { createMemoryHistory } from "@tanstack/react-router";
import { ProjectId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import {
  SidebarLayoutError,
  type SidebarLayout,
  type SidebarLayoutApplyInput,
} from "@t3tools/contracts/sidebarLayout";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { PROJECT_FOLDER_PREVIEW_COUNT } from "@t3tools/client-runtime/state/thread-list";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent, commands } from "vite-plus/test/browser";
import "../../index.css";
import { AppRoot } from "../../AppRoot";
import "../ChatView";
import {
  __setClientSettingsForTests,
  getClientSettings,
  updateClientSettings,
} from "../../hooks/useSettings";
import { getRouter } from "../../router";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useUiStateStore } from "../../uiStateStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  dispatchedCommands,
  emitThreadShell,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { optimisticCollectionLayout, collectionSiblings } from "./sidebarCollections.logic";
type SidebarLayoutModel = {
  groups: SidebarLayout["groups"];
  placements: SidebarLayout["placements"];
  projectOrder: readonly ProjectId[];
};
import { sidebarCollectionEnvironment } from "../../state/sidebarCollections";
import { collectionKey, collectionRowId } from "./sidebarCollections.logic";

const state = vi.hoisted(() => ({
  atoms: new Map<string, Atom.Writable<AsyncResult.AsyncResult<SidebarLayout | null>>>(),
  model: null as SidebarLayoutModel | null,
  writes: [] as SidebarLayoutApplyInput[],
  rejectNext: false,
}));

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("../../state/sidebarCollections"), async (original) => {
  const actual = await original();
  const Effect = await import("effect/Effect");
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const getAtom = (id: string) => {
    let atom = state.atoms.get(id);
    if (!atom) {
      atom = Atom.make<AsyncResult.AsyncResult<SidebarLayout | null>>(
        AsyncResult.success<SidebarLayout | null>({ revision: 0, groups: [], placements: [] }),
      );
      state.atoms.set(id, atom);
    }
    return atom;
  };
  vi.spyOn(actual.sidebarCollectionEnvironment, "layout").mockImplementation((id) => getAtom(id));
  vi.spyOn(actual.sidebarCollectionEnvironment.apply, "run").mockImplementation(
    (registry, { environmentId, input }) =>
      Effect.sync(() => {
        state.writes.push(input);
        if (state.rejectNext) {
          state.rejectNext = false;
          throw new SidebarLayoutError({ code: "storage_error", message: "Test save failure" });
        }
        const current = AsyncResult.getOrElse(registry.get(getAtom(environmentId)), () => null)!;
        if (input.expectedRevision !== current.revision)
          throw new SidebarLayoutError({ code: "revision_conflict", message: "Changed" });
        const before = { ...state.model!, revision: current.revision };
        const next = optimisticCollectionLayout(before, input.operations);
        const inverse: import("@t3tools/contracts/sidebarLayout").SidebarLayoutOperation[] = [];
        for (const op of input.operations) {
          if (op.type === "placeProject") {
            const original = before.placements.find((entry) => entry.projectId === op.projectId);
            inverse.push({
              type: "placeProject",
              projectId: op.projectId,
              groupId: original?.groupId ?? null,
            });
          }
          if (op.type !== "deleteGroup") continue;
          const deleted = before.groups.find((entry) => entry.id === op.id)!;
          inverse.push({
            type: "createGroup",
            id: deleted.id,
            parentId: deleted.parentId,
            name: deleted.name,
          });
          for (const child of before.groups.filter((entry) => entry.parentId === op.id))
            inverse.push({ type: "moveGroup", id: child.id, parentId: op.id });
          for (const entry of before.placements.filter((entry) => entry.groupId === op.id))
            inverse.push({ type: "placeProject", projectId: entry.projectId, groupId: op.id });
          inverse.push({
            type: "reorderGroups",
            parentId: deleted.parentId,
            ids: collectionSiblings(before, deleted.parentId).map((entry) => entry.id),
          });
        }
        state.model = { ...state.model!, groups: next.groups, placements: next.placements };
        registry.set(getAtom(environmentId), AsyncResult.success(next));
        return { revision: next.revision, affectedGroupIds: [], affectedProjectIds: [], inverse };
      }),
  );
  return actual;
});

const header = (name: string) =>
  page.getByRole("button", {
    name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s+\\d+)?$`),
  });
const folderHeader = (name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name}(?:$|[,\\s])`) });
const pressPoint = (element: Element) => {
  const bounds = element.getBoundingClientRect();
  return { x: bounds.left + 16, y: bounds.top + bounds.height / 2 };
};
const pointer = (type: string, point: { x: number; y: number }) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    isPrimary: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    clientX: point.x,
    clientY: point.y,
  });
async function dragTo(element: Element, target: Element, preview?: () => Promise<void>) {
  await dragToPoint(element, pressPoint(target), preview);
}
async function dragToPoint(
  element: Element,
  to: { x: number; y: number },
  preview?: () => Promise<void | { x: number; y: number }>,
) {
  const from = pressPoint(element);
  await act(() => element.dispatchEvent(pointer("pointerdown", from)));
  await act(() => document.dispatchEvent(pointer("pointermove", { x: from.x, y: from.y + 10 })));
  expect(sortableRow(element).classList.contains("z-20")).toBe(true);
  await vi.waitFor(() =>
    expect(
      new DOMMatrixReadOnly(getComputedStyle(sortableRow(element)).transform).m42,
    ).toBeGreaterThan(1),
  );
  for (const fraction of [0.5, 1])
    await act(() =>
      document.dispatchEvent(
        pointer("pointermove", {
          x: from.x + (to.x - from.x) * fraction,
          y: from.y + (to.y - from.y) * fraction,
        }),
      ),
    );
  await vi.waitFor(() =>
    expect(new DOMMatrixReadOnly(getComputedStyle(sortableRow(element)).transform).m42).toBeCloseTo(
      to.y - from.y,
      0,
    ),
  );
  const releasePoint = (await preview?.()) ?? to;
  await act(() => {
    document.dispatchEvent(pointer("pointerup", releasePoint));
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}
const sortableRow = (element: Element) =>
  element.closest(
    "[data-thread-item], [data-sidebar-folder-group], [data-sidebar-collection-group]",
  )!;
async function expectMovingRows(active: Element, sibling: Element, direction: number) {
  await vi.waitFor(() => {
    expect(
      new DOMMatrixReadOnly(getComputedStyle(sortableRow(active)).transform).m42 * direction,
    ).toBeGreaterThan(1);
    expect(
      new DOMMatrixReadOnly(getComputedStyle(sortableRow(sibling)).transform).m42 * direction,
    ).toBeLessThan(-1);
  });
}
async function expectUnmovedRow(element: Element) {
  await vi.waitFor(() =>
    expect(new DOMMatrixReadOnly(getComputedStyle(sortableRow(element)).transform).m42).toBeCloseTo(
      0,
      0,
    ),
  );
}
const dropPoint = (element: Element, fraction: number) => {
  const bounds = element.getBoundingClientRect();
  return { x: bounds.left + 16, y: bounds.top + bounds.height * fraction };
};
async function dragAcrossSibling(active: Element, sibling: Element, target = sibling) {
  const lower = dropPoint(target, 0.875);
  await dragToPoint(active, dropPoint(target, 0.125), async () => {
    await expectUnmovedRow(sibling);
    await act(() => document.dispatchEvent(pointer("pointermove", lower)));
    await expectMovingRows(active, sibling, 1);
    return lower;
  });
}
async function settleAnimations() {
  await Promise.all(
    document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map((animation) => animation.finished.catch(() => {})),
  );
}
async function clickHeader(name: string) {
  const element = header(name).element() as HTMLButtonElement;
  const point = pressPoint(element);
  await act(() => {
    element.dispatchEvent(pointer("pointerdown", point));
    document.dispatchEvent(pointer("pointerup", point));
    element.click();
  });
  await settleAnimations();
}
async function nameGroup(name: string) {
  await page.getByRole("textbox", { name: "Group name" }).fill(name);
  await userEvent.keyboard("{Enter}");
  await expect.element(header(name)).toBeVisible();
  await settleAnimations();
}
async function groupAction(name: string, action: string) {
  await userEvent.hover(header(name));
  await act(() =>
    (
      page
        .getByRole("button", { name: `Group actions for ${name}`, exact: true })
        .element() as HTMLButtonElement
    ).click(),
  );
  await expect.element(page.getByRole("menuitem", { name: action, exact: true })).toBeVisible();
  await act(() =>
    (page.getByRole("menuitem", { name: action, exact: true }).element() as HTMLElement).click(),
  );
}

it("creates, drags and collapses groups independently", async () => {
  await page.viewport(1400, 1000);
  using clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const alpha = threadWithHistory("alpha", 1);
  const otherId = ProjectId.make("project-other");
  const idleId = ProjectId.make("project-idle");
  const idleOtherId = ProjectId.make("project-idle-other");
  const beta = { ...threadWithHistory("beta", 1), projectId: otherId };
  const charlie = threadWithHistory("charlie", 1);
  const resolved = Array.from({ length: PROJECT_FOLDER_PREVIEW_COUNT + 3 }, (_, index) => ({
    ...threadWithHistory(`idle-resolved-${index}`, 1),
    projectId: index === 1 ? idleOtherId : idleId,
    olderSettled: true as const,
  }));
  using _environment = installFakeEnvironment([alpha, beta, charlie, ...resolved], {
    acceptCommands: true,
    olderSettledBefore: "2026-03-18T00:00:00.000Z",
    extraProjects: [
      { id: otherId, title: "other" },
      { id: idleId, title: "idle" },
      { id: idleOtherId, title: "idle-other" },
    ],
  });
  state.model = {
    groups: [],
    placements: [PROJECT_ID, otherId, idleId, idleOtherId].map((projectId) => ({
      projectId,
      groupId: null,
    })),
    projectOrder: [PROJECT_ID, otherId, idleId, idleOtherId],
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(folderHeader("other")).toBeVisible();
  await expect.element(folderHeader("render")).toBeVisible();
  await expect.element(page.getByText("Answer 0 for alpha.", { exact: true })).toBeVisible();
  await settleAnimations();
  // Initial layout settling briefly blocks row presses in the sidebar's shift guard.
  clock.mockReturnValue(1000);
  const initialSort = getClientSettings().sidebarProjectSortOrder;
  expect(initialSort).not.toBe("manual");
  const initialWrites = state.writes.length;
  await dragTo(folderHeader("other").element(), folderHeader("other").element());
  expect(getClientSettings().sidebarProjectSortOrder).toBe(initialSort);
  expect(state.writes).toHaveLength(initialWrites);
  await settleAnimations();
  const sidebarBounds = folderHeader("other")
    .element()
    .closest("[data-sidebar-folder-group]")!
    .getBoundingClientRect();
  await dragToPoint(folderHeader("other").element(), {
    x: sidebarBounds.left - 5,
    y: sidebarBounds.top,
  });
  expect(getClientSettings().sidebarProjectSortOrder).toBe(initialSort);
  expect(state.writes).toHaveLength(initialWrites);
  await settleAnimations();
  await dragAcrossSibling(
    folderHeader("other").element(),
    folderHeader("render").element(),
    sortableRow(folderHeader("render").element()),
  );
  await vi.waitFor(() => {
    expect(state.writes.at(-1)?.operations).toEqual([
      {
        type: "placeProject",
        projectId: otherId,
        groupId: null,
        afterId: PROJECT_ID,
      },
    ]);
  });
  expect(getClientSettings().sidebarProjectSortOrder).toBe("manual");
  await settleAnimations();
  await clickHeader("New group…");
  await nameGroup("Legal");
  await clickHeader("New group…");
  await page.getByRole("textbox", { name: "Group name" }).fill(" legal ");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("A group with that name already exists");
  await userEvent.keyboard("{Escape}");
  expect(state.model.groups).toHaveLength(1);
  await groupAction("Legal", "New subgroup…");
  await nameGroup("Active");
  const legalId = state.model.groups.find((entry) => entry.name === "Legal")!.id;
  const activeId = state.model.groups.find((entry) => entry.name === "Active")!.id;
  await groupAction("Legal", "New subgroup…");
  await nameGroup("Closed");
  const activeHeader = header("Active").element();
  const closedHeader = header("Closed").element();
  await dragAcrossSibling(activeHeader, closedHeader);
  expect(state.writes.at(-1)?.operations).toEqual([
    {
      type: "moveGroup",
      id: activeId,
      parentId: legalId,
      afterId: state.model.groups.find((entry) => entry.name === "Closed")!.id,
    },
  ]);
  await settleAnimations();
  await dragToPoint(
    activeHeader,
    {
      x: pressPoint(closedHeader).x,
      y: closedHeader.getBoundingClientRect().top + 2,
    },
    () => expectMovingRows(activeHeader, closedHeader, -1),
  );
  await settleAnimations();

  await expect.element(page.getByTestId("sidebar-collection-menu")).not.toBeInTheDocument();
  await dragTo(folderHeader("other").element(), header("Active").element());
  await expect
    .element(folderHeader("other"))
    .toHaveAttribute("data-sidebar-parent", collectionRowId(ENVIRONMENT_ID, activeId));
  expect(state.model?.placements.find((entry) => entry.projectId === otherId)?.groupId).toBe(
    activeId,
  );
  await settleAnimations();
  expect(document.querySelector("[data-collection-exit]")).toBeNull();
  await dragToPoint(
    folderHeader("other").element(),
    pressPoint(header("Closed").element()),
    async () => {
      await vi.waitFor(() =>
        expect(document.querySelector("[data-collection-destination]")?.textContent).toContain(
          "Closed",
        ),
      );
      const exit = document.querySelector<HTMLElement>("[data-collection-exit]")!;
      const at = pressPoint(exit);
      await act(() => document.dispatchEvent(pointer("pointermove", at)));
      return at;
    },
  );
  await vi.waitFor(() =>
    expect(
      state.model?.placements.find((entry) => entry.projectId === otherId)?.groupId,
    ).toBeNull(),
  );
  expect(document.querySelector("[data-collection-exit]")).toBeNull();
  await expect.element(page.getByRole("button", { name: /to undo/ })).toBeVisible();
  await userEvent.keyboard("{Control>}z{/Control}");
  await expect
    .element(folderHeader("other"))
    .toHaveAttribute("data-sidebar-parent", collectionRowId(ENVIRONMENT_ID, activeId));
  await settleAnimations();
  const otherFolder = folderHeader("other").element();
  expect(
    otherFolder.closest("[data-sidebar-folder-group]")?.parentElement?.parentElement?.textContent,
  ).toContain("Active");
  await act(() =>
    otherFolder.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  await page.getByRole("menuitem", { name: "Project settings", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "Project name", exact: true }))
    .toHaveValue("other");
  expect(router.state.location.pathname).toBe("/settings/projects");
  expect(router.state.location.search.project).toBe(`${ENVIRONMENT_ID}:/workspace/other`);
  await act(() => router.history.push(`/${ENVIRONMENT_ID}/${alpha.id}`));
  await expect.element(folderHeader("other")).toBeVisible();
  await settleAnimations();
  await clickHeader("Active");
  await expect.element(header("Active")).toHaveAttribute("aria-expanded", "false");
  await expect.element(header("Legal")).toHaveAttribute("aria-expanded", "true");
  await expect.element(folderHeader("other")).not.toBeInTheDocument();
  const savedCollapse = localStorage.getItem("sidebar-collections-collapsed-v1");
  const initialMoves = state.writes.length;
  const originPoint = pressPoint(folderHeader("render").element());
  await act(() =>
    folderHeader("render").element().dispatchEvent(pointer("pointerdown", originPoint)),
  );
  await act(() =>
    document.dispatchEvent(pointer("pointermove", { x: originPoint.x, y: originPoint.y + 10 })),
  );
  await act(() =>
    document.dispatchEvent(pointer("pointermove", pressPoint(header("Active").element()))),
  );
  await expect.element(header("Active")).toHaveAttribute("aria-expanded", "true");
  await userEvent.keyboard("{Escape}");
  await expect.element(header("Active")).toHaveAttribute("aria-expanded", "false");
  expect(state.writes).toHaveLength(initialMoves);
  expect(localStorage.getItem("sidebar-collections-collapsed-v1")).toBe(savedCollapse);
  await act(() =>
    emitThreadShell(beta, {
      pinnedAt: DateTime.makeUnsafe("2026-03-18T09:00:00.000Z"),
      pinOrderKey: "a",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("approval-beta"),
        kind: "permission",
        createdAt: DateTime.makeUnsafe("2026-03-18T00:00:00.000Z"),
      },
    }),
  );
  await page.getByRole("button", { name: /Needs you .1.*Thread beta/ }).click();
  await vi.waitFor(() => expect(router.state.location.pathname).toContain(beta.id));
  await act(() => emitThreadShell(beta, { pendingRuntimeRequest: null }));
  await expect.element(header("Active")).toHaveAttribute("aria-expanded", "true");
  await expect.element(folderHeader("other")).toBeVisible();
  expect(localStorage.getItem("sidebar-collections-collapsed-v1")).toBe(savedCollapse);
  expect(JSON.parse(savedCollapse!)[collectionKey(ENVIRONMENT_ID, activeId)]).toBe(true);
  await clickHeader("Active");
  await expect.element(header("Active")).toHaveAttribute("aria-expanded", "false");
  expect(localStorage.getItem("sidebar-collections-collapsed-v1")).toBe(savedCollapse);
  await act(() => router.history.push(`/${ENVIRONMENT_ID}/${alpha.id}`));
  await expect.element(header("Active")).toHaveAttribute("aria-expanded", "false");
  await act(() => router.history.push(`/${ENVIRONMENT_ID}/${beta.id}`));
  await expect.element(header("Active")).toHaveAttribute("aria-expanded", "true");
  expect(localStorage.getItem("sidebar-collections-collapsed-v1")).toBe(savedCollapse);
  await act(() => {
    router.history.push(`/${ENVIRONMENT_ID}/${alpha.id}`);
  });
  await expect.element(header("Active")).toHaveAttribute("aria-expanded", "false");
  await clickHeader("Legal");
  await clickHeader("Legal");
  await expect.element(header("Active")).toHaveAttribute("aria-expanded", "false");
});

it("adds projects, focuses and deletes groups with the existing Undo; hides all group UI on older servers", async () => {
  await page.viewport(1400, 1000);
  state.atoms.clear();
  state.writes = [];
  state.rejectNext = false;
  const legalId = "legal";
  const activeId = "active";
  localStorage.setItem(
    "sidebar-collections-collapsed-v1",
    JSON.stringify({ [collectionKey(ENVIRONMENT_ID, activeId)]: true }),
  );
  using clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const alpha = threadWithHistory("alpha", 1);
  const otherId = ProjectId.make("project-other");
  const idleId = ProjectId.make("project-idle");
  const idleOtherId = ProjectId.make("project-idle-other");
  const beta = { ...threadWithHistory("beta", 1), projectId: otherId };
  const charlie = threadWithHistory("charlie", 1);
  const resolved = Array.from({ length: PROJECT_FOLDER_PREVIEW_COUNT + 3 }, (_, index) => ({
    ...threadWithHistory(`idle-resolved-${index}`, 1),
    projectId: index === 1 ? idleOtherId : idleId,
    olderSettled: true as const,
  }));
  using _environment = installFakeEnvironment([alpha, beta, charlie, ...resolved], {
    acceptCommands: true,
    olderSettledBefore: "2026-03-18T00:00:00.000Z",
    extraProjects: [
      { id: otherId, title: "other" },
      { id: idleId, title: "idle" },
      { id: idleOtherId, title: "idle-other" },
    ],
  });
  // The groups the previous test leaves behind, with "other" inside the collapsed subgroup.
  state.model = {
    groups: [
      { id: legalId, name: "Legal", parentId: null, orderKey: "a" },
      { id: activeId, name: "Active", parentId: legalId, orderKey: "a" },
      { id: "closed", name: "Closed", parentId: legalId, orderKey: "b" },
    ],
    placements: [
      { projectId: PROJECT_ID, groupId: null },
      { projectId: otherId, groupId: activeId },
      { projectId: idleId, groupId: null },
      { projectId: idleOtherId, groupId: null },
    ],
    projectOrder: [PROJECT_ID, otherId, idleId, idleOtherId],
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarProjectSortOrder: "manual",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(folderHeader("render")).toBeVisible();
  await act(() =>
    appAtomRegistry.set(
      state.atoms.get(ENVIRONMENT_ID)!,
      AsyncResult.success({ revision: 0, ...state.model! }),
    ),
  );
  await expect.element(header("Active")).toHaveAttribute("aria-expanded", "false");
  await expect.element(folderHeader("other")).not.toBeInTheDocument();
  await settleAnimations();
  clock.mockReturnValue(1000);

  await groupAction("Legal", "Add projects…");
  await page.getByRole("checkbox", { name: /^idle / }).click();
  await page.getByRole("checkbox", { name: /^idle-other / }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(folderHeader("idle")).toBeVisible();
  await dragTo(folderHeader("render").element(), header("Legal").element());
  await settleAnimations();
  const renderHeader = folderHeader("render").element();
  const idleHeader = folderHeader("idle").element();
  await dragAcrossSibling(idleHeader, renderHeader, sortableRow(renderHeader));
  expect(state.writes.at(-1)?.operations).toEqual([
    { type: "placeProject", projectId: idleId, groupId: legalId, afterId: PROJECT_ID },
  ]);
  await settleAnimations();
  const folders = page.elementLocator(document.querySelector('[data-slot="sidebar-content"]')!);
  const alphaRow = folders
    .getByRole("button", { name: "Thread alpha, render", exact: true })
    .element();
  const charlieRow = folders
    .getByRole("button", { name: "Thread charlie, render", exact: true })
    .element();
  await dragTo(charlieRow, alphaRow, () => expectMovingRows(charlieRow, alphaRow, -1));
  await settleAnimations();

  await groupAction("Legal", "Delete group");
  await expect.element(header("Legal")).not.toBeInTheDocument();
  await expect.element(header("Active")).toBeVisible();
  await page.getByRole("button", { name: /to undo/ }).click();
  await expect.element(header("Legal")).toBeVisible();
  expect(state.model.groups.find((entry) => entry.id === activeId)?.parentId).toBe(legalId);
  await expect.element(header("Active")).toHaveAttribute("aria-expanded", "false");
  expect(new Set(state.writes.map((write) => write.clientRequestId)).size).toBe(
    state.writes.length,
  );

  await clickHeader("New group…");
  await nameGroup("Temporary");
  await groupAction("Legal", "Focus group");
  await expect.element(header("Temporary")).not.toBeInTheDocument();
  await expect.element(header("Active")).toBeVisible();
  await page.getByRole("button", { name: "Show all projects", exact: true }).click();
  await expect.element(header("Temporary")).toBeVisible();
  await settleAnimations();
  await groupAction("Temporary", "Focus group");
  await emitThreadShell(beta, {
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("outside-focus"),
      kind: "permission",
      createdAt: DateTime.makeUnsafe("2026-03-18T00:00:00.000Z"),
    },
  });
  await expect.element(header("Legal")).not.toBeInTheDocument();
  await page.getByRole("button", { name: /Needs you .1.*Thread beta/ }).click();
  await expect.element(header("Legal")).toBeVisible();
  await vi.waitFor(() => expect(router.state.location.pathname).toContain(beta.id));
  await emitThreadShell(beta, { pendingRuntimeRequest: null });
  await act(() => router.history.push(`/${ENVIRONMENT_ID}/${alpha.id}`));
  await settleAnimations();
  await groupAction("Legal", "Focus group");
  await act(() =>
    folderHeader("render")
      .element()
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  await page.getByRole("menuitem", { name: "New group…", exact: true }).click();
  await expect.element(page.getByRole("textbox", { name: "Group name" })).toBeVisible();
  await expect.element(header("Temporary")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await settleAnimations();
  const legalHeader = header("Legal").element();
  const temporaryHeader = header("Temporary").element();
  const legalBounds = legalHeader.getBoundingClientRect();
  const collectionGap =
    sortableRow(temporaryHeader).getBoundingClientRect().top -
    sortableRow(legalHeader).getBoundingClientRect().bottom;
  await dragToPoint(
    temporaryHeader,
    { x: pressPoint(legalHeader).x, y: legalBounds.top + 2 },
    async () => {
      await expectMovingRows(temporaryHeader, legalHeader, -1);
      await vi.waitFor(() =>
        expect(
          new DOMMatrixReadOnly(getComputedStyle(sortableRow(legalHeader)).transform).m42,
        ).toBeCloseTo(
          sortableRow(temporaryHeader).getBoundingClientRect().height + collectionGap,
          0,
        ),
      );
    },
  );
  await settleAnimations();
  await dragToPoint(
    legalHeader,
    {
      x: pressPoint(temporaryHeader).x,
      y: temporaryHeader.getBoundingClientRect().top + 2,
    },
    async () => {
      await expectMovingRows(legalHeader, temporaryHeader, -1);
      await vi.waitFor(() =>
        expect(
          new DOMMatrixReadOnly(getComputedStyle(sortableRow(temporaryHeader)).transform).m42,
        ).toBeCloseTo(sortableRow(legalHeader).getBoundingClientRect().height + collectionGap, 0),
      );
    },
  );
  await settleAnimations();
  await groupAction("Temporary", "Delete group");
  await expect.element(header("Temporary")).not.toBeInTheDocument();
  await groupAction("Legal", "Delete group");
  await expect.element(header("Legal")).not.toBeInTheDocument();
  const beforeUndo = state.writes.length;
  await page.getByRole("button", { name: /to undo/ }).click();
  await expect.element(header("Legal")).toBeVisible();
  await expect.element(header("Temporary")).not.toBeInTheDocument();
  expect(state.writes).toHaveLength(beforeUndo + 1);
  await expect
    .element(page.getByText("Could not restore group", { exact: true }))
    .not.toBeInTheDocument();

  await expect.element(folderHeader("idle")).toHaveAttribute("aria-expanded", "false");
  await expect.element(folderHeader("idle")).toHaveAccessibleName("idle");
  await clickHeader("idle");
  await clickHeader("idle-other");
  await expect.element(folderHeader("idle")).toHaveAttribute("aria-expanded", "true");
  const idleFolder = () => page.elementLocator(sortableRow(folderHeader("idle").element()));
  const idleRows = () =>
    sortableRow(folderHeader("idle").element()).querySelectorAll(
      '[data-testid="sidebar-folder-settled-link"], [data-testid="sidebar-row-folder"]',
    );
  await vi.waitFor(() => expect(idleRows()).toHaveLength(PROJECT_FOLDER_PREVIEW_COUNT));
  expect(Array.from(idleRows(), (row) => row.getAttribute("aria-label"))).toEqual(
    resolved
      .filter((thread) => thread.projectId === idleId)
      .slice(0, PROJECT_FOLDER_PREVIEW_COUNT)
      .map((thread) => `${thread.title}, idle`),
  );
  await expect
    .element(idleFolder().getByRole("button", { name: "Show 2 more", exact: true }))
    .toBeVisible();
  await clickHeader("Settled");
  await expect
    .element(page.getByTestId("sidebar-row-slim").filter({ hasText: "Thread idle-resolved-0" }))
    .toBeVisible();
  await settleAnimations();
  const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-sidebar-row]"));
  expect(new Set(rows.map((row) => row.dataset.sidebarRow)).size).toBe(rows.length);
  const recent = idleFolder().getByRole("button", {
    name: "Thread idle-resolved-0, idle",
    exact: true,
  });
  expect(recent.element().hasAttribute("data-sidebar-row")).toBe(false);
  expect(recent.element().closest("[data-thread-item]")).toBeNull();
  await act(() => (recent.element() as HTMLElement).focus());
  await userEvent.keyboard("{F2}");
  await expect.element(page.getByRole("textbox", { name: "Thread title" })).not.toBeInTheDocument();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByText("Answer 0 for idle-resolved-0.", { exact: true }))
    .toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${resolved[0]!.id}`);

  const shelfRows = () =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-testid="sidebar-row-slim"]'));
  expect(shelfRows().map((row) => row.getAttribute("aria-label"))).toEqual(
    resolved.map(
      (thread) => `${thread.title}, ${thread.projectId === idleId ? "idle" : "idle-other"}`,
    ),
  );
  const [shelfA, shelfB] = shelfRows() as [HTMLElement, HTMLElement, ...HTMLElement[]];
  await act(() => shelfB.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));
  const key = (index: number) =>
    scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, resolved[index]!.id));
  expect([...useThreadSelectionStore.getState().selectedThreadKeys]).toEqual([key(0), key(1)]);
  await act(() => useThreadSelectionStore.getState().clearSelection());

  await act(() => shelfA.focus());
  await userEvent.keyboard("{F2}");
  const titleEditor = page.getByRole("textbox", { name: "Thread title", exact: true });
  await expect.element(titleEditor).toHaveFocus();
  expect(document.querySelectorAll('input[aria-label="Thread title"]')).toHaveLength(1);
  await titleEditor.fill("Renamed settled thread");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "thread.metadata.update",
        threadId: resolved[0]!.id,
        title: "Renamed settled thread",
      }),
    ),
  );
  await expect.element(titleEditor).not.toBeInTheDocument();

  await act(() => shelfB.scrollIntoView({ block: "nearest" }));
  await settleAnimations();
  const from = pressPoint(shelfA.querySelector('button[aria-label="Un-settle thread"]')!);
  const to = pressPoint(shelfB);
  await act(() => {
    shelfA
      .querySelector('button[aria-label="Un-settle thread"]')!
      .dispatchEvent(pointer("pointerdown", from));
    document.dispatchEvent(pointer("pointermove", to));
  });
  await act(() => document.dispatchEvent(pointer("pointerup", to)));
  await vi.waitFor(() =>
    expect(
      dispatchedCommands()
        .filter((command) => command.type === "thread.unsettle")
        .map((command) => command.threadId),
    ).toEqual([resolved[0]!.id, resolved[1]!.id]),
  );

  // The confirmed rename may show on the row until the server publishes the thread.
  await act(() =>
    (
      idleFolder()
        .getByRole("button", { name: /^(Thread idle-resolved-0|Renamed settled thread), idle$/ })
        .element() as HTMLElement
    ).click(),
  );
  await emitThreadShell(resolved[0]!, { settledOverride: null, settledAt: null });
  await vi.waitFor(() =>
    expect(Array.from(idleRows(), (row) => row.getAttribute("aria-label"))).toEqual([
      "Thread idle-resolved-0, idle",
    ]),
  );
  await expect.element(recent).toBeVisible();
  await expect
    .element(
      idleFolder().getByRole("button", { name: "Thread idle-resolved-1, idle", exact: true }),
    )
    .not.toBeInTheDocument();

  await act(() => appAtomRegistry.set(state.atoms.get(ENVIRONMENT_ID)!, AsyncResult.success(null)));
  await expect.element(header("New group…")).not.toBeInTheDocument();
  await expect.element(header("Legal")).not.toBeInTheDocument();
  await expect.element(folderHeader("other")).toBeVisible();
  expect(
    AsyncResult.getOrElse(
      appAtomRegistry.get(sidebarCollectionEnvironment.layout(ENVIRONMENT_ID)),
      () => null,
    ),
  ).toBeNull();
});

it("keeps both rail styles on this device, with zero-row captions, keyboard pills and project drops", async () => {
  await page.viewport(1400, 1100);
  state.atoms.clear();
  state.writes = [];
  state.rejectNext = false;
  localStorage.removeItem("sidebar-collections-style-v1");
  localStorage.setItem(
    "sidebar-collections-collapsed-v1",
    JSON.stringify({
      [collectionKey(ENVIRONMENT_ID, "done")]: true,
      [collectionKey(ENVIRONMENT_ID, "later")]: true,
    }),
  );
  using clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const ids = [
    "loose",
    "lease",
    "market",
    "porta",
    "skills",
    "books",
    "invoices",
    "short",
    "short-next",
  ].map((id) => ProjectId.make(id));
  const titles = [
    "Loose project",
    "Project 01",
    "Project 04",
    "Project 03",
    "Project 07",
    "Libros contables",
    "Facturación",
    "Proyecto corto",
    "Proyecto siguiente",
  ];
  const alpha = threadWithHistory("rail-alpha", 1);
  const threads = ids.map((projectId, index) => ({
    ...threadWithHistory(`rail-${index}`, 1),
    projectId,
  }));
  using _environment = installFakeEnvironment([alpha, ...threads], {
    acceptCommands: true,
    extraProjects: ids.map((id, index) => ({ id, title: titles[index]! })),
  });
  state.model = {
    groups: [
      { id: "programs", name: "Programas", parentId: null, orderKey: "a" },
      { id: "active", name: "En curso", parentId: "programs", orderKey: "a" },
      { id: "done", name: "Funcionando", parentId: "programs", orderKey: "b" },
      { id: "later", name: "Para más adelante", parentId: "programs", orderKey: "c" },
      { id: "accounts", name: "Contabilidad", parentId: null, orderKey: "b" },
      { id: "short", name: "Grupo corto con etiqueta completa", parentId: null, orderKey: "z" },
      { id: "next", name: "Grupo siguiente", parentId: null, orderKey: "zz" },
    ],
    placements: ids.map((projectId, index) => ({
      projectId,
      groupId:
        index === 8
          ? "next"
          : index === 7
            ? "short"
            : index < 1
              ? null
              : index < 4
                ? "active"
                : index === 4
                  ? "done"
                  : "accounts",
    })),
    projectOrder: [PROJECT_ID, ...ids],
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  // AppRoot mounts its own router and i18n provider.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(folderHeader("render")).toBeVisible();
  await act(() =>
    appAtomRegistry.set(
      state.atoms.get(ENVIRONMENT_ID)!,
      AsyncResult.success({ revision: 0, ...state.model! }),
    ),
  );
  await expect.element(header("Programas")).toBeVisible();
  expect(header("Programas").element().getBoundingClientRect().height).toBe(32);
  expect(document.querySelector("[data-collection-style]")).toBeNull();
  const normalCount = header("Funcionando")
    .element()
    .querySelector("span:nth-child(2)")!.textContent;
  expect(normalCount).toBe("1");
  await settleAnimations();
  clock.mockReturnValue(1000);
  const choose = async (style: string) => {
    document.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!.style.width = "486px";
    await userEvent.hover(header("En curso"));
    await act(() =>
      (
        page
          .getByRole("button", { name: "Group actions for En curso", exact: true })
          .element() as HTMLElement
      ).click(),
    );
    await page.getByRole("menuitem", { name: "Style", exact: true }).click();
    await page.getByRole("menuitemradio", { name: style, exact: true }).click();
    await settleAnimations();
  };
  const groupButton = header;
  const folderBounds = (name: string) =>
    sortableRow(folderHeader(name).element()).getBoundingClientRect();
  const gap = (a: string, b: string) => folderBounds(b).top - folderBounds(a).bottom;
  for (const [style, value] of [
    ["Rail with bracket", "bracket"],
    ["Rail", "rail"],
  ]) {
    await choose(style!);
    await expect
      .element(page.elementLocator(document.querySelector("[data-collection-style]")!))
      .toHaveAttribute("data-collection-style", value!);
    expect(JSON.parse(localStorage.getItem("sidebar-collections-style-v1")!)).toBe(value);
    if (value === "rail") {
      const shortLabel = groupButton("Grupo corto con etiqueta completa").element();
      const following = groupButton("Grupo siguiente").element();
      expect(following.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        shortLabel.getBoundingClientRect().bottom,
      );
      const oversizedName = "Una etiqueta vertical muy larga ".repeat(4);
      await act(() =>
        appAtomRegistry.set(
          state.atoms.get(ENVIRONMENT_ID)!,
          AsyncResult.success({
            revision: 0,
            ...state.model!,
            groups: state.model!.groups.map((group) =>
              group.id === "accounts" || group.id === "short"
                ? { ...group, name: oversizedName }
                : group,
            ),
          }),
        ),
      );
      const byId = (id: string) =>
        [...document.querySelectorAll<HTMLElement>('[data-rail-part="label"]')].find(
          (element) => element.dataset.sidebarRow === collectionRowId(ENVIRONMENT_ID, id),
        )!;
      await vi.waitFor(() => {
        const before = byId("accounts");
        const last = byId("short");
        const list = last.closest('[data-rail-part="root"]')!.parentElement!;
        expect(before.getBoundingClientRect().bottom).toBeLessThanOrEqual(
          list.getBoundingClientRect().bottom - 4,
        );
        expect(
          last.closest('[data-pure-rail="labels"]')!.getBoundingClientRect().bottom,
        ).toBeLessThanOrEqual(list.getBoundingClientRect().bottom - 4);
      });
      await act(() =>
        appAtomRegistry.set(
          state.atoms.get(ENVIRONMENT_ID)!,
          AsyncResult.success({ revision: 0, ...state.model! }),
        ),
      );
    }
    await vi.waitFor(() => {
      expect(gap("Project 01", "Project 04")).toBe(9);
      expect(gap("Project 04", "Project 03")).toBe(9);
      expect(gap("Project 03", "Libros contables")).toBe(9);
    });
    await act(() => (groupButton("Funcionando").element() as HTMLElement).focus());
    await userEvent.keyboard("{Tab}{Shift>}{Tab}{/Shift}");
    const focused = groupButton("Funcionando").element();
    expect.soft(focused.matches(":focus-visible")).toBe(true);
    expect.soft(getComputedStyle(focused).outlineStyle).toBe("solid");
    expect.soft(getComputedStyle(focused).outlineWidth).toBe("2px");
    const menu = page
      .getByRole("button", { name: "Group actions for Funcionando", exact: true })
      .element();
    const caption = focused.closest('[data-rail-part="caption"]')!;
    if (value === "bracket") {
      await emitThreadShell(threads[4]!, {
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("approval-rail"),
          kind: "permission",
          createdAt: DateTime.makeUnsafe("2026-03-18T00:00:00.000Z"),
        },
      });
      const badge = page.getByRole("button", { name: /Needs you .1.*Thread rail-4/ });
      await expect.element(badge).toBeVisible();
      expect(badge.element().getBoundingClientRect().right).toBeLessThanOrEqual(
        menu.getBoundingClientRect().left,
      );
      await emitThreadShell(threads[4]!, { pendingRuntimeRequest: null });
      await expect.element(badge).not.toBeInTheDocument();
      expect
        .soft(menu.getBoundingClientRect().top)
        .toBeGreaterThanOrEqual(caption.getBoundingClientRect().top);
      expect
        .soft(menu.getBoundingClientRect().bottom)
        .toBeLessThanOrEqual(caption.getBoundingClientRect().bottom);
    }
    if (import.meta.env.VITE_SIDEBAR_RAIL_CAPTURE === "1")
      await page
        .elementLocator(focused.closest('[data-sidebar="sidebar"]')!)
        .screenshot({ path: `.t3/rail-captures/${value}-keyboard.png` });
    await userEvent.keyboard("{Enter}");
    await expect.element(folderHeader("Project 07")).toBeVisible();
    await groupButton("Funcionando").click();
    await expect.element(folderHeader("Project 07")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(groupButton("Funcionando").element());
    await act(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await commands.resetPointer();
    await expect.element(page.getByRole("tooltip")).not.toBeInTheDocument();
    for (const width of [485, 256]) {
      const railRoot = document.querySelector<HTMLElement>("[data-collection-style]")!;
      const sidebar = railRoot.closest<HTMLElement>('[data-sidebar="sidebar"]')!;
      const sidebarContainer = sidebar.closest<HTMLElement>('[data-slot="sidebar-container"]')!;
      sidebarContainer.style.width = `${width + 1}px`;
      await vi.waitFor(() => expect(sidebar.getBoundingClientRect().width).toBe(width));
      const pill = page.elementLocator(
        [...document.querySelectorAll<HTMLElement>('[data-rail-part="label"]')].find(
          (element) => element.dataset.sidebarRow === collectionRowId(ENVIRONMENT_ID, "done"),
        )!,
      );
      if (value === "bracket") {
        const count = pill.element().querySelector("span:nth-child(2)")!;
        expect.soft(getComputedStyle(count).display).not.toBe("none");
        expect.soft(count.getBoundingClientRect().width).toBeGreaterThan(0);
        expect.soft(count.textContent).toBe(normalCount);
      } else {
        expect.soft(pill.element().getAttribute("aria-label")).toBe(`Funcionando ${normalCount}`);
      }

      for (const theme of ["dark", "light"]) {
        document.documentElement.classList.toggle("dark", theme === "dark");
        await userEvent.keyboard("{Escape}");
        await settleAnimations();
        await expect.element(page.getByRole("tooltip")).not.toBeInTheDocument();
        if (import.meta.env.VITE_SIDEBAR_RAIL_CAPTURE === "1")
          await page.elementLocator(sidebar).screenshot({
            path: `.t3/rail-captures/${value}-${width}-${theme}.png`,
          });
      }
    }
    await expect.element(groupButton("Para más adelante")).toBeVisible();
    expect(document.querySelector('[data-rail-part="more-button"]')).toBeNull();
  }
  const dropBounds = groupButton("Contabilidad").element().getBoundingClientRect();
  await dragToPoint(folderHeader("Loose project").element(), {
    x: dropBounds.left + dropBounds.width / 2,
    y: Math.round(dropBounds.top + dropBounds.height / 2),
  });
  expect(state.writes.at(-1)?.operations).toContainEqual({
    type: "placeProject",
    projectId: ids[0],
    groupId: "accounts",
  });
  await choose("Rail with bracket");
  await dragTo(folderHeader("Project 03").element(), groupButton("Contabilidad").element());
  expect(state.writes.at(-1)?.operations).toContainEqual({
    type: "placeProject",
    projectId: ids[3],
    groupId: "accounts",
  });
  await settleAnimations();
  const pillBounds = groupButton("Funcionando").element().getBoundingClientRect();
  await dragToPoint(folderHeader("Project 04").element(), {
    x: pillBounds.left + pillBounds.width / 2,
    y: pillBounds.top + pillBounds.height / 2,
  });
  expect(state.writes.at(-1)?.operations).toContainEqual({
    type: "placeProject",
    projectId: ids[2],
    groupId: "done",
  });
  await groupButton("Funcionando").click();
  await expect.element(folderHeader("Project 04")).toBeVisible();
  await groupButton("Contabilidad").click();
  await groupButton("Grupo corto con etiqueta completa").click();
  document.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!.style.width = "257px";
  const priorityGroups = state.model!.groups.map((group) => ({
    ...group,
    orderKey:
      group.id === "accounts"
        ? "00"
        : group.id === "short"
          ? "01"
          : group.id === "programs"
            ? "02"
            : group.orderKey,
  }));
  const remote = AsyncResult.getOrElse(
    appAtomRegistry.get(state.atoms.get(ENVIRONMENT_ID)!),
    () => null,
  )!;
  await act(() =>
    appAtomRegistry.set(
      state.atoms.get(ENVIRONMENT_ID)!,
      AsyncResult.success({ ...remote, groups: priorityGroups }),
    ),
  );
  const caption = groupButton("En curso").element().closest('[data-rail-part="caption"]')!;
  await expect.element(groupButton("Contabilidad")).toBeVisible();
  await expect.element(groupButton("Grupo corto con etiqueta completa")).toBeVisible();
  expect(caption.getBoundingClientRect().height).toBeGreaterThan(16);
  expect(document.querySelector('[data-rail-part="more-button"]')).toBeNull();
  await act(() =>
    appAtomRegistry.set(
      state.atoms.get(ENVIRONMENT_ID)!,
      AsyncResult.success({
        ...remote,
        groups: priorityGroups.map((group) =>
          group.id === "programs"
            ? { ...group, name: "Programas con un nombre bastante largo" }
            : group,
        ),
      }),
    ),
  );
  await vi.waitFor(() => {
    expect(caption.getAttribute("data-leaf-only")).toBe("true");
    const leaf = groupButton("En curso").element().firstElementChild!;
    expect(leaf.clientWidth).toBeGreaterThanOrEqual(leaf.scrollWidth);
  });
  const action = page
    .getByRole("button", { name: "Group actions for En curso", exact: true })
    .element();
  expect(action.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    caption.getBoundingClientRect().top,
  );
  expect(action.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    caption.getBoundingClientRect().bottom,
  );
  if (import.meta.env.VITE_SIDEBAR_RAIL_CAPTURE === "1") {
    for (const theme of ["dark", "light"]) {
      document.documentElement.classList.toggle("dark", theme === "dark");
      await page
        .elementLocator(caption.closest('[data-sidebar="sidebar"]')!)
        .screenshot({ path: `.t3/rail-captures/bracket-priority-256-${theme}.png` });
    }
  }
  await act(() =>
    appAtomRegistry.set(
      state.atoms.get(ENVIRONMENT_ID)!,
      AsyncResult.success({ ...remote, groups: priorityGroups }),
    ),
  );
  await choose("Rail");
  await screen.rerender(<AppRoot key="reloaded" router={router} />);
  await expect
    .element(page.elementLocator(document.querySelector("[data-collection-style]")!))
    .toHaveAttribute("data-collection-style", "rail");
  await choose("Normal");
  await expect.element(header("Programas")).toBeVisible();
  expect(header("Programas").element().getBoundingClientRect().height).toBe(32);
  expect(document.querySelector("[data-collection-style]")).toBeNull();
  await screen.rerender(<AppRoot router={router} />);
  expect(JSON.parse(localStorage.getItem("sidebar-collections-style-v1")!)).toBe("normal");
});

it("keeps rail editors usable and folded groups out of drops and arrow navigation", async () => {
  await page.viewport(1400, 1000);
  state.atoms.clear();
  state.writes = [];
  state.rejectNext = false;
  localStorage.setItem("sidebar-collections-style-v1", JSON.stringify("bracket"));
  localStorage.setItem(
    "sidebar-collections-collapsed-v1",
    JSON.stringify({
      [collectionKey(ENVIRONMENT_ID, "accounts")]: true,
      [collectionKey(ENVIRONMENT_ID, "later")]: true,
    }),
  );
  using clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const member = ProjectId.make("audit-member");
  const alpha = threadWithHistory("audit-alpha", 1);
  using _environment = installFakeEnvironment(
    [alpha, { ...threadWithHistory("audit-member", 1), projectId: member }],
    {
      acceptCommands: true,
      extraProjects: [{ id: member, title: "Member project" }],
    },
  );
  const initial = {
    groups: [
      { id: "accounts", name: "Contabilidad con muchos proyectos", parentId: null, orderKey: "a" },
      { id: "later", name: "Para más adelante", parentId: null, orderKey: "b" },
      {
        id: "programs",
        name: "Programas con un nombre bastante largo",
        parentId: null,
        orderKey: "c",
      },
      { id: "active", name: "En curso", parentId: "programs", orderKey: "a" },
    ],
    placements: [
      { projectId: PROJECT_ID, groupId: null },
      { projectId: member, groupId: "active" },
    ],
    projectOrder: [PROJECT_ID, member],
  };
  state.model = initial;
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  // AppRoot mounts its own router and i18n provider.
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(folderHeader("render")).toBeVisible();
  await act(() =>
    appAtomRegistry.set(
      state.atoms.get(ENVIRONMENT_ID)!,
      AsyncResult.success({ revision: 0, ...initial }),
    ),
  );
  await expect.element(header("En curso")).toBeVisible();
  await settleAnimations();
  clock.mockReturnValue(1000);
  const leaf = header("En curso").element() as HTMLElement;
  const caption = leaf.closest<HTMLElement>('[data-rail-part="caption"]')!;
  await vi.waitFor(() => expect(caption.getAttribute("data-leaf-only")).toBe("true"));
  const tree = caption.closest('[data-rail-part="root"]')!.parentElement!;
  const visible = [...tree.querySelectorAll<HTMLElement>("[data-sidebar-row]")].filter(
    (row) => getComputedStyle(row).visibility === "visible",
  );
  const previous = visible[visible.indexOf(leaf) - 1]!;
  await act(() => previous.focus());
  await userEvent.keyboard("{ArrowDown}");
  expect.soft(document.activeElement).toBe(leaf);
  const hidden = [...caption.querySelectorAll<HTMLElement>("[data-collection-drop]")].filter(
    (control) => getComputedStyle(control).visibility === "hidden",
  );
  expect(hidden.length).toBeGreaterThan(0);
  expect
    .soft(hidden.every((control) => control.closest('[inert], [aria-hidden="true"]')))
    .toBe(true);
  const leafBounds = leaf.getBoundingClientRect();
  const captionBounds = caption.getBoundingClientRect();
  for (const control of hidden) {
    control.style.left = `${leafBounds.left - captionBounds.left}px`;
    control.style.top = `${leafBounds.top - captionBounds.top}px`;
    control.style.width = `${leafBounds.width}px`;
    control.style.height = `${leafBounds.height}px`;
  }
  await dragToPoint(
    folderHeader("render").element(),
    {
      x: Math.round(leafBounds.left + leafBounds.width / 2),
      y: Math.round(leafBounds.top + leafBounds.height / 2),
    },
    async () => {
      await vi.waitFor(() => expect(leaf.classList.contains("text-primary")).toBe(true));
      expect(hidden.some((control) => control.querySelector(".text-primary"))).toBe(false);
    },
  );
  expect
    .soft(state.writes.at(-1)?.operations)
    .toContainEqual({ type: "placeProject", projectId: PROJECT_ID, groupId: "active" });
  for (const control of hidden) control.removeAttribute("style");
  await settleAnimations();
  const remote = AsyncResult.getOrElse(
    appAtomRegistry.get(state.atoms.get(ENVIRONMENT_ID)!),
    () => null,
  )!;
  state.model = initial;
  await act(() =>
    appAtomRegistry.set(
      state.atoms.get(ENVIRONMENT_ID)!,
      AsyncResult.success({ ...remote, ...initial }),
    ),
  );
  document
    .querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')!
    .style.setProperty("--sidebar-width", "486px");
  let currentName = "En curso";
  for (const style of ["bracket", "rail"]) {
    if (style === "rail") {
      await groupAction(currentName, "Style");
      await page.getByRole("menuitemradio", { name: "Rail", exact: true }).click();
      await settleAnimations();
    }
    await groupAction(currentName, "Rename");
    const editor = document.querySelector<HTMLInputElement>('input[aria-label="Group name"]')!;
    await act(() => {});
    expect.soft(getComputedStyle(editor).visibility).toBe("visible");
    expect.soft(editor.getBoundingClientRect().width).toBeGreaterThanOrEqual(128);
    expect.soft(document.activeElement).toBe(editor);
    if (
      getComputedStyle(editor).visibility !== "visible" ||
      editor.getBoundingClientRect().width < 128
    ) {
      await act(() =>
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      );
      continue;
    }
    if (import.meta.env.VITE_SIDEBAR_RAIL_CAPTURE === "1")
      await page
        .elementLocator(editor.closest('[data-sidebar="sidebar"]')!)
        .screenshot({ path: `.t3/rail-captures/${style}-rename.png` });
    currentName = `Renamed ${style}`;
    await page.getByRole("textbox", { name: "Group name" }).fill(currentName);
    await userEvent.keyboard("{Enter}");
    await expect.element(header(currentName)).toBeVisible();
    expect(state.writes.at(-1)?.operations).toEqual([
      { type: "renameGroup", id: "active", name: currentName },
    ]);
    await groupAction(currentName, "Rename");
    await page.getByRole("textbox", { name: "Group name" }).fill("Discarded rename");
    const writes = state.writes.length;
    await userEvent.keyboard("{Escape}");
    await expect.element(header(currentName)).toBeVisible();
    expect(state.writes.length).toBe(writes);
  }
});

it("keeps empty groups and their pill actions reachable", async () => {
  await page.viewport(1400, 1000);
  state.atoms.clear();
  state.writes = [];
  state.rejectNext = false;
  localStorage.setItem("sidebar-collections-style-v1", JSON.stringify("rail"));
  localStorage.setItem(
    "sidebar-collections-collapsed-v1",
    JSON.stringify({
      [collectionKey(ENVIRONMENT_ID, "occupied")]: true,
      [collectionKey(ENVIRONMENT_ID, "collapsed-empty")]: true,
      [collectionKey(ENVIRONMENT_ID, "expanded-empty")]: false,
    }),
  );
  using clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const member = ProjectId.make("empty-group-member");
  const alpha = threadWithHistory("empty-group-alpha", 1);
  using _environment = installFakeEnvironment(
    [alpha, { ...threadWithHistory("empty-group-member", 1), projectId: member }],
    {
      acceptCommands: true,
      extraProjects: [{ id: member, title: "Member project" }],
    },
  );
  state.model = {
    groups: [
      { id: "occupied", name: "Existing group", parentId: null, orderKey: "a" },
      { id: "expanded-empty", name: "Expanded empty", parentId: null, orderKey: "b" },
      { id: "collapsed-empty", name: "Collapsed empty", parentId: null, orderKey: "c" },
    ],
    placements: [
      { projectId: PROJECT_ID, groupId: null },
      { projectId: member, groupId: "occupied" },
    ],
    projectOrder: [PROJECT_ID, member],
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  // AppRoot mounts its own router and i18n provider.
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(folderHeader("render")).toBeVisible();
  await act(() =>
    appAtomRegistry.set(
      state.atoms.get(ENVIRONMENT_ID)!,
      AsyncResult.success({ revision: 0, ...state.model! }),
    ),
  );
  await expect.element(header("Existing group")).toBeVisible();
  const { sidebarExcludedEnvironmentIds } = useUiStateStore.getState();
  try {
    await act(() => useUiStateStore.setState({ sidebarExcludedEnvironmentIds: [ENVIRONMENT_ID] }));
    await expect.element(header("Existing group")).not.toBeInTheDocument();
    await expect.element(header("Expanded empty")).not.toBeInTheDocument();
  } finally {
    await act(() => useUiStateStore.setState({ sidebarExcludedEnvironmentIds }));
  }
  await expect.element(header("Existing group")).toBeVisible();
  expect(state.writes).toHaveLength(0);
  await settleAnimations();
  let phase = 1000;
  const advance = () => clock.mockReturnValue((phase += 1000));
  const checkEmptyGroup = (name: string, expanded: boolean) => {
    const button = header(name).element() as HTMLButtonElement;
    expect(button.getAttribute("aria-expanded")).toBe(String(expanded));
    button.focus();
    expect(document.activeElement).toBe(button);
    button.blur();
  };
  const openPicker = async (name: string) => {
    advance();
    await userEvent.hover(header(name));
    await page.getByRole("button", { name: `Group actions for ${name}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Add projects…", exact: true }).click();
    await expect
      .element(page.getByRole("heading", { name: "Add projects…", exact: true }))
      .toBeVisible();
  };
  checkEmptyGroup("Expanded empty", true);
  checkEmptyGroup("Collapsed empty", false);
  await openPicker("Existing group");
  await userEvent.keyboard("{Escape}");
  advance();
  await page.getByRole("button", { name: "New group…", exact: true }).click();
  await page.getByRole("textbox", { name: "Group name" }).fill("Empty rail");
  await userEvent.keyboard("{Enter}");
  await expect.element(header("Empty rail")).toBeVisible();
  await settleAnimations();
  checkEmptyGroup("Empty rail", true);
  advance();
  await header("Empty rail").click();
  checkEmptyGroup("Empty rail", false);
  advance();
  await header("Empty rail").click();
  checkEmptyGroup("Empty rail", true);
  if (import.meta.env.VITE_SIDEBAR_RAIL_CAPTURE === "1")
    await page
      .elementLocator(header("Empty rail").element().closest('[data-sidebar="sidebar"]')!)
      .screenshot({ path: ".t3/rail-captures/rail-empty-expanded.png" });
  await openPicker("Empty rail");
  await page.getByRole("checkbox", { name: /^Member project/ }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(folderHeader("Member project")).toBeVisible();
  advance();
  document.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!.style.width = "486px";
  await groupAction("Empty rail", "Style");
  await page.getByRole("menuitemradio", { name: "Rail with bracket", exact: true }).click();
  await settleAnimations();
  advance();
  await page.getByRole("button", { name: "New group…", exact: true }).click();
  await page.getByRole("textbox", { name: "Group name" }).fill("Empty bracket");
  await userEvent.keyboard("{Enter}");
  await expect.element(header("Empty bracket")).toBeVisible();
  await settleAnimations();
  for (const expanded of [true, false, true]) {
    if (header("Empty bracket").element().getAttribute("aria-expanded") !== String(expanded)) {
      advance();
      await header("Empty bracket").click();
    }
    const button = header("Empty bracket").element() as HTMLButtonElement;
    expect(button.getAttribute("aria-expanded")).toBe(String(expanded));
    expect(button.firstElementChild!.getBoundingClientRect().width).toBeGreaterThan(0);
    button.focus();
    expect(document.activeElement).toBe(button);
    button.blur();
  }
  if (import.meta.env.VITE_SIDEBAR_RAIL_CAPTURE === "1")
    await page
      .elementLocator(header("Empty bracket").element().closest('[data-sidebar="sidebar"]')!)
      .screenshot({ path: ".t3/rail-captures/bracket-empty-expanded.png" });
  await userEvent.hover(header("Empty bracket"));
  await page.getByRole("button", { name: "Group actions for Empty bracket", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add projects…", exact: true }).click();
  await expect
    .element(page.getByRole("heading", { name: "Add projects…", exact: true }))
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
});

const realRailFixture = {
  groups: [
    ["programas", null, "Programas"],
    ["patrimonio", null, "Patrimonio"],
    ["contabilidad", null, "Contabilidad"],
    ["legal", null, "Legal"],
    ["salud", null, "Salud"],
    ["casa", null, "Casa"],
    ["sin-proyecto", null, "No project"],
    ["programas-en-curso", "programas", "En curso"],
    ["programas-funcionando", "programas", "Funcionando"],
    ["programas-mas-adelante", "programas", "Para más adelante"],
    ["legal-en-curso", "legal", "En curso"],
    ["legal-en-espera", "legal", "En espera"],
    ["legal-mas-adelante", "legal", "Para más adelante"],
  ],
  projects: {
    "programas-en-curso": [
      "Project 01",
      "Project 02",
      "Project 03",
      "Project 04",
      "Project 05",
      "Project 06",
    ],
    "programas-funcionando": [
      "Project 07",
      "Project 08",
      "Project 09",
      "Project 10",
      "Project 11",
      "Project 12",
      "Project 13",
      "Project 14",
      "Project 15",
      "Project 16",
      "Project 17",
      "Project 18",
      "Project 19",
    ],
    "programas-mas-adelante": ["Project 20", "Project 21"],
    contabilidad: ["Project 22", "Project 23", "Project 24", "Project 25", "Project 26"],
    salud: ["Project 27", "Project 28", "Project 29"],
    casa: ["Project 30", "Project 31"],
    "sin-proyecto": ["No project"],
    "legal-en-curso": ["Project 32", "Project 33", "Project 34", "Project 35"],
    "legal-en-espera": ["Project 36", "Project 37"],
    "legal-mas-adelante": ["Project 38"],
    patrimonio: ["Project 39", "Project 40"],
  },
} as const;

it.each(
  (["rail", "bracket"] as const).flatMap((style) =>
    [485, 256].flatMap((width) =>
      ["open", "mixed", "all", "pair", "triple", "adjacent"].map((pattern) => ({
        style,
        width,
        pattern,
      })),
    ),
  ),
)(
  "keeps every real-layout group reachable ($style, $width, $pattern)",
  async ({ style, width, pattern }) => {
    await page.viewport(1400, 4600);
    state.atoms.clear();
    state.writes = [];
    state.rejectNext = false;
    localStorage.setItem("sidebar-collections-style-v1", JSON.stringify("normal"));
    const closed =
      pattern === "mixed"
        ? [
            "programas-funcionando",
            "programas-mas-adelante",
            "patrimonio",
            "contabilidad",
            "legal",
            "casa",
          ]
        : pattern === "all"
          ? realRailFixture.groups.filter(([, parent]) => parent === null).map(([id]) => id)
          : pattern === "open"
            ? []
            : [
                "programas-funcionando",
                "programas-mas-adelante",
                "patrimonio",
                "contabilidad",
              ].slice(0, pattern === "pair" ? 2 : pattern === "triple" ? 3 : 4);
    localStorage.setItem(
      "sidebar-collections-collapsed-v1",
      JSON.stringify(
        Object.fromEntries(closed.map((id) => [collectionKey(ENVIRONMENT_ID, id), true])),
      ),
    );
    using clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const projects = Object.entries(realRailFixture.projects).flatMap(([groupId, names]) =>
      names.map((title, index) => ({ id: ProjectId.make(`${groupId}-${index}`), title, groupId })),
    );
    const alpha = threadWithHistory("rail-proof", 1);
    const threads = projects.flatMap((project, index) =>
      Array.from({ length: index === 0 ? 4 : 1 }, (_, j) => ({
        ...threadWithHistory(`rail-proof-${index}-${j}`, 1),
        projectId: project.id,
      })),
    );
    using _environment = installFakeEnvironment([alpha, ...threads], {
      acceptCommands: true,
      extraProjects: projects,
    });
    const groups = realRailFixture.groups.map(([id, parentId, name], index) => ({
      id,
      parentId,
      name,
      orderKey: String(index).padStart(2, "0"),
    }));
    state.model = {
      groups,
      placements: projects.map(({ id, groupId }) => ({ projectId: id, groupId })),
      projectOrder: [PROJECT_ID, ...projects.map(({ id }) => id)],
    };
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: true,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
    );
    await router.load();
    // AppRoot owns the router and i18n providers.
    await using _screen = await render(<AppRoot router={router} />, { router: false });
    await expect.element(folderHeader("Project 01")).toBeVisible();
    document
      .querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')!
      .style.setProperty("--sidebar-width", `${width + 1}px`);
    if (folderHeader("Project 01").element().getAttribute("aria-expanded") !== "true")
      await folderHeader("Project 01").click();
    await settleAnimations();
    const rows = () => [...document.querySelectorAll<HTMLElement>("[data-sidebar-folder-group]")];
    const baseline = rows().map((row, index, all) => ({
      id: row.dataset.sidebarFolderGroup!,
      height: row.getBoundingClientRect().height,
      gap: index
        ? row.getBoundingClientRect().top - all[index - 1]!.getBoundingClientRect().bottom
        : 0,
    }));
    // Opening a group can scroll the lower pane to the route. Compare positions in its content.
    const content = rows()[0]!.closest('[data-slot="sidebar-content"]')!;
    const origin = rows()[0]!.getBoundingClientRect().top - content.getBoundingClientRect().top;
    await act(() =>
      appAtomRegistry.set(
        state.atoms.get(ENVIRONMENT_ID)!,
        AsyncResult.success({ revision: 0, ...state.model! }),
      ),
    );
    await expect.element(header("Programas")).toBeVisible();
    await emitThreadShell(
      threads.find(
        (thread) =>
          thread.projectId ===
          projects.find((project) => project.groupId === "programas-funcionando")!.id,
      )!,
      { status: "running" },
    );
    await emitThreadShell(
      threads.find(
        (thread) =>
          thread.projectId ===
          projects.find((project) => project.groupId === "legal-en-espera")!.id,
      )!,
      { status: "idle" },
    );
    await groupAction("Programas", "Style");
    await page
      .getByRole("menuitemradio", {
        name: style === "rail" ? "Rail" : "Rail with bracket",
        exact: true,
      })
      .click();
    await settleAnimations();
    const byId = (id: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[data-rail-part="label"]')].find(
        (button) => button.dataset.sidebarRow === collectionRowId(ENVIRONMENT_ID, id),
      )!;
    if (style === "rail") {
      let expectedTop = content.getBoundingClientRect().top + origin;
      for (const [index, row] of rows().entries()) {
        const original = baseline.find(
          (entry) => entry.id === row.dataset.sidebarFolderGroup?.split(":collection:")[0],
        )!;
        if (index) expectedTop += baseline[1]!.gap;
        expect(row.getBoundingClientRect().height).toBe(original.height);
        expect(row.getBoundingClientRect().top).toBe(expectedTop);
        expectedTop += original.height;
      }
    }
    const collapsedButtons = () =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[data-rail-part="label"][aria-expanded="false"]',
        ),
      ].filter((button) => !button.closest("[hidden]"));
    const intersects = (a: DOMRect, b: DOMRect) =>
      Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
      Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
    const closedIds = collapsedButtons().map((button) => button.dataset.sidebarRow!);
    if (style === "bracket") {
      for (const section of document.querySelectorAll<HTMLElement>('[data-rail-part="section"]')) {
        const caption = section.querySelector<HTMLElement>(':scope > [data-rail-part="caption"]');
        expect(Number.parseFloat(getComputedStyle(section).paddingTop)).toBe(
          caption ? Math.max(0, caption.offsetHeight - 16) : 0,
        );
      }
      if (pattern === "mixed") {
        const pill = collapsedButtons()[0]!;
        await userEvent.hover(pill);
        const menu = pill
          .closest('[data-rail-part="control"]')!
          .querySelector('[data-rail-part="menu"] button')!;
        expect(menu.getBoundingClientRect().right).toBeLessThanOrEqual(
          pill.getBoundingClientRect().right,
        );
        expect(menu.getBoundingClientRect().left).toBeGreaterThanOrEqual(
          pill.getBoundingClientRect().left,
        );
      }
    }
    if (style === "rail" && pattern === "mixed") {
      const bead = collapsedButtons()[0]!;
      await userEvent.hover(bead);
      const actions = bead
        .closest('[data-rail-part="control"]')!
        .querySelector<HTMLButtonElement>('[data-rail-part="menu"] button')!;
      await page.elementLocator(actions).click();
      await expect.element(page.getByRole("menuitem", { name: "Focus group" })).toBeVisible();
      await userEvent.keyboard("{Escape}");
      await userEvent.hover(bead);
      const cardRow = bead
        .closest('[data-pure-rail="bead"]')!
        .querySelector<HTMLButtonElement>('[data-pure-rail="card"] button')!;
      clock.mockReturnValue(1000);
      await page.elementLocator(cardRow).click();
      await expect
        .element(page.elementLocator(byId("programas-funcionando")))
        .toHaveAttribute("aria-expanded", "true");
      clock.mockReturnValue(2000);
      await page.elementLocator(byId("programas-funcionando")).click();
      await expect
        .element(page.elementLocator(byId("programas-funcionando")))
        .toHaveAttribute("aria-expanded", "false");
    }
    for (const button of collapsedButtons())
      for (const other of collapsedButtons())
        if (button !== other)
          expect(intersects(button.getBoundingClientRect(), other.getBoundingClientRect())).toBe(
            false,
          );
    if (
      import.meta.env.VITE_SIDEBAR_RAIL_CAPTURE === "1" &&
      (pattern === "mixed" || pattern === "all")
    ) {
      for (const theme of ["dark", "light"]) {
        document.documentElement.classList.toggle("dark", theme === "dark");
        await commands.resetPointer();
        await act(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        });
        const sidebarElement = document.querySelector<HTMLElement>('[data-sidebar="sidebar"]')!;
        sidebarElement.style.height = "1100px";
        const sidebar = page.elementLocator(sidebarElement);
        await sidebar.screenshot({
          path: `.t3/rail-fix-2/${style}-${width}-${theme}-${pattern}.png`,
        });
        if (pattern === "mixed") {
          await userEvent.hover(collapsedButtons()[0]!);
          await sidebar.screenshot({ path: `.t3/rail-fix-2/${style}-${width}-${theme}-hover.png` });
        }
        sidebarElement.style.removeProperty("height");
      }
    }
    let phase = 3000;
    for (const rowId of closedIds) {
      const button = [
        ...document.querySelectorAll<HTMLButtonElement>('[data-rail-part="label"]'),
      ].find((entry) => entry.dataset.sidebarRow === rowId);
      if (!button || button.closest("[hidden]")) continue;
      clock.mockReturnValue((phase += 1000));
      await commands.resetPointer();
      await act(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      button.scrollIntoView({ block: "center" });
      const box = button.getBoundingClientRect();
      expect(
        document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest("button"),
      ).toBe(button);
      await page
        .elementLocator(button)
        .click({ position: { x: box.width / 2, y: box.height / 2 } });
      await expect
        .element(
          page.elementLocator(
            [...document.querySelectorAll<HTMLButtonElement>('[data-rail-part="label"]')].find(
              (entry) => entry.dataset.sidebarRow === rowId,
            )!,
          ),
        )
        .toHaveAttribute("aria-expanded", "true");
    }
    const openLeaf = groups.find(
      (group) => group.parentId && byId(group.id)?.getAttribute("aria-expanded") === "true",
    );
    if (openLeaf) {
      clock.mockReturnValue((phase += 1000));
      await page.elementLocator(byId(openLeaf.id)).click();
      await expect
        .element(page.elementLocator(byId(openLeaf.id)))
        .toHaveAttribute("aria-expanded", "false");
    }
  },
);

it("keeps compact nested rail labels clear of collapsed beads", async () => {
  await page.viewport(1400, 1000);
  state.atoms.clear();
  state.writes = [];
  state.rejectNext = false;
  localStorage.setItem("sidebar-collections-style-v1", JSON.stringify("rail"));
  localStorage.setItem(
    "sidebar-collections-collapsed-v1",
    JSON.stringify(
      Object.fromEntries(
        ["closed-a", "closed-b", "closed-c", "next-closed"].map((id) => [
          collectionKey(ENVIRONMENT_ID, id),
          true,
        ]),
      ),
    ),
  );
  const first = ProjectId.make("compact-first");
  const second = ProjectId.make("compact-second");
  const third = ProjectId.make("compact-third");
  const fourth = ProjectId.make("compact-fourth");
  const alpha = threadWithHistory("compact-alpha", 1);
  using _environment = installFakeEnvironment([alpha], {
    acceptCommands: true,
    extraProjects: [
      { id: first, title: "First compact project" },
      { id: second, title: "Second compact project" },
      { id: third, title: "Third compact project" },
      { id: fourth, title: "Fourth compact project" },
    ],
  });
  state.model = {
    groups: [
      { id: "parent", name: "Parent", parentId: null, orderKey: "a" },
      { id: "child", name: "Subgroup", parentId: "parent", orderKey: "a" },
      ...["closed-a", "closed-b", "closed-c"].map((id) => ({
        id,
        name: id,
        parentId: "parent",
        orderKey: id,
      })),
      { id: "next-parent", name: "Next parent", parentId: null, orderKey: "b" },
      { id: "next-child", name: "Next subgroup", parentId: "next-parent", orderKey: "a" },
      { id: "next-closed", name: "Next closed", parentId: "next-parent", orderKey: "b" },
      { id: "third-parent", name: "Third parent", parentId: null, orderKey: "c" },
      { id: "third-child", name: "Third subgroup", parentId: "third-parent", orderKey: "a" },
      { id: "fourth", name: "Fourth group", parentId: null, orderKey: "d" },
    ],
    placements: [
      { projectId: PROJECT_ID, groupId: null },
      { projectId: first, groupId: "child" },
      { projectId: second, groupId: "next-child" },
      { projectId: third, groupId: "third-child" },
      { projectId: fourth, groupId: "fourth" },
    ],
    projectOrder: [PROJECT_ID, first, second, third, fourth],
  };
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  // AppRoot owns the router and i18n providers.
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(folderHeader("render")).toBeVisible();
  await act(() =>
    appAtomRegistry.set(
      state.atoms.get(ENVIRONMENT_ID)!,
      AsyncResult.success({ revision: 0, ...state.model! }),
    ),
  );
  await expect.element(header("Subgroup")).toBeVisible();
  await expect.element(header("Next subgroup")).toBeVisible();
  for (const name of [
    "First compact project",
    "Second compact project",
    "Third compact project",
    "Fourth compact project",
  ]) {
    if (folderHeader(name).element().getAttribute("aria-expanded") === "true")
      await folderHeader(name).click();
    expect(sortableRow(folderHeader(name).element()).getBoundingClientRect().height).toBe(32);
  }
  await act(() => (header("Subgroup").element() as HTMLElement).focus());
  await userEvent.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(folderHeader("First compact project").element());
  await settleAnimations();
  const beads = [
    ...document.querySelectorAll<HTMLElement>('[data-pure-rail="bead"]:not([hidden])'),
  ];
  expect(beads.length).toBeGreaterThan(0);
  expect(beads[0]?.getAttribute("data-more")).toBe("+3");
  expect(beads[0]?.hasAttribute("data-overflow")).toBe(true);
  const labels = [
    ...document.querySelectorAll<HTMLElement>('[data-pure-rail="labels"] [data-rail-part="label"]'),
  ];
  for (const bead of beads) {
    const a = bead.getBoundingClientRect();
    for (const label of labels) {
      const b = label.getBoundingClientRect();
      expect(
        Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
          Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top),
        `${bead.dataset.groupLabel} overlaps ${label.getAttribute("aria-label")}`,
      ).toBe(false);
    }
  }
  await groupAction("Parent", "New subgroup…");
  const editor = page.getByRole("textbox", { name: "Group name" });
  await expect.element(editor).toBeVisible();
  expect(editor.element().closest("[hidden]")).toBeNull();
  const editorBounds = editor.element().getBoundingClientRect();
  expect(editorBounds.width).toBeGreaterThanOrEqual(128);
  expect(document.elementFromPoint(editorBounds.left + 10, editorBounds.top + 10)).toBe(
    editor.element(),
  );
  await editor.fill("New compact subgroup");
  await userEvent.keyboard("{Enter}");
  expect(state.writes.at(-1)?.operations).toContainEqual(
    expect.objectContaining({ type: "createGroup", name: "New compact subgroup" }),
  );
  await groupAction("Subgroup", "Rename");
  await expect.element(editor).toBeVisible();
  expect(editor.element().closest("[hidden]")).toBeNull();
  expect(editor.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(128);
  await userEvent.keyboard("{Escape}");
});

it.each(["folder", "collection"] as const)(
  "drags a %s to the viewport bottom after dragging a thread group",
  async (kind) => {
    await page.viewport(1400, 900);
    state.atoms.clear();
    state.writes = [];
    state.rejectNext = false;
    localStorage.setItem("sidebar-collections-style-v1", JSON.stringify("normal"));
    localStorage.removeItem("sidebar-collections-collapsed-v1");
    localStorage.removeItem("t3code:sidebar:collapsed-groups");
    using clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const members = ["carried-a", "carried-b", "carried-c"].map((id) => threadWithHistory(id, 1));
    const alpha = threadWithHistory("after-group", 1);
    using _environment = installFakeEnvironment([alpha, ...members], {
      acceptCommands: true,
      settings: { threadGroupsEnabled: true },
    });
    state.model = {
      groups: [{ id: "target", name: "Target collection", parentId: null, orderKey: "a" }],
      placements: [{ projectId: PROJECT_ID, groupId: null }],
      projectOrder: [PROJECT_ID],
    };
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
    );
    await router.load();
    // AppRoot owns the router and i18n providers.
    await using _screen = await render(<AppRoot router={router} />, { router: false });
    await expect
      .element(page.getByText("Answer 0 for after-group.", { exact: true }))
      .toBeVisible();
    for (const [index, member] of members.entries()) {
      await emitThreadShell(member, {
        pinnedAt: DateTime.makeUnsafe("2026-03-18T09:00:00.000Z"),
        pinOrderKey: String(index),
        group: { id: "carried", name: "Carried threads" },
      });
    }
    const heading = page.getByRole("button", { name: /^Carried threads/ });
    await expect.element(heading).toBeVisible();
    await settleAnimations();
    clock.mockReturnValue(1000);
    const from = pressPoint(heading.element());
    await act(() => heading.element().dispatchEvent(pointer("pointerdown", from)));
    await act(() => document.dispatchEvent(pointer("pointermove", { x: from.x, y: from.y + 10 })));
    await vi.waitFor(() =>
      expect(heading.element().closest("li")!.classList.contains("z-20")).toBe(true),
    );
    await act(() => document.dispatchEvent(pointer("pointerup", from)));
    await settleAnimations();
    await act(() => updateClientSettings({ boringSidebarEnabled: true }));
    await expect.element(folderHeader("render")).toBeVisible();
    await act(() =>
      appAtomRegistry.set(
        state.atoms.get(ENVIRONMENT_ID)!,
        AsyncResult.success({ revision: 0, ...state.model! }),
      ),
    );
    await expect.element(header("Target collection")).toBeVisible();
    await settleAnimations();
    clock.mockReturnValue(2000);

    const target =
      kind === "folder" ? folderHeader("render").element() : header("Target collection").element();
    const viewport = target.closest('[data-slot="scroll-area-viewport"]')!;
    const to = { x: pressPoint(target).x, y: viewport.getBoundingClientRect().bottom - 8 };
    await dragToPoint(target, to);
  },
);
