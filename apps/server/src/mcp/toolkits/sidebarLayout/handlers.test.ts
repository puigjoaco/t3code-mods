import * as RuntimeLayer from "../../../orchestration-v2/runtimeLayer.ts";
import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId, ProjectId, EventId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer } from "effect/ai";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as OrchestrationEventStore from "../../../persistence/OrchestrationEventStore.ts";
import * as Sqlite from "../../../persistence/Sqlite.ts";
import * as SidebarLayoutService from "../../../sidebarLayout/SidebarLayoutService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { SidebarLayoutToolkit } from "./tools.ts";

const decodeApplyInput = Schema.decodeExit(
  SidebarLayoutToolkit.tools.t3_sidebar_layout_apply.parametersSchema,
);
const environmentId = EnvironmentId.make("sidebar-env");
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
  requestNamespace: "sidebar-test",
  thread: undefined,
  client: { sessionId: "sidebar-client", label: "Sidebar test", access: "full-access" },
};
const services = SidebarLayoutService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(ProjectStore.layer, OrchestrationEventStore.layer, RuntimeLayer.layerEventSink),
  ),
  Layer.provideMerge(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer)),
);
const layer = McpHttpServer.layerSidebarLayoutRegistration.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(services),
  Layer.provide(Layer.mock(ThreadManagement.ThreadManagementService)({})),
);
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
const call = (name: string, args: Record<string, unknown>, invocation = scope) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  });
it.effect(
  "advertises both tools, reads paths and flags, applies idempotent batches and refuses read-only clients",
  () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      assert.deepEqual(server.tools.map(({ tool }) => tool.name).toSorted(), [
        "t3_sidebar_layout_apply",
        "t3_sidebar_layout_read",
      ]);
      for (const { tool } of server.tools) assert.match(tool.description ?? "", /Boring sidebar/);
      const projects = yield* ProjectStore.ProjectStoreV2;
      const projectId = ProjectId.make("idle-pinned");
      yield* projects.apply({
        type: "project.created",
        eventId: EventId.make("mcp-create"),
        sequence: 1,
        commandId: null,
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: "2026-12-06T00:00:00.000Z",
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "Idle",
          workspaceRoot: "/tmp/idle",
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-12-06T00:00:00.000Z",
          updatedAt: "2026-12-06T00:00:00.000Z",
        },
      });
      const service = yield* SidebarLayoutService.SidebarLayoutService;
      const input = {
        expectedRevision: (yield* service.snapshot).revision,
        clientRequestId: "mcp",
        operations: [
          { type: "createGroup", id: "parent", parentId: null, name: "Legal" },
          { type: "createGroup", id: "child", parentId: "parent", name: "Active" },
          { type: "placeProject", projectId, groupId: "child" },
        ],
      };
      const applied = yield* call("t3_sidebar_layout_apply", input);
      assert.isFalse(applied.isError === true);
      const replay = yield* call("t3_sidebar_layout_apply", input);
      assert.deepEqual(replay.structuredContent, applied.structuredContent);
      const read = yield* call("t3_sidebar_layout_read", {});
      assert.deepEqual(read.structuredContent, {
        environmentId,
        revision: input.expectedRevision + 1,
        groups: [
          {
            id: "parent",
            parentId: null,
            name: "Legal",
            orderKey: "000000000000",
            path: "Legal",
            order: 0,
          },
          {
            id: "child",
            parentId: "parent",
            name: "Active",
            orderKey: "000000000000",
            path: "Legal › Active",
            order: 0,
          },
        ],
        placements: [
          { projectId, groupId: "child", title: "Idle", pinned: false, archived: false },
        ],
      });
      const denied = yield* call(
        "t3_sidebar_layout_apply",
        { ...input, clientRequestId: "denied" },
        { ...scope, client: { ...scope.client!, access: "read-only" } },
      );
      assert.isTrue(denied.isError === true);
      assert.equal((yield* service.snapshot).revision, input.expectedRevision + 1);
      const invalid = decodeApplyInput({
        expectedRevision: -1,
        clientRequestId: "bad",
        operations: [],
      });
      assert.equal(invalid._tag, "Failure");
      assert.equal(
        decodeApplyInput({
          expectedRevision: 0,
          clientRequestId: "long-project-id",
          operations: [
            {
              type: "placeProject",
              projectId,
              groupId: null,
              beforeId: "project:" + "a".repeat(200),
            },
          ],
        })._tag,
        "Success",
      );
    }).pipe(Effect.provide(layer)),
);
