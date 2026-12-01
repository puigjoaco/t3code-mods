import { describe, expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import { createSidebarListMotion } from "./Sidebar.motion";

function createList(container: HTMLElement, grouped = false) {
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
    list.append(spacer, folder);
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

describe("sidebar list motion", () => {
  it("slides rows above a removal at the bottom instead of jumping with the scroll clamp", async () => {
    await using screen = await render(null);
    const { viewport, rows, motion, scroll } = createList(screen.container);
    using _motion = { [Symbol.dispose]: () => motion.dispose() };
    scroll(viewport.scrollHeight);
    const above = rows[7]!;
    const before = above.getBoundingClientRect().top;

    rows[8]!.remove();
    motion.update(true);
    for (const animation of above.getAnimations()) animation.pause();

    expect(above.getBoundingClientRect().top).toBe(before);
  });

  it.each([false, true])(
    "keeps the release scroll position after a reorder (grouped: %s)",
    async (grouped) => {
      await using screen = await render(null);
      const { viewport, list, rowList, motion, scroll } = createList(screen.container, grouped);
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
        motion.release();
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
