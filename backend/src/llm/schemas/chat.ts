import { z } from "zod";

export const chatModeSchema = z.enum(["analytics", "general"]);

export const chatMessageSchema = z.object({
  message: z.string().min(3).max(1000),
  mode: chatModeSchema.default("analytics")
});

const analysisFilterSchema = z.object({
  field: z.string().min(1),
  operator: z.enum(["eq", "contains", "gt", "gte", "lt", "lte", "last_n_days"]),
  value: z.union([z.string().min(1), z.number()])
});

const analysisSortSchema = z.object({
  field: z.string().min(1),
  direction: z.enum(["asc", "desc"])
});

const analysisSpecSchema = z.object({
  operation: z.enum(["count", "list", "latest", "details", "top", "schema", "sample", "aggregate", "define", "explain", "investigate", "vin_overlap"]),
  subject: z.enum(["vehicles", "dtc_codes", "ecus", "rows", "columns", "term", "system"]),
  tableHint: z.string().min(1).optional(),
  /** Additional tables needed — resolved by join resolver using registry metadata */
  requiredTables: z.array(z.string().min(1)).max(5).optional(),
  filters: z.array(analysisFilterSchema).max(12).optional(),
  limit: z.number().int().positive().optional(),
  sort: analysisSortSchema.optional(),
  groupBy: z.string().min(1).optional(),
  metric: z.enum(["count", "avg", "sum", "min", "max", "uniq"]).optional(),
  metricField: z.string().min(1).optional(),
  /** top operation: column to rank by (e.g. dtcCode, ecu) */
  dimensionField: z.string().min(1).optional(),
  // investigate fields
  investigationFamily: z.string().min(1).optional(),
  entityType: z.enum(["vin", "model"]).optional(),
  entityValue: z.string().min(1).optional()
});

export const plannerResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    analysisSpec: analysisSpecSchema
  }),
  z.object({
    /** LLM generated a raw ClickHouse SQL query — bypass the AnalysisSpec executor */
    status: z.literal("sql_ready"),
    sql: z.string().min(6),
    /** Named parameters for user-supplied values inside the SQL ({p0:Type}, {p1:Type}, …) */
    params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    description: z.string().min(1)
  }),
  z.object({
    status: z.literal("clarification_required"),
    question: z.string().min(1)
  }),
  z.object({
    status: z.literal("unsupported"),
    question: z.string().min(1)
  })
]);

export const groundedAnswerSchema = z.object({
  assistantMessage: z.string().min(1),
  insights: z.array(z.string().min(1)).max(5).default([]),
  dashboardHint: z.string().min(1).optional(),
  /** One-line summary of how the system interpreted the question */
  interpretation: z.string().optional(),
  /** Up to 3 follow-up questions to show as chips in the UI */
  followUpSuggestions: z.array(z.string().min(1)).max(3).default([])
});

export const generalAnswerSchema = z.object({
  assistantMessage: z.string().min(1),
  /** One-line summary of how the assistant handled the prompt */
  interpretation: z.string().optional(),
  /** Up to 3 follow-up questions to continue the general conversation */
  followUpSuggestions: z.array(z.string().min(1)).max(3).default([])
});

export type ChatMessageInput = z.infer<typeof chatMessageSchema>;
export type ChatMode = z.infer<typeof chatModeSchema>;
export type AnalysisSpecInput = z.infer<typeof analysisSpecSchema>;
export type PlannerResult = z.infer<typeof plannerResultSchema>;
export type GroundedAnswer = z.infer<typeof groundedAnswerSchema>;
export type GeneralAnswer = z.infer<typeof generalAnswerSchema>;