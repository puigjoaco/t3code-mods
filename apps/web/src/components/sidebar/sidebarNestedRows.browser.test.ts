import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { createSidebarListMotion } from "../Sidebar.motion";
import { createSidebarShiftGuard } from "../Sidebar.shiftGuard";

const LIST_STYLE = "position: relative; margin: 0; padding: 0; list-style: none";

/** A list whose rows sit in a project folder, itself inside a collection for "collection". */
function mountList(container: HTMLElement, rowCount: number, grouped: boolean | "collection") {
  const list = document.createElement("ul");
  list.style.cssText = LIST_STYLE;
  let rowList = list;
  if (grouped) {
    const spacer = document.createElement("li");
    spacer.style.height = "24px";
    const folder = document.createElement("li");
    folder.dataset.sidebarFolderGroup = "";
    folder.style.position = "relative";
    rowList = document.createElement("ul");
    rowList.style.cssText = LIST_STYLE;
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
  const rows = Array.from({ length: rowCount }, () => {
    const row = document.createElement("li");
    row.style.height = "64px";
    row.append(document.createElement("button"));
    rowList.append(row);
    return row;
  });
  container.append(list);
  return { list, rowList, rows };
}

it("drops a press on a row that slid up on its own inside a folder", async () => {
  await using screen = await render(null);
  const { list, rows } = mountList(screen.container, 3, true);
  const guard = createSidebarShiftGuard(list);
  using _guard = { [Symbol.dispose]: () => guard.dispose() };
  const button = rows[1]!.querySelector("button")!;
  button.textContent = "B";
  const pressed = vi.fn();
  button.addEventListener("click", pressed);
  let now = 0;
  using _now = vi.spyOn(performance, "now").mockImplementation(() => now);

  rows[0]!.remove();
  guard.update();
  await userEvent.click(button);
  expect(pressed).not.toHaveBeenCalled();

  now = 500;
  await userEvent.click(button);
  expect(pressed).toHaveBeenCalledOnce();
});

it.each([false, true, "collection"] as const)(
  "keeps the release scroll position after a reorder (grouped: %s)",
  async (grouped) => {
    await using screen = await render(null);
    const viewport = document.createElement("div");
    viewport.dataset.slot = "scroll-area-viewport";
    viewport.style.cssText = "height: 200px; overflow-y: auto; overflow-anchor: none";
    screen.container.append(viewport);
    const { list, rowList } = mountList(viewport, 10, grouped);
    const motion = createSidebarListMotion(list);
    using _motion = { [Symbol.dispose]: () => motion.dispose() };
    motion.update(false);
    const scroll = (top: number) => {
      viewport.scrollTop = top;
      viewport.dispatchEvent(new Event("scroll"));
    };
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

it.each([true, "collection"] as const)(
  "starts a released folder's rows where the drag left them (grouped: %s)",
  async (grouped) => {
    await using screen = await render(null);
    const { list, rowList, rows } = mountList(screen.container, 2, grouped);
    const motion = createSidebarListMotion(list);
    using _motion = { [Symbol.dispose]: () => motion.dispose() };
    // Themes can zoom the sidebar, which scales rects but not offsets.
    list.style.zoom = "1.5";
    const folder = rowList.parentElement!;
    folder.style.transform = "translateY(40px)";
    const before = rows.map((row) => row.getBoundingClientRect().top);
    motion.release(0);
    folder.style.transform = "";
    motion.update(false);
    for (const row of rows) for (const animation of row.getAnimations()) animation.pause();
    rows.forEach((row, index) =>
      expect(row.getBoundingClientRect().top).toBeCloseTo(before[index]!, 1),
    );
  },
);
