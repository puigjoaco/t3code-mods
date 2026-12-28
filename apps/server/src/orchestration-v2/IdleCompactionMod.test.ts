import * as NodeOS from "node:os";

import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import {
  makeMessage,
  makeProviderThread,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import type { IdleCompactionRecords } from "./IdleCompaction.ts";
import { decidedOn, idleCompactionWindow, recentlyFinishedRuns } from "./IdleCompactionMod.ts";
import * as IdleCompactionService from "./IdleCompactionService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

const NOW_MS = Date.parse("2026-10-19T12:00:00.000Z");
const MINUTE_MS = 60_000;
const at = (offsetMs = 0) => DateTime.makeUnsafe(NOW_MS + offsetMs);
const iso = (offsetMs = 0) => DateTime.formatIso(at(offsetMs));
const threadId = ThreadId.make("idle-thread");
const runId = RunId.make("run-1");
const rootNodeId = NodeId.make("root-node");
const attemptId = RunAttemptId.make("attempt-1");
const providerThreadId = ProviderThreadId.make("provider-thread");
const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claudeAgent");
const modelSelection = { instanceId, model: "claude-opus-5-5" };
const claude = { providerInstanceId: instanceId, modelSelection };
const compactionOf = (id: RunId) => MessageId.make(`idle-compact:${threadId}:${id}`);

/** A finished Claude run worth compacting until its prompt cache expires. */
function finishedRun(ordinal: number, finishedMs: number, cacheExpiresMs: number) {
  const id = RunId.make(`run-${ordinal}`);
  const startedAt = at(finishedMs - MINUTE_MS);
  const run = makeRun(threadId, id, at(finishedMs), {
    ...claude,
    ordinal,
    providerThreadId,
    rootNodeId,
    requestedAt: startedAt,
    startedAt,
  });
  const message = makeMessage(threadId, run.userMessageId, startedAt, {
    role: "user",
    runId: id,
    nodeId: rootNodeId,
    text: "Explain this code",
  });
  const turn: IdleCompactionRecords["providerTurns"][number] = {
    id: ProviderTurnId.make(`turn-${ordinal}`),
    providerThreadId,
    nodeId: rootNodeId,
    runAttemptId: attemptId,
    nativeTurnRef: null,
    ordinal,
    status: "completed",
    startedAt,
    completedAt: at(finishedMs),
    tokenUsage: {
      usedTokens: 250_000,
      promptCacheExpiresAt: iso(cacheExpiresMs),
      updatedAt: iso(finishedMs),
    },
  };
  return { runs: [run], messages: [message], providerTurns: [turn] };
}

function records(cacheExpiresMs = 60 * MINUTE_MS): {
  -readonly [Key in keyof IdleCompactionRecords]: IdleCompactionRecords[Key];
} {
  return {
    ...finishedRun(1, 0, cacheExpiresMs),
    thread: makeThread(threadId, at(), {
      ...claude,
      activeProviderThreadId: providerThreadId,
      lastVisitedAt: at(),
    }),
    providerThreads: [
      makeProviderThread(threadId, providerThreadId, at(), {
        driver,
        providerInstanceId: instanceId,
        ownerNodeId: rootNodeId,
      }),
    ],
    runtimeRequests: [],
    turnItems: [],
    contextTransfers: [],
  };
}

const runEvents = (
  data: Pick<IdleCompactionRecords, "runs" | "messages" | "providerTurns">,
): Array<OrchestrationV2DomainEvent> => [
  ...data.messages.map((row) => messageUpdatedEvent(`seed:${row.id}`, row)),
  ...data.runs.map((row) => runEvent(`seed:${row.id}`, "run.created", row)),
  ...data.providerTurns.map((payload): OrchestrationV2DomainEvent => ({
    id: EventId.make(`seed:${payload.id}`),
    type: "provider-turn.updated",
    threadId,
    occurredAt: at(),
    payload,
  })),
];
const seedEvents = (data: IdleCompactionRecords): Array<OrchestrationV2DomainEvent> => [
  threadCreatedEvent("seed:thread", data.thread),
  ...data.providerThreads.map((row) => providerThreadUpdatedEvent(`seed:${row.id}`, row)),
  ...runEvents(data),
  ...data.turnItems.map((row) => turnItemUpdatedEvent(`seed:${row.id}`, row)),
];
const reported = (run: OrchestrationV2Run) =>
  runEvent(`reported:${run.id}`, "run.updated", run, at());

/** Reports every finished span: when a timer ends, and the SQL it ran. */
const spanTracer = (onEnd: (span: Tracer.NativeSpan) => void) =>
  Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      const end = span.end.bind(span);
      span.end = (...args) => {
        end(...args);
        onEnd(span);
      };
      return span;
    },
  });

