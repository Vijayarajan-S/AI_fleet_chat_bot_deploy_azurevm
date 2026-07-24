/**
 * Unit tests for the canonical table registry and domain router.
 * Run: npm test
 */

import { classifyDomain, pickBaseFact } from "../semantic/domainRouter";
import {
  TABLE_REGISTRY,
  findJoinOverride,
  findJoinCandidates,
  resolvePhysicalColumn,
  buildRegistryContext,
} from "../semantic/tableRegistry";
import { resolveJoinPlan, buildJoinSql } from "../semantic/joinResolver";

// ─── Domain router tests ─────────────────────────────────────────────────────

describe("classifyDomain", () => {
  test("classifies DTC questions correctly", () => {
    const cases = [
      "How many vehicles have active faults?",
      "Show me the top DTC codes",
      "Which vehicles moved from HEALED to END_OF_DATA?",
      "Count ECU faults by system",
      "Show vehicles stuck in FAULT status",
    ];

    for (const q of cases) {
      const result = classifyDomain(q);
      expect(result.primary).toBe("dtc");
      expect(result.confidence).toBeGreaterThanOrEqual(0.4);
    }
  });

  test("classifies signal questions correctly", () => {
    const cases = [
      "Show me thermal signals for this VIN",
      "What is the average physical value for signal 1234?",
      "List all tracking names containing battery",
      "Show sensor readings for voltage signals",
    ];

    for (const q of cases) {
      const result = classifyDomain(q);
      expect(result.primary).toBe("signal");
    }
  });

  test("classifies cross-domain questions", () => {
    const result = classifyDomain("Show DTC faults alongside signal readings for this VIN");
    expect(result.primary).toBe("cross");
    expect(result.secondary).toContain("dtc");
    expect(result.secondary).toContain("signal");
  });

  test("detects canonical keys from question", () => {
    const result = classifyDomain("Show VIN details with ECU faults and odometer");
    expect(result.detectedKeys).toContain("vehicle");
    expect(result.detectedKeys).toContain("ecu");
  });
});

// ─── Table registry tests ─────────────────────────────────────────────────────

describe("TABLE_REGISTRY", () => {
  test("all tables have required fields", () => {
    for (const [name, meta] of Object.entries(TABLE_REGISTRY)) {
      expect(meta.name).toBe(name);
      expect(meta.db).toBeTruthy();
      expect(meta.role).toBeTruthy();
      expect(meta.domain).toBeTruthy();
      expect(meta.businessKeys.length).toBeGreaterThan(0);
      expect(meta.description.length).toBeGreaterThan(10);
    }
  });

  test("physicalKeyMap entries reference declared businessKeys only", () => {
    for (const [name, meta] of Object.entries(TABLE_REGISTRY)) {
      for (const key of Object.keys(meta.physicalKeyMap)) {
        expect(meta.businessKeys).toContain(key);
      }
    }
  });

  test("resolvePhysicalColumn returns correct column", () => {
    expect(resolvePhysicalColumn("fctDTCCode", "vehicle")).toBe("VIN");
    expect(resolvePhysicalColumn("fctVehicleData", "vehicle")).toBe("vin");
    expect(resolvePhysicalColumn("fctVehicleData", "signal")).toBe("SignalUID");
    expect(resolvePhysicalColumn("DImSignal13793", "signal")).toBe("Signal_UID");
    expect(resolvePhysicalColumn("DimVIN", "vehicle")).toBe("VIN");
  });

  test("resolvePhysicalColumn returns undefined for missing keys", () => {
    expect(resolvePhysicalColumn("DImSignal13793", "vehicle")).toBeUndefined();
    expect(resolvePhysicalColumn("DimDTCCode", "signal")).toBeUndefined();
  });
});

// ─── Join override tests ─────────────────────────────────────────────────────

