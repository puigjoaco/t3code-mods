import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { msg, useMessages } from "gt-react";
import type { CollectionFolderView } from "./SidebarProjectCollections";
import {
  collectionKey,
  collectionRailRuns,
  collectionRailCaptionFlow,
  collectionRailCaptionPlan,
  type SidebarCollectionNode,
} from "./sidebarCollections.logic";
import type { SidebarCollectionStyle } from "../../state/sidebarCollections";
import { observeResize } from "../../lib/observeResize";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../ui/menu";
import "./SidebarCollectionRail.css";

type Node = SidebarCollectionNode<CollectionFolderView>;
export type RailSectionRenderer = (
  node: Node,
  prefix?: ReactNode,
  inline?: boolean,
  children?: readonly Node[],
) => ReactNode;
const hasRows = (node: Node, isExpanded: (node: Node) => boolean): boolean =>
  isExpanded(node) &&
  (node.folders.length > 0 || node.children.some((child) => hasRows(child, isExpanded)));

function syncCaptionVisibility(caption: Element) {
  for (const control of caption.querySelectorAll<HTMLElement>("[data-collection-drop]")) {
    const hidden = getComputedStyle(control).visibility !== "visible";
    control.toggleAttribute("inert", hidden);
    if (hidden) control.setAttribute("aria-hidden", "true");
    else control.removeAttribute("aria-hidden");
  }
}

export function CollectionRailRoot({
  style,
  children,
  insetTop,
}: {
  style: Exclude<SidebarCollectionStyle, "normal">;
  children: ReactNode;
  insetTop: boolean;
}) {
  const ref = useRef<HTMLLIElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep caption height limits in sync with the rendered group boundaries and sidebar list.
  useLayoutEffect(() => {
    const root = ref.current;
    const list = root?.parentElement;
    if (style !== "rail" || !root || !list) return;
    const measure = () => {
      const captions = [...root.querySelectorAll<HTMLElement>('[data-rail-part="caption"]')];
      const entries = captions.map((caption) => {
        // Sortable transforms must not move the labels' segment anchors.
        let top = 0;
        let current: HTMLElement | null = caption;
        while (current && current !== list) {
          top += current.offsetTop;
          current = current.offsetParent as HTMLElement | null;
        }
        const editor = caption.querySelector<HTMLElement>('[data-rail-part="editor"]');
        if (editor)
          return {
            top,
            height: Math.max(36, editor.offsetHeight),
            minHeight: Math.max(36, editor.offsetHeight),
          };
        const children = [...caption.children];
        const minimum = children.reduce(
          (sum, child) =>
            child.matches('[data-rail-part="collapsed"]')
              ? sum + child.querySelectorAll(':scope > [data-rail-inline="true"]').length * 9 + 3
              : sum + 16,
          Math.max(0, children.length - 1) * 4,
        );
        const height = children.reduce(
          (sum, child) => {
            if (child.matches('[data-rail-part="collapsed"]')) {
              const count = child.querySelectorAll(':scope > [data-rail-inline="true"]').length;
              return sum + count * 6 + Math.max(0, count - 1) * 3 + 6;
            }
            const name = child.querySelector('[data-rail-part="label"]')?.firstElementChild;
            if (!name) return sum;
            // A stretched flex item retains its old scroll height after a rename.
            const range = document.createRange();
            range.selectNodeContents(name);
            return sum + Math.ceil(range.getBoundingClientRect().height) + 6;
          },
          Math.max(0, children.length - 1) * 4,
        );
        return { top, height, minHeight: minimum };
      });
      const positions = collectionRailCaptionFlow(entries, list.clientHeight);
      captions.forEach((caption, index) => {
        const position = positions[index]!;
        caption.style.setProperty("--collection-rail-caption-space", `${position.height}px`);
        caption.style.setProperty(
          "--collection-rail-caption-shift",
          `${position.top - entries[index]!.top}px`,
        );
        caption.dataset.railEmpty = String(position.height === 0);
        syncCaptionVisibility(caption);
      });
    };
    const stopResize = observeResize([root, list], measure);
    const observer = new MutationObserver((records) => {
      if (
        records.some(
          (record) =>
            record.type !== "characterData" ||
            record.target.parentElement?.closest('[data-rail-part="label"]'),
        )
      )
        measure();
    });
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-expanded"],
    });
    measure();
    return () => {
      stopResize();
      observer.disconnect();
      for (const caption of root.querySelectorAll<HTMLElement>('[data-rail-part="caption"]')) {
        caption.style.removeProperty("--collection-rail-caption-space");
        caption.style.removeProperty("--collection-rail-caption-shift");
        delete caption.dataset.railEmpty;
      }
    };
  }, [style]);
  return (
    <li ref={ref} data-rail-part="root" data-collection-style={style} data-inset-top={insetTop}>
      <ul role="presentation" data-rail-part="list">
        {children}
      </ul>
    </li>
  );
}

function naturalControlWidth(element: Element) {
  const label = element.querySelector<HTMLElement>('[data-rail-part="label"]');
  const name = label?.firstElementChild;
  return (
    (label?.scrollWidth ?? 0) +
    (name ? Math.max(0, name.scrollWidth - name.clientWidth) : 0) +
    Math.max(0, (element as HTMLElement).offsetWidth - (label?.offsetWidth ?? 0))
  );
}

