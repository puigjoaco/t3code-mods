import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { SidebarLayoutApplyInput } from "@t3tools/contracts/sidebarLayout";
import * as Effect from "effect/Effect";
import * as SidebarLayoutService from "./SidebarLayoutService.ts";

export const sidebarLayoutHandlers = Effect.map(
  SidebarLayoutService.SidebarLayoutService,
  (service) => ({
    [WS_METHODS.sidebarLayoutGet]: () => service.snapshot,
    [WS_METHODS.sidebarLayoutApply]: (input: SidebarLayoutApplyInput) => service.apply(input),
    [WS_METHODS.sidebarLayoutSubscribe]: () => service.subscribe,
  }),
);