describe("findJoinOverride", () => {
  test("finds override for fctVehicleData → DImSignal13793", () => {
    const override = findJoinOverride("fctVehicleData", "DImSignal13793");
    expect(override).toBeTruthy();
    expect(override?.sourceColumn).toBe("SignalUID");
    expect(override?.targetColumn).toBe("Signal_UID");
  });

  test("finds override in reverse direction", () => {
    const override = findJoinOverride("DImSignal13793", "fctVehicleData");
    expect(override).toBeTruthy();
  });

  test("returns undefined for tables with no override", () => {
    expect(findJoinOverride("fctDTCCode", "fctVehicleData")).toBeUndefined();
  });

  test("finds fctDTCCode → DimVIN override", () => {
    const override = findJoinOverride("fctDTCCode", "DimVIN");
    expect(override).toBeTruthy();
    expect(override?.sourceColumn).toBe("VIN");
    expect(override?.targetColumn).toBe("VIN");
  });
});

// ─── Join resolver tests ─────────────────────────────────────────────────────

describe("resolveJoinPlan", () => {
  const allowedTables = Object.keys(TABLE_REGISTRY);

  test("resolves fctDTCCode + DimVIN via override", () => {
    const plan = resolveJoinPlan("fctDTCCode", ["DimVIN"], allowedTables);
    expect(plan.baseTable).toBe("fctDTCCode");
    expect(plan.joins).toHaveLength(1);
    expect(plan.joins[0].via).toBe("override");
    expect(plan.joins[0].table).toBe("DimVIN");
  });

  test("resolves fctVehicleData + DImSignal13793 via override", () => {
    const plan = resolveJoinPlan("fctVehicleData", ["DImSignal13793"], allowedTables);
    expect(plan.joins).toHaveLength(1);
    expect(plan.joins[0].via).toBe("override");
    expect(plan.joins[0].onCondition).toContain("SignalUID");
    expect(plan.joins[0].onCondition).toContain("Signal_UID");
  });

  test("rejects table not in allowed list", () => {
    const plan = resolveJoinPlan("fctDTCCode", ["NonExistentTable"], allowedTables);
    expect(plan.joins).toHaveLength(0);
    expect(plan.warnings.some((w) => w.includes("NonExistentTable"))).toBe(true);
  });

  test("produces valid SQL fragment", () => {
    const plan = resolveJoinPlan("fctDTCCode", ["DimVIN", "DimDTCCode"], allowedTables);
    const sql = buildJoinSql(plan);
    expect(sql).toContain("JOIN");
    expect(sql).toContain("DimVIN");
    expect(sql).toContain("DimDTCCode");
  });

  test("assigns distinct aliases to each table", () => {
    const plan = resolveJoinPlan("fctDTCCode", ["DimVIN", "DimDTCCode"], allowedTables);
    const aliases = Object.values(plan.tableAliases);
    const unique = new Set(aliases);
    expect(unique.size).toBe(aliases.length);
  });

  test("base table has no join entry", () => {
    const plan = resolveJoinPlan("fctDTCCode", ["fctDTCCode"], allowedTables);
    expect(plan.joins).toHaveLength(0);
  });

  test("produces empty join SQL when no joins needed", () => {
    const plan = resolveJoinPlan("fctDTCCode", [], allowedTables);
    expect(buildJoinSql(plan)).toBe("");
  });
});

// ─── Registry context builder test ───────────────────────────────────────────

describe("buildRegistryContext", () => {
  test("includes all allowed tables", () => {
    const tables = ["fctDTCCode", "DimVIN"];
    const ctx = buildRegistryContext(tables);
    expect(ctx).toContain("fctDTCCode");
    expect(ctx).toContain("DimVIN");
  });

  test("includes business keys and domain", () => {
    const ctx = buildRegistryContext(["fctDTCCode"]);
    expect(ctx).toContain("vehicle");
    expect(ctx).toContain("dtc");
    expect(ctx).toContain("fact");
  });
});
