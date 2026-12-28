/**
 * Personal mod of idle compaction. Upstream's rules stay in `IdleCompaction.ts` and its service; this
 * module adds five things. A stopped run compacts like a finished one. Snoozed and settled threads
 * compact without waking up. Whatever changes between the decision and the turn drops the /compact.
 * A restart restores the timers still waiting. A client's /compact for a small conversation is dropped.
 */
import { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  idleCompactionOf,
  isCompactionCommandMessage,
  isDeliveredProviderTurn,
  type OrchestrationV2Command,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { COMPACTION_SUGGESTION_MIN_TOKENS } from "@t3tools/shared/claudeCompaction";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import type * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { forkParked } from "../serverActivation.ts";
import type {
  makeRestoreMissingWorktree,
  ThreadWorktreeRestore,
} from "../workspace/restoreMissingWorktree.ts";
import * as IdleCompaction from "./IdleCompaction.ts";
import type { OrchestratorV2Shape } from "./Orchestrator.ts";
import type { ProjectionStoreV2Shape } from "./ProjectionStore.ts";

type MessageDispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

/** The window an idle /compact was decided on, which travels in its command and is never stored. */
interface IdleCompactionDecision {
  readonly expectedIdleCompactionWindow?: ReturnType<typeof idleCompactionWindow>;
}
export const decidedOn = (
  window: ReturnType<typeof idleCompactionWindow>,
): IdleCompactionDecision => ({
  expectedIdleCompactionWindow: window,
});

const newestUsageOf = (
  { providerTurns }: Pick<IdleCompaction.IdleCompactionRecords, "providerTurns">,
  providerThreadId: OrchestrationV2ProviderThread["id"] | null,
) =>
  providerTurns
    .filter((turn) => turn.providerThreadId === providerThreadId && turn.tokenUsage !== undefined)
    .toSorted(
      (left, right) =>
        Date.parse(right.tokenUsage!.updatedAt) - Date.parse(left.tokenUsage!.updatedAt),
    )[0];

/** Upstream's window for a snoozed, settled or stopped thread too, plus the state it was decided on. */
export function idleCompactionWindow(records: IdleCompaction.IdleCompactionRecords, nowMs: number) {
  const { thread } = records;
  const newestUsage = newestUsageOf(records, thread.activeProviderThreadId);
  // Stopped before Claude accepted the prompt: Resume must still be able to resend it.
  const acceptedAttemptId =
    newestUsage !== undefined && isDeliveredProviderTurn(newestUsage)
      ? newestUsage.runAttemptId
      : null;
  const window = IdleCompaction.idleCompactionWindow(
    {
      ...records,
      thread: { ...thread, settledAt: null, settledOverride: null, snoozedUntil: null },
      // An accepted run the user stopped left its cache as warm as a finished one.
      runs: records.runs.map((run) =>
        run.status === "interrupted" &&
        run.activeAttemptId !== null &&
        run.activeAttemptId === acceptedAttemptId
          ? { ...run, status: "completed", restartCancelledBackgroundWork: undefined }
          : run,
      ),
    },
    nowMs,
  );
  return window === null
    ? null
    : {
        ...window,
        snoozedAt: thread.snoozedAt ?? null,
        snoozedUntil: thread.snoozedUntil ?? null,
        settledAt: thread.settledAt,
        settledOverride: thread.settledOverride,
        unsettledAt: thread.unsettledAt ?? null,
      };
}

/** Recently finished runs that are still their thread's latest one. */
export const recentlyFinishedRuns = Effect.fn("IdleCompactionMod.recentlyFinishedRuns")(function* (
  sql: SqlClient.SqlClient,
  completedAfter: DateTime.Utc,
) {
  // Created here, on the writer, and not as a numbered migration, so upstream's numbering stays free.
  // The first version indexed completed runs only.
  yield* sql`DROP INDEX IF EXISTS personal_projection_runs_recent_completed_idx`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS personal_projection_runs_recent_finished_idx
    ON orchestration_v2_projection_runs(completed_at, thread_id, run_id)
    WHERE status IN ('completed', 'interrupted')
  `;
  const rows = yield* sql<{
    readonly thread_id: string;
    readonly run_id: string;
    readonly user_message_id: string;
  }>`
    SELECT r.thread_id, r.run_id,
      json_extract(r.payload_json, '$.userMessageId') AS user_message_id
    FROM orchestration_v2_projection_runs r
      INDEXED BY personal_projection_runs_recent_finished_idx
    JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
    WHERE r.status IN ('completed', 'interrupted') AND r.completed_at > ${DateTime.formatIso(completedAfter)}
      AND t.deleted_at IS NULL AND t.archived_at IS NULL
      AND r.run_id = (
        SELECT latest.run_id FROM orchestration_v2_projection_runs latest
        WHERE latest.thread_id = r.thread_id
          AND (latest.status <> 'cancelled' OR json_extract(latest.payload_json, '$.startedAt') IS NOT NULL)
        ORDER BY latest.ordinal DESC LIMIT 1
      )
  `.pipe(NodeSqliteClient.readOnly);
  return rows.map((row) => ({
    threadId: ThreadId.make(row.thread_id),
    id: RunId.make(row.run_id),
    userMessageId: MessageId.make(row.user_message_id),
  }));
});

/** Schedules what upstream's stream of completed runs misses: stopped runs, and timers lost in a restart. */
export const scheduleMissedCompactions = Effect.fn("IdleCompactionMod.scheduleMissedCompactions")(
  function* (
    orchestrator: Pick<OrchestratorV2Shape, "streamReactorEvents">,
    schedule: (
      threadId: ThreadId,
      run: Pick<OrchestrationV2Run, "id" | "userMessageId">,
    ) => Effect.Effect<unknown>,
  ) {
    yield* forkParked(
      Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), (event) =>
        event.type === "run.updated" && event.payload.status === "interrupted"
          ? schedule(event.threadId, event.payload)
          : Effect.void,
      ),
    );
    const sql = yield* SqlClient.SqlClient;
    yield* forkParked(
      Effect.gen(function* () {
        // Claude's longest prompt cache TTL is one hour.
        const oneHourAgo = DateTime.subtract(yield* DateTime.now, { hours: 1 });
        const runs = yield* recentlyFinishedRuns(sql, oneHourAgo);
        yield* Effect.forEach(runs, (run) => schedule(run.threadId, run));
      }).pipe(
        Effect.catch((cause) => Effect.logWarning("idle compaction recovery failed", { cause })),
      ),
    );
  },
);

/** This server's own /compact, which must not wake the thread or touch its checkout. */
export const isServerIdleCompaction = (
  message: Omit<Parameters<typeof isCompactionCommandMessage>[0], "role">,
) =>
  message.idleCompaction === "beforeCacheExpires" &&
  message.createdBy === "agent" &&
  message.creationSource === "server" &&
  isCompactionCommandMessage({ ...message, role: "user" });

/** A client that marks its message as the server's idle /compact sends a plain one instead. */
export const withoutForgedIdleCompaction = (command: MessageDispatch): MessageDispatch =>
  command.idleCompaction === "beforeCacheExpires" && !isServerIdleCompaction(command)
    ? { ...command, idleCompaction: undefined }
    : command;

/**
 * Upstream's check of a client's /compact measures the active session. After a fresh-session schedule
 * run that is the run's own, so this puts the conversation the /compact will reach in its place.
 */
export const measuredOnConversation = <
  Records extends Pick<IdleCompaction.IdleCompactionRecords, "thread">,
>(
  records: Records,
  conversation: OrchestrationV2ProviderThread | undefined,
): Records =>
  conversation === undefined
    ? records
    : { ...records, thread: { ...records.thread, activeProviderThreadId: conversation.id } };

/**
 * Clients offer to compact by the active session's size. After a fresh-session schedule run that is
 * not the conversation the /compact would reach, which may be small.
 */
const compactsSmallConversation = Effect.fnUntraced(function* (
  { thread }: Pick<IdleCompaction.IdleCompactionRecords, "thread">,
  conversation: OrchestrationV2ProviderThread | undefined,
  projections: Pick<ProjectionStoreV2Shape, "getThreadRecords">,
) {
  if (conversation === undefined || conversation.id === thread.activeProviderThreadId) return false;
  // The command projection omits older turns, which hold the conversation's size.
  const { providerTurns } = yield* projections.getThreadRecords(thread.id, ["providerTurns"], {
    providerTurnThreadIds: [conversation.id],
    latestProviderTurnUsageOnly: true,
  });
  return (providerTurns[0]?.tokenUsage?.usedTokens ?? Infinity) < COMPACTION_SUGGESTION_MIN_TOKENS;
});

/** Whether an idle /compact no longer matches the service's decision, or lost its checkout. */
export const isStaleIdleCompaction = Effect.fnUntraced(function* (
  command: MessageDispatch & IdleCompactionDecision,
  records: IdleCompaction.IdleCompactionRecords,
  fileSystem: FileSystem.FileSystem,
  conversation: OrchestrationV2ProviderThread | undefined,
  projections: Pick<ProjectionStoreV2Shape, "getThreadRecords">,
) {
  // The retry of a /compact that a restart cut short passed upstream's own check.
  if (command.restartContinuationOfRunId !== undefined) return false;
  if (command.idleCompaction === "onReturn")
    return yield* compactsSmallConversation(records, conversation, projections);
  if (command.idleCompaction !== "beforeCacheExpires") return false;
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  const expected = command.expectedIdleCompactionWindow;
  // Without the service's decision, only what upstream itself would compact may go on.
  if (expected == null) return IdleCompaction.idleCompactionWindow(records, nowMs) === null;
  const current = idleCompactionWindow(records, nowMs);
  if (current === null) return true;
  // The command projection omits running tool items, so only the service sees native work.
  const { hasNativeBackgroundWork } = current;
  if (!Equal.equals({ ...expected, hasNativeBackgroundWork }, current)) return true;
  const { worktreePath } = records.thread;
  if (worktreePath === null) return false;
  return yield* fileSystem.stat(worktreePath).pipe(
    Effect.map((stat) => stat.type !== "Directory"),
    Effect.orElseSucceed(() => true),
  );
});

/** Resuming an idle /compact sent after a Stop would restart the work the user stopped. */
export const isIdleCompactionAfterStop = Effect.fnUntraced(function* (
  projections: Pick<ProjectionStoreV2Shape, "getThreadRecords">,
  threadId: ThreadId,
  runId: RunId,
) {
  const { runs, messages } = yield* projections.getThreadRecords(threadId, ["runs", "messages"], {
    messageRunIds: [runId],
  });
  const run = runs.find((candidate) => candidate.id === runId);
  const message = messages.find((candidate) => candidate.id === run?.userMessageId);
  // The attempts that a restart cut short are this same /compact.
  const attempts = new Set([runId]);
  for (let id = run?.restartContinuationOfRunId; id !== undefined && !attempts.has(id);) {
    attempts.add(id);
    id = runs.find((candidate) => candidate.id === id)?.restartContinuationOfRunId;
  }
  return (
    message !== undefined &&
    idleCompactionOf(message) === "beforeCacheExpires" &&
    latestExecutedRun(runs.filter((candidate) => !attempts.has(candidate.id)))?.status ===
      "interrupted"
  );
});

interface CheckoutRestore {
  readonly restoreMissingWorktree: Effect.Success<ReturnType<typeof makeRestoreMissingWorktree>>;
  readonly worktreeRestore: ThreadWorktreeRestore["Service"];
}

/** An idle /compact must never recreate a checkout or run its setup script. */
export const checkoutRestoreFor =
  (restore: CheckoutRestore) =>
  (message: Parameters<typeof isServerIdleCompaction>[0]): CheckoutRestore =>
    isServerIdleCompaction(message)
      ? {
          restoreMissingWorktree: () => Effect.undefined,
          worktreeRestore: { ...restore.worktreeRestore, pendingSetup: () => Effect.undefined },
        }
      : restore;

/** How the run of an idle /compact ends when its workspace is gone. */
export const skippedIdleCompaction = (
  run: Pick<OrchestrationV2Run, "providerInstanceId">,
  providerThread: Pick<OrchestrationV2ProviderThread, "id" | "driver">,
) =>
  ({
    signal: "idle-compaction-skipped",
    status: "cancelled",
    providerInstanceId: run.providerInstanceId,
    itemProviderThreadId: providerThread.id,
    item: {
      type: "compaction",
      title: "Skipped idle compaction",
      driver: providerThread.driver,
      summary: "The thread's workspace is no longer available.",
    },
  }) as const;
