import { resumeCompactionAvailableAtMs } from "@t3tools/client-runtime/state/context-window";
import {
  MessageId,
  ProviderThreadId,
  RunId,
  ScheduledTaskId,
} from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadProjectionFixture } from "../../test-fixtures";
import { sendSessionUsage } from "./sendSession.logic";

const HOUR = 3_600_000;
const conversationAt = "2026-12-26T05:48:25.058Z";
const scheduledAt = "2026-12-26T07:40:25.568Z";

interface Run {
  readonly ordinal: number;
  /** The session it ran on; the last run's is the active one. */
  readonly session: string;
  readonly tokens: number;
  readonly fresh?: true;
  readonly task?: string;
  /** Opening a long thread can leave the prompt's row out, and also its message or session. */
  readonly unloaded?: "row" | "message" | "session";
  readonly steeredBy?: string;
}

const conversation = { ordinal: 1, session: "conversation", tokens: 12_691 } as const;
const scheduled = (ordinal: number, task = "daily", tokens = 273_374) =>
  ({ ordinal, session: `scheduled-${ordinal}`, tokens, fresh: true, task }) as const;

/** When the composer would offer to compact, or null; `usage` is what the mod measures. */
function measure(runs: ReadonlyArray<Run>) {
  const base = makeThreadProjectionFixture();
  const last = runs.at(-1)!;
  const runId = (run: Run) => RunId.make(`run-${run.ordinal}`);
  const messageId = (run: Run) => MessageId.make(`message-${run.ordinal}`);
  const at = (run: Run) => (run === last ? scheduledAt : conversationAt);
  const sent = (task: string | undefined) =>
    task === undefined ? {} : { scheduledTaskId: ScheduledTaskId.make(task) };
  const loaded = runs.filter((run) => run.unloaded !== "session");
  const sessions = [...new Set(loaded.map((run) => run.session))];
  const projection = {
    ...base,
    thread: { ...base.thread, activeProviderThreadId: ProviderThreadId.make(last.session) },
    runs: loaded.map((run) => ({
      id: runId(run),
      ordinal: run.ordinal,
      status: "completed",
      startedAt: DateTime.makeUnsafe(at(run)),
      userMessageId: messageId(run),
      ...(run.fresh ? { freshContext: true } : {}),
    })),
    messages: loaded
      .filter((run) => run.unloaded !== "message")
      .map((run) => ({ id: messageId(run), ...sent(run.task) })),
    providerThreads: sessions.map((session) => {
      const own = loaded.filter((run) => run.session === session);
      return {
        id: ProviderThreadId.make(session),
        appThreadId: base.thread.id,
        ownerNodeId: null,
        firstRunOrdinal: own[0]!.ordinal,
        lastRunOrdinal: own.at(-1)!.ordinal,
        contextUsage: null,
        updatedAt: DateTime.makeUnsafe(at(own.at(-1)!)),
      };
    }),
    providerTurns: loaded.map((run) => ({
      providerThreadId: ProviderThreadId.make(run.session),
      runAttemptId: null,
      tokenUsage: { usedTokens: run.tokens, promptCacheTtlMs: HOUR, updatedAt: at(run) },
    })),
  } as unknown as Parameters<typeof sendSessionUsage>[0];
  const rows = loaded.flatMap((run) => {
    const row = { type: "user_message", runId: runId(run) };
    return [
      ...(run.unloaded ? [] : [{ item: { ...row, inputIntent: "turn_start", ...sent(run.task) } }]),
      ...(run.steeredBy
        ? [{ item: { ...row, inputIntent: "steer", ...sent(run.steeredBy) } }]
        : []),
    ];
  }) as unknown as Parameters<typeof sendSessionUsage>[1];
  const usage = sendSessionUsage(projection, rows, []);
  const offeredAt = resumeCompactionAvailableAtMs({
    provider: "claudeAgent",
    usedTokens: last.tokens,
    updatedAt: scheduledAt,
    promptCacheTtlMs: HOUR,
    ...usage,
  });
  return { usedTokens: usage?.usedTokens, offeredAt };
}

const activeSession = (tokens = 273_374) => ({
  usedTokens: undefined,
  offeredAt: tokens < 200_000 ? null : Date.parse(scheduledAt) + HOUR,
});

describe("sendSessionUsage", () => {
  it("measures the conversation a message continues after a schedule's fresh-session run", () => {
    const small = { usedTokens: 12_691, offeredAt: null };
    expect(measure([conversation, scheduled(2)])).toEqual(small);
    expect(measure([conversation, scheduled(2, "daily", 300_000), scheduled(3)])).toEqual(small);
    expect(measure([conversation, { ...scheduled(2), unloaded: "row" }])).toEqual(small);
    expect(measure([{ ...conversation, tokens: 250_000 }, scheduled(2)])).toEqual({
      usedTokens: 250_000,
      offeredAt: Date.parse(conversationAt) + HOUR,
    });
  });

  it("keeps the active session's usage when a message continues it", () => {
    const cleared = { ordinal: 2, session: "cleared", tokens: 20_000, fresh: true } as const;
    const large = { ...conversation, tokens: 250_000 };
    expect(measure([conversation, { ...cleared, tokens: 273_374 }])).toEqual(activeSession());
    // A schedule that steers the run after a /clear does not make the session its own.
    expect(measure([large, { ...cleared, unloaded: "row", steeredBy: "daily" }])).toEqual(
      activeSession(20_000),
    );
  });

  it("follows the server on the first session of a thread a schedule launched", () => {
    const launched = { ...conversation, task: "daily" } as const;
    expect(measure([launched, scheduled(2)])).toEqual(activeSession());
    expect(measure([{ ...launched, unloaded: "session" }, scheduled(14)])).toEqual(activeSession());
    expect(measure([launched, scheduled(2, "other")]).usedTokens).toBe(12_691);
    expect(measure([{ ...conversation, unloaded: "message" }, scheduled(2)]).usedTokens).toBe(
      12_691,
    );
  });
});
