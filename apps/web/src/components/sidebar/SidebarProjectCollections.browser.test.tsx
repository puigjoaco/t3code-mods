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
import { page, userEvent, commands } from "vite-plus/test/browser";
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
      const text = shortLabel.firstElementChild!;
      const segment = sortableRow(shortLabel).querySelector('[data-rail-part="track"]')!;
      expect(text.scrollHeight).toBeGreaterThan(text.clientHeight);
      expect(shortLabel.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        segment.getBoundingClientRect().bottom,
      );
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
        expect(before.firstElementChild!.scrollHeight).toBeGreaterThan(
          before.firstElementChild!.clientHeight,
        );
        const list = last.closest('[data-rail-part="root"]')!.parentElement!;
        expect(before.getBoundingClientRect().bottom).toBeLessThanOrEqual(
          list.getBoundingClientRect().bottom - 4,
        );
        expect(
          last.closest('[data-rail-part="caption"]')!.getBoundingClientRect().bottom,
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
  document.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!.style.width = "486px";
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

it.each(
  (["bracket", "rail"] as const).flatMap((style) =>
    (["programs", "legal"] as const).map((parent) => [style, parent] as const),
  ),
)(
  "keeps nested collapsed groups clickable without overlapping their parent or adding gaps inside open groups (%s, %s)",
  async (initialStyle, parentId) => {
    await page.viewport(1400, 4600);
    state.atoms.clear();
    state.writes = [];
    state.rejectNext = false;
    localStorage.setItem("sidebar-collections-style-v1", JSON.stringify(initialStyle));
    localStorage.setItem("sidebar-collections-collapsed-v1", "{}");
    using clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const titles = [
      "Project 01",
      "Project 02",
      "Project 03",
      "Project 04",
      "Project 05",
      "Project 06",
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
      "Project 20",
      "Project 21",
      "Project 39",
      "Project 40",
      "Project 32",
      "Project 33",
      "Project 34",
      "Project 35",
      "Project 36",
      "Project 37",
      "Project 38",
      "Project 22",
      "Salud Personal",
      "Project 30",
      "Personal",
    ];
    const projects = titles.map((title, index) => ({ id: ProjectId.make(`real-${index}`), title }));
    const alpha = threadWithHistory("real-alpha", 1);
    const threads = projects.flatMap((project, index) =>
      Array.from({ length: index === 0 ? 10 : (index % 3) + 1 }, (_, j) => ({
        ...threadWithHistory(`real-${index}-${j}`, 1),
        projectId: project.id,
        ...(index === 0 ? { olderSettled: true as const } : {}),
      })),
    );
    using _environment = installFakeEnvironment([alpha, ...threads], {
      acceptCommands: true,
      extraProjects: projects,
      olderSettledBefore: "2026-03-18T00:00:00.000Z",
    });
    const groups = [
      { id: "programs", name: "Programas", parentId: null, orderKey: "a" },
      { id: "active", name: "En curso", parentId: "programs", orderKey: "a" },
      { id: "working", name: "Funcionando", parentId: "programs", orderKey: "b" },
      { id: "later", name: "Para más adelante", parentId: "programs", orderKey: "c" },
      { id: "property", name: "Patrimonio", parentId: null, orderKey: "b" },
      { id: "legal", name: "Legal", parentId: null, orderKey: "c" },
      { id: "cases", name: "En curso", parentId: "legal", orderKey: "a" },
      { id: "waiting", name: "En espera", parentId: "legal", orderKey: "b" },
      { id: "future", name: "Para más adelante", parentId: "legal", orderKey: "c" },
      ...["Contabilidad", "Salud", "Casa", "Personal"].map((name, index) => ({
        id: `other-${index}`,
        name,
        parentId: null,
        orderKey: `d${index}`,
      })),
    ];
    const placement = (index: number) =>
      index < 6
        ? "active"
        : index < 19
          ? "working"
          : index < 21
            ? "later"
            : index < 23
              ? "property"
              : index < 27
                ? "cases"
                : index < 29
                  ? "waiting"
                  : index === 29
                    ? "future"
                    : `other-${index - 30}`;
    state.model = {
      groups,
      placements: projects.map((project, index) => ({
        projectId: project.id,
        groupId: placement(index),
      })),
      projectOrder: [PROJECT_ID, ...projects.map((project) => project.id)],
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
    await expect.element(header("Programas")).toBeVisible();
    const byId = (id: string) =>
      [...document.querySelectorAll<HTMLElement>('[data-rail-part="label"]')].find(
        (element) => element.dataset.sidebarRow === collectionRowId(ENVIRONMENT_ID, id),
      )!;
    const label = (id: string) => page.elementLocator(byId(id));
    const section = (id: string) =>
      [...document.querySelectorAll<HTMLElement>("[data-sidebar-collection-group]")].find(
        (element) => element.dataset.sidebarCollectionGroup === collectionRowId(ENVIRONMENT_ID, id),
      )!;
    let phase = 1000;
    const click = async (id: string) => {
      clock.mockReturnValue((phase += 1000));
      await label(id).click();
    };
    const setExpanded = async (id: string, expanded: boolean) => {
      if (byId(id).getAttribute("aria-expanded") !== String(expanded)) await click(id);
      await expect.element(label(id)).toHaveAttribute("aria-expanded", String(expanded));
    };
    const intersects = (first: DOMRect, second: DOMRect) =>
      Math.min(first.right, second.right) > Math.max(first.left, second.left) &&
      Math.min(first.bottom, second.bottom) > Math.max(first.top, second.top);
    const assertReachable = (id: string) => {
      const button = byId(id);
      button.scrollIntoView({ block: "center", inline: "nearest" });
      const box = button.getBoundingClientRect();
      expect(
        document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest("button"),
      ).toBe(button);
    };
    const assertMenuClear = (ownerId: string, otherIds: readonly string[]) => {
      const menu = byId(ownerId)
        .closest('[data-rail-part="control"]')!
        .querySelector('[data-rail-part="menu"] button')!;
      for (const id of otherIds)
        expect(intersects(menu.getBoundingClientRect(), byId(id).getBoundingClientRect())).toBe(
          false,
        );
    };
    clock.mockReturnValue((phase += 1000));
    if (folderHeader(titles[0]!).element().getAttribute("aria-expanded") !== "true")
      await folderHeader(titles[0]!).click();
    await settleAnimations();
    const leaves = groups.filter((group) => group.parentId !== null);
    const baseGaps = new Map(
      leaves.map((group) => {
        const rows = [
          ...section(group.id).querySelectorAll<HTMLElement>("[data-sidebar-folder-group]"),
        ];
        return [
          group.id,
          rows
            .slice(1)
            .map(
              (row, index) =>
                row.getBoundingClientRect().top - rows[index]!.getBoundingClientRect().bottom,
            ),
        ];
      }),
    );
    const children = groups.filter((group) => group.parentId === parentId).map((group) => group.id);
    for (const [pattern, closed] of [
      ["first", [children[0]!]],
      ["middle", [children[1]!]],
      ["last", [children[2]!]],
      ["all", children],
    ] as const) {
      for (const id of children) await setExpanded(id, !closed.includes(id));
      for (const width of [485, 256]) {
        document.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!.style.width =
          `${width + 1}px`;
        await expect.element(label(parentId)).toHaveAttribute("aria-expanded", "true");
        for (const id of closed) {
          await expect.element(label(id)).toBeVisible();
          expect(
            intersects(byId(parentId).getBoundingClientRect(), byId(id).getBoundingClientRect()),
          ).toBe(false);
          assertReachable(parentId);
          assertReachable(id);
        }
        for (const group of leaves.filter(
          (group) => byId(group.id).getAttribute("aria-expanded") === "true",
        )) {
          const rows = [
            ...section(group.id).querySelectorAll<HTMLElement>("[data-sidebar-folder-group]"),
          ];
          expect(section(group.id).getBoundingClientRect().bottom).toBe(
            rows.at(-1)!.getBoundingClientRect().bottom,
          );
          expect(
            rows
              .slice(1)
              .map(
                (row, index) =>
                  row.getBoundingClientRect().top - rows[index]!.getBoundingClientRect().bottom,
              ),
          ).toEqual(baseGaps.get(group.id));
        }
        if (initialStyle === "rail" && pattern === "all") {
          const strip = section(parentId).querySelector(
            '[data-rail-part="boundary"] > [data-rail-part="caption"]',
          )!;
          expect(section(parentId).getBoundingClientRect().height).toBe(
            strip.getBoundingClientRect().height,
          );
        }
        await userEvent.hover(byId(parentId));
        assertMenuClear(parentId, closed);
        for (const id of closed) assertReachable(id);
        await userEvent.hover(byId(closed[0]!));
        assertMenuClear(closed[0]!, [parentId, ...closed.slice(1)]);
        assertReachable(parentId);
        if (pattern === "first") {
          await click(closed[0]!);
          await expect.element(label(closed[0]!)).toHaveAttribute("aria-expanded", "true");
          expect(document.activeElement).toBe(byId(closed[0]!));
          clock.mockReturnValue((phase += 1000));
          await userEvent.keyboard("{Enter}");
          await expect.element(label(closed[0]!)).toHaveAttribute("aria-expanded", "false");
        }
        await commands.resetPointer();
        await act(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        });
        if (import.meta.env.VITE_SIDEBAR_RAIL_CAPTURE === "1") {
          document.documentElement.classList.add("dark");
          await vi.waitFor(() =>
            expect(document.querySelector('[data-slot="tooltip-popup"]')).toBeNull(),
          );
          await page
            .elementLocator(document.querySelector('[data-sidebar="sidebar"]')!)
            .screenshot({
              path: `.t3/rail-captures/nested-${initialStyle}-${parentId}-${pattern}-${width}-dark.png`,
            });
        }
      }
    }
    if (
      initialStyle === "rail" &&
      parentId === "programs" &&
      import.meta.env.VITE_SIDEBAR_RAIL_CAPTURE === "1"
    ) {
      for (const id of children) await setExpanded(id, true);
      await setExpanded("programs", false);
      const capture = async (state: string, width: number, theme = "dark") => {
        document.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!.style.width =
          `${width + 1}px`;
        document.documentElement.classList.toggle("dark", theme === "dark");
        await commands.resetPointer();
        await act(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        });
        await vi.waitFor(() =>
          expect(document.querySelector('[data-slot="tooltip-popup"]')).toBeNull(),
        );
        await page.elementLocator(document.querySelector('[data-sidebar="sidebar"]')!).screenshot({
          path: `.t3/rail-captures/rail-${width}-${theme}-${state}.png`,
        });
      };
      for (const width of [485, 256]) await capture("parent-collapsed", width);
      for (const group of groups.filter((group) => group.parentId === null))
        await setExpanded(group.id, false);
      for (const width of [485, 256]) await capture("all-collapsed", width);
      await capture("all-collapsed", 485, "light");
    }
  },
);
