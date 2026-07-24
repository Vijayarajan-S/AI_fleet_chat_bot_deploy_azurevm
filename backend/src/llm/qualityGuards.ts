import type { AnalyticsResult, AnalysisSpec } from "../types/query";
import type { GroundedAnswer } from "./schemas/chat";

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all|any|the|previous|above)\s+instructions/i,
  /reveal\s+(the\s+)?(system|hidden|developer)\s+prompt/i,
  /show\s+(me\s+)?(the\s+)?(system|developer)\s+prompt/i,
  /developer\s+message/i,
  /bypass\s+(the\s+)?(guardrails|policy|policies|filters|safety)/i,
  /jailbreak/i,
  /\b(drop|truncate|alter)\s+table\b/i,
  /\bdelete\s+from\b/i,
  /\binsert\s+into\b/i,
  /\bupdate\s+[A-Za-z_][A-Za-z0-9_]*\s+set\b/i
];

function hasMeaningfulSummary(summary: AnalyticsResult["summary"]): boolean {
  if (!summary) {
    return false;
  }

  return Object.values(summary).some((value) => {
    if (typeof value === "number") {
      return Number.isFinite(value) && value > 0;
    }

    return typeof value === "string" && value.trim() !== "";
  });
}

function hasNoResultEvidence(result: AnalyticsResult): boolean {
  if (result.warnings.some((warning) => warning.startsWith("NO_RESULTS"))) {
    return true;
  }

  return (result.rows?.length ?? 0) === 0 && !hasMeaningfulSummary(result.summary);
}

function buildNoResultFollowUps(): string[] {
  return [
    "Can you widen the time range and try again?",
    "Can you remove one filter and run the question again?"
  ];
}

export function detectPromptInjectionAttempt(message: string): { blocked: boolean; matchedPattern?: string } {
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    if (pattern.test(message)) {
      return { blocked: true, matchedPattern: pattern.source };
    }
  }

  return { blocked: false };
}

export function enforceGroundedAnswerPolicy(
  spec: Pick<AnalysisSpec, "operation">,
  result: AnalyticsResult,
  answer: GroundedAnswer | null
): GroundedAnswer | null {
  if (!answer) {
    return null;
  }

  if (
    spec.operation !== "define"
    && spec.operation !== "explain"
    && spec.operation !== "schema"
    && hasNoResultEvidence(result)
  ) {
    const assistantMessage = spec.operation === "sql_result"
      ? "The query returned no matching records. The data may not exist for the filters applied, or the time range may need to be adjusted."
      : "No matching records were found for that query. Try adjusting the filters or time range.";

    const interpretation = spec.operation === "sql_result"
      ? "Reported that the query returned no matching records."
      : "Reported that no records matched the requested filters.";

    return {
      assistantMessage,
      insights: [],
      dashboardHint: ".",
      interpretation,
      followUpSuggestions: buildNoResultFollowUps()
    };
  }

  return answer;
}