/** Starts the service. The returned effect waits for one more of its timers to end. */
const startService = Effect.fn("test.startService")(function* () {
  const ended = yield* Queue.unbounded<void>();
  const tracer = spanTracer((span) => {
    if (span.name === "IdleCompactionService.compactWhenDue") Queue.offerUnsafe(ended, undefined);
  });
  const service = yield* IdleCompactionService.make;
  yield* service.start().pipe(Effect.withTracer(tracer));
  yield* TestClock.adjust(0);
  return Queue.take(ended);
});

const sentCompactions = Effect.flatMap(ProjectionStore.ProjectionStoreV2, (projections) =>
  projections.getThreadProjection(threadId),
).pipe(
  Effect.map(({ messages }) =>
    messages
      .filter((message) => message.idleCompaction === "beforeCacheExpires")
      .map((message) => message.id),
  ),
);

const claudeAdapter = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("no provider session expected"),
} as unknown as Parameters<typeof ProviderAdapterRegistry.layerFromAdapters>[0][number];
// Cleanup only counts a checkout as removed inside a managed worktrees folder (tmpdir here).
const settings = {
  idleCompaction: "beforeCacheExpires",
  worktreesDirectory: NodeOS.tmpdir(),
} as const;
const layerTest = Layer.mergeAll(
  SqlitePersistence.layerMemory,
  ProviderReplayHarness.layerWithRegistry(
    { name: "idle-compaction-mod" },
    ProviderAdapterRegistry.layerFromAdapters([claudeAdapter]),
    { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false, settings },
  ),
  ServerSettings.layerTest(settings),
  // The real service's own timers would run on the test clock.
  Layer.succeed(ScheduledTaskService.ScheduledTaskService, {
    findSettled: () => Effect.succeed(null),
  } as unknown as ScheduledTaskService.ScheduledTaskService["Service"]),
  NodeFileSystem.layer,
);

/** A finished thread the user snoozed or settled, with its own checkout when asked. */
const prepareThread = Effect.fn("test.prepareThread")(function* (
  state: "snoozed" | "settled",
  withCheckout: boolean,
) {
  yield* TestClock.setTime(NOW_MS);
  const sink = yield* EventSink.EventSinkV2;
  yield* sink.write({ events: seedEvents(records()) });
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const fs = yield* FileSystem.FileSystem;
  const worktreePath = withCheckout ? `${yield* fs.makeTempDirectoryScoped()}/compact` : null;
  if (worktreePath !== null) {
    yield* fs.makeDirectory(worktreePath);
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("bind-checkout"),
      threadId,
      branch: "t3/compact",
      worktreePath,
    });
  }
  if (state === "settled") {
    yield* orchestrator.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("settle"),
      threadId,
    });
  } else {
    yield* orchestrator.dispatch({
      type: "thread.snooze",
      commandId: CommandId.make("snooze"),
      threadId,
      snoozedUntil: iso(90 * MINUTE_MS),
    });
    yield* orchestrator.dispatch({
      type: "thread.active.reorder",
      commandId: CommandId.make("reorder"),
      threadId,
      orderKey: "a0",
    });
  }
  const before = yield* projections.getThreadShell(threadId);
  assert.ok(before);
  assert.equal(before.settledOverride === "settled", state === "settled");
  assert.equal(before.snoozedUntil != null, state === "snoozed");
  assert.equal(before.activeOrderKey === "a0", state === "snoozed");
  return { before, worktreePath };
});

const drainWorker = Effect.flatMap(EffectWorker.OrchestrationEffectWorkerV2, (worker) =>
  worker.drain(),
);

it.each(["snoozed", "settled"] as const)("keeps the warm window after a thread is %s", (state) => {
  const data = records();
  const startMs = NOW_MS + 58 * MINUTE_MS;
  const endMs = NOW_MS + 60 * MINUTE_MS;
  const changed =
    state === "snoozed"
      ? { snoozedAt: at(20_000), snoozedUntil: at(60 * MINUTE_MS + 20_000) }
      : { settledAt: at(20_000), settledOverride: "settled" as const };
  data.thread = { ...data.thread, ...changed };
  assert.deepInclude(idleCompactionWindow(data, startMs), {
    runId,
    startMs,
    endMs,
    ...changed,
  });
  assert.isNull(idleCompactionWindow(data, endMs));
});

