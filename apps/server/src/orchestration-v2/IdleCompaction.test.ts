import * as NodeOS from "node:os";
import { assert, describe, expect, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  IDLE_COMPACTION_TEXT,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BackgroundCompactionService from "./BackgroundCompactionService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import { idleCompactionWindow, type IdleCompactionRecords } from "./IdleCompaction.ts";
import * as IdleCompactionService from "./IdleCompactionService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const NOW_MS = Date.parse("2026-10-19T12:00:00.000Z");
const MINUTE_MS = 60_000;
const at = (offset = 0) => DateTime.makeUnsafe(NOW_MS + offset);
const threadId = ThreadId.make("idle-thread");
const runId = RunId.make("run-1");
const instanceId = ProviderInstanceId.make("claudeAgent");
const providerThreadId = ProviderThreadId.make("provider-thread");
const modelSelection = { instanceId, model: "claude-opus-5-5" };
const attemptId = RunAttemptId.make("attempt-1");

function scheduledTaskLookupLayer(tasks: ReadonlyMap<ScheduledTaskId, ScheduledTask>) {
  const unsupported = () => Effect.die("Unexpected ScheduledTaskService call in IdleCompaction");
  return Layer.succeed(
    ScheduledTaskService.ScheduledTaskService,
    ScheduledTaskService.ScheduledTaskService.of({
      list: () => Effect.succeed({ tasks: [...tasks.values()] }),
      find: (id) => Effect.succeed(tasks.get(id) ?? null),
      findSettled: (id) => Effect.succeed(tasks.get(id) ?? null),
      subscribeList: () => Stream.empty,
      upsert: unsupported,
      setEnabled: unsupported,
      delete: unsupported,
      deleteForThread: unsupported,
      moveThreadTasks: unsupported,
      runNow: unsupported,
      rotateWebhookToken: unsupported,
      listWebhookDeliveries: unsupported,
      getWebhookDelivery: unsupported,
      triggerWebhook: unsupported,
    }),
  );
}

function records(
  usage: { readonly usedTokens?: number; readonly cacheExpiresInMs?: number } = {},
): { -readonly [Key in keyof IdleCompactionRecords]: IdleCompactionRecords[Key] } {
  const messageId = MessageId.make("message-1");
  const nodeId = NodeId.make("root-node");
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project"),
      title: "Idle thread",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: at(-MINUTE_MS),
      updatedAt: at(),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: at(),
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "completed",
        requestedAt: at(-MINUTE_MS),
        startedAt: at(-MINUTE_MS),
        completedAt: at(),
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    messages: [
      {
        id: messageId,
        threadId,
        runId,
        nodeId,
        role: "user",
        text: "Explain this code",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: at(-MINUTE_MS),
        updatedAt: at(-MINUTE_MS),
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: nodeId,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        createdAt: at(-MINUTE_MS),
        updatedAt: at(),
      },
    ],
    providerTurns: [
      {
        id: ProviderTurnId.make("provider-turn-1"),
        providerThreadId,
        nodeId,
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: at(-MINUTE_MS),
        completedAt: at(),
        tokenUsage: {
          usedTokens: usage.usedTokens ?? 250_000,
          ...(usage.cacheExpiresInMs === undefined
            ? {}
            : { promptCacheExpiresAt: DateTime.formatIso(at(usage.cacheExpiresInMs)) }),
          updatedAt: DateTime.formatIso(at()),
        },
      },
    ],
    runtimeRequests: [],
    turnItems: [],
    contextTransfers: [],
  };
}

function seedEventsFromRecords(
  data: IdleCompactionRecords,
  prefix: string,
): Array<OrchestrationV2DomainEvent> {
  const occurredAt = at();
  return [
    {
      id: EventId.make(`${prefix}:thread`),
      type: "thread.created",
      threadId: data.thread.id,
      occurredAt,
      payload: data.thread,
    },
    ...data.providerThreads.map((providerThread, index): OrchestrationV2DomainEvent => ({
      id: EventId.make(`${prefix}:provider-thread:${index}`),
      type: "provider-thread.updated",
      threadId: data.thread.id,
      occurredAt,
      payload: providerThread,
    })),
    ...data.messages.map((message, index): OrchestrationV2DomainEvent => ({
      id: EventId.make(`${prefix}:message:${index}`),
      type: "message.updated",
      threadId: data.thread.id,
      occurredAt,
      payload: message,
    })),
    ...data.runs.map((run, index): OrchestrationV2DomainEvent => ({
      id: EventId.make(`${prefix}:run:${index}`),
      type: "run.created",
      threadId: data.thread.id,
      runId: run.id,
      occurredAt,
      payload: run,
    })),
    ...data.providerTurns.map((turn, index): OrchestrationV2DomainEvent => ({
      id: EventId.make(`${prefix}:turn:${index}`),
      type: "provider-turn.updated",
      threadId: data.thread.id,
      occurredAt,
      payload: turn,
    })),
    ...data.turnItems.map((item, index): OrchestrationV2DomainEvent => ({
      id: EventId.make(`${prefix}:item:${index}`),
      type: "turn-item.updated",
      threadId: data.thread.id,
      occurredAt,
      payload: item,
    })),
  ];
}

