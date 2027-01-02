import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  ProjectId,
  type ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

const instanceId = ProviderInstanceId.make("claudeAgent");
const atEffort = (effort: string): ModelSelection => ({
  instanceId,
  model: "claude-opus-5-6",
  options: [{ id: "effort", value: effort }],
});
const threadModel = atEffort("max");
const projectDefault = atEffort("xhigh");
const withDefault = ProjectId.make("project:with-default");
const withoutDefault = ProjectId.make("project:without-default");
const schedule = { type: "interval", everyMs: 3_600_000 } as const;

const layer = OrchestratorMcpService.layer.pipe(
  Layer.provideMerge(
    makeMcpTestBaseLayer({
      prefix: "t3-mcp-task-model-",
      settings: {
        projectSettingsFolded: true,
        projectSettingsOverrides: { [withDefault]: { defaultModelSelection: projectDefault } },
      },
    }),
  ),
);

const withCodexDefault = ProjectId.make("project:with-codex-default");
const codexDefault: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "config-fast",
};
/** Codex whose own config starts every session on Fast. */
const codexLayer = OrchestratorMcpService.layer.pipe(
  Layer.provideMerge(
    makeMcpTestBaseLayer({
      prefix: "t3-mcp-task-tier-",
      settings: {
        projectSettingsFolded: true,
        projectSettingsOverrides: { [withCodexDefault]: { defaultModelSelection: codexDefault } },
      },
      providerRegistry: ProviderRegistryMock.layer([
        {
          instanceId: codexDefault.instanceId,
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          status: "ready",
          version: null,
          auth: { status: "authenticated" },
          checkedAt: "2026-01-01T00:00:00Z",
          models: [
            {
              slug: codexDefault.model,
              name: codexDefault.model,
              isCustom: false,
              capabilities: {
                optionDescriptors: [
                  {
                    id: "serviceTier",
                    label: "Service Tier",
                    type: "select",
                    options: [
                      { id: "default", label: "Standard" },
                      { id: "priority", label: "Fast", isDefault: true },
                    ],
                    currentValue: "priority",
                  },
                ],
              },
            },
          ],
          slashCommands: [],
          skills: [],
        },
      ]),
    }),
  ),
);

/** A real thread of the project, raised to `max` by its user. */
const callerIn = Effect.fnUntraced(function* (projectId: ProjectId) {
  const threadId = ThreadId.make("thread:planning");
  yield* (yield* ProjectService.ProjectService).create({
    commandId: CommandId.make(`create:${projectId}`),
    projectId,
    title: "Acme",
    workspaceRoot: process.cwd(),
  });
  yield* (yield* ThreadManagement.ThreadManagementService).dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${threadId}`),
    threadId,
    projectId,
    title: "Planning",
    modelSelection: threadModel,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const scope: McpInvocationScope = {
    environmentId: EnvironmentId.make("env-local"),
    requestNamespace: "task-model",
    thread: { threadId, providerSessionId: "provider-session", providerInstanceId: instanceId },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };
  return scope;
});

const storedTask = Effect.fnUntraced(function* (id: ScheduledTaskId) {
  const task = yield* (yield* ScheduledTaskService.ScheduledTaskService).find(id);
  if (task === null) return yield* Effect.die(`Task ${id} was not saved.`);
  return task;
});

it.effect("a task that opens its own threads starts them on the project's default model", () =>
  Effect.gen(function* () {
    const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
    const scope = yield* callerIn(withDefault);
    const create = (input: { bindToCurrentThread?: boolean; freshSession?: boolean }) =>
      mcp
        .scheduleTask(scope, { prompt: "Check the build", schedule, ...input })
        .pipe(Effect.flatMap(({ scheduledTaskId }) => storedTask(scheduledTaskId)));

    const ownThreads = yield* create({ bindToCurrentThread: false });
    expect(ownThreads.threadMode).toBe("new_thread");
    expect(ownThreads.modelSelection).toEqual(projectDefault);
    const ownThread = yield* create({ bindToCurrentThread: false, freshSession: true });
    expect(ownThread.modelSelection).toEqual(projectDefault);

    const bound = yield* create({});
    expect(bound.threadId).toBe(scope.thread?.threadId);
    yield* mcp.updateScheduledTask(scope, {
      scheduledTaskId: bound.id,
      bindToCurrentThread: false,
    });
    const unbound = yield* storedTask(bound.id);
    expect(unbound.threadMode).toBe("new_thread");
    expect(unbound.modelSelection).toEqual(projectDefault);
  }).pipe(Effect.provide(layer)),
);

const keepsThreadModel = Effect.gen(function* () {
  const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
  const scope = yield* callerIn(withoutDefault);
  const create = (bindToCurrentThread: boolean) =>
    mcp
      .scheduleTask(scope, { prompt: "Check the build", schedule, bindToCurrentThread })
      .pipe(Effect.flatMap(({ scheduledTaskId }) => storedTask(scheduledTaskId)));
  expect((yield* create(false)).modelSelection).toEqual(threadModel);

  const bound = yield* create(true);
  yield* mcp.updateScheduledTask(scope, {
    scheduledTaskId: bound.id,
    bindToCurrentThread: false,
  });
  const unbound = yield* storedTask(bound.id);
  expect(unbound.threadMode).toBe("new_thread");
  expect(unbound.modelSelection).toEqual(threadModel);
});

it.effect("without a project default, it keeps the calling thread's model", () =>
  keepsThreadModel.pipe(Effect.provide(layer)),
);

it.effect("without a project default, a listed model does not replace the calling thread's", () =>
  keepsThreadModel.pipe(Effect.provide(codexLayer)),
);

it.effect("binding and unbinding a task keeps the model the user picked in Settings", () =>
  Effect.gen(function* () {
    const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
    const tasks = yield* ScheduledTaskService.ScheduledTaskService;
    const scope = yield* callerIn(withDefault);
    const { scheduledTaskId } = yield* mcp.scheduleTask(scope, {
      prompt: "Check the build",
      schedule,
      bindToCurrentThread: false,
    });
    const { webhook: _webhook, ...saved } = yield* storedTask(scheduledTaskId);
    const picked = atEffort("low");
    yield* tasks.upsert({ ...saved, schedule, modelSelection: picked });

    yield* mcp.updateScheduledTask(scope, { scheduledTaskId, bindToCurrentThread: true });
    expect((yield* storedTask(scheduledTaskId)).threadId).toBe(scope.thread?.threadId);
    yield* mcp.updateScheduledTask(scope, { scheduledTaskId, bindToCurrentThread: false });
    const unbound = yield* storedTask(scheduledTaskId);
    expect(unbound.threadMode).toBe("new_thread");
    expect(unbound.modelSelection).toEqual(picked);
  }).pipe(Effect.provide(layer)),
);

it.effect("an agent's task does not take Codex's Fast tier from the project default", () =>
  Effect.gen(function* () {
    const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
    const scope = yield* callerIn(withCodexDefault);
    const { scheduledTaskId } = yield* mcp.scheduleTask(scope, {
      prompt: "Check the build",
      schedule,
      bindToCurrentThread: false,
    });
    expect((yield* storedTask(scheduledTaskId)).modelSelection).toEqual({
      ...codexDefault,
      options: [{ id: "serviceTier", value: "default" }],
    });
  }).pipe(Effect.provide(codexLayer)),
);