it("compacts after a stop only when Claude accepted the stopped prompt", () => {
  const data = records();
  const [turn] = data.providerTurns;
  data.runs = data.runs.map((run) => ({
    ...run,
    status: "interrupted",
    activeAttemptId: attemptId,
    restartCancelledBackgroundWork: [{ kind: "shell", label: "build", id: "build", awaited: true }],
  }));
  assert.equal(idleCompactionWindow(data, NOW_MS)?.runId, runId);
  data.providerTurns = [{ ...turn!, promptDropped: true }];
  assert.isNull(idleCompactionWindow(data, NOW_MS));
  // The newest usage is an earlier turn's: this prompt never reached Claude.
  data.providerTurns = [{ ...turn!, runAttemptId: RunAttemptId.make("earlier-attempt") }];
  assert.isNull(idleCompactionWindow(data, NOW_MS));
});

it.effect.each(["waiting", "due", "expired", "replaced"] as const)(
  "restores a %s compaction window on startup",
  (scenario) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const data = records(
        scenario === "expired" ? 0 : scenario === "due" ? MINUTE_MS : 10 * MINUTE_MS,
      );
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({ events: seedEvents(data) });
      const timerEnds = yield* startService();
      if (scenario === "due" || scenario === "expired") yield* timerEnds;
      assert.deepEqual(yield* sentCompactions, scenario === "due" ? [compactionOf(runId)] : []);
      if (scenario === "due") return;

      yield* TestClock.adjust(7 * MINUTE_MS);
      assert.deepEqual(yield* sentCompactions, []);
      if (scenario === "replaced") {
        const next = finishedRun(2, 7 * MINUTE_MS, 20 * MINUTE_MS);
        yield* sink.write({ events: [...runEvents(next), reported(next.runs[0]!)] });
        // The new run's timer replaces the restored one.
        yield* timerEnds;
      }
      yield* TestClock.adjust(MINUTE_MS);
      if (scenario === "waiting") yield* timerEnds;
      assert.deepEqual(yield* sentCompactions, scenario === "waiting" ? [compactionOf(runId)] : []);
      yield* TestClock.adjust(10 * MINUTE_MS);
      if (scenario === "replaced") yield* timerEnds;
      assert.deepEqual(
        yield* sentCompactions,
        scenario === "expired"
          ? []
          : [compactionOf(scenario === "replaced" ? RunId.make("run-2") : runId)],
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect("compacts a run the user stopped, also when an earlier run reports again", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW_MS);
    const timerEnds = yield* startService();
    const data = records(3 * MINUTE_MS);
    const later = finishedRun(2, 1_000, 3 * MINUTE_MS);
    const stopped = {
      ...later.runs[0]!,
      status: "interrupted" as const,
      activeAttemptId: attemptId,
    };
    const sink = yield* EventSink.EventSinkV2;
    yield* sink.write({
      events: [...seedEvents(data), ...runEvents({ ...later, runs: [stopped] }), reported(stopped)],
    });
    // A late update of the finished run replaces the stopped run's timer, which it hands back.
    yield* sink.write({ events: [reported(data.runs[0]!)] });
    yield* timerEnds;
    assert.deepEqual(yield* sentCompactions, []);
    yield* TestClock.adjust(MINUTE_MS);
    yield* timerEnds;
    assert.deepEqual(yield* sentCompactions, [compactionOf(stopped.id)]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("idle compaction recovery seeks recent completions and keeps only the latest run", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* EventSink.EventSinkV2;
    const queued = { ...finishedRun(4, 0, 0).runs[0]!, status: "cancelled" as const };
    yield* sink.write({
      events: [
        ...seedEvents(records()),
        ...[2, 3].flatMap((ordinal) => runEvents(finishedRun(ordinal, 0, 0))),
        runEvent("seed:queued", "run.created", { ...queued, startedAt: null }),
      ],
    });
    const cutoff = at(-60 * MINUTE_MS);
    // Retained history must stay outside the startup read, including its payloads.
    yield* sql`
      WITH RECURSIVE history(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM history WHERE n < 1000)
      INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json)
      SELECT 'old-' || n, 'old-thread', n, 'claudeAgent', 'completed',
        ${DateTime.formatIso(cutoff)}, ${DateTime.formatIso(cutoff)}, 'unread history'
      FROM history
    `;
    const statements: Array<string> = [];
    const tracer = spanTracer((span) => {
      const query = span.attributes.get("db.query.text");
      if (typeof query === "string") statements.push(query);
    });
    const id = RunId.make("run-3");
    const latest = { threadId, id, userMessageId: MessageId.make(`message:${id}`) };
    assert.deepEqual(yield* recentlyFinishedRuns(sql, cutoff).pipe(Effect.withTracer(tracer)), [
      latest,
    ]);
    const query = statements.find((statement) =>
      statement.includes("INDEXED BY personal_projection_runs_recent_finished_idx"),
    );
    assert.isDefined(query);
    const plan = (yield* sql.unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${query}`))
      .map((row) => row.detail)
      .join("\n");
    assert.include(
      plan,
      "SEARCH r USING INDEX personal_projection_runs_recent_finished_idx (completed_at>?)",
    );
    assert.include(
      plan,
      "SEARCH latest USING INDEX orchestration_v2_projection_runs_thread_ordinal_idx (thread_id=?)",
    );
    assert.notMatch(plan, /SCAN/);
    assert.deepEqual(yield* recentlyFinishedRuns(sql, at()), []);
    yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = ${iso()} WHERE thread_id = ${threadId}`;
    assert.deepEqual(yield* recentlyFinishedRuns(sql, cutoff), []);
    yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = NULL, deleted_at = ${iso()} WHERE thread_id = ${threadId}`;
    assert.deepEqual(yield* recentlyFinishedRuns(sql, cutoff), []);
    yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = NULL WHERE thread_id = ${threadId}`;
    yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'interrupted' WHERE run_id = 'run-3'`;
    assert.deepEqual(yield* recentlyFinishedRuns(sql, cutoff), [latest]);
    yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'failed' WHERE run_id = 'run-3'`;
    assert.deepEqual(yield* recentlyFinishedRuns(sql, cutoff), []);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  ["snoozed", "idle"],
  ["settled", "idle"],
  ["settled", "cleanup before dispatch"],
  ["settled", "cleanup after dispatch"],
  ["snoozed", "cleanup leaving node_modules"],
  ["snoozed", "project folder moved after dispatch"],
] as const)("handles /compact on a %s thread (%s)", ([state, kind]) =>
  Effect.gen(function* () {
    const { before, worktreePath } = yield* prepareThread(state, kind.includes("cleanup"));
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const fs = yield* FileSystem.FileSystem;
    if (worktreePath !== null && kind === "cleanup before dispatch") yield* fs.remove(worktreePath);
    const timerEnds = yield* startService();
    yield* TestClock.adjust(57 * MINUTE_MS);
    assert.lengthOf((yield* projections.getThreadProjection(threadId)).runs, 1);
    yield* TestClock.adjust(MINUTE_MS);
    yield* timerEnds;
    const { runs } = yield* projections.getThreadProjection(threadId);
    if (kind === "cleanup before dispatch") {
      assert.lengthOf(runs, 1);
      assert.deepEqual(yield* projections.getThreadShell(threadId), before);
      return;
    }
    assert.lengthOf(runs, 2);
    assert.equal(runs.at(-1)?.userMessageId, compactionOf(runId));
    if (worktreePath !== null) {
      const leftovers = kind === "cleanup leaving node_modules";
      if (leftovers) yield* fs.makeDirectory(`${worktreePath}/node_modules`);
      else yield* fs.remove(worktreePath);
      yield* drainWorker;
      const result = yield* projections.getThreadProjection(threadId);
      assert.equal(result.runs.at(-1)?.status, "cancelled");
      if (leftovers) assert.deepEqual(yield* fs.readDirectory(worktreePath), ["node_modules"]);
      else assert.isFalse(yield* fs.exists(worktreePath));
    }
    if (kind === "project folder moved after dispatch") {
      const runtimePolicy = yield* RuntimePolicy.RuntimePolicyV2;
      const { cwd } = yield* runtimePolicy.resolve({
        thread: yield* projections.getThread(threadId),
        modelSelection,
      });
      assert.ok(cwd);
      yield* fs.rename(cwd, `${cwd}-moved`);
      yield* drainWorker;
      // Teardown removes the replay workspace and fails when it is missing.
      yield* fs.rename(`${cwd}-moved`, cwd);
      const result = yield* projections.getThreadProjection(threadId);
      assert.equal(result.runs.at(-1)?.status, "cancelled");
    }
    const after = yield* projections.getThreadShell(threadId);
    assert.ok(after);
    assert.deepInclude(after, {
      snoozedUntil: before.snoozedUntil,
      snoozedAt: before.snoozedAt,
      settledAt: before.settledAt,
      settledOverride: before.settledOverride,
      unsettledAt: before.unsettledAt,
      latestRunId: before.latestRunId,
      latestUserMessageAt: before.latestUserMessageAt,
      lastVisitedAt: before.lastVisitedAt,
    });
    assert.equal(after.activeOrderKey, before.activeOrderKey);
    assert.deepEqual(after.activeOrderAt, before.activeOrderAt);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  ["snoozed", "manual"],
  ["settled", "manual"],
  ["snoozed", "client-marked"],
  ["snoozed", "client-marked as server"],
  ["settled", "manual with cleanup after dispatch"],
] as const)("handles /compact on a %s thread (%s)", ([state, kind]) =>
  Effect.gen(function* () {
    const { worktreePath } = yield* prepareThread(state, kind.includes("cleanup"));
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    yield* TestClock.adjust(58 * MINUTE_MS);
    const messageId = MessageId.make("compact");
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("compact"),
      threadId,
      messageId,
      text: "/compact",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: kind === "client-marked as server" ? "server" : "web",
      ...(kind.startsWith("client-marked")
        ? { idleCompaction: "beforeCacheExpires" as const }
        : {}),
    });
    const { runs, messages } = yield* projections.getThreadProjection(threadId);
    const compact = messages.find((message) => message.id === messageId);
    assert.ok(compact);
    assert.isUndefined(compact.idleCompaction);
    assert.equal(runs.at(-1)?.userMessageId, messageId);
    if (worktreePath !== null) {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.remove(worktreePath);
      yield* drainWorker;
      const result = yield* projections.getThreadProjection(threadId);
      const run = result.runs.at(-1);
      assert.ok(run);
      assert.equal(run.status, "failed");
      assert.isFalse(yield* fs.exists(worktreePath));
      const error = result.turnItems.find((item) => item.runId === run.id && item.type === "error");
      assert.ok(error?.type === "error");
      assert.equal(error.failure.class, "validation_error");
    }
    const after = yield* projections.getThreadShell(threadId);
    assert.ok(after);
    assert.deepInclude(after, { snoozedUntil: null, settledOverride: null, settledAt: null });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("compacts while a native subagent of the finished run is still running", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW_MS);
    const data = records();
    data.turnItems = [
      makeTurnItem(threadId, TurnItemId.make("native-subagent"), at(), {
        type: "subagent",
        runId,
        providerThreadId,
        title: "audit",
        status: "running",
        subagentId: NodeId.make("native-subagent-node"),
        origin: "provider_native",
        driver,
        providerInstanceId: instanceId,
        childThreadId: null,
        prompt: "Audit the code",
        result: null,
      }),
    ];
    assert.isTrue(idleCompactionWindow(data, NOW_MS)?.hasNativeBackgroundWork);
    const sink = yield* EventSink.EventSinkV2;
    yield* sink.write({ events: seedEvents(data) });
    const timerEnds = yield* startService();
    yield* TestClock.adjust(58 * MINUTE_MS);
    yield* timerEnds;
    assert.deepEqual(yield* sentCompactions, [compactionOf(runId)]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("does not undo the state of a thread the user rescheduled with an idle compaction", () =>
  Effect.gen(function* () {
    const { before } = yield* prepareThread("snoozed", false);
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const decided = idleCompactionWindow(yield* projections.getThreadProjection(threadId), NOW_MS);
    assert.ok(decided);
    assert.deepEqual(decided.snoozedUntil, before.snoozedUntil);
    yield* orchestrator.dispatch({
      type: "thread.snooze",
      commandId: CommandId.make("reschedule"),
      threadId,
      snoozedUntil: iso(120 * MINUTE_MS),
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:idle-compact:${threadId}:${runId}`),
      messageId: compactionOf(runId),
      threadId,
      text: "/compact",
      attachments: [],
      createdBy: "agent",
      creationSource: "server",
      idleCompaction: "beforeCacheExpires",
      ...decidedOn(decided),
      dispatchMode: { type: "start_immediately" },
    });
    assert.deepEqual(yield* sentCompactions, []);
    const after = yield* projections.getThread(threadId);
    assert.deepEqual(after.snoozedUntil, at(120 * MINUTE_MS));
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { usedTokens: 12_691, scheduledTokens: 250_000, compacts: false },
  { usedTokens: 250_000, scheduledTokens: 12_691, compacts: true },
  { usedTokens: 250_000, scheduledTokens: 250_000, compacts: true },
])(
  "compacts a cold conversation of $usedTokens tokens before a send after a schedule's fresh-session run of $scheduledTokens: $compacts",
  ({ usedTokens, scheduledTokens, compacts }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const data = { ...records(), ...finishedRun(1, -90 * MINUTE_MS, -30 * MINUTE_MS) };
      const latest = finishedRun(2, -80 * MINUTE_MS, -20 * MINUTE_MS);
      const scheduled = finishedRun(3, -MINUTE_MS, 59 * MINUTE_MS);
      const session = { ...data.providerThreads[0]!, ownerNodeId: null };
      const conversationId = ProviderThreadId.make("conversation-provider-thread");
      const scheduledTaskId = ScheduledTaskId.make("task-1");
      const scheduledAttemptId = RunAttemptId.make("scheduled-attempt");
      const scheduledRun = {
        ...scheduled.runs[0]!,
        activeAttemptId: scheduledAttemptId,
        freshContext: true,
      };
      const [scheduledTurn] = scheduled.providerTurns;
      // Dispatch always loads the thread's first run, so the conversation's size comes from a later
      // one, which the user stopped.
      const [firstTurn] = data.providerTurns;
      const [latestTurn] = latest.providerTurns;
      data.runs = [
        { ...data.runs[0]!, providerThreadId: conversationId },
        { ...latest.runs[0]!, providerThreadId: conversationId, status: "interrupted" },
        scheduledRun,
      ];
      data.messages = [
        ...data.messages,
        ...latest.messages,
        { ...scheduled.messages[0]!, scheduledTaskId },
      ];
      data.providerTurns = [
        { ...firstTurn!, providerThreadId: conversationId, tokenUsage: undefined },
        {
          ...latestTurn!,
          providerThreadId: conversationId,
          tokenUsage: { ...latestTurn!.tokenUsage!, usedTokens },
        },
        {
          ...scheduledTurn!,
          runAttemptId: scheduledAttemptId,
          tokenUsage: { ...scheduledTurn!.tokenUsage!, usedTokens: scheduledTokens },
        },
      ];
      data.providerThreads = [
        { ...session, id: conversationId, firstRunOrdinal: 1, lastRunOrdinal: 2 },
        { ...session, firstRunOrdinal: 3, lastRunOrdinal: 3 },
      ];
      data.turnItems = [
        makeTurnItem(threadId, TurnItemId.make("scheduled-prompt"), at(), {
          type: "user_message",
          runId: scheduledRun.id,
          providerThreadId,
          createdBy: "agent",
          creationSource: "server",
          messageId: scheduledRun.userMessageId,
          scheduledTaskId,
          inputIntent: "turn_start",
          text: "Daily report",
          attachments: [],
        }),
      ];
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: [
          ...seedEvents(data),
          {
            id: EventId.make("seed:scheduled-attempt"),
            type: "run-attempt.created",
            threadId,
            runId: scheduledRun.id,
            occurredAt: at(),
            payload: {
              id: scheduledAttemptId,
              runId: scheduledRun.id,
              attemptOrdinal: 1,
              rootNodeId,
              providerInstanceId: instanceId,
              providerThreadId,
              providerTurnId: scheduledTurn!.id,
              reason: "initial",
              status: "completed",
              startedAt: scheduledRun.startedAt,
              completedAt: scheduledRun.completedAt,
            },
          },
        ],
      });
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const messageId = MessageId.make("compact-before-send");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("compact-before-send"),
        messageId,
        threadId,
        text: "/compact",
        attachments: [],
        createdBy: "user",
        creationSource: "mobile",
        idleCompaction: "onReturn",
        dispatchMode: { type: "start_immediately" },
      });
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const { runs } = yield* projections.getThreadProjection(threadId);
      const run = runs.find((candidate) => candidate.userMessageId === messageId);
      assert.equal(run?.providerThreadId, compacts ? conversationId : undefined);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("sends again the idle /compact that a server restart cut short", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW_MS);
    const data = records();
    const cut = {
      ...data.runs[0]!,
      id: RunId.make("cut-run"),
      ordinal: 2,
      userMessageId: compactionOf(runId),
      status: "cancelled" as const,
      startedAt: at(),
      completedAt: at(),
    };
    const idleCompact = {
      text: "/compact",
      createdBy: "agent",
      creationSource: "server",
      idleCompaction: "beforeCacheExpires",
    } as const;
    data.runs = [...data.runs, cut];
    data.messages = [
      ...data.messages,
      makeMessage(threadId, cut.userMessageId, at(), {
        role: "user",
        runId: cut.id,
        ...idleCompact,
      }),
    ];
    const sink = yield* EventSink.EventSinkV2;
    yield* sink.write({ events: seedEvents(data) });
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`command:restart-continuation:${cut.id}`),
      messageId: MessageId.make("retried-compact"),
      threadId,
      attachments: [],
      modelSelection,
      dispatchMode: { type: "start_immediately" },
      restartContinuationOfRunId: cut.id,
      ...idleCompact,
    });
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const { runs } = yield* projections.getThreadProjection(threadId);
    assert.equal(runs.at(-1)?.restartContinuationOfRunId, cut.id);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { previous: "interrupted", restarted: false },
  { previous: "completed", restarted: false },
  { previous: "interrupted", restarted: true },
  { previous: "completed", restarted: true },
] as const)(
  "auto-resumes a limited idle /compact after a $previous turn only when the user did not stop it, restarted: $restarted",
  ({ previous, restarted }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const data = records();
      const work = { ...data.runs[0]!, status: previous };
      const compaction = {
        ...work,
        id: RunId.make("compact-run"),
        ordinal: 2,
        userMessageId: compactionOf(runId),
        status: "failed" as const,
        startedAt: at(),
        ...(restarted ? { restartContinuationOfRunId: RunId.make("cut-run") } : {}),
      };
      // The restart cancels the first /compact and sends it again.
      const cut = {
        ...compaction,
        id: RunId.make("cut-run"),
        userMessageId: MessageId.make("cut-compact"),
        status: "cancelled" as const,
        restartContinuationOfRunId: undefined,
      };
      const compactions = restarted ? [cut, { ...compaction, ordinal: 3 }] : [compaction];
      data.runs = [work, ...compactions];
      data.messages = [
        ...data.messages,
        ...compactions.map((run) =>
          makeMessage(threadId, run.userMessageId, at(), {
            role: "user",
            runId: run.id,
            text: "/compact",
            createdBy: "agent",
            creationSource: "server",
            idleCompaction: "beforeCacheExpires",
          }),
        ),
      ];
      data.turnItems = [
        makeTurnItem(threadId, TurnItemId.make("limit-error"), at(), {
          type: "error",
          runId: compaction.id,
          nodeId: compaction.rootNodeId,
          ordinal: 2,
          status: "failed",
          title: "Usage limit reached",
          failure: {
            class: "usage_limit",
            message: "Plan limit reached.",
            code: "usageLimitExceeded",
            retryable: null,
            resetAt: iso(MINUTE_MS),
          },
        }),
      ];
      yield* sink.write({ events: seedEvents(data) });
      const recovery = (nowMs: number) =>
        orchestrator.getShellSnapshot().pipe(
          Effect.map((shell) =>
            limitRecoveryCommand(
              shell.threads.find((thread) => thread.id === threadId)!,
              true,
              nowMs,
            ),
          ),
        );
      const arm = yield* recovery(NOW_MS);
      assert(arm?.type === "thread.metadata.update" && arm.limitRecovery != null);
      assert.equal(arm.limitRecovery.runId, compaction.id);
      yield* orchestrator.autoArmLimitRecovery({
        commandId: arm.commandId,
        threadId,
        limitRecovery: arm.limitRecovery,
      });
      yield* TestClock.adjust(MINUTE_MS);
      const resume = yield* recovery(NOW_MS + MINUTE_MS);
      // "Continue where you left off." would restart the work the user stopped.
      if (previous === "interrupted") assert.isNull(resume);
      else assert.equal(resume?.type, "message.dispatch");
    }).pipe(Effect.provide(layerTest)),
);