function compactWhenDueTracer(done: Deferred.Deferred<void>) {
  return Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      const end = span.end.bind(span);
      span.end = (...args) => {
        end(...args);
        if (span.name === "IdleCompactionService.compactWhenDue") {
          Deferred.doneUnsafe(done, Effect.void);
        }
      };
      return span;
    },
  });
}

/** A conversation on another provider, then a fresh-session schedule run on Claude. */
function scheduledFreshRunAfterConversation(
  usage: Parameters<typeof records>[0],
): IdleCompactionRecords {
  const data = records(usage);
  const conversationId = ProviderThreadId.make("conversation-provider-thread");
  const codex = ProviderInstanceId.make("codex");
  const messageId = MessageId.make("message-2");
  const scheduledTaskId = ScheduledTaskId.make("task-1");
  const conversation = data.runs[0]!;
  const session = data.providerThreads[0]!;
  const scheduledRun = {
    ...conversation,
    id: RunId.make("run-2"),
    ordinal: 2,
    userMessageId: messageId,
    freshContext: true,
  };
  return {
    ...data,
    runs: [
      { ...conversation, providerInstanceId: codex, providerThreadId: conversationId },
      scheduledRun,
    ],
    messages: [
      ...data.messages,
      { ...data.messages[0]!, id: messageId, runId: scheduledRun.id, scheduledTaskId },
    ],
    providerThreads: [
      {
        ...session,
        id: conversationId,
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: codex,
        ownerNodeId: null,
      },
      { ...session, ownerNodeId: null, firstRunOrdinal: 2, lastRunOrdinal: 2 },
    ],
    turnItems: [
      {
        id: TurnItemId.make("item-1"),
        type: "user_message",
        threadId,
        runId: scheduledRun.id,
        nodeId: scheduledRun.rootNodeId,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: at(-MINUTE_MS),
        completedAt: at(-MINUTE_MS),
        updatedAt: at(-MINUTE_MS),
        createdBy: "agent",
        creationSource: "server",
        messageId,
        scheduledTaskId,
        inputIntent: "turn_start",
        text: "Check the build",
        attachments: [],
      },
    ],
  };
}

function makeIdleCompactionRuntime(input: {
  readonly settings: Partial<Parameters<typeof ServerSettings.layerTest>[0]>;
  readonly tasks?: ReadonlyMap<ScheduledTaskId, ScheduledTask>;
  readonly onHistoryRead?: () => void;
  readonly onDispatch?: (commandId: CommandId) => void;
}) {
  const databaseLayer = SqlitePersistence.layerMemory;
  const baseRuntime = ProviderReplayHarness.layerWithRegistry(
    { name: "idle-compaction" },
    ProviderAdapterRegistry.layerFromAdapters([]),
    {
      databaseLayer,
      runEffectWorker: false,
      settings: input.settings,
    },
  );
  const layerProjectionStore =
    input.onHistoryRead === undefined
      ? Layer.empty
      : Layer.effect(
          ProjectionStore.ProjectionStoreV2,
          Effect.gen(function* () {
            const store = yield* ProjectionStore.ProjectionStoreV2;
            return ProjectionStore.ProjectionStoreV2.of({
              ...store,
              getThreadRecords: (targetThreadId, fields, options) => {
                input.onHistoryRead?.();
                return store.getThreadRecords(targetThreadId, fields, options);
              },
            });
          }),
        ).pipe(Layer.provide(baseRuntime));
  const layerOrchestrator =
    input.onDispatch === undefined
      ? Layer.empty
      : Layer.effect(
          Orchestrator.OrchestratorV2,
          Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            return Orchestrator.OrchestratorV2.of({
              ...orchestrator,
              dispatch: (command) =>
                Effect.sync(() => {
                  input.onDispatch?.(command.commandId);
                  return { sequence: 1, storedEvents: [] };
                }),
            });
          }),
        ).pipe(Layer.provide(baseRuntime));
  return Layer.mergeAll(
    baseRuntime,
    ServerSettings.layerTest(input.settings),
    scheduledTaskLookupLayer(input.tasks ?? new Map()),
    layerProjectionStore,
    layerOrchestrator,
  );
}

