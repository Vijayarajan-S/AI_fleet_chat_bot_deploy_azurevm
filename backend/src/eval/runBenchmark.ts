/**
 * Benchmark evaluation harness.
 * Runs a fixed set of real vehicle-data questions through the domain router and
 * join resolver (no live DB required) and verifies they produce expected outputs.
 *
 * Run: npm run bench
 *
 * Add new test cases to BENCHMARK_CASES as your dataset grows.
 * Each case records: question, expected domain, expected base table, expected join tables.
 * This becomes the release gate — all cases must pass before a production deployment.
 */

import { classifyDomain } from "../semantic/domainRouter";
import { resolveJoinPlan } from "../semantic/joinResolver";
import { TABLE_REGISTRY } from "../semantic/tableRegistry";
import { getLlmReleaseManifest } from "../llm/promptRegistry";

interface BenchmarkCase {
  id: string;
  question: string;
  expectedDomain: string;
  expectedBaseTable: string;
  expectedRequiredTables?: string[];
  expectedJoinCount?: number;
  /** Minimum confidence score expected */
  minConfidence?: number;
}

const ALLOWED_TABLES = Object.keys(TABLE_REGISTRY);

const BENCHMARK_CASES: BenchmarkCase[] = [
  // ── DTC single-table ────────────────────────────────────────────────────────
  {
    id: "DTC-001",
    question: "How many vehicles have active faults?",
    expectedDomain: "dtc",
    expectedBaseTable: "fctDTCCode",
    expectedJoinCount: 0,
    minConfidence: 0.5,
  },
  {
    id: "DTC-002",
    question: "Which DTC codes are most common?",
    expectedDomain: "dtc",
    expectedBaseTable: "fctDTCCode",
    expectedJoinCount: 0,
    minConfidence: 0.5,
  },
  {
    id: "DTC-003",
    question: "Count vehicles stuck in FAULT status",
    expectedDomain: "dtc",
    expectedBaseTable: "fctDTCCode",
    expectedJoinCount: 0,
    minConfidence: 0.5,
  },
  {
    id: "DTC-004",
    question: "Show me the top 10 ECUs with most faults",
    expectedDomain: "dtc",
    expectedBaseTable: "fctDTCCode",
    expectedJoinCount: 0,
    minConfidence: 0.5,
  },
  {
    id: "DTC-005",
    question: "Average odometer per ECU",
    expectedDomain: "dtc",
    expectedBaseTable: "fctDTCCode",
    expectedJoinCount: 0,
    minConfidence: 0.5,
  },
  {
    id: "DTC-006",
    question: "What does HEALED status mean?",
    expectedDomain: "dtc",
    expectedBaseTable: "fctDTCCode",
    expectedJoinCount: 0,
    minConfidence: 0.4,
  },
  // ── DTC multi-table ──────────────────────────────────────────────────────────
  {
    id: "DTC-JOIN-001",
    question: "Show fault events with vehicle variant",
    expectedDomain: "dtc",
    expectedBaseTable: "fctDTCCode",
    expectedRequiredTables: ["DimVIN"],
    expectedJoinCount: 1,
    minConfidence: 0.4,
  },
  {
    id: "DTC-JOIN-002",
    question: "Show DTC codes with their system descriptions",
    expectedDomain: "dtc",
    expectedBaseTable: "fctDTCCode",
    expectedRequiredTables: ["DimDTCCode"],
    expectedJoinCount: 1,
    minConfidence: 0.4,
  },
  // ── Signal single-table ──────────────────────────────────────────────────────
  {
    id: "SIG-001",
    question: "Show me thermal signal readings",
    expectedDomain: "signal",
    expectedBaseTable: "fctVehicleData",
    expectedJoinCount: 0,
    minConfidence: 0.5,
  },
  {
    id: "SIG-002",
    question: "Average physical value grouped by signal UID",
    expectedDomain: "signal",
    expectedBaseTable: "fctVehicleData",
    expectedJoinCount: 0,
    minConfidence: 0.5,
  },
  // ── Signal multi-table ────────────────────────────────────────────────────────
  {
    id: "SIG-JOIN-001",
    question: "Show signal names and values for VIN MA1VP271BR6K81724",
    expectedDomain: "signal",
    expectedBaseTable: "fctVehicleData",
    expectedRequiredTables: ["DImSignal13793"],
    expectedJoinCount: 1,
    minConfidence: 0.4,
  },
  // ── Cross-domain ──────────────────────────────────────────────────────────────
  {
    id: "CROSS-001",
    question: "Show DTC faults alongside thermal signal readings for this VIN",
    expectedDomain: "cross",
    expectedBaseTable: "fctDTCCode",
    minConfidence: 0.5,
  },
];

