import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as Schema from "effect/Schema";
import { makeMcpTestBaseLayer } from "../../../../testkit/McpToolkitSupport.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as ScheduledTaskGateHandlers from "./handlers.ts";
import { ScheduledTaskGateToolkit } from "./tools.ts";

const fullAccessThread = ThreadId.make("thread:full-access");
const autoThread = ThreadId.make("thread:auto");
const base = makeMcpTestBaseLayer({ prefix: "t3-mcp-gate-" });
const threads = Layer.effect(
  ThreadManagement.ThreadManagementService,
  Effect.map(ThreadManagement.ThreadManagementService, (real) =>
    ThreadManagement.ThreadManagementService.of({
      ...real,
      getThreadShell: (threadId) =>
        Effect.succeed(
          liveThreadShell(threadId, {
            runtimeMode: threadId === autoThread ? "auto" : "full-access",
          }),
        ),
    }),
  ),
).pipe(Layer.provide(base));
const layer = McpHttpServer.toolkitRegistration(
  ScheduledTaskGateToolkit,
  ScheduledTaskGateHandlers.layer,
).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(Layer.mergeAll(base, threads)),
);

const asThread = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("gate-env"),
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
  requestNamespace: "gate-test",
  thread: {
    threadId,
    providerSessionId: "provider-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
});
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "test", version: "1" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
  getClient: Effect.die("unused"),
});
const call = (args: Record<string, unknown>, scope = asThread(fullAccessThread)) =>
  Effect.flatMap(McpServer.McpServer, (server) =>
    server
      .callTool({ name: "t3_scheduled_task_gate", arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      ),
  );

const createTask = Effect.flatMap(ScheduledTaskService.ScheduledTaskService, (tasks) =>
  tasks.upsert({
    title: "Inbox check",
    prompt: "Read the inbox",
    projectId: ProjectId.make("project:acme"),
    schedule: { type: "interval", everyMs: 3_600_000 },
    enabled: true,
    sendMode: "auto",
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "agent",
    creationSource: "mcp",
  }),
);

const createWebhookTask = Schema.decodeEffect(ScheduledTaskUpsertInput)({
  title: "Pull requests",
  prompt: "Review {{body.url}}",
  enabled: true,
  schedule: { type: "webhook" },
  projectId: "project:acme",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "codex", model: "test" },
  runtimeMode: "full-access",
  interactionMode: "default",
}).pipe(
  Effect.flatMap((input) =>
    Effect.flatMap(ScheduledTaskService.ScheduledTaskService, (tasks) => tasks.upsert(input)),
  ),
);

it.effect("a full-access thread sets and removes a gate, and nothing else changes", () =>
  Effect.gen(function* () {
    const tasks = yield* ScheduledTaskService.ScheduledTaskService;
    const { task } = yield* createTask;
    const gateScript = "test -f /home/user/acme/.ready";

    const set = yield* call({ scheduledTaskId: task.id, gateScript });
    expect(set.isError).not.toBe(true);
    expect(set.structuredContent).toEqual({ scheduledTaskId: task.id, gateScript });
    const gated = yield* tasks.find(task.id);
    expect(gated?.gateScript).toBe(gateScript);
    const { updatedAt: _before, ...unchanged } = task;
    const { updatedAt: _after, gateScript: _gate, ...afterSet } = gated!;
    expect(afterSet).toEqual(unchanged);

    const removed = yield* call({ scheduledTaskId: task.id, gateScript: null });
    expect(removed.structuredContent).toEqual({ scheduledTaskId: task.id, gateScript: null });
    const cleared = yield* tasks.find(task.id);
    expect(cleared?.gateScript).toBeUndefined();
    const { updatedAt: _cleared, ...afterRemove } = cleared!;
    expect(afterRemove).toEqual(unchanged);
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a thread without full access, a missing task and a gate on webhook runs", () =>
  Effect.gen(function* () {
    const tasks = yield* ScheduledTaskService.ScheduledTaskService;
    const { task } = yield* createTask;

    const refused = yield* call(
      { scheduledTaskId: task.id, gateScript: "true" },
      asThread(autoThread),
    );
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain("capability_denied");
    expect((yield* tasks.find(task.id))?.gateScript).toBeUndefined();

    const missing = yield* call({
      scheduledTaskId: ScheduledTaskId.make("scheduled-task:missing"),
      gateScript: "true",
    });
    expect(missing.isError).toBe(true);
    expect(JSON.stringify(missing)).toContain("task_not_found");
    expect((yield* tasks.list()).tasks).toHaveLength(1);

    const { task: hook } = yield* createWebhookTask;
    const webhook = yield* call({ scheduledTaskId: hook.id, gateScript: "true" });
    expect(webhook.isError).toBe(true);
    expect(JSON.stringify(webhook)).toContain("invalid_request");
    const cleared = yield* call({ scheduledTaskId: hook.id, gateScript: null });
    expect(cleared.structuredContent).toEqual({ scheduledTaskId: hook.id, gateScript: null });
  }).pipe(Effect.provide(layer)),
);
