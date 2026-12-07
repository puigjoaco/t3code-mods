import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { createSidebarListMotion } from "./Sidebar.motion";
import { createSidebarShiftGuard } from "./Sidebar.shiftGuard";

function mountList(container: HTMLElement, names: readonly string[], insideFolder = false) {
  const list = document.createElement("ul");
  list.style.cssText = "position: relative; margin: 0; padding: 0; width: 200px; list-style: none";
  const rowList = insideFolder ? document.createElement("ul") : list;
  if (insideFolder) {
    const folder = document.createElement("li");
    folder.dataset.sidebarFolderGroup = "";
    folder.style.position = "relative";
    folder.append(rowList);
    list.append(folder);
  }
  const pressed: string[] = [];
  const rows = new Map<string, HTMLLIElement>();
  const add = (name: string) => {
    const row = document.createElement("li");
    row.style.height = "40px";
    const button = document.createElement("button");
    button.textContent = name;
    button.addEventListener("click", () => pressed.push(name));
    row.append(button);
    rowList.append(row);
    rows.set(name, row);
  };
  for (const name of names) add(name);
  container.append(list);
  const guard = createSidebarShiftGuard(list);
  return {
    pressed,
    guard,
    button: (name: string) => rows.get(name)!.querySelector("button")!,
    add,
    remove: (name: string) => rows.get(name)!.remove(),
    [Symbol.dispose]: () => guard.dispose(),
  };
}

// Fake timers would not do: the browser runner advances them with real time while a userEvent
// command runs, so a slow click could outlast the guard's window before its press lands.
function manualClock() {
  let now = 0;
  const spy = vi.spyOn(performance, "now").mockImplementation(() => now);
  return {
    advance: (ms: number) => void (now += ms),
    [Symbol.dispose]: () => spy.mockRestore(),
  };
}

describe("sidebar shift guard", () => {
  it.each([false, true])(
    "drops a press on a row that slid up on its own (inside folder: %s)",
    async (insideFolder) => {
      await using screen = await render(null);
      using list = mountList(screen.container, ["A", "B", "C"], insideFolder);
      using clock = manualClock();

      list.remove("A");
      list.guard.update();
      await userEvent.click(list.button("B"));
      expect(list.pressed).toEqual([]);

      clock.advance(500);
      await userEvent.click(list.button("B"));
      expect(list.pressed).toEqual(["B"]);
    },
  );

  it("keeps rows that did not move, or barely moved, clickable", async () => {
    await using screen = await render(null);
    using list = mountList(screen.container, ["A", "B", "C"]);
    using _clock = manualClock();

    list.remove("C");
    list.button("A").closest("ul")!.style.paddingTop = "2px";
    list.guard.update();
    await userEvent.click(list.button("A"));
    await userEvent.click(list.button("B"));
    expect(list.pressed).toEqual(["A", "B"]);
  });

  it("lets the user act on the row their own press moved", async () => {
    await using screen = await render(null);
    using list = mountList(screen.container, ["A", "B", "C"]);
    using _clock = manualClock();
    list.button("A").addEventListener("click", () => {
      list.remove("A");
      list.guard.update();
    });

    await userEvent.click(list.button("A"));
    await userEvent.click(list.button("B"));
    expect(list.pressed).toEqual(["A", "B"]);
  });
});

function createMotionList(container: HTMLElement, grouped: boolean | "collection" = false) {
  const viewport = document.createElement("div");
  viewport.dataset.slot = "scroll-area-viewport";
  viewport.style.cssText = "height: 200px; overflow-y: auto; overflow-anchor: none";
  const list = document.createElement("ul");
  list.style.cssText = "position: relative; margin: 0; padding: 0; list-style: none";
  let rowList = list;
  if (grouped) {
    const spacer = document.createElement("li");
    spacer.style.height = "24px";
    const folder = document.createElement("li");
    folder.dataset.sidebarFolderGroup = "";
    folder.style.position = "relative";
    rowList = document.createElement("ul");
    rowList.style.cssText = "position: relative; margin: 0; padding: 0; list-style: none";
    folder.append(rowList);
    if (grouped === "collection") {
      const collection = document.createElement("li");
      collection.dataset.sidebarCollectionGroup = "collection";
      const title = document.createElement("div");
      title.style.height = "32px";
      const folders = document.createElement("ul");
      folders.append(folder);
      collection.append(title, folders);
      list.append(spacer, collection);
    } else list.append(spacer, folder);
  }
  const rows = Array.from({ length: 10 }, () => {
    const row = document.createElement("li");
    row.style.height = "64px";
    rowList.append(row);
    return row;
  });
  viewport.append(list);
  container.append(viewport);
  const motion = createSidebarListMotion(list);
  motion.update(false);
  const scroll = (top: number) => {
    viewport.scrollTop = top;
    viewport.dispatchEvent(new Event("scroll"));
  };
  return { viewport, list, rowList, rows, motion, scroll };
}

describe("sidebar folder reorder motion", () => {
  it.each([false, true, "collection"] as const)(
    "keeps the release scroll position after a reorder (grouped: %s)",
    async (grouped) => {
      await using screen = await render(null);
      const { viewport, list, rowList, motion, scroll } = createMotionList(
        screen.container,
        grouped,
      );
      using _motion = { [Symbol.dispose]: () => motion.dispose() };
      const restingMax = viewport.scrollHeight - viewport.clientHeight;
      scroll(restingMax);

      const reorder = async () => {
        motion.suspend();
        const moved = rowList.lastElementChild!;
        const overflow = document.createElement("li");
        overflow.style.cssText = "position: absolute; bottom: -120px; height: 1px; width: 1px";
        list.append(overflow);
        motion.update(false);
        const dragMax = viewport.scrollHeight - viewport.clientHeight;
        scroll(viewport.scrollTop + 64);
        const releaseTop = viewport.scrollTop;
        const before = moved.getBoundingClientRect().top;
        motion.release(0);
        overflow.remove();
        rowList.insertBefore(moved, rowList.children[7]!);
        motion.update(false);
        for (const animation of moved.getAnimations()) animation.pause();
        expect(moved.getBoundingClientRect().top).toBe(before);
        for (const animation of moved.getAnimations()) animation.play();
        await Promise.allSettled(
          list.getAnimations({ subtree: true }).map((animation) => animation.finished),
        );
        expect(viewport.scrollTop).toBe(releaseTop);
        return dragMax;
      };

      const dragMax = await reorder();
      expect(await reorder()).toBeLessThanOrEqual(dragMax);
      scroll(restingMax - 100);
      expect(viewport.scrollTop).toBe(restingMax - 100);
      expect(viewport.scrollHeight - viewport.clientHeight).toBe(restingMax);
    },
  );
});
