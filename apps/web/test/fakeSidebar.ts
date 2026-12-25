// What the mod's sidebar tests add to the fake environment: a shelf of older settled threads that
// the shell only counts, and live changes to one thread or to the project list.
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2GetOlderSettledThreadsInput,
  type OrchestrationV2ShellStreamItem,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import type { FakeThread } from "./fakeEnvironment";

interface FakeServer {
  readonly handlers: Record<string, (...args: never[]) => unknown>;
  readonly project: OrchestrationProjectShell;
  readonly shellOf: (thread: FakeThread) => OrchestrationV2ThreadShell;
  readonly state: () => {
    readonly sequence: number;
    readonly servesOlderSettled: boolean;
    readonly shellSubscriber: Queue.Queue<OrchestrationV2ShellStreamItem> | null;
    readonly threads: ReadonlyArray<FakeThread>;
  };
  readonly nextSequence: () => number;
}

let server: FakeServer;
let olderSettledBefore = "";

const olderSettled = () =>
  server.state().threads.filter((thread) => thread.olderSettled && !thread.deleted);
const projectOf = (thread: FakeThread) => thread.projectId ?? server.project.id;

/** The server config of an environment that shelves the threads settled before this date, if any. */
export function shelveOlderSettled(before: string | undefined) {
  if (before === undefined) return {};
  olderSettledBefore = before;
  return { shellOlderSettled: true };
}

/** Makes the fake server answer for the shelf. */
export function addSidebarHandlers(target: FakeServer) {
  server = target;
  const { handlers, shellOf, state } = target;
  const subscribeShell = handlers[ORCHESTRATION_V2_WS_METHODS.subscribeShell]!;
  handlers[ORCHESTRATION_V2_WS_METHODS.subscribeShell] = (...args) =>
    (subscribeShell(...args) as Stream.Stream<OrchestrationV2ShellStreamItem>).pipe(
      Stream.map((item) => {
        if (item.kind !== "snapshot" || !state().servesOlderSettled) return item;
        const { snapshot } = item;
        const counts = snapshot.projects.map(({ id }) => ({
          projectId: id,
          count: olderSettled().filter((thread) => projectOf(thread) === id).length,
        }));
        const shelf = {
          before: olderSettledBefore,
          asOfSequence: snapshot.snapshotSequence,
          counts,
        };
        return { ...item, snapshot: { ...snapshot, olderSettled: shelf } };
      }),
    );
  handlers[ORCHESTRATION_V2_WS_METHODS.getOlderSettledThreads] = (
    input: OrchestrationV2GetOlderSettledThreadsInput,
  ) =>
    Effect.succeed({
      snapshotSequence: state().sequence,
      threads: olderSettled()
        .filter(
          (thread) =>
            (input.projectIds === undefined || input.projectIds.includes(projectOf(thread))) &&
            (input.before.threadId === undefined || thread.id > input.before.threadId),
        )
        .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .slice(0, input.limit)
        .map(shellOf),
    });
}

async function emit(item: OrchestrationV2ShellStreamItem) {
  const { shellSubscriber } = server.state();
  if (shellSubscriber === null) throw new Error("No shell subscription");
  await Effect.runPromise(Queue.offer(shellSubscriber, item));
}

/** Delivers the thread's shell with `changes`, as the server does after a send or a finished run. */
export const emitThreadShell = (
  thread: FakeThread,
  changes: Partial<OrchestrationV2ThreadShell>,
): Promise<void> =>
  emit({
    kind: "thread.updated",
    sequence: server.nextSequence(),
    location: "active",
    thread: { ...server.shellOf(thread), ...changes },
  });

/** Delivers a project the server just added, as `extraProjects` would have listed it. */
export const emitProject = (
  added: Pick<OrchestrationProjectShell, "id" | "title" | "createdAt">,
): Promise<void> =>
  emit({
    kind: "project.updated",
    sequence: server.nextSequence(),
    project: {
      ...server.project,
      ...added,
      workspaceRoot: `/workspace/${added.title}`,
      updatedAt: added.createdAt,
    },
  });
