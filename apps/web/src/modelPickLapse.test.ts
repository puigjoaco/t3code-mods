import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { EMPTY_SHELL_STATE } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  COMPOSER_DRAFT_STORAGE_KEY,
  subscribeComposerDraftModelReconciliation,
  useComposerDraftStore,
} from "./composerDraftStore";
import { makeThreadProjectionFixture } from "./test-fixtures";

const environmentId = EnvironmentId.make("environment-local");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread-model-pick-lapse"));
const claude = ProviderInstanceId.make("claudeAgent");
const opus = { instanceId: claude, model: "claude-opus-4-6" };
const draftOf = (key: string) => useComposerDraftStore.getState().draftsByThreadKey[key];
const startedRun = (runId: string, startedAt: string) => ({
  latestRunId: RunId.make(runId),
  latestRunStartedAt: DateTime.makeUnsafe(startedAt),
});

/** Reconciles drafts with a thread of a live server, and returns what changes that thread. */
function mountLiveThread() {
  const registry = AtomRegistry.make();
  const threadAtom = Atom.make<OrchestrationV2ThreadShell>({
    ...makeThreadProjectionFixture().thread,
    id: threadRef.threadId,
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
  });
  const presentedAtom = Atom.map(threadAtom, (thread) => presentThreadShell(environmentId, thread));
  const shellAtom = Atom.map(threadAtom, (thread) =>
    AsyncResult.success({
      ...EMPTY_SHELL_STATE,
      status: "live" as const,
      snapshot: Option.some({
        schemaVersion: 1 as const,
        snapshotSequence: 0,
        projects: [],
        archivedThreads: [],
        threads: [thread],
      }),
    }),
  );
  const pendingAtom = Atom.make<ReadonlySet<ThreadId>>(new Set<ThreadId>());
  const unsubscribe = subscribeComposerDraftModelReconciliation({
    registry,
    threadRefsAtom: Atom.make([threadRef]),
    threadShellAtom: () => presentedAtom,
    shellStateAtom: () => shellAtom,
    pendingThreadIdsAtom: () => pendingAtom,
  });
  onTestFinished(() => {
    unsubscribe();
    registry.dispose();
  });
  return (changes: Partial<OrchestrationV2ThreadShell>) =>
    registry.set(threadAtom, { ...registry.get(threadAtom), ...changes });
}

const reset = async () => {
  vi.useRealTimers();
  useComposerDraftStore.setState({ draftsByThreadKey: {}, draftThreadsByThreadKey: {} });
  await useComposerDraftStore.persist.clearStorage();
};
beforeEach(reset);
afterEach(reset);

it("drops a pick for another model once the thread starts a turn without it", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T02:16:00.000Z"));
  const key = scopedThreadKey(threadRef);
  const update = mountLiveThread();
  update(startedRun("run:compact", "2026-12-18T02:15:57.000Z"));
  const store = useComposerDraftStore.getState();
  store.setPrompt(threadRef, "keep this follow-up");
  store.setModelSelection(threadRef, opus, { explicit: true });
  const picked = draftOf(key);
  expect(picked).toMatchObject({
    activeProvider: claude,
    modelSelectionExplicit: true,
    modelSelectionPickedAt: "2026-12-18T02:16:00.000Z",
  });

  update({ status: "running" });
  expect(draftOf(key)).toBe(picked);

  update({ ...startedRun("run:agent", "2026-12-19T15:18:14.940Z"), status: "running" });
  expect(draftOf(key)).toMatchObject({
    prompt: "keep this follow-up",
    activeProvider: null,
    modelSelectionByProvider: {},
  });
  expect(draftOf(key)?.modelSelectionExplicit).toBeUndefined();
});

it("drops a pick saved before picks were timed once its thread has run", async () => {
  vi.useFakeTimers();
  const legacyKey = scopedThreadKey(threadRef);
  const timedKey = scopedThreadKey(
    scopeThreadRef(environmentId, ThreadId.make("another-selected-thread")),
  );
  const pick = {
    prompt: "",
    attachments: [],
    modelSelectionByProvider: { [claude]: opus },
    activeProvider: claude,
    modelSelectionExplicit: true,
  };
  useComposerDraftStore.persist.getOptions().storage?.setItem(COMPOSER_DRAFT_STORAGE_KEY, {
    version: 9,
    state: {
      draftsByThreadKey: {
        [legacyKey]: pick,
        [timedKey]: { ...pick, modelSelectionPickedAt: "2026-12-18T02:16:00.000Z" },
      },
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    },
  } as never);
  await vi.advanceTimersByTimeAsync(300);
  await useComposerDraftStore.persist.rehydrate();
  vi.useRealTimers();
  expect(draftOf(timedKey)?.modelSelectionPickedAt).toBe("2026-12-18T02:16:00.000Z");

  const update = mountLiveThread();
  expect(draftOf(legacyKey)?.activeProvider).toBe(claude);
  update(startedRun("run:agent", "2026-12-17T00:00:00.000Z"));
  expect(draftOf(legacyKey)).toBeUndefined();
  expect(draftOf(timedKey)?.activeProvider).toBe(claude);
});
