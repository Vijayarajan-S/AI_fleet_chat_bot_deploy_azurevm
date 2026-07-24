import express from "express";
import request from "supertest";
import { chatRouter } from "../app/routes/chat";
import { errorHandler } from "../app/middleware/errorHandler";
import { attachTraceId } from "../app/middleware/requestContext";
import type { ActorContext } from "../types/auth";

let mockActor: ActorContext;

const mockAuthenticate = jest.fn((req: express.Request, _res: express.Response, next: express.NextFunction) => {
  req.actor = mockActor;
  next();
});

const mockLoadConversationHistory = jest.fn();
const mockAppendConversationMessage = jest.fn();
const mockLoadChatQueryContext = jest.fn();
const mockSaveChatQueryContext = jest.fn();
const mockLoadInvestigationState = jest.fn();
const mockSaveInvestigationState = jest.fn();
const mockDeriveInvestigationState = jest.fn();
const mockGetApprovedSchemaCatalog = jest.fn();
const mockAnswerGeneralQuestionWithAzureOpenAi = jest.fn();
const mockComposeGroundedAnswerWithAzureOpenAi = jest.fn();
const mockPlanWithSqlCorrection = jest.fn();
const mockPlanChatMessage = jest.fn();
const mockCanUseTool = jest.fn();
const mockGetAllowedTables = jest.fn();
const mockExecuteAnalysisPlan = jest.fn();
const mockExecuteLlmGeneratedSql = jest.fn();
const mockExecuteVinOverlap = jest.fn();
const mockExecuteInvestigation = jest.fn();

jest.mock("../app/middleware/authenticate", () => ({
  authenticate: (req: express.Request, res: express.Response, next: express.NextFunction) => mockAuthenticate(req, res, next)
}));

jest.mock("../chat/conversationService", () => ({
  loadConversationHistory: (...args: unknown[]) => mockLoadConversationHistory(...args),
  appendConversationMessage: (...args: unknown[]) => mockAppendConversationMessage(...args)
}));

jest.mock("../chat/contextService", () => ({
  loadChatQueryContext: (...args: unknown[]) => mockLoadChatQueryContext(...args),
  saveChatQueryContext: (...args: unknown[]) => mockSaveChatQueryContext(...args)
}));

jest.mock("../chat/investigationState", () => ({
  loadInvestigationState: (...args: unknown[]) => mockLoadInvestigationState(...args),
  saveInvestigationState: (...args: unknown[]) => mockSaveInvestigationState(...args),
  deriveInvestigationState: (...args: unknown[]) => mockDeriveInvestigationState(...args)
}));

jest.mock("../db/schemaCatalog", () => ({
  getApprovedSchemaCatalog: (...args: unknown[]) => mockGetApprovedSchemaCatalog(...args)
}));

jest.mock("../llm/openai", () => ({
  answerGeneralQuestionWithAzureOpenAi: (...args: unknown[]) => mockAnswerGeneralQuestionWithAzureOpenAi(...args),
  composeGroundedAnswerWithAzureOpenAi: (...args: unknown[]) => mockComposeGroundedAnswerWithAzureOpenAi(...args),
  planWithSqlCorrection: (...args: unknown[]) => mockPlanWithSqlCorrection(...args)
}));

jest.mock("../llm/planner", () => ({
  planChatMessage: (...args: unknown[]) => mockPlanChatMessage(...args)
}));

jest.mock("../policy/policyEngine", () => ({
  canUseTool: (...args: unknown[]) => mockCanUseTool(...args),
  getAllowedTables: (...args: unknown[]) => mockGetAllowedTables(...args)
}));

jest.mock("../tools/analyticsExecutor", () => ({
  executeAnalysisPlan: (...args: unknown[]) => mockExecuteAnalysisPlan(...args),
  executeLlmGeneratedSql: (...args: unknown[]) => mockExecuteLlmGeneratedSql(...args),
  executeVinOverlap: (...args: unknown[]) => mockExecuteVinOverlap(...args)
}));

jest.mock("../tools/entityInvestigator", () => ({
  executeInvestigation: (...args: unknown[]) => mockExecuteInvestigation(...args)
}));

function buildTestApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use(attachTraceId);
  app.use("/api/chat", chatRouter);
  app.use(errorHandler);
  return app;
}