export function CollectionRailCaption({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fit an open group path to the caption's rendered width.
  useLayoutEffect(() => {
    const caption = ref.current;
    if (!caption) return;
    const measure = () => {
      if (
        !caption.closest('[data-collection-style="bracket"]') ||
        caption.querySelector(':scope > [data-rail-part="collapsed"]')
      )
        return;
      if (caption.querySelector('[data-rail-part="editor"]')) {
        caption.dataset.leafOnly = "false";
        syncCaptionVisibility(caption);
        return;
      }
      const controls = [...caption.querySelectorAll(':scope > [data-rail-part="control"]')];
      caption.dataset.leafOnly = String(
        controls.length > 1 &&
          controls.reduce(
            (sum, control) => sum + naturalControlWidth(control),
            (controls.length - 1) * 5,
          ) > caption.clientWidth,
      );
      syncCaptionVisibility(caption);
    };
    const stop = observeResize(caption, measure);
    const observer = new MutationObserver(measure);
    observer.observe(caption, { subtree: true, childList: true, characterData: true });
    measure();
    return () => {
      stop();
      observer.disconnect();
    };
  }, []);
  return (
    <div ref={ref} data-rail-part="caption">
      {children}
    </div>
  );
}

function CollapsedGroups({
  nodes,
  renderSection,
  onToggle,
}: {
  nodes: readonly Node[];
  renderSection: RailSectionRenderer;
  onToggle: (node: Node) => void;
}) {
  const resolve = useMessages();
  const ref = useRef<HTMLUListElement>(null);
  const [mode, setMode] = useState<"all" | "first" | "none">("all");
  const measurementKey = nodes
    .map(
      (node) => `${collectionKey(node.environmentId, node.collection.id)}:${node.collection.name}`,
    )
    .join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fit the caption controls to the observed sidebar width.
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list || !measurementKey) return;
    const caption = list.closest<HTMLElement>('[data-rail-part="caption"]')!;
    const measure = () => {
      if (caption.querySelector('[data-rail-part="editor"]')) {
        setMode("all");
        delete caption.dataset.leafOnly;
        syncCaptionVisibility(caption);
        return;
      }
      if (list.closest('[data-collection-style="rail"]')) {
        setMode("all");
        delete caption.dataset.leafOnly;
        syncCaptionVisibility(caption);
        return;
      }
      const widths = [
        ...list.querySelectorAll(':scope > [data-rail-inline="true"] > [data-rail-part="control"]'),
      ].map(naturalControlWidth);
      const open = [...caption.querySelectorAll(':scope > [data-rail-part="control"]')].map(
        naturalControlWidth,
      );
      const next = collectionRailCaptionPlan(widths, open, caption.clientWidth);
      caption.dataset.leafOnly = String(next.leafOnly);
      setMode(next.mode);
      syncCaptionVisibility(caption);
    };
    const disconnect = observeResize([caption, ...caption.children, ...list.children], measure);
    const observer = new MutationObserver(measure);
    observer.observe(caption, { subtree: true, childList: true, characterData: true });
    measure();
    return () => {
      disconnect();
      observer.disconnect();
    };
  }, [measurementKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Update navigation markers after React commits folded pill visibility.
  useLayoutEffect(() => {
    const caption = ref.current?.closest('[data-rail-part="caption"]');
    if (caption && ref.current?.dataset.mode === mode) syncCaptionVisibility(caption);
  }, [mode]);
  return (
    <ul ref={ref} role="presentation" data-rail-part="collapsed" data-mode={mode}>
      {nodes.map((node) => renderSection(node, undefined, true))}
      {nodes.length > 0 ? (
        <li data-rail-part="more">
          <Menu>
            <MenuTrigger
              openOnHover
              data-rail-part="more-button"
              aria-label={resolve(msg("More groups"))}
            >
              +{nodes.length - (mode === "none" ? 0 : 1)}
            </MenuTrigger>
            <MenuPopup align="end">
              {nodes.slice(mode === "none" ? 0 : 1).map((node) => (
                <MenuItem
                  key={collectionKey(node.environmentId, node.collection.id)}
                  onClick={() => onToggle(node)}
                >
                  {node.collection.name}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        </li>
      ) : null}
    </ul>
  );
}

export function CollectionRailSections({
  nodes,
  isExpanded,
  renderSection,
  prefix,
  onToggle,
}: {
  nodes: readonly Node[];
  isExpanded: (node: Node) => boolean;
  renderSection: RailSectionRenderer;
  prefix?: ReactNode;
  onToggle: (node: Node) => void;
}) {
  const entries = nodes.flatMap((node) => {
    let end = node.children.length;
    if (isExpanded(node)) while (end > 0 && !hasRows(node.children[end - 1]!, isExpanded)) end--;
    return [
      { node, children: node.children.slice(0, end) },
      ...node.children.slice(end).map((child) => ({ node: child, children: child.children })),
    ];
  });
  return collectionRailRuns(entries, (entry) => hasRows(entry.node, isExpanded)).map(
    (run, index) => {
      const leading = (
        <>
          {index === 0 ? prefix : null}
          {run.collapsed.length ? (
            <CollapsedGroups
              nodes={run.collapsed.map((entry) => entry.node)}
              renderSection={renderSection}
              onToggle={onToggle}
            />
          ) : null}
        </>
      );
      return run.open ? (
        renderSection(run.open.node, leading, false, run.open.children)
      ) : (
        <li
          key={`closed:${collectionKey(run.collapsed[0]!.node.environmentId, run.collapsed[0]!.node.collection.id)}`}
          data-rail-part="boundary"
        >
          <CollectionRailCaption>{leading}</CollectionRailCaption>
        </li>
      );
    },
  );
}
