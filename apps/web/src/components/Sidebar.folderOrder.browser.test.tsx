import { createMemoryHistory } from "@tanstack/react-router";
import { ProjectId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useUiStateStore } from "~/uiStateStore";
import {
  dispatchedCommands,
  emitProject,
  emitThreadShell,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  PROJECT_ID,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { THREAD_CONTEXT_DROP_EVENT } from "./chat/threadContextDrag";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const openWorkspaceDialog = vi.hoisted(() => vi.fn());
vi.mock(import("~/state/threadWorkspace"), async (original) => ({
  ...(await original()),
  canMoveThreadWorkspace: () => true,
  openThreadWorkspaceDialog: openWorkspaceDialog,
}));

const pointerEvent = (type: string, { x, y }: { readonly x: number; readonly y: number }) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    isPrimary: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    clientX: x,
    clientY: y,
  });

const pressPoint = (element: Element) => {
  const bounds = element.getBoundingClientRect();
  return { x: bounds.x + 16, y: bounds.y + bounds.height / 2 };
};

/** Presses `element`, moves in steps to `to`, and releases there. */
async function dragTo(
  element: Element,
  to: { readonly x: number; readonly y: number },
  preview?: () => Promise<void>,
  steps: readonly number[] = [0.5, 1],
) {
  const from = pressPoint(element);
  await act(() => {
    element.dispatchEvent(pointerEvent("pointerdown", from));
    document.dispatchEvent(pointerEvent("pointermove", { x: from.x, y: from.y + 10 }));
  });
  for (const step of steps) {
    await act(() =>
      document.dispatchEvent(
        pointerEvent("pointermove", {
          x: from.x + (to.x - from.x) * step,
          y: from.y + (to.y - from.y) * step,
        }),
      ),
    );
  }
  await preview?.();
  await act(() => document.dispatchEvent(pointerEvent("pointerup", to)));
}

const folderHeader = (name: string) => page.getByRole("button", { name: new RegExp(`^${name}`) });

/** The titles of a folder's thread rows, top to bottom. */
function folderTitles(name: string) {
  const folder = folderHeader(name).element().closest("[data-sidebar-folder-group]")!;
  return Array.from(
    folder.querySelectorAll('[data-testid="sidebar-row-folder"]'),
    (row) => row.textContent?.match(/Thread [a-z]+/)?.[0],
  );
}

const folderNames = () =>
  Array.from(
    document.querySelectorAll("[data-sidebar-folder-group] button[data-sidebar-row]"),
    (button) => button.textContent?.match(/render|other|fresh/)?.[0],
  );

const threadRow = (title: string) =>
  page.getByTestId("sidebar-row-folder").filter({ hasText: title }).element();

/** How far sorting moves a thread's row from its place. */
const rowShift = (title: string) =>
  new DOMMatrixReadOnly(getComputedStyle(threadRow(title).closest("li")!).transform).m42;

const activityTitles = () =>
  Array.from(
    document.querySelectorAll('[data-testid="sidebar-activity-row"]'),
    (row) => row.textContent?.match(/Thread [a-z]+/)?.[0],
  );

const activeReorders = () =>
  dispatchedCommands().filter((command) => command.type === "thread.active.reorder");

