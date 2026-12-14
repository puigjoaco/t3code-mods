import { TopStatusIcon } from "./SidebarThreadRow";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import { msg, useMessages } from "gt-react";

export type OpenCollectionThread = (thread: EnvironmentThreadShell) => void;

export function CollectionAttention({
  threads,
  open,
}: {
  threads: readonly EnvironmentThreadShell[];
  open: OpenCollectionThread;
}) {
  const resolve = useMessages();
  const requests = threads.filter((thread) => resolveThreadRequest(thread) !== null);
  const first = requests[0];
  if (!first) return null;
  const kind = resolveThreadRequest(first);
  if (!kind) return null;
  const reason =
    kind === "approval"
      ? resolve(msg("Approval"))
      : kind === "input"
        ? resolve(msg("Input"))
        : resolve(msg("Request"));
  const label = resolve(
    msg`Needs you (${{ count: requests.length }}). Open ${{ title: first.title }}`,
  );
  return (
    <SharedTooltipTrigger
      label={`${reason} · ${first.title}`}
      render={
        <button
          type="button"
          aria-label={label}
          data-collection-attention=""
          className="relative z-10 inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-md bg-warning/10 px-1.5 text-xs font-medium text-warning-foreground tabular-nums hover:bg-warning/20 focus-visible:outline-2 focus-visible:outline-ring"
          onClick={() => open(first)}
        />
      }
    >
      <TopStatusIcon icon={kind} className="size-3.5" />
      {requests.length}
    </SharedTooltipTrigger>
  );
}
