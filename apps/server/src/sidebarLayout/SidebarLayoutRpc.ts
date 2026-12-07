import { WS_METHODS, type SidebarLayoutApplyInput } from "@t3tools/contracts";
import type * as SidebarLayoutService from "./SidebarLayoutService.ts";

export const sidebarLayoutRpcHandlers = (
  service: SidebarLayoutService.SidebarLayoutService["Service"],
) => ({
  [WS_METHODS.sidebarLayoutGet]: () => service.snapshot,
  [WS_METHODS.sidebarLayoutApply]: (input: SidebarLayoutApplyInput) => service.apply(input),
  [WS_METHODS.sidebarLayoutSubscribe]: () => service.subscribe,
});