describe("idleCompactionWindow", () => {
  it.each(["snoozed", "settled"] as const)(
    "keeps the warm window after a thread is %s",
    (state) => {
      const data = records({ cacheExpiresInMs: 60 * MINUTE_MS });
      const startMs = NOW_MS + 58 * MINUTE_MS;
      const endMs = NOW_MS + 60 * MINUTE_MS;
      data.thread = {
        ...data.thread,
        ...(state === "snoozed"
          ? { snoozedAt: at(20_000), snoozedUntil: at(60 * MINUTE_MS + 20_000) }
          : { settledAt: at(20_000), settledOverride: "settled" as const }),
      };
      expect(idleCompactionWindow(data, startMs)).toMatchObject({ runId, startMs, endMs });
      expect(idleCompactionWindow(data, endMs)).toBeNull();
    },
  );

  it("compacts after a stop only when Claude accepted the stopped prompt", () => {
    const stopped = records({ cacheExpiresInMs: 60 * MINUTE_MS });
    stopped.runs = stopped.runs.map((run) => ({
      ...run,
      status: "interrupted",
      activeAttemptId: attemptId,
    }));
    // The newest usage is an earlier turn's: this prompt never reached Claude.
    expect(idleCompactionWindow(stopped, NOW_MS)).toBeNull();
    stopped.providerTurns = stopped.providerTurns.map((turn) => ({
      ...turn,
      runAttemptId: attemptId,
    }));
    expect(idleCompactionWindow(stopped, NOW_MS)?.runId).toBe(runId);
    stopped.providerTurns = stopped.providerTurns.map((turn) => ({ ...turn, promptDropped: true }));
    expect(idleCompactionWindow(stopped, NOW_MS)).toBeNull();
  });

  it("skips small contexts, unknown expiry, other providers, switched threads or models, compactions, and side chats", () => {
    const cache = { cacheExpiresInMs: 60 * MINUTE_MS };
    expect(idleCompactionWindow(records({ ...cache, usedTokens: 199_999 }), NOW_MS)).toBeNull();
    expect(idleCompactionWindow(records(), NOW_MS)).toBeNull();
    const codex = records(cache);
    codex.providerThreads = [
      { ...codex.providerThreads[0]!, driver: ProviderDriverKind.make("codex") },
    ];
    expect(idleCompactionWindow(codex, NOW_MS)).toBeNull();
    const switched = records(cache);
    switched.thread = { ...switched.thread, providerInstanceId: ProviderInstanceId.make("codex") };
    expect(idleCompactionWindow(switched, NOW_MS)).toBeNull();
    const remodeled = records(cache);
    remodeled.thread = {
      ...remodeled.thread,
      modelSelection: { ...remodeled.thread.modelSelection, model: "claude-haiku-4-5" },
    };
    expect(idleCompactionWindow(remodeled, NOW_MS)).toBeNull();
    const compacted = records(cache);
    compacted.messages = [{ ...compacted.messages[0]!, text: "/compact" }];
    expect(idleCompactionWindow(compacted, NOW_MS)).toBeNull();
    const steered = records(cache);
    steered.runs = [
      ...steered.runs,
      {
        ...steered.runs[0]!,
        id: RunId.make("run-2"),
        ordinal: 2,
        userMessageId: MessageId.make("message-2"),
        status: "cancelled",
        startedAt: null,
      },
    ];
    expect(idleCompactionWindow(steered, NOW_MS)?.runId).toBe(runId);
    // A turn Claude itself reported as cancelled did run, so it stays the latest.
    steered.runs = steered.runs.map((run) => ({ ...run, startedAt: at(-MINUTE_MS) }));
    expect(idleCompactionWindow(steered, NOW_MS)).toBeNull();
    const archived = records(cache);
    archived.thread = { ...archived.thread, archivedAt: at() };
    expect(idleCompactionWindow(archived, NOW_MS)).toBeNull();
    const sideChat = records(cache);
    expect(idleCompactionWindow(sideChat, NOW_MS)).not.toBeNull();
    sideChat.thread = {
      ...sideChat.thread,
      lineage: { ...sideChat.thread.lineage, relationshipToParent: "fork", sideChat: true },
    };
    expect(idleCompactionWindow(sideChat, NOW_MS)).toBeNull();
  });
});

