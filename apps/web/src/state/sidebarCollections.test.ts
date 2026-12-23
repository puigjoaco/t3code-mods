import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  SidebarLayoutError,
  type SidebarLayout,
  type SidebarLayoutApplyInput,
  type SidebarLayoutApplyResult,
} from "@t3tools/contracts/sidebarLayout";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

interface Write {
  environmentId: EnvironmentId;
  input: SidebarLayoutApplyInput;
  publish: () => SidebarLayout;
  succeed: () => void;
  fail: () => void;
}
const fixture = vi.hoisted(() => ({
  atoms: new Map<EnvironmentId, Atom.Writable<AsyncResult.AsyncResult<SidebarLayout | null>>>(),
  writes: [] as Write[],
  waiting: [] as ((write: Write) => void)[],
}));

vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: undefined }));
vi.mock("@t3tools/client-runtime/state/sidebar-layout", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const Effect = await import("effect/Effect");
  const { optimisticCollectionLayout } =
    await import("../components/sidebar/sidebarCollections.logic");
  const layout = (id: EnvironmentId) => {
    const existing = fixture.atoms.get(id);
    if (existing) return existing;
    const atom = Atom.make<AsyncResult.AsyncResult<SidebarLayout | null>>(
      AsyncResult.success({ revision: 0, groups: [], placements: [] }),
    );
    fixture.atoms.set(id, atom);
    return atom;
  };
  return {
    createSidebarLayoutAtoms: () => ({
      layout,
      apply: {
        label: "test-collections",
        run: (
          registry: AtomRegistry.AtomRegistry,
          target: { environmentId: EnvironmentId; input: SidebarLayoutApplyInput },
        ) =>
          Effect.callback<SidebarLayoutApplyResult, SidebarLayoutError>((resume) => {
            let published: SidebarLayout | null = null;
            const publish = () => {
              if (published) return published;
              const before = AsyncResult.getOrElse(
                registry.get(layout(target.environmentId)),
                () => null,
              )!;
              published = optimisticCollectionLayout(before, target.input.operations);
              registry.set(layout(target.environmentId), AsyncResult.success(published));
              return published;
            };
            const write: Write = {
              ...target,
              publish,
              succeed: () => {
                const next = publish();
                resume(
                  Effect.succeed({
                    revision: next.revision,
                    inverse: [],
                    affectedGroupIds: [],
                    affectedProjectIds: [],
                  }),
                );
              },
              fail: () =>
                resume(
                  Effect.fail(
                    new SidebarLayoutError({ code: "storage_error", message: "Save failed" }),
                  ),
                ),
            };
            const waiter = fixture.waiting.shift();
            if (waiter) waiter(write);
            else fixture.writes.push(write);
          }),
      },
    }),
  };
});

import {
  applySidebarCollectionAction,
  sidebarCollectionEnvironment,
  sidebarCollectionState,
} from "./sidebarCollections";

function nextWrite(): Promise<Write> {
  const existing = fixture.writes.shift();
  return existing
    ? Promise.resolve(existing)
    : new Promise((resolve) => fixture.waiting.push(resolve));
}
const createGroup = (id: string) => [
  { type: "createGroup" as const, id, parentId: null, name: id },
];
function registryFixture() {
  const registry = AtomRegistry.make();
  return { registry, [Symbol.dispose]: () => registry.dispose() };
}

