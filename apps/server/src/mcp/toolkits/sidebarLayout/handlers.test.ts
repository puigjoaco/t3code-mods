import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import { makeMcpTestBaseLayer } from "../../../../testkit/McpToolkitSupport.ts";
import { projectCreatedEvent } from "../../../../testkit/ProjectEventFixtures.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as OrchestrationEventStore from "../../../persistence/OrchestrationEventStore.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderRegistryMock from "../../../provider/testUtils/providerRegistryMock.ts";
import * as SidebarLayoutService from "../../../sidebarLayout/SidebarLayoutService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { ProjectToolkit } from "../project/tools.ts";
import * as SidebarLayoutHandlers from "./handlers.ts";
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
  Layer.provideMerge(OrchestrationEventStore.layer),
  Layer.provideMerge(makeMcpTestBaseLayer({ prefix: "t3-mcp-sidebar-" })),
);
const layer = McpHttpServer.toolkitRegistration(
  SidebarLayoutToolkit,
  SidebarLayoutHandlers.layer,
).pipe(Layer.provideMerge(McpHttpServer.layerInProcessMcpServer), Layer.provideMerge(services));
const layerProjectTools = McpHttpServer.layerProjectRegistration.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(Layer.merge(ProviderRegistryMock.layer([]), DocumentText.layer)),
  Layer.provideMerge(services),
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
        ...projectCreatedEvent(projectId, "2026-12-06T00:00:00.000Z"),
        sequence: 1,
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
          { projectId, groupId: "child", title: projectId, pinned: false, archived: false },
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

it.effect(
  "creating a project with a default model is refused and points to t3_project_update",
  () =>
    Effect.gen(function* () {
      const refused = yield* call("t3_project_create", {
        title: "Acme",
        workspaceRoot: "/home/user/acme",
        defaultModelSelection: { instanceId: "claudeAgent", model: "claude-opus" },
      });
      assert.isTrue(refused.isError === true);
      assert.include(JSON.stringify(refused.content), "t3_project_update");
      assert.deepEqual(yield* (yield* ProjectStore.ProjectStoreV2).list(), []);
      assert.include(
        ProjectToolkit.tools.t3_project_create.description,
        "Always set `defaultModelSelection` that way",
      );
    }).pipe(Effect.provide(layerProjectTools)),
);
