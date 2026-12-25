import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createActivityReturnTracker, threadActivity } from "./threadActivity.logic";

function thread(id: string, working: boolean) {
  return {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("environment-1"),
    createdAt: "2026-06-01T00:00:00.000Z",
    unsettledAt: null,
    latestRun: null,
    source: { pendingRuntimeRequest: null },
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    runtime: working
      ? {
          status: "running" as const,
          activeRunId: null,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: "Codex",
          lastError: null,
          updatedAt: "2026-06-01T00:00:00.000Z",
        }
      : null,
  };
}

describe("createActivityReturnTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("holds a pinned thread in Working across a short continuation gap", () => {
    const tracker = createActivityReturnTracker();
    const running = { ...thread("pinned", true), pinnedAt: "1970-01-01T00:00:01Z" };
    const idle = { ...running, runtime: null };
    tracker.observe([running]);
    expect(tracker.observe([idle]).isWorking(idle)).toBe(true);
    vi.advanceTimersByTime(1000);
    tracker.observe([running]);
    vi.advanceTimersByTime(2000);
    expect(tracker.observe([running]).returnedAt(running)).toBeUndefined();
    const approval = { ...running, hasPendingApprovals: true };
    expect(tracker.observe([approval]).isWorking(approval)).toBe(false);
  });

  it("reuses its answer during a folder move without ending the Working grace", () => {
    const tracker = createActivityReturnTracker();
    const idle = thread("moving", false);
    tracker.observe([thread("moving", true)]);
    const held = tracker.observe([idle]);
    const moved = { ...idle, activeOrderKey: "a0", activeOrderAt: "1970-01-01T00:00:11Z" };
    expect(tracker.observe([moved])).toBe(held);
    expect(held.isWorking(moved)).toBe(true);
    vi.advanceTimersByTime(2_000);
    const returned = tracker.observe([moved]);
    expect(returned.isWorking(moved)).toBe(false);
    expect(returned.returnedAt(moved)).toBe(12_000);
    expect(held.isWorking(moved)).toBe(true);
  });

  it("keeps an attention return after a folder reorder, scoped by environment", () => {
    const tracker = createActivityReturnTracker();
    const local = {
      ...thread("same", true),
      createdAt: "1970-01-01T00:00:00Z",
      latestUserMessageAt: null,
    };
    const remote = {
      ...local,
      environmentId: EnvironmentId.make("other"),
      runtime: null,
      latestUserMessageAt: "1970-01-01T00:00:05Z",
    };
    const observe = (threads: Parameters<typeof threadActivity<typeof local | typeof remote>>[0]) =>
      threadActivity(threads, tracker.observe(threads));
    const sent = observe([local, remote]);
    expect(sent.working).toEqual([local]);
    expect(sent.ready).toEqual([remote]);
    const asking = { ...local, hasPendingApprovals: true };
    expect(observe([remote, asking]).ready).toEqual([asking, remote]);
    const moved = { ...asking, activeOrderKey: "x", activeOrderAt: "1970-01-01T00:00:12Z" };
    expect(observe([remote, moved]).ready).toEqual([moved, remote]);
  });
});

describe("threadActivity", () => {
  const at = (hour: number) => `2026-06-01T${String(hour).padStart(2, "0")}:00:00.000Z`;

  it("ranks an approval by the time it was requested on a newly connected device", () => {
    const approval = {
      ...thread("approval", true),
      latestUserMessageAt: at(8),
      hasPendingApprovals: true,
      source: {
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("request"),
          kind: "command" as const,
          createdAt: DateTime.makeUnsafe(at(12)),
        },
      },
    };
    const other = { ...thread("other", false), latestUserMessageAt: at(10) };
    const threads = [other, approval];
    const activity = threadActivity(threads, createActivityReturnTracker().observe(threads));
    expect(activity.ready).toEqual([approval, other]);
    expect(activity.times.get(approval)).toBe(Date.parse(at(12)));
  });

  it("interleaves individual returns even across pinned and manually grouped threads", () => {
    const ran = (hour: number) => ({
      runId: RunId.make(`run-${hour}`),
      status: "completed" as const,
      assistantMessageId: null,
      requestedAt: at(hour),
      startedAt: at(hour),
      completedAt: at(hour),
    });
    const oldest = {
      ...thread("old", false),
      latestRun: ran(9),
      latestUserMessageAt: null,
      pinnedAt: at(15),
      group: { id: "group", name: "Group" },
    };
    const newest = {
      ...oldest,
      id: ThreadId.make("new"),
      latestRun: ran(12),
      activeOrderKey: "z",
      activeOrderAt: at(14),
    };
    const middle = { ...thread("middle", false), latestUserMessageAt: at(11) };
    const pending = {
      ...thread("question", false),
      latestUserMessageAt: at(8),
      pendingUserInputAt: at(13),
      hasPendingUserInput: true,
    };
    const threads = [oldest, newest, middle, pending];
    const activity = threadActivity(threads, createActivityReturnTracker().observe(threads));
    expect(activity.ready).toEqual([pending, newest, middle, oldest]);
    expect(threads).toEqual([oldest, newest, middle, pending]);
  });
});
