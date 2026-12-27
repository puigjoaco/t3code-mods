import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";

type Rows = Parameters<typeof deriveLatestContextWindowSnapshot>[0];

/**
 * After a fresh-session schedule run the active session is that run's own, but a message continues
 * the thread's conversation (the server's `conversationProviderThread`). Compact-before-send measures
 * that conversation; the context meter keeps showing the active session.
 */
export function sendSessionUsage(
  projection: Pick<
    ThreadStructure,
    | "thread"
    | "contextTransfers"
    | "providerThreads"
    | "providerTurns"
    | "runs"
    | "attempts"
    | "messages"
  > | null,
  conversationRows: Rows,
  compactionRows: Rows,
) {
  if (projection === null) return undefined;
  const { thread, runs, messages, providerThreads } = projection;
  // A schedule can also steer a run someone else started, so only the run's own prompt counts.
  const prompts = new Map<string, { readonly scheduledTaskId?: string | undefined }>();
  for (const { item } of conversationRows) {
    if (item.type !== "user_message" || item.runId === null || prompts.has(item.runId)) continue;
    if (item.inputIntent !== "turn_start" && item.inputIntent !== "queued_turn") continue;
    prompts.set(item.runId, item);
  }
  const taskOf = (run: OrchestrationV2Run) =>
    (prompts.get(run.id) ?? messages.find((message) => message.id === run.userMessageId))
      ?.scheduledTaskId;
  const scheduledSession = (session: OrchestrationV2ProviderThread) => {
    const first = runs.find((run) => run.ordinal === session.firstRunOrdinal);
    const task = first === undefined ? undefined : taskOf(first);
    if (first === undefined || task === undefined) return false;
    return (
      first.freshContext === true ||
      // A fresh-session schedule that launched the thread sent run 1 without freshContext.
      (first.ordinal === 1 &&
        session.lastRunOrdinal === 1 &&
        runs.some(
          (run) => run.freshContext === true && run.startedAt !== null && taskOf(run) === task,
        ))
    );
  };
  const active = providerThreads.find((session) => session.id === thread.activeProviderThreadId);
  if (active === undefined || !scheduledSession(active)) return undefined;
  const conversation = providerThreads
    .filter(
      (session) =>
        session.appThreadId === thread.id &&
        session.ownerNodeId === null &&
        session.lastRunOrdinal !== null &&
        !scheduledSession(session),
    )
    .toSorted((left, right) => (right.lastRunOrdinal ?? 0) - (left.lastRunOrdinal ?? 0))[0];
  // Either the server continues the active session too, or the conversation's is not loaded, and then
  // the server drops the /compact if that conversation is small.
  if (conversation === undefined) return undefined;
  const usage = latestProviderTurnTokenUsage(
    keptProviderTurns(projection),
    projection,
    conversation,
  );
  const window = deriveLatestContextWindowSnapshot(compactionRows, usage, conversation);
  return {
    usedTokens: window?.usedTokens ?? null,
    updatedAt: window?.updatedAt ?? null,
    promptCacheTtlMs: usage?.promptCacheTtlMs,
  };
}
