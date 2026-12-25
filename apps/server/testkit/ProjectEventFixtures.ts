import { EventId, type ProjectId } from "@t3tools/contracts/baseSchemas";

/** A project event's envelope; the caller adds its type, payload and, once stored, its sequence. */
export const projectEventBase = (aggregateId: ProjectId, eventId: string, occurredAt: string) => ({
  eventId: EventId.make(eventId),
  aggregateKind: "project" as const,
  aggregateId,
  occurredAt,
  commandId: null,
  causationEventId: null,
  correlationId: null,
  metadata: {},
});

/** Creates a project titled after its id. */
export const projectCreatedEvent = (projectId: ProjectId, at: string) => ({
  ...projectEventBase(projectId, `created:${projectId}`, at),
  type: "project.created" as const,
  payload: {
    projectId,
    title: projectId,
    workspaceRoot: `/tmp/${projectId}`,
    defaultModelSelection: null,
    scripts: [],
    createdAt: at,
    updatedAt: at,
  },
});
