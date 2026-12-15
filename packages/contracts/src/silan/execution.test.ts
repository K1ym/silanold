import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { CommandId, ProjectId, RunId, ThreadId } from "../baseSchemas.ts";
import { OrchestrationV2RunStatus, OrchestrationV2StoredEvent } from "../orchestrationV2.ts";
import {
  SilanExecutionCommandId,
  SilanExecutionRunId,
  SilanExecutionRunStatus,
  SilanExecutionStoredEvent,
  SilanExecutionThreadId,
  SilanExecutionWorkspaceId,
} from "./execution.ts";

describe("silan/execution aliases", () => {
  it("shares the underlying branded schemas so wire payloads decode unchanged", () => {
    expect(SilanExecutionThreadId).toBe(ThreadId);
    expect(SilanExecutionRunId).toBe(RunId);
    expect(SilanExecutionWorkspaceId).toBe(ProjectId);
    expect(SilanExecutionCommandId).toBe(CommandId);
    expect(SilanExecutionRunStatus).toBe(OrchestrationV2RunStatus);
    expect(SilanExecutionStoredEvent).toBe(OrchestrationV2StoredEvent);
  });

  it("decodes wire IDs through the Silan-facing schemas", () => {
    const decodeThreadId = Schema.decodeSync(SilanExecutionThreadId);
    const decodeWorkspaceId = Schema.decodeSync(SilanExecutionWorkspaceId);
    const decodeRunStatus = Schema.decodeSync(SilanExecutionRunStatus);
    expect(decodeThreadId("thread-1")).toBe("thread-1");
    expect(decodeWorkspaceId("project-1")).toBe("project-1");
    expect(decodeRunStatus("running")).toBe("running");
  });
});