describe("IdleCompactionService", () => {
  it.effect.each(["waiting", "due", "expired", "replaced"] as const)(
    "restores a %s compaction window on startup",
    (scenario) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const base = records({
          cacheExpiresInMs:
            scenario === "expired" ? 0 : scenario === "due" ? MINUTE_MS : 10 * MINUTE_MS,
        });
        const dispatched: Array<string> = [];
        const runtimeLayer = makeIdleCompactionRuntime({
          settings: { idleCompaction: "beforeCacheExpires" },
          onDispatch: (commandId) => {
            dispatched.push(commandId);
          },
        });
        yield* Effect.gen(function* () {
          const sink = yield* EventSink.EventSinkV2;
          yield* sink.write({ events: seedEventsFromRecords(base, "startup") });
          const service = yield* IdleCompactionService.make;
          yield* service.start();
          yield* TestClock.adjust(0);
          expect(dispatched).toEqual(
            scenario === "due" ? ["server:idle-compact:idle-thread:run-1"] : [],
          );
          if (scenario === "due") return;
          yield* TestClock.adjust(7 * MINUTE_MS);
          expect(dispatched).toEqual([]);
          if (scenario === "replaced") {
            const occurredAt = at(7 * MINUTE_MS);
            const nextRun = {
              ...base.runs[0]!,
              id: RunId.make("run-2"),
              ordinal: 2,
              userMessageId: MessageId.make("message-2"),
              completedAt: occurredAt,
            };
            yield* sink.write({
              events: [
                {
                  id: EventId.make("message-2"),
                  type: "message.updated",
                  threadId,
                  occurredAt,
                  payload: { ...base.messages[0]!, id: nextRun.userMessageId, runId: nextRun.id },
                },
                {
                  id: EventId.make("turn-2"),
                  type: "provider-turn.updated",
                  threadId,
                  occurredAt,
                  payload: {
                    ...base.providerTurns[0]!,
                    id: ProviderTurnId.make("provider-turn-2"),
                    ordinal: 2,
                    completedAt: occurredAt,
                    tokenUsage: {
                      usedTokens: 250_000,
                      promptCacheExpiresAt: DateTime.formatIso(at(20 * MINUTE_MS)),
                      updatedAt: DateTime.formatIso(occurredAt),
                    },
                  },
                },
                {
                  id: EventId.make("completed-2"),
                  type: "run.updated",
                  threadId,
                  runId: nextRun.id,
                  occurredAt,
                  payload: nextRun,
                },
              ],
            });
          }
          yield* TestClock.adjust(MINUTE_MS);
          expect(dispatched).toEqual(
            scenario === "waiting" ? ["server:idle-compact:idle-thread:run-1"] : [],
          );
          yield* TestClock.adjust(10 * MINUTE_MS);
          expect(dispatched).toEqual(
            scenario === "expired"
              ? []
              : [`server:idle-compact:idle-thread:${scenario === "replaced" ? "run-2" : "run-1"}`],
          );
        }).pipe(Effect.provide(runtimeLayer));
      }),
  );

  it.effect.each([
    { mode: "onReturn", reads: 0 },
    { mode: "beforeCacheExpires", reads: 1 },
    { mode: "beforeCacheExpires", override: "off", reads: 0 },
    { mode: "beforeCacheExpires", projectDisabled: true, reads: 0 },
    { mode: "beforeCacheExpires", driver: "codex", instance: "codex", reads: 0 },
    { mode: "beforeCacheExpires", unconfigured: true, reads: 1 },
    { mode: "beforeCacheExpires", stopped: true, reads: 1 },
  ] as const)(
    "loads history only for eligible idle compaction: $mode/$override/$projectDisabled/$instance/$unconfigured/$stopped",
    (scenario) => {
      const test = {
        override: "default",
        projectDisabled: false,
        ...scenario,
      } as const;
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const selectedInstance = ProviderInstanceId.make(
          "instance" in test ? test.instance : "claudeAgent",
        );
        const driver = ProviderDriverKind.make("driver" in test ? test.driver : "claudeAgent");
        const base = records({ cacheExpiresInMs: 2 * MINUTE_MS });
        const data: IdleCompactionRecords = {
          ...base,
          thread: {
            ...base.thread,
            providerInstanceId: selectedInstance,
            modelSelection: { ...base.thread.modelSelection, instanceId: selectedInstance },
          },
          runs: base.runs.map((run) => ({
            ...run,
            ...("stopped" in test ? { status: "interrupted", activeAttemptId: attemptId } : {}),
            providerInstanceId: selectedInstance,
            modelSelection: { ...run.modelSelection, instanceId: selectedInstance },
          })),
          providerThreads: base.providerThreads.map((thread) => ({
            ...thread,
            driver,
            providerInstanceId: selectedInstance,
          })),
          providerTurns: base.providerTurns.map((turn) => ({ ...turn, runAttemptId: attemptId })),
        };
        let historyReads = 0;
        let dispatches = 0;
        const done = yield* Deferred.make<void>();
        const tracer = compactWhenDueTracer(done);
        const runtimeLayer = makeIdleCompactionRuntime({
          settings: {
            idleCompaction: test.mode,
            providerInstances:
              "unconfigured" in test
                ? {}
                : {
                    [selectedInstance]: {
                      driver,
                      enabled: true,
                      config: { idleCompaction: test.override },
                    },
                  },
            projectSettingsOverrides: test.projectDisabled
              ? {
                  [data.thread.projectId]: {
                    providerInstances: { [selectedInstance]: { enabled: false } },
                  },
                }
              : {},
          },
          onHistoryRead: () => {
            historyReads++;
          },
          onDispatch: () => {
            dispatches++;
          },
        });
        yield* Effect.gen(function* () {
          const sink = yield* EventSink.EventSinkV2;
          const service = yield* IdleCompactionService.make;
          yield* service.start();
          yield* TestClock.adjust(0);
          yield* sink.write({ events: seedEventsFromRecords(data, "eligible") });
          yield* sink.write({
            events: [
              {
                id: EventId.make("idle-completed"),
                type: "run.updated",
                threadId,
                runId,
                occurredAt: at(),
                payload: data.runs[0]!,
              },
            ],
          });
          yield* Deferred.await(done);
        }).pipe(Effect.provide(runtimeLayer), Effect.withTracer(tracer));
        expect(historyReads).toBe(test.reads);
        expect(dispatches).toBe(test.reads);
      });
    },
  );

  it.effect("keeps the latest run's compaction when an earlier run reports completed again", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const base = records({ cacheExpiresInMs: 10 * MINUTE_MS });
      const laterRunId = RunId.make("run-2");
      const laterMessageId = MessageId.make("message-2");
      const earlierRun = base.runs[0]!;
      const laterRun = {
        ...earlierRun,
        id: laterRunId,
        ordinal: 2,
        userMessageId: laterMessageId,
      };
      const cancelledRun = {
        ...earlierRun,
        id: RunId.make("run-3"),
        ordinal: 3,
        userMessageId: MessageId.make("message-3"),
        status: "cancelled" as const,
        startedAt: null,
      };
      const data: IdleCompactionRecords = {
        ...base,
        runs: [earlierRun, laterRun, cancelledRun],
        messages: [
          ...base.messages,
          { ...base.messages[0]!, id: laterMessageId, runId: laterRunId, text: "Keep going" },
        ],
        providerThreads: [{ ...base.providerThreads[0]!, lastRunOrdinal: 2 }],
      };
      const dispatched: Array<string> = [];
      const dispatchedSignal = yield* Deferred.make<void>();
      const runtimeLayer = makeIdleCompactionRuntime({
        settings: { idleCompaction: "beforeCacheExpires" },
        onDispatch: (commandId) => {
          dispatched.push(commandId);
          Deferred.doneUnsafe(dispatchedSignal, Effect.void);
        },
      });
      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const service = yield* IdleCompactionService.make;
        yield* service.start();
        yield* TestClock.adjust(0);
        yield* sink.write({ events: seedEventsFromRecords(data, "retarget") });
        // Run 2 is already completed in storage; emit only run 1's late completion so dispatch
        // proves IdleCompactionService retargeted from run 1 to run 2.
        yield* sink.write({
          events: [
            {
              id: EventId.make(`completed-${earlierRun.id}`),
              type: "run.updated",
              threadId,
              runId: earlierRun.id,
              occurredAt: at(),
              payload: earlierRun,
            },
          ],
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* TestClock.adjust(9 * MINUTE_MS);
        yield* Deferred.await(dispatchedSignal);
      }).pipe(Effect.provide(runtimeLayer));
      expect(dispatched).toEqual(["server:idle-compact:idle-thread:run-2"]);
    }),
  );

  it.effect("waits for a background copy still being prepared for the same provider thread", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const data = records({ cacheExpiresInMs: 2 * MINUTE_MS });
      const dispatched: Array<string> = [];
      const runtimeLayer = makeIdleCompactionRuntime({
        settings: { idleCompaction: "beforeCacheExpires", backgroundCompactionEnabled: true },
        onDispatch: (commandId) => {
          dispatched.push(commandId);
        },
      });
      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const compactions = yield* BackgroundCompactionService.BackgroundCompactions;
        yield* sink.write({ events: seedEventsFromRecords(data, "preparing") });
        const start = { appThreadId: threadId, providerThreadId };
        expect(yield* compactions.reserve(start)).toBe(true);
        expect(
          yield* compactions.begin(start, {
            ...start,
            providerSessionId: ProviderSessionId.make("provider-session"),
            providerInstanceId: instanceId,
            sourceNativeThreadId: "native-thread",
            modelSelection,
            requiresUnpinnedHead: true,
            usedTokensAtCut: 250_000,
          }),
        ).toBe(true);
        const service = yield* IdleCompactionService.make;
        yield* service.start();
        yield* Effect.yieldNow;
        // The idle window is already open, so main dispatches `/compact` at once.
        yield* sink.write({
          events: [
            {
              id: EventId.make("preparing-completed"),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: at(),
              payload: data.runs[0]!,
            },
          ],
        });
        for (let index = 0; index < 50; index++) yield* Effect.yieldNow;
        // A foreground compaction now would duplicate the copy and discard it when it lands.
        expect(dispatched).toEqual([]);
        // The copy failed, so the idle timer falls back to a plain `/compact`, once.
        yield* compactions.dropWhere(() => true);
        for (let index = 0; index < 50; index++) yield* Effect.yieldNow;
      }).pipe(Effect.provide(runtimeLayer));
      expect(dispatched).toEqual([`server:idle-compact:${threadId}:${runId}`]);
    }),
  );

  it.effect.each([
    { label: "after the cache expires", nextRunInMs: 2 * 60 * MINUTE_MS, dispatches: 1 },
    { label: "while the cache is warm", nextRunInMs: 30 * MINUTE_MS, dispatches: 0 },
    {
      label: "after expiry, but another task continues the thread while the cache is warm",
      nextRunInMs: 6 * 60 * MINUTE_MS,
      otherTaskNextRunInMs: 30 * MINUTE_MS,
      dispatches: 0,
    },
    {
      label: "after expiry, but its checkpoint is still capturing",
      nextRunInMs: 2 * 60 * MINUTE_MS,
      capturing: true,
      dispatches: 0,
    },
    {
      label: "after expiry, and its capture committed before the effect settled",
      nextRunInMs: 2 * 60 * MINUTE_MS,
      capturing: true,
      captured: true,
      dispatches: 1,
    },
    {
      label: "in a fresh session",
      nextRunInMs: 2 * 60 * MINUTE_MS,
      threadMode: "fresh_session",
      dispatches: 0,
    },
  ] as const)("compacts a scheduled run at once when its next run is $label", (test) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const taskId = ScheduledTaskId.make("task-1");
      const base = records({ cacheExpiresInMs: 60 * MINUTE_MS });
      const data: IdleCompactionRecords = {
        ...base,
        runs: base.runs.map((run) =>
          "captured" in test ? { ...run, checkpointId: CheckpointId.make("checkpoint-1") } : run,
        ),
        messages: [{ ...base.messages[0]!, scheduledTaskId: taskId }],
      };
      let dispatches = 0;
      const done = yield* Deferred.make<void>();
      const tracer = compactWhenDueTracer(done);
      const task: ScheduledTask = {
        id: taskId,
        title: "Daily check",
        prompt: "Check the build",
        enabled: true,
        schedule: { type: "interval", everyMs: test.nextRunInMs },
        projectId: data.thread.projectId,
        threadId,
        sendMode: "queue",
        threadMode: "threadMode" in test ? test.threadMode : "continue",
        workspaceStrategy: { type: "root" },
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "user",
        creationSource: "web",
        createdAt: DateTime.formatIso(at(-MINUTE_MS)),
        updatedAt: DateTime.formatIso(at()),
        lastRunAt: DateTime.formatIso(at(-MINUTE_MS)),
        nextRunAt: DateTime.formatIso(at(test.nextRunInMs)),
        lastRunStatus: "succeeded",
        lastRunError: null,
        runCount: 1,
      };
      const tasks = new Map([[taskId, task]]);
      if ("otherTaskNextRunInMs" in test) {
        const otherTaskId = ScheduledTaskId.make("task-2");
        tasks.set(otherTaskId, {
          ...task,
          id: otherTaskId,
          schedule: { type: "interval", everyMs: test.otherTaskNextRunInMs },
          nextRunAt: DateTime.formatIso(at(test.otherTaskNextRunInMs)),
        });
      }
      const runtimeLayer = makeIdleCompactionRuntime({
        settings: { idleCompaction: "onReturn" },
        tasks,
        onDispatch: () => {
          dispatches++;
        },
      });
      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        if ("capturing" in test) {
          yield* outbox.enqueue([
            {
              id: "effect:idle-compaction-capture",
              commandId: CommandId.make("command:idle-compaction-capture"),
              threadId,
              request: {
                type: "checkpoint.capture",
                runId,
                scopeId: CheckpointScopeId.make("scope:idle-compaction-capture"),
              },
            },
          ]);
        }
        const service = yield* IdleCompactionService.make;
        yield* service.start();
        yield* TestClock.adjust(0);
        yield* sink.write({ events: seedEventsFromRecords(data, "scheduled") });
        yield* sink.write({
          events: [
            {
              id: EventId.make("scheduled-completed"),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: at(),
              payload: data.runs[0]!,
            },
          ],
        });
        yield* Deferred.await(done);
      }).pipe(Effect.provide(runtimeLayer), Effect.withTracer(tracer));
      expect(dispatches).toBe(test.dispatches);
    }),
  );

  it.effect("waits for the turn-end checkpoint before compacting inside the lead window", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      // The run completed with under two minutes of warm cache left, so the deadline is now.
      const data = records({ cacheExpiresInMs: MINUTE_MS });
      let dispatches = 0;
      const done = yield* Deferred.make<void>();
      const tracer = compactWhenDueTracer(done);
      const runtimeLayer = makeIdleCompactionRuntime({
        settings: { idleCompaction: "beforeCacheExpires" },
        onDispatch: () => {
          dispatches++;
        },
      });
      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        yield* sink.write({ events: seedEventsFromRecords(data, "lead-window") });
        yield* outbox.enqueue([
          {
            id: "effect:idle-compaction-lead-capture",
            commandId: CommandId.make("command:idle-compaction-lead-capture"),
            threadId,
            request: {
              type: "checkpoint.capture",
              runId,
              scopeId: CheckpointScopeId.make("scope:idle-compaction-lead-capture"),
            },
          },
        ]);
        const service = yield* IdleCompactionService.make;
        yield* service.start();
        yield* Effect.yieldNow;
        yield* sink.write({
          events: [
            {
              id: EventId.make("lead-window-completed"),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: at(),
              payload: data.runs[0]!,
            },
          ],
        });
        yield* Deferred.await(done);
      }).pipe(Effect.provide(runtimeLayer), Effect.withTracer(tracer));
      // Dispatching now spends the run's one idempotent command id while dispatch still treats
      // the run as busy, so the compaction never starts once the checkpoint lands.
      expect(dispatches).toBe(0);
    }),
  );

  function dispatchLayer(worktreesDirectory?: string) {
    const settings = {
      idleCompaction: "beforeCacheExpires",
      ...(worktreesDirectory === undefined ? {} : { worktreesDirectory }),
    } as const;
    const adapterFor = (driver: string) => ({
      instanceId: ProviderInstanceId.make(driver),
      driver: ProviderDriverKind.make(driver),
      getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
      openSession: () => Effect.die("no provider session expected"),
    });
    const adapters = [adapterFor("claudeAgent"), adapterFor("codex")] as unknown as Parameters<
      typeof ProviderAdapterRegistry.layerFromAdapters
    >[0];
    return Layer.mergeAll(
      ProviderReplayHarness.layerWithRegistry(
        { name: "idle-compaction-dispatch" },
        ProviderAdapterRegistry.layerFromAdapters(adapters),
        { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false, settings },
      ),
      ServerSettings.layerTest(settings),
      scheduledTaskLookupLayer(new Map()),
      NodeFileSystem.layer,
    );
  }

  it.effect.each([
    ["snoozed", "idle"],
    ["settled", "idle"],
    ["settled", "cleanup before dispatch"],
    ["settled", "cleanup after dispatch"],
    ["snoozed", "cleanup leaving node_modules"],
    ["snoozed", "project folder moved after dispatch"],
  ] as const)("handles /compact on a %s thread (%s)", ([state, kind]) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: seedEventsFromRecords(records({ cacheExpiresInMs: 60 * MINUTE_MS }), "warm"),
      });
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const fs = yield* FileSystem.FileSystem;
      // Cleanup only counts a checkout as removed inside a managed worktrees folder (tmpdir here).
      const worktreePath = kind.includes("cleanup")
        ? `${yield* fs.makeTempDirectoryScoped()}/compact`
        : null;
      if (worktreePath !== null) {
        yield* fs.makeDirectory(worktreePath);
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("bind-before-cleanup"),
          threadId,
          branch: "t3/compact",
          worktreePath,
        });
        if (kind === "cleanup before dispatch") yield* fs.remove(worktreePath);
      }
      if (state === "settled") {
        yield* orchestrator.dispatch({
          type: "thread.settle",
          commandId: CommandId.make("settle-before-compact"),
          threadId,
        });
      } else {
        yield* orchestrator.dispatch({
          type: "thread.snooze",
          commandId: CommandId.make("snooze-before-compact"),
          threadId,
          snoozedUntil: DateTime.formatIso(at(90 * MINUTE_MS)),
        });
        yield* orchestrator.dispatch({
          type: "thread.active.reorder",
          commandId: CommandId.make("order-before-compact"),
          threadId,
          orderKey: "a0",
        });
      }
      const before = yield* projections.getThreadShell(threadId);
      assert.ok(before);
      if (state === "snoozed") {
        assert.isNotNull(before.snoozedUntil);
        assert.equal(before.activeOrderKey, "a0");
      } else {
        assert.equal(before.settledOverride, "settled");
      }
      const service = yield* IdleCompactionService.make;
      const done = yield* Deferred.make<void>();
      yield* service.start().pipe(Effect.withTracer(compactWhenDueTracer(done)));
      yield* TestClock.adjust(57 * MINUTE_MS);
      assert.lengthOf((yield* projections.getThreadProjection(threadId)).runs, 1);
      yield* TestClock.adjust(MINUTE_MS);
      yield* Deferred.await(done);
      const messageId = MessageId.make(`idle-compact:${threadId}:${runId}`);
      const { runs } = yield* projections.getThreadProjection(threadId);
      if (kind === "cleanup before dispatch") {
        assert.lengthOf(runs, 1);
        assert.deepEqual(yield* projections.getThreadShell(threadId), before);
        return;
      }
      assert.lengthOf(runs, 2);
      assert.equal(runs.at(-1)?.userMessageId, messageId);
      if (worktreePath !== null) {
        const leftovers = kind === "cleanup leaving node_modules";
        if (leftovers) yield* fs.makeDirectory(`${worktreePath}/node_modules`);
        else yield* fs.remove(worktreePath);
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* worker.drain();
        const result = yield* projections.getThreadProjection(threadId);
        const run = result.runs.at(-1);
        assert.ok(run);
        assert.equal(run.status, "cancelled");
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
        yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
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
    }).pipe(Effect.provide(dispatchLayer(NodeOS.tmpdir()))),
  );

  it.effect("compacts while a native subagent of the finished run is still running", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const data = records({ cacheExpiresInMs: 60 * MINUTE_MS });
      const subagent = {
        id: TurnItemId.make("native-subagent"),
        threadId,
        runId,
        nodeId: null,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        title: "audit",
        status: "running",
        startedAt: at(),
        completedAt: null,
        updatedAt: at(),
        type: "subagent",
        subagentId: NodeId.make("native-subagent-node"),
        origin: "provider_native",
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: instanceId,
        childThreadId: null,
        prompt: "Audit the code",
        result: null,
      } as const;
      assert.isTrue(
        idleCompactionWindow({ ...data, turnItems: [subagent] }, NOW_MS)?.hasNativeBackgroundWork,
      );
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: [
          ...seedEventsFromRecords(data, "native-subagent"),
          {
            id: EventId.make("native-subagent:item"),
            type: "turn-item.updated",
            threadId,
            occurredAt: at(),
            payload: subagent,
          },
        ],
      });
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const service = yield* IdleCompactionService.make;
      const done = yield* Deferred.make<void>();
      yield* service.start().pipe(Effect.withTracer(compactWhenDueTracer(done)));
      yield* TestClock.adjust(58 * MINUTE_MS);
      yield* Deferred.await(done);
      const { runs } = yield* projections.getThreadProjection(threadId);
      assert.lengthOf(runs, 2);
      assert.equal(runs.at(-1)?.userMessageId, MessageId.make(`idle-compact:${threadId}:${runId}`));
    }).pipe(Effect.provide(dispatchLayer())),
  );

  // A Snooze or Settle that commits after the service's snapshot must not be undone by the stale
  // /compact. After a fresh-session schedule run, the /compact would hand the other provider's
  // conversation to an empty session, where it fails and marks the thread failed.
  it.effect.each([
    {
      label: "the user snoozed",
      seed: records,
      command: { type: "thread.snooze", snoozedUntil: DateTime.formatIso(at(60 * MINUTE_MS)) },
    },
    {
      label: "the user rescheduled",
      seed: (usage: Parameters<typeof records>[0]): IdleCompactionRecords => {
        const data = records(usage);
        return {
          ...data,
          thread: { ...data.thread, snoozedAt: at(), snoozedUntil: at(60 * MINUTE_MS) },
        };
      },
      command: { type: "thread.snooze", snoozedUntil: DateTime.formatIso(at(90 * MINUTE_MS)) },
    },
    { label: "the user settled", seed: records, command: { type: "thread.settle" } },
    {
      label: "whose conversation is on another provider than its last scheduled run",
      seed: scheduledFreshRunAfterConversation,
      command: undefined,
    },
    // Losing this override lets a merged PR settle the thread over an open question. Un-settled
    // before the service's snapshot, so the /compact runs; un-settling later drops it.
    {
      label: "the user un-settled",
      seed: (usage: Parameters<typeof records>[0]): IdleCompactionRecords => {
        const data = records(usage);
        return {
          ...data,
          thread: {
            ...data.thread,
            settledOverride: "active",
            settledAt: null,
            unsettledAt: at(-MINUTE_MS),
          },
        };
      },
      command: undefined,
    },
  ] as const)("does not undo the state of a thread $label with an idle compaction", (test) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const sink = yield* EventSink.EventSinkV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const data = test.seed({ cacheExpiresInMs: 2 * MINUTE_MS });
      const latestRunId = data.runs.at(-1)!.id;
      const expectedIdleCompactionWindow = idleCompactionWindow(data, NOW_MS);
      assert.ok(expectedIdleCompactionWindow);
      yield* sink.write({ events: seedEventsFromRecords(data, "stale") });
      if (test.command !== undefined) {
        yield* orchestrator.dispatch({
          ...test.command,
          threadId,
          commandId: CommandId.make("user-action"),
        });
      }
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:idle-compact:${threadId}:${latestRunId}`),
        messageId: MessageId.make(`idle-compact:${threadId}:${latestRunId}`),
        threadId,
        text: IDLE_COMPACTION_TEXT,
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        idleCompaction: "beforeCacheExpires",
        expectedIdleCompactionWindow,
        dispatchMode: { type: "start_immediately" },
      });
      const after = yield* projections.getThreadProjection(threadId);
      if (test.label === "the user un-settled") {
        expect(after.runs).toHaveLength(data.runs.length + 1);
        expect(after.thread.settledOverride).toBe("active");
        return;
      }
      expect(after.runs.map((run) => run.id)).toEqual(data.runs.map((run) => run.id));
      if (test.command?.type === "thread.snooze") {
        expect(DateTime.formatIso(after.thread.snoozedUntil!)).toBe(test.command.snoozedUntil);
      } else if (test.command?.type === "thread.settle") {
        expect(after.thread.settledOverride).toBe("settled");
      }
    }).pipe(Effect.provide(dispatchLayer())),
  );
});
