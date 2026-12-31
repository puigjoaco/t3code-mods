/** `child` itself or, when it is a project folder or a collection, the rows inside it. */
export function sidebarRows(child: Element): Element[] {
  if (child instanceof HTMLElement && child.dataset.railPart === "caption") return [];
  const wrapsRows =
    child.hasAttribute("data-sidebar-folder-group") ||
    child.hasAttribute("data-sidebar-collection-group") ||
    child.tagName === "UL" ||
    (child.tagName === "LI" && child.firstElementChild?.tagName === "UL");
  return wrapsRows ? Array.from(child.children).flatMap(sidebarRows) : [child];
}

/** Where `row` sits in `list` through its positioned wrappers; a direct child needs no change. */
export function nestedRowOffset(
  list: HTMLElement,
  row: HTMLElement,
): { top?: number; left?: number } {
  let wrapper = row.offsetParent;
  if (wrapper === list) return {};
  let top = row.offsetTop;
  let left = row.offsetLeft;
  while (wrapper instanceof HTMLElement && wrapper !== list && list.contains(wrapper)) {
    top += wrapper.offsetTop;
    left += wrapper.offsetLeft;
    wrapper = wrapper.offsetParent;
  }
  return { top, left };
}

/** Tracks the rows inside each folder and collection of `tops` instead of the wrapper. */
export function unwrapRowTops(list: HTMLElement, tops: Map<HTMLElement, number>) {
  for (const [child, childTop] of Array.from(tops)) {
    const rows = sidebarRows(child);
    if (rows[0] === child) continue;
    tops.delete(child);
    for (const row of rows) {
      if (!(row instanceof HTMLElement)) continue;
      const { top = row.offsetTop } = nestedRowOffset(list, row);
      tops.set(row, childTop - child.offsetTop + top);
    }
  }
}

/**
 * Measures the released rows inside folders and collections of `tops` in the units of
 * `nestedRowOffset`. Lifting a folder translates the wrapper, so every ancestor's shift counts.
 */
export function measureNestedReleaseTops(
  list: HTMLElement,
  tops: Map<HTMLElement, number>,
  offset: number,
) {
  for (const row of tops.keys()) {
    if (row.parentElement === list) continue;
    let top = nestedRowOffset(list, row).top ?? row.offsetTop;
    for (let node: HTMLElement | null = row; node && node !== list; node = node.parentElement)
      top += new DOMMatrixReadOnly(getComputedStyle(node).transform).m42;
    tops.set(row, top - offset);
  }
}

/** The tracked row that holds `target`. */
export function trackedRowOf(target: EventTarget | null, tops: ReadonlyMap<HTMLElement, number>) {
  let element = target instanceof Element ? target : null;
  while (element && !(element instanceof HTMLElement && tops.has(element)))
    element = element.parentElement;
  return element;
}