describe("chat regression", () => {
  beforeEach(() => {
    mockActor = {
      userId: "user-1",
      tenantId: "tenant-1",
      roles: ["manager"],
      sessionId: "session-1",
      email: "manager@example.com"
    };

    mockLoadConversationHistory.mockResolvedValue([]);
    mockAppendConversationMessage.mockResolvedValue(undefined);
    mockLoadChatQueryContext.mockResolvedValue(null);
    mockSaveChatQueryContext.mockResolvedValue(undefined);
    mockLoadInvestigationState.mockResolvedValue(null);
    mockSaveInvestigationState.mockResolvedValue(undefined);
    mockDeriveInvestigationState.mockReturnValue({ sessionId: "session-1", filters: [], lastResultValues: [] });
    mockGetApprovedSchemaCatalog.mockResolvedValue([{ name: "fctDTCCode", columns: [{ name: "VIN", type: "String" }] }]);
    mockCanUseTool.mockReturnValue(true);
    mockGetAllowedTables.mockReturnValue(["fctDTCCode"]);
    mockExecuteLlmGeneratedSql.mockReset();
    mockExecuteVinOverlap.mockReset();
    mockExecuteInvestigation.mockReset();
    mockAnswerGeneralQuestionWithAzureOpenAi.mockReset();
    mockComposeGroundedAnswerWithAzureOpenAi.mockReset();
    mockPlanWithSqlCorrection.mockReset();
    mockPlanChatMessage.mockReset();
    mockExecuteAnalysisPlan.mockReset();
    jest.clearAllMocks();
  });

  test("prevents hallucinated answers when the analytics result is empty", async () => {
    mockPlanChatMessage.mockResolvedValue({
      status: "ready",
      analysisSpec: { operation: "count", subject: "vehicles", tableHint: "fctDTCCode" }
    });
    mockExecuteAnalysisPlan.mockResolvedValue({
      operation: "count",
      subject: "vehicles",
      tableName: "fctDTCCode",
      rows: [],
      summary: {},
      warnings: []
    });
    mockComposeGroundedAnswerWithAzureOpenAi.mockResolvedValue({
      assistantMessage: "Found 99 vehicles in the dataset.",
      insights: ["This should be removed by the guard."],
      dashboardHint: "Use the dashboard.",
      interpretation: "Counted vehicles.",
      followUpSuggestions: ["Bad follow-up"]
    });

    const response = await request(buildTestApp())
      .post("/api/chat/message")
      .set("authorization", "Bearer test-token")
      .send({ message: "How many vehicles are in the dataset?", mode: "analytics" });

    expect(response.status).toBe(200);
    expect(response.body.assistantMessage).toBe("No matching records were found for that query. Try adjusting the filters or time range.");
    expect(response.body.followUpSuggestions).toEqual([
      "Can you widen the time range and try again?",
      "Can you remove one filter and run the question again?"
    ]);
    expect(response.body.data.warnings).toContain("NO_RESULTS: The query returned zero records. Do not guess or invent data.");
  });

  test("enforces analytics access by role before executing the query", async () => {
    mockActor = {
      userId: "user-2",
      tenantId: "tenant-1",
      roles: ["viewer" as never],
      sessionId: "session-2",
      email: "viewer@example.com"
    };
    mockPlanChatMessage.mockResolvedValue({
      status: "ready",
      analysisSpec: { operation: "count", subject: "vehicles", tableHint: "fctDTCCode" }
    });
    mockCanUseTool.mockReturnValue(false);

    const response = await request(buildTestApp())
      .post("/api/chat/message")
      .set("authorization", "Bearer test-token")
      .send({ message: "How many vehicles are in the dataset?", mode: "analytics" });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("TOOL_FORBIDDEN");
    expect(mockExecuteAnalysisPlan).not.toHaveBeenCalled();
  });

  test("returns the expected answer for a known fleet question", async () => {
    mockPlanChatMessage.mockResolvedValue({
      status: "ready",
      analysisSpec: {
        operation: "count",
        subject: "vehicles",
        tableHint: "fctDTCCode",
        filters: [{ field: "dtcStatus", operator: "eq", value: "FAULT" }]
      }
    });
    mockExecuteAnalysisPlan.mockResolvedValue({
      operation: "count",
      subject: "vehicles",
      tableName: "fctDTCCode",
      summary: { totalVehicles: 42 },
      warnings: []
    });
    mockComposeGroundedAnswerWithAzureOpenAi.mockResolvedValue({
      assistantMessage: "42 unique vehicles are currently in FAULT status.",
      insights: ["Check which ECU contributes most of these FAULT vehicles."],
      dashboardHint: "Use the dashboard to inspect the affected VINs.",
      interpretation: "Counted vehicles currently in FAULT status.",
      followUpSuggestions: [
        "Which ECU has the most vehicles in FAULT status?",
        "Which DTC codes appear most often in these FAULT vehicles?"
      ]
    });

    const response = await request(buildTestApp())
      .post("/api/chat/message")
      .set("authorization", "Bearer test-token")
      .send({ message: "Count vehicles stuck in FAULT status", mode: "analytics" });

    expect(response.status).toBe(200);
    expect(response.body.assistantMessage).toBe("42 unique vehicles are currently in FAULT status.");
    expect(response.body.interpretation).toBe("Counted vehicles currently in FAULT status.");
    expect(response.body.followUpSuggestions).toEqual([
      "Which ECU has the most vehicles in FAULT status?",
      "Which DTC codes appear most often in these FAULT vehicles?"
    ]);
    expect(response.body.data.summary).toEqual({ totalVehicles: 42 });
  });
});