// One flow, since the app keeps its environment connection for the whole file.
it("keeps boring folders and their threads where the user put them", async () => {
  using _now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-03-18T09:30:00.000Z"));
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("alpha", 1);
  const bravo = threadWithHistory("bravo", 1);
  const charlie = threadWithHistory("charlie", 1);
  const delta = { ...threadWithHistory("delta", 1), projectId: ProjectId.make("project-other") };
  using _environment = installFakeEnvironment([alpha, bravo, charlie, delta], {
    acceptCommands: true,
    settings: { captainsEnabled: true },
    extraProjects: [{ id: delta.projectId, title: "other" }],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  using _order = { [Symbol.dispose]: () => useUiStateStore.setState({ projectOrder: [] }) };
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(folderHeader("other")).toBeVisible();
  await vi.waitFor(() =>
    expect(folderTitles("render")).toEqual(["Thread alpha", "Thread bravo", "Thread charlie"]),
  );

  // One timeline across projects, independent of the folders' manual order.
  const returned = DateTime.makeUnsafe("2026-03-18T08:00:00.000Z");
  await emitThreadShell(delta, { latestRunCompletedAt: returned, updatedAt: returned });
  const ready = ["Thread delta", "Thread alpha", "Thread bravo", "Thread charlie"];
  await vi.waitFor(() => expect(activityTitles()).toEqual(ready));

  // A thread only reorders within its own folder.
  await dragTo(threadRow("Thread delta"), pressPoint(threadRow("Thread alpha")));
  expect(folderTitles("other")).toEqual(["Thread delta"]);
  expect(folderTitles("render")).toEqual(["Thread alpha", "Thread bravo", "Thread charlie"]);
  expect(activeReorders()).toEqual([]);

  // An Active row dropped on another project's folder opens Move to project for that project.
  const renderHeader = folderHeader("render").element();
  // Small steps keep the lifted row under the pointer, as a slow hand drag does.
  await dragTo(
    threadRow("Thread delta"),
    pressPoint(renderHeader),
    async () => {
      await vi.waitFor(() => expect(renderHeader.hasAttribute("data-thread-move-over")).toBe(true));
      // The lifted row goes home, so it does not cover the folder.
      await vi.waitFor(() => expect(rowShift("Thread delta")).toBe(0));
    },
    Array.from({ length: 40 }, (_, index) => (index + 1) / 40),
  );
  expect(openWorkspaceDialog).toHaveBeenCalledWith(
    { environmentId: ENVIRONMENT_ID, threadId: delta.id },
    "project",
    PROJECT_ID,
  );
  expect(renderHeader.hasAttribute("data-thread-move-over")).toBe(false);
  expect(folderTitles("other")).toEqual(["Thread delta"]);
  expect(activeReorders()).toEqual([]);

  await dragTo(threadRow("Thread charlie"), pressPoint(threadRow("Thread alpha")), async () => {
    await vi.waitFor(() => {
      expect(rowShift("Thread charlie")).toBeLessThan(0);
      expect(rowShift("Thread alpha")).toBeGreaterThan(0);
    });
    // Folders open no section labels, so the list keeps its height and the shelves stay put.
    expect(document.querySelector('[data-slot="sidebar-content"]')!.className).not.toContain(
      "min-h-[calc(",
    );
  });
  await vi.waitFor(() =>
    expect(folderTitles("render")).toEqual(["Thread charlie", "Thread alpha", "Thread bravo"]),
  );
  const [reorder] = activeReorders();
  expect(activeReorders()).toEqual([
    expect.objectContaining({ threadId: ThreadId.make("charlie") }),
  ]);
  // The server saves the key and sends the thread back with it.
  const activeOrderKey = reorder?.type === "thread.active.reorder" ? reorder.orderKey : null;
  await emitThreadShell(charlie, { activeOrderKey });

  // Over a captain that would take the thread, the folder's rows stay in their places.
  await emitThreadShell(charlie, {
    activeOrderKey,
    captain: { promotedAt: "2026-03-18T09:00:00.000Z" },
  });
  await dragTo(
    threadRow("Thread bravo"),
    pressPoint(threadRow("Thread charlie")),
    async () => {
      await vi.waitFor(() =>
        expect(
          threadRow("Thread charlie").closest("li")!.querySelector("[data-thread-move-over]"),
        ).not.toBeNull(),
      );
      await vi.waitFor(() =>
        expect(["Thread charlie", "Thread alpha", "Thread bravo"].map(rowShift)).toEqual([0, 0, 0]),
      );
      // Leaving the window cancels the drag, so nothing moves to the captain.
      window.dispatchEvent(new Event("blur"));
    },
    Array.from({ length: 20 }, (_, index) => (index + 1) / 20),
  );
  expect(activeReorders()).toHaveLength(1);
  await emitThreadShell(charlie, { activeOrderKey, captain: null });

  // Dragging a folder row out of the list still mentions it in the composer.
  const composer = document.querySelector("[data-thread-context-drop]")!;
  const mentioned = vi.fn();
  composer.addEventListener(THREAD_CONTEXT_DROP_EVENT, (event) =>
    mentioned((event as CustomEvent).detail),
  );
  await dragTo(threadRow("Thread bravo"), pressPoint(composer));
  expect(mentioned).toHaveBeenCalledWith([{ environmentId: ENVIRONMENT_ID, threadId: bravo.id }]);
  expect(activeReorders()).toHaveLength(1);

  expect(activityTitles()).toEqual(ready);
  // Sending in the bottom thread and its run finishing only change its status, not its place.
  const sentAt = DateTime.makeUnsafe("2026-03-18T09:00:00.000Z");
  const sent = {
    latestUserMessageAt: sentAt,
    latestUserAuthoredMessageAt: sentAt,
    latestRunRequestedAt: sentAt,
    latestRunStartedAt: sentAt,
  };
  await emitThreadShell(bravo, { ...sent, status: "running", updatedAt: sentAt });
  await vi.waitFor(() => expect(threadRow("Thread bravo").textContent).toMatch(/Working/));
  expect(folderTitles("render")).toEqual(["Thread charlie", "Thread alpha", "Thread bravo"]);
  await vi.waitFor(() =>
    expect(activityTitles()).toEqual(["Thread delta", "Thread alpha", "Thread charlie"]),
  );
  const shelf = page.getByRole("button", { name: /Working 1/ });
  await shelf.click();
  await expect
    .element(page.getByTestId("sidebar-working-row").filter({ hasText: "Thread bravo" }))
    .toBeVisible();
  await emitThreadShell(bravo, {
    ...sent,
    status: "running",
    pendingRuntimeRequest: {
      kind: "user_input",
      id: RuntimeRequestId.make("question"),
      createdAt: sentAt,
    },
    updatedAt: sentAt,
  });
  const returnedOrder = ["Thread bravo", "Thread delta", "Thread alpha", "Thread charlie"];
  await vi.waitFor(() => expect(activityTitles()).toEqual(returnedOrder));
  expect(folderTitles("render")).toEqual(["Thread charlie", "Thread alpha", "Thread bravo"]);
  await emitThreadShell(bravo, { ...sent, status: "running", updatedAt: sentAt });
  await expect.element(shelf).toHaveAttribute("aria-expanded", "false");
  const finishedAt = DateTime.makeUnsafe("2026-03-18T09:05:00.000Z");
  await emitThreadShell(bravo, {
    ...sent,
    status: "completed",
    latestRunCompletedAt: finishedAt,
    updatedAt: finishedAt,
  });
  await vi.waitFor(() => expect(threadRow("Thread bravo").textContent).toMatch(/Done/));
  expect(folderTitles("render")).toEqual(["Thread charlie", "Thread alpha", "Thread bravo"]);

  await vi.waitFor(() => expect(activityTitles()).toEqual(returnedOrder));
  // A new thread enters above the one dragged to the top; the rest shift down in order.
  const echoCreatedAt = DateTime.makeUnsafe("2026-03-18T10:00:00.000Z");
  await emitThreadShell(threadWithHistory("echo", 1), {
    createdAt: echoCreatedAt,
    updatedAt: echoCreatedAt,
  });
  await vi.waitFor(() =>
    expect(folderTitles("render")).toEqual([
      "Thread echo",
      "Thread charlie",
      "Thread alpha",
      "Thread bravo",
    ]),
  );
  expect(activeReorders()).toHaveLength(1);

  // A dragged folder keeps its new place, which needs the manual project order.
  const [top, bottom] = folderNames() as [string, string];
  await dragTo(folderHeader(bottom).element(), pressPoint(folderHeader(top).element()));
  await vi.waitFor(() => expect(folderNames()).toEqual([bottom, top]));
  expect(getClientSettings().sidebarProjectSortOrder).toBe("manual");
  expect(useUiStateStore.getState().projectOrder[0]).toBe(`${ENVIRONMENT_ID}:/workspace/${bottom}`);

  // A new project's folder enters above the arranged folders, which keep their order.
  const fresh = ProjectId.make("project-fresh");
  await emitProject({ id: fresh, title: "fresh", createdAt: "2026-03-18T11:00:00.000Z" });
  await emitThreadShell(
    { ...threadWithHistory("foxtrot", 1), projectId: fresh },
    { createdAt: DateTime.makeUnsafe("2026-03-18T11:00:00.000Z") },
  );
  await vi.waitFor(() => expect(folderNames()).toEqual(["fresh", bottom, top]));
  await vi.waitFor(() =>
    expect(activityTitles()).toEqual(["Thread foxtrot", "Thread echo", ...returnedOrder]),
  );
  const divider = page.getByRole("separator", { name: "Resize activity" });
  const initial = Number(divider.element().getAttribute("aria-valuenow"));
  (divider.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(divider).toHaveAttribute("aria-valuenow", String(initial + 5));
  const dragDividerTo = async (target: typeof divider, beforeRelease?: () => void) => {
    await userEvent.hover(divider);
    await commands.pointerDown();
    try {
      await userEvent.hover(target);
      beforeRelease?.();
    } finally {
      await commands.pointerUp();
    }
  };
  const activity = page.getByRole("button", { name: /^Activity/ });
  const search = page.getByRole("combobox", { name: "Search threads" });
  const footer = page.elementLocator(document.querySelector('[data-sidebar="footer"]')!);
  // Leaving the window mid-drag puts the divider back.
  await dragDividerTo(footer, () => window.dispatchEvent(new Event("blur")));
  await expect.element(divider).toHaveAttribute("aria-valuenow", String(initial + 5));
  await dragDividerTo(footer);
  await expect.element(divider).toHaveAttribute("aria-valuenow", "100");
  await expect.element(activity).toBeVisible();
  await expect.element(page.getByTestId("sidebar-row-folder").first()).not.toBeVisible();
  await userEvent.fill(search, "bravo");
  await expect.element(page.getByRole("listbox", { name: "Thread search results" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await search.click();
  await expect.element(page.getByRole("listbox", { name: "Recent searches" })).toBeVisible();
  await expect.element(divider).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(divider).toHaveAttribute("aria-valuenow", "100");
  await dragDividerTo(search);
  await expect.element(divider).toHaveAttribute("aria-valuenow", "0");
  await expect.element(page.getByTestId("sidebar-activity-row").first()).not.toBeVisible();
  await expect.element(folderHeader("fresh")).toBeVisible();
  await divider.dblClick();
  await expect.element(divider).toHaveAttribute("aria-valuenow", String(initial + 5));
  (divider.element() as HTMLElement).focus();
  await userEvent.keyboard("{End}");
  await expect.element(divider).toHaveAttribute("aria-valuenow", "100");
  await userEvent.keyboard("{Home}");
  await expect.element(divider).toHaveAttribute("aria-valuenow", "0");
  await userEvent.keyboard("{Enter}");
  await expect.element(divider).toHaveAttribute("aria-valuenow", String(initial + 5));
  await divider.dblClick();
  await expect.element(divider).toHaveAttribute("aria-valuenow", String(initial));
  await activity.click();
  expect(activityTitles()).toEqual([]);
  expect(folderNames()).toEqual(["fresh", bottom, top]);
  await activity.click();
  await expect.element(divider).toHaveAttribute("aria-valuenow", String(initial));
  await page.getByTestId("sidebar-activity-row").filter({ hasText: "Thread bravo" }).click();
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${bravo.id}`),
  );
  expect(activeReorders()).toHaveLength(1);
  expect(folderNames()).toEqual(["fresh", bottom, top]);

  await page.viewport(850, 480);
  const upper = page.getByTestId("sidebar-activity-row").first().element().parentElement!;
  const lower = threadRow("Thread bravo").closest<HTMLElement>(
    '[data-slot="scroll-area-viewport"]',
  )!;
  const lowerPosition = lower.scrollTop;
  upper.scrollTop = 24;
  expect(upper.scrollTop).toBe(24);
  expect(lower.scrollTop).toBe(lowerPosition);
  lower.scrollTop = lowerPosition === 0 ? 12 : 0;
  expect(lower.scrollTop).not.toBe(lowerPosition);
  expect(upper.scrollTop).toBe(24);

  // Pinned threads sit above the folders and sort there.
  await page.viewport(1400, 900);
  const pinnedAt = DateTime.makeUnsafe("2026-03-18T11:30:00.000Z");
  await emitThreadShell(charlie, { pinnedAt, pinOrderKey: "h" });
  await emitThreadShell(alpha, { pinnedAt, pinOrderKey: "p" });
  const pinnedRow = (title: string) =>
    page.getByTestId("sidebar-row-card").filter({ hasText: title }).element();
  const pinnedTitles = () =>
    Array.from(
      document.querySelectorAll('[data-testid="sidebar-row-card"]'),
      (row) => row.textContent?.match(/Thread [a-z]+/)?.[0],
    );
  await vi.waitFor(() => expect(pinnedTitles()).toEqual(["Thread charlie", "Thread alpha"]));
  // The list ignores a press on a row that just moved on its own.
  using _later = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 1000);
  await dragTo(pinnedRow("Thread alpha"), pressPoint(pinnedRow("Thread charlie")));
  await vi.waitFor(() => expect(pinnedTitles()).toEqual(["Thread alpha", "Thread charlie"]));
  expect(dispatchedCommands().filter((command) => command.type === "thread.pin.reorder")).toEqual([
    expect.objectContaining({ threadId: alpha.id }),
  ]);
  expect(activeReorders()).toHaveLength(1);
});