// ─── Runner ───────────────────────────────────────────────────────────────────

interface BenchmarkResult {
  id: string;
  question: string;
  passed: boolean;
  failures: string[];
  domain: string;
  confidence: number;
  joinCount: number;
}

function runBenchmark(): void {
  const results: BenchmarkResult[] = [];
  let passed = 0;
  let failed = 0;
  const llmRelease = getLlmReleaseManifest();

  console.log("\n═══════════════════════════════════════════════");
  console.log("  Fleet Analytics AI — Benchmark Evaluation");
  console.log("═══════════════════════════════════════════════\n");
  console.log(`  Prompt set: ${llmRelease.promptSetVersion}`);
  console.log(`  Model config: ${llmRelease.modelConfigVersion}`);
  console.log(`  Deployment: ${llmRelease.deployment} (${llmRelease.apiVersion})`);
  console.log("");

  for (const tc of BENCHMARK_CASES) {
    const failures: string[] = [];

    const classification = classifyDomain(tc.question);

    // Check domain
    if (classification.primary !== tc.expectedDomain) {
      failures.push(
        `Domain mismatch: expected '${tc.expectedDomain}', got '${classification.primary}'`
      );
    }

    // Check confidence
    if (tc.minConfidence && classification.confidence < tc.minConfidence) {
      failures.push(
        `Low confidence: expected >= ${tc.minConfidence}, got ${classification.confidence.toFixed(2)}`
      );
    }

    // Check join plan if required tables specified
    let joinCount = 0;
    if (tc.expectedRequiredTables) {
      const plan = resolveJoinPlan(tc.expectedBaseTable, tc.expectedRequiredTables, ALLOWED_TABLES);
      joinCount = plan.joins.length;

      if (tc.expectedJoinCount !== undefined && joinCount !== tc.expectedJoinCount) {
        failures.push(`Join count mismatch: expected ${tc.expectedJoinCount}, got ${joinCount}`);
      }

      // Check that required joins were resolved without warnings for approved tables
      for (const w of plan.warnings) {
        if (!w.includes("not in the approved")) {
          failures.push(`Join resolver warning: ${w}`);
        }
      }
    }

    const res: BenchmarkResult = {
      id: tc.id,
      question: tc.question.slice(0, 60),
      passed: failures.length === 0,
      failures,
      domain: classification.primary,
      confidence: classification.confidence,
      joinCount,
    };

    results.push(res);

    if (res.passed) {
      passed++;
      console.log(`  ✓ [${tc.id}] ${tc.question.slice(0, 55)}`);
    } else {
      failed++;
      console.log(`  ✗ [${tc.id}] ${tc.question.slice(0, 55)}`);
      for (const f of failures) {
        console.log(`      → ${f}`);
      }
    }
  }

  const total = BENCHMARK_CASES.length;
  const pct = ((passed / total) * 100).toFixed(1);

  console.log("\n═══════════════════ RESULTS ═══════════════════");
  console.log(`  Passed:  ${passed} / ${total} (${pct}%)`);
  console.log(`  Failed:  ${failed} / ${total}`);
  console.log("═══════════════════════════════════════════════\n");

  if (failed > 0) {
    process.exit(1);
  }
}

runBenchmark();
