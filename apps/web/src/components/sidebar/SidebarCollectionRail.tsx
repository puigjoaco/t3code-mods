import {
  cloneElement,
  Children,
  Fragment,
  isValidElement,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import type { CollectionFolderView } from "./SidebarProjectCollections";
import {
  collectionKey,
  collectionRailRuns,
  type SidebarCollectionNode,
} from "./sidebarCollections.logic";
import type { SidebarCollectionStyle } from "../../state/sidebarCollections";
import { observeResize } from "../../lib/observeResize";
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
  return (
    <li data-rail-part="root" data-collection-style={style} data-inset-top={insetTop}>
      <ul role="presentation" data-rail-part="list">
        {children}
      </ul>
    </li>
  );
}

function captionParts(children: ReactNode, prefix = ""): ReactNode[] {
  return Children.toArray(children).flatMap((child) =>
    isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment
      ? captionParts(child.props.children, `${prefix}${child.key}:`)
      : [isValidElement(child) ? cloneElement(child, { key: `${prefix}${child.key}` }) : child],
  );
}

export function CollectionRailCaption({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const parts = captionParts(children);
  const collapsed = parts.filter((part) => isValidElement(part) && part.type === CollapsedGroups);
  const path = parts.filter((part) => !isValidElement(part) || part.type !== CollapsedGroups);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep wrapped captions inside their rendered group boundaries before paint.
  useLayoutEffect(() => {
    const caption = ref.current;
    if (!caption) return;
    const owners = new Set<HTMLElement>();
    const measure = () => {
      const controls = [
        ...caption.querySelectorAll<HTMLElement>(
          '[data-rail-part="path"] > [data-rail-part="control"]',
        ),
      ];
      const rail = caption.closest('[data-collection-style="rail"]');
      caption.dataset.leafOnly = String(
        !rail &&
          !caption.querySelector('[data-rail-part="editor"]') &&
          controls.length > 1 &&
          controls.reduce(
            (sum, control) => {
              const label = control.querySelector<HTMLElement>('[data-rail-part="label"]');
              const name = label?.firstElementChild;
              return sum + (name?.scrollWidth ?? 0);
            },
            (controls.length - 1) * 14,
          ) > caption.clientWidth,
      );
      if (!rail) {
        const extra = Math.max(0, caption.offsetHeight - 16);
        for (const owner of owners) {
          owner.style.removeProperty("--collection-caption-extra");
          owner.style.removeProperty("--collection-caption-space");
        }
        owners.clear();
        if (caption.parentElement) {
          caption.parentElement.style.setProperty("--collection-caption-extra", `${extra}px`);
          caption.parentElement.style.setProperty("--collection-caption-space", `${extra}px`);
          owners.add(caption.parentElement);
        }
        for (const control of controls) {
          const row = control.querySelector<HTMLElement>("[data-sidebar-row]")?.dataset.sidebarRow;
          for (let owner = caption.parentElement; owner; owner = owner.parentElement) {
            if (owner.dataset.sidebarCollectionGroup === row && row) {
              owner.style.setProperty("--collection-caption-extra", `${extra}px`);
              owners.add(owner);
              break;
            }
          }
        }
      }
      syncCaptionVisibility(caption);
    };
    const observed = [
      caption,
      ...caption.querySelectorAll<HTMLElement>(
        '[data-rail-part="collapsed"], [data-rail-part="path"]',
      ),
    ];
    const stop = observeResize(observed, measure);
    const observer = new MutationObserver(measure);
    observer.observe(caption, { subtree: true, childList: true, characterData: true });
    measure();
    return () => {
      stop();
      observer.disconnect();
      for (const owner of owners) {
        owner.style.removeProperty("--collection-caption-extra");
        owner.style.removeProperty("--collection-caption-space");
      }
    };
  });
  return (
    <div ref={ref} data-rail-part="caption">
      {collapsed}
      {path.length ? <div data-rail-part="path">{path}</div> : null}
    </div>
  );
}

function CollapsedGroups({
  nodes,
  renderSection,
}: {
  nodes: readonly Node[];
  renderSection: RailSectionRenderer;
}) {
  return (
    <ul role="presentation" data-rail-part="collapsed">
      {nodes.map((node) => renderSection(node, undefined, true))}
    </ul>
  );
}

export function CollectionRailSections({
  nodes,
  isExpanded,
  renderSection,
  prefix,
  style,
}: {
  style: Exclude<SidebarCollectionStyle, "normal">;
  nodes: readonly Node[];
  isExpanded: (node: Node) => boolean;
  renderSection: RailSectionRenderer;
  prefix?: ReactNode;
}) {
  const entries =
    style === "rail"
      ? nodes.map((node) => ({ node, children: node.children }))
      : nodes.flatMap((node) => {
          let end = node.children.length;
          if (isExpanded(node))
            while (end > 0 && !hasRows(node.children[end - 1]!, isExpanded)) end--;
          return [
            { node, children: node.children.slice(0, end) },
            ...node.children.slice(end).map((child) => ({ node: child, children: child.children })),
          ];
        });
  return collectionRailRuns(entries, (entry) =>
    style === "rail"
      ? isExpanded(entry.node) && (entry.node.folders.length > 0 || entry.node.children.length > 0)
      : hasRows(entry.node, isExpanded),
  ).map((run, index) => {
    const leading = (
      <>
        {index === 0 ? prefix : null}
        {run.collapsed.length ? (
          <CollapsedGroups
            nodes={run.collapsed.map((entry) => entry.node)}
            renderSection={renderSection}
          />
        ) : null}
      </>
    );
    if (style === "rail") {
      const first = run.collapsed[0]?.node ?? run.open!.node;
      return (
        <Fragment key={collectionKey(first.environmentId, first.collection.id)}>
          {run.collapsed.length ? (
            <li data-rail-part="boundary">
              <CollectionRailCaption>
                <CollapsedGroups
                  nodes={run.collapsed.map((entry) => entry.node)}
                  renderSection={renderSection}
                />
              </CollectionRailCaption>
            </li>
          ) : null}
          {run.open
            ? renderSection(
                run.open.node,
                index === 0 ? prefix : undefined,
                false,
                run.open.children,
              )
            : null}
        </Fragment>
      );
    }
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
  });
}
