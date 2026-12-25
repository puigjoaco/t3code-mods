import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";

import type {
  ComposerThreadDraftState,
  subscribeComposerDraftModelReconciliation,
} from "./composerDraftStore";

type PickTime = Pick<ComposerThreadDraftState, "modelSelectionExplicit" | "modelSelectionPickedAt">;

export const pickedNow = () => ({ modelSelectionPickedAt: new Date().toISOString() });

/** The time a draft or its saved copy keeps with an explicit pick. */
export const pickTimeOf = ({ modelSelectionExplicit, modelSelectionPickedAt }: PickTime) =>
  modelSelectionExplicit === true && typeof modelSelectionPickedAt === "string"
    ? { modelSelectionPickedAt }
    : {};

/**
 * A pick for another model waits for the next message, not past a turn the thread starts without
 * it. Kept longer, it hijacks a later message and hands the thread to another provider with a
 * summary. A pick saved before picks were timed counts as older than any turn.
 */
export function modelPickLapsed(
  get: <A>(atom: Atom.Atom<A>) => A,
  atoms: Parameters<typeof subscribeComposerDraftModelReconciliation>[0],
  ref: ScopedThreadRef,
  draft: PickTime,
): boolean {
  if (draft.modelSelectionExplicit !== true) return false;
  if (!get(atoms.threadShellAtom(ref))?.latestRun) return false;
  if (get(atoms.pendingThreadIdsAtom(ref.environmentId)).has(ref.threadId)) return false;
  const shell = AsyncResult.getOrElse(get(atoms.shellStateAtom(ref.environmentId)), () => null);
  if (shell?.status !== "live") return false;
  const thread = Option.getOrNull(shell.snapshot)?.threads.find(({ id }) => id === ref.threadId);
  if (!thread || thread.latestRunId === null) return false;
  if (draft.modelSelectionPickedAt === undefined) return true;
  const startedAt = thread.latestRunStartedAt;
  return (
    startedAt != null &&
    DateTime.toEpochMillis(startedAt) > Date.parse(draft.modelSelectionPickedAt)
  );
}
