import { createMemoryHistory } from "@tanstack/react-router";
import {
  ProjectId,
  SidebarLayoutError,
  type SidebarLayout,
  type SidebarLayoutApplyInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { PROJECT_FOLDER_PREVIEW_COUNT } from "@t3tools/client-runtime/state/thread-list";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type * as Context from "effect/Context";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "../../index.css";
import { AppRoot } from "../../AppRoot";
import "../ChatView";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { getRouter } from "../../router";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useThreadSelectionStore } from "../../threadSelectionStore";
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

vi.mock(import("../../rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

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
        const inverse: import("@t3tools/contracts").SidebarLayoutOperation[] = [];
        for (const op of input.operations) {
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

it("creates, drags, collapses independently and deletes with the existing Undo; hides all group UI on older servers", async () => {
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
  await act(() => {
    router.history.push(`/${ENVIRONMENT_ID}/${beta.id}`);
  });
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
  const alphaRow = page
    .getByRole("button", { name: "Thread alpha, render", exact: true })
    .element();
  const charlieRow = page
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

  await act(() => (recent.element() as HTMLElement).click());
  await emitThreadShell(resolved[0]!, { settledOverride: null, settledAt: null });
  await vi.waitFor(() => expect(idleRows()).toHaveLength(1));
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