describe("sidebar collection optimistic queue", () => {
  it("does not duplicate a group when its subscription update arrives before the apply reply", async () => {
    using test = registryFixture();
    const id = EnvironmentId.make("subscription-before-reply");
    const action = applySidebarCollectionAction(test.registry, id, createGroup("one"));
    const write = await nextWrite();
    write.publish();
    expect(
      test.registry.get(sidebarCollectionState(id)).layout?.groups.map((entry) => entry.id),
    ).toEqual(["one"]);
    write.succeed();
    expect((await action)._tag).toBe("Success");
    expect(
      test.registry.get(sidebarCollectionState(id)).layout?.groups.map((entry) => entry.id),
    ).toEqual(["one"]);
  });
  it("shows queued edits immediately, serializes revisions, and gives each action a new request id", async () => {
    using test = registryFixture();
    const id = EnvironmentId.make("serial");
    const first = applySidebarCollectionAction(test.registry, id, createGroup("one"));
    const second = applySidebarCollectionAction(test.registry, id, createGroup("two"));
    expect(
      test.registry.get(sidebarCollectionState(id)).layout?.groups.map((entry) => entry.name),
    ).toEqual(["one", "two"]);
    const firstWrite = await nextWrite();
    expect(firstWrite.input.expectedRevision).toBe(0);
    expect(fixture.writes).toHaveLength(0);
    firstWrite.succeed();
    expect((await first)._tag).toBe("Success");
    const secondWrite = await nextWrite();
    expect(secondWrite.input.expectedRevision).toBe(1);
    expect(secondWrite.input.clientRequestId).not.toBe(firstWrite.input.clientRequestId);
    secondWrite.succeed();
    expect((await second)._tag).toBe("Success");
    expect(test.registry.get(sidebarCollectionState(id)).layout?.revision).toBe(2);
  });

  it("reverts a failed edit while rebasing the next queued action on the unchanged revision", async () => {
    using test = registryFixture();
    const id = EnvironmentId.make("rollback");
    const failed = applySidebarCollectionAction(test.registry, id, createGroup("failed"));
    const next = applySidebarCollectionAction(test.registry, id, createGroup("kept"));
    const firstWrite = await nextWrite();
    firstWrite.fail();
    expect((await failed)._tag).toBe("Failure");
    const secondWrite = await nextWrite();
    expect(secondWrite.input.expectedRevision).toBe(0);
    expect(
      test.registry.get(sidebarCollectionState(id)).layout?.groups.map((entry) => entry.name),
    ).toEqual(["kept"]);
    secondWrite.succeed();
    expect((await next)._tag).toBe("Success");
  });

  it("rejects stale Undo before optimistic restoration or another RPC, including pending local actions", async () => {
    using test = registryFixture();
    const id = EnvironmentId.make("stale");
    const first = applySidebarCollectionAction(test.registry, id, createGroup("one"));
    (await nextWrite()).succeed();
    await first;
    const before = test.registry.get(sidebarCollectionState(id)).layout!;
    test.registry.set(
      sidebarCollectionEnvironment.layout(id) as Atom.Writable<
        AsyncResult.AsyncResult<SidebarLayout | null>
      >,
      AsyncResult.success({ ...before, revision: 4 }),
    );
    const stale = await applySidebarCollectionAction(
      test.registry,
      id,
      [{ type: "deleteGroup", id: "one" }],
      1,
    );
    expect(stale._tag).toBe("Failure");
    expect(test.registry.get(sidebarCollectionState(id)).layout?.revision).toBe(4);
    const pending = applySidebarCollectionAction(test.registry, id, createGroup("two"));
    const pendingWrite = await nextWrite();
    expect(
      (
        await applySidebarCollectionAction(
          test.registry,
          id,
          [{ type: "deleteGroup", id: "one" }],
          4,
        )
      )._tag,
    ).toBe("Failure");
    expect(fixture.writes).toHaveLength(0);
    pendingWrite.succeed();
    await pending;
    expect(test.registry.get(sidebarCollectionState(id)).layout?.groups).toHaveLength(2);
  });

  it("lets different servers save independently", async () => {
    using test = registryFixture();
    const first = applySidebarCollectionAction(
      test.registry,
      EnvironmentId.make("host-a"),
      createGroup("one"),
    );
    const second = applySidebarCollectionAction(
      test.registry,
      EnvironmentId.make("host-b"),
      createGroup("two"),
    );
    const [a, b] = await Promise.all([nextWrite(), nextWrite()]);
    expect(a.environmentId).not.toBe(b.environmentId);
    a.succeed();
    b.succeed();
    expect((await first)._tag).toBe("Success");
    expect((await second)._tag).toBe("Success");
  });
});
