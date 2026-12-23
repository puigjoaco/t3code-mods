import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { WS_METHODS, SidebarLayoutRpcGroup } from "@t3tools/contracts/rpc";
import {
  SidebarLayoutApplyInput,
  SidebarLayoutApplyResult,
} from "@t3tools/contracts/sidebarLayout";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as RpcTest from "effect/rpc/RpcTest";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as SidebarLayoutService from "./SidebarLayoutService.ts";
import { sidebarLayoutRpcHandlers } from "./SidebarLayoutRpc.ts";
const encodeInput = Schema.encodeEffect(Schema.fromJsonString(SidebarLayoutApplyInput));
const decodeInput = Schema.decodeEffect(Schema.fromJsonString(SidebarLayoutApplyInput));
const encodeResult = Schema.encodeEffect(Schema.fromJsonString(SidebarLayoutApplyResult));
const decodeResult = Schema.decodeEffect(Schema.fromJsonString(SidebarLayoutApplyResult));
const group = SidebarLayoutRpcGroup;
const services = SidebarLayoutService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(ProjectStore.layer, OrchestrationEventStore.layer, RuntimeLayer.layerEventSink),
  ),
  Layer.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer)),
);

it.effect(
  "round-trips layouts and batches through registered RPCs and enforces operate access",
  () =>
    Effect.gen(function* () {
      const service = yield* SidebarLayoutService.SidebarLayoutService;
      const handlers = group.toLayer(Effect.succeed(sidebarLayoutRpcHandlers(service)));
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.merge(
            handlers,
            RpcAuthorization.layer([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
          ),
        ),
      );
      const input = {
        expectedRevision: 0,
        clientRequestId: "wire",
        operations: [{ type: "createGroup", id: "wire-group", parentId: null, name: "Via RPC" }],
      } as const;
      const encoded = yield* encodeInput(input);
      const applied = yield* client[WS_METHODS.sidebarLayoutApply](yield* decodeInput(encoded));
      const resultJson = yield* encodeResult(applied);
      assert.deepEqual(yield* decodeResult(resultJson), applied);
      assert.equal(applied.revision, 1);
      const snapshot = yield* client[WS_METHODS.sidebarLayoutGet]({});
      const streamed = yield* client[WS_METHODS.sidebarLayoutSubscribe]({}).pipe(
        Stream.take(1),
        Stream.runCollect,
      );
      assert.deepEqual(streamed, [snapshot]);
      const readOnly = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthOrchestrationReadScope]))),
      );
      const denied = yield* readOnly[WS_METHODS.sidebarLayoutApply]({
        ...input,
        clientRequestId: "denied",
        expectedRevision: 1,
      }).pipe(Effect.flip);
      assert.equal(denied._tag, "EnvironmentAuthorizationError");
      assert.equal((yield* service.snapshot).revision, 1);
    }).pipe(Effect.provide(services)),
);
