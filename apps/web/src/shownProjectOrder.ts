import type { reorderProjects, UiState } from "./uiStateStore";

/**
 * Gives every listed project a saved place before a reorder, so hidden and disconnected ones keep
 * theirs. The list shows projects without a place above the saved ones.
 */
export function saveShownProjects(
  state: UiState,
  groups: Parameters<typeof reorderProjects>[1],
  legacyKey: (workspaceRoot: string) => string,
): UiState {
  const shown: string[] = [];
  const byPath = new Map<string, string[]>();
  for (const { physicalProjectKey, workspaceRoot } of groups.flatMap((g) => g.memberProjects)) {
    shown.push(physicalProjectKey);
    const path = legacyKey(workspaceRoot);
    byPath.set(path, [...(byPath.get(path) ?? []), physicalProjectKey]);
  }
  const saved = new Set<string>();
  for (const key of state.projectOrder) {
    // A path saved without its environment stands for the next one that has it.
    const matches = byPath.get(key);
    const physicalKey = matches ? matches.find((match) => !saved.has(match)) : key;
    if (physicalKey) saved.add(physicalKey);
  }
  const projectOrder = [...saved];
  const first = projectOrder.findIndex((key) => shown.includes(key));
  projectOrder.splice(Math.max(0, first), 0, ...shown.filter((key) => !saved.has(key)));
  return { ...state, projectOrder };
}
