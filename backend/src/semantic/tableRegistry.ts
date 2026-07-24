/**
 * Canonical Table Registry — the single source of truth for the semantic layer.
 *
 * Every approved ClickHouse table is registered here with:
 *   - businessKeys: which canonical business entities this table exposes
 *   - role: what kind of table this is (fact, dimension, reference, bridge)
 *   - domain: which analytics domain this table belongs to
 *   - physicalKeyMap: maps canonical key names to actual column names in this table
 *   - measures: columns that are aggregatable (count, avg, sum, min, max)
 *   - timestamps: columns that represent time
 *   - description: human-readable description for LLM context
 *
 * HOW TO ADD A NEW TABLE:
 *   1. Add an entry to TABLE_REGISTRY below.
 *   2. Declare its businessKeys using canonical key names from CANONICAL_KEYS.
 *   3. Map physicalKeyMap to exact column names in that table.
 *   4. If the table has ambiguous joins, add an override to JOIN_OVERRIDES.
 *   5. Add the table to CLICKHOUSE_ALLOWED_TABLES in .env.
 *   No other changes are needed — the domain router and join resolver pick it up automatically.
 */

// ─── Canonical business keys ─────────────────────────────────────────────────

/**
 * The stable business entities in the fleet telemetry platform.
 * New tables attach to these keys — no new key names needed unless a genuinely
 * new business concept is introduced.
 */
export const CANONICAL_KEYS = {
  VEHICLE:   "vehicle",    // VIN / vin
  DTC:       "dtc",        // dtcCode / DTCCode
  ECU:       "ecu",        // ecu / ECU
  SIGNAL:    "signal",     // SignalUID / Signal_UID
  TENANT:    "tenant",     // tenant_id
  VARIANT:   "variant",    // VariantCode
  SOFTWARE:  "software",   // SoftwareVersion
  TIMESTAMP: "timestamp",  // DateTime / Transition_DateTime / event_time
} as const;

export type CanonicalKey = typeof CANONICAL_KEYS[keyof typeof CANONICAL_KEYS];

export type TableRole = "fact" | "dimension" | "reference" | "bridge" | "gold";
export type TableDomain = "dtc" | "signal" | "vehicle" | "cross";

// ─── Table metadata registry ──────────────────────────────────────────────────

export interface TableMeta {
  /** Logical table name (must match CLICKHOUSE_ALLOWED_TABLES entries) */
  name: string;
  /** ClickHouse database this table lives in */
  db: "DWIN_AUTO_SILVER" | "DWIN_AUTO_GOLD";
  /** What kind of table this is */
  role: TableRole;
  /** Primary analytics domain */
  domain: TableDomain;
  /** Canonical keys present in this table */
  businessKeys: CanonicalKey[];
  /**
   * Maps canonical key → actual column name in this table.
   * Used by the join resolver and scope enforcer.
   * Only list keys that have a physical column in this table.
   */
  physicalKeyMap: Partial<Record<CanonicalKey, string>>;
  /** Columns that can be used in aggregate operations */
  measures: string[];
  /** Columns that represent time — ordered by preference */
  timestamps: string[];
  /** Short description sent to the LLM in schema context */
  description: string;
}

export const TABLE_REGISTRY: Record<string, TableMeta> = {
  // ── DTC domain ──────────────────────────────────────────────────────────────

  fctDTCCode: {
    name: "fctDTCCode",
    db: "DWIN_AUTO_SILVER",
    role: "fact",
    domain: "dtc",
    businessKeys: ["vehicle", "dtc", "ecu", "software", "timestamp"],
    physicalKeyMap: {
      vehicle:   "VIN",
      dtc:       "dtcCode",
      ecu:       "ecu",
      software:  "SoftwareVersion",
      timestamp: "DateTime",
    },
    measures: ["Odometer_KM", "Vehicle_Speed_KMPH", "DTC_Occurrence_Count"],
    timestamps: ["DateTime"],
    description: "Main DTC fault event table. One row per DTC status event per vehicle. Contains VIN, dtcCode, dtcStatus, ECU, DateTime, Odometer_KM, SoftwareVersion.",
  },

  DimVIN: {
    name: "DimVIN",
    db: "DWIN_AUTO_SILVER",
    role: "dimension",
    domain: "dtc",
    businessKeys: ["vehicle", "variant", "software"],
    physicalKeyMap: {
      vehicle:  "VIN",
      variant:  "VariantCode",
      software: "SoftwareVersion",
    },
    measures: [],
    timestamps: [],
    description: "Vehicle dimension table for the DTC domain. Maps VIN to vehicle variant and software version.",
  },

  DimDTCCode: {
    name: "DimDTCCode",
    db: "DWIN_AUTO_SILVER",
    role: "reference",
    domain: "dtc",
    businessKeys: ["dtc", "ecu"],
    physicalKeyMap: {
      dtc: "dtcCode",
      ecu: "ecu",
    },
    measures: [],
    timestamps: [],
    description: "DTC code reference table. Maps dtcCode and ECU to system descriptions and statuses.",
  },

  // ── Signal domain ────────────────────────────────────────────────────────────

  fctVehicleData: {
    name: "fctVehicleData",
    db: "DWIN_AUTO_SILVER",
    role: "fact",
    domain: "signal",
    businessKeys: ["vehicle", "signal", "timestamp"],
    physicalKeyMap: {
      vehicle:   "vin",
      signal:    "SignalUID",
      timestamp: "DateTime",
    },
    measures: ["Physical_Value"],
    timestamps: ["DateTime"],
    description: "Vehicle signal time-series fact table. One row per signal sample per vehicle. Contains vin, DateTime, SignalUID, Physical_Value.",
  },

  DImSignal13793: {
    name: "DImSignal13793",
    db: "DWIN_AUTO_SILVER",
    role: "reference",
    domain: "signal",
    businessKeys: ["signal"],
    physicalKeyMap: {
      signal: "Signal_UID",
    },
    measures: [],
    timestamps: [],
    description: "Signal reference table with 13,793 signal definitions. Maps Signal_UID to Tracking Name (human-readable label) and other signal metadata.",
  },

  DimVin: {
    name: "DimVin",
    db: "DWIN_AUTO_SILVER",
    role: "dimension",
    domain: "signal",
    businessKeys: ["vehicle", "variant"],
    physicalKeyMap: {
      vehicle: "vin",
      variant: "VariantCode",
    },
    measures: [],
    timestamps: [],
    description: "Vehicle dimension table for the signal domain (lowercase 'vin'). Maps vin to vehicle model and variant.",
  },

  MappingTable: {
    name: "MappingTable",
    db: "DWIN_AUTO_SILVER",
    role: "bridge",
    domain: "signal",
    businessKeys: ["signal"],
    physicalKeyMap: {
      signal: "SignalUID",
    },
    measures: [],
    timestamps: [],
    description: "Signal mapping bridge table. Links SignalUIDs to additional signal group or category metadata.",
  },
};

// ─── Join override registry ───────────────────────────────────────────────────

/**
 * Explicit approved join definitions for ambiguous or composite relationships.
 * Used only when canonical key matching is not sufficient.
 *
 * key: "sourceTable->targetTable"
 * The join resolver will use these BEFORE attempting canonical key auto-detection.
 */
export interface JoinOverride {
  sourceTable: string;
  targetTable: string;
  /** Column in source table */
  sourceColumn: string;
  /** Column in target table */
  targetColumn: string;
  joinType: "INNER" | "LEFT";
  /** Optional note explaining why this override exists */
  note?: string;
}

export const JOIN_OVERRIDES: JoinOverride[] = [
  // Signal join: fctVehicleData uses SignalUID, DImSignal13793 uses Signal_UID (different names)
  {
    sourceTable: "fctVehicleData",
    targetTable: "DImSignal13793",
    sourceColumn: "SignalUID",
    targetColumn: "Signal_UID",
    joinType: "LEFT",
    note: "Column names differ: SignalUID in fact vs Signal_UID in reference",
  },
  // DTC fact to DTC dimension: VIN (uppercase) matches VIN (uppercase)
  {
    sourceTable: "fctDTCCode",
    targetTable: "DimVIN",
    sourceColumn: "VIN",
    targetColumn: "VIN",
    joinType: "LEFT",
    note: "DTC vehicle dimension join",
  },
  // DTC fact to DTC code reference
  {
    sourceTable: "fctDTCCode",
    targetTable: "DimDTCCode",
    sourceColumn: "dtcCode",
    targetColumn: "dtcCode",
    joinType: "LEFT",
    note: "DTC code reference join",
  },
  // Signal fact to signal VIN dimension (lowercase vin on both sides)
  {
    sourceTable: "fctVehicleData",
    targetTable: "DimVin",
    sourceColumn: "vin",
    targetColumn: "vin",
    joinType: "LEFT",
    note: "Signal vehicle dimension join — lowercase vin",
  },
];

// ─── Lookup helpers ───────────────────────────────────────────────────────────

/** Get metadata for a table by name. Case-sensitive. */
export function getTableMeta(tableName: string): TableMeta | undefined {
  return TABLE_REGISTRY[tableName];
}

/**
 * Get all approved tables for a domain.
 * fact tables first so they are the default base table for queries.
 */
export function getTablesForDomain(domain: TableDomain): TableMeta[] {
  const all = Object.values(TABLE_REGISTRY).filter((t) => t.domain === domain || t.domain === "cross");
  return [
    ...all.filter((t) => t.role === "fact"),
    ...all.filter((t) => t.role !== "fact"),
  ];
}

/**
 * Resolve the physical column name for a canonical key in a given table.
 * Returns undefined if the table does not expose that key.
 */
export function resolvePhysicalColumn(tableName: string, key: CanonicalKey): string | undefined {
  return TABLE_REGISTRY[tableName]?.physicalKeyMap[key];
}

/**
 * Find the approved join override between two tables.
 * Order of source/target does not matter — checks both directions.
 */
export function findJoinOverride(tableA: string, tableB: string): JoinOverride | undefined {
  return JOIN_OVERRIDES.find(
    (j) =>
      (j.sourceTable === tableA && j.targetTable === tableB) ||
      (j.sourceTable === tableB && j.targetTable === tableA)
  );
}

/**
 * Find tables that can be joined to a base table via canonical keys or overrides.
 * Returns a list of { table, joinOverride } pairs.
 */
export function findJoinCandidates(
  baseTable: string,
  allAllowedTables: string[]
): Array<{ table: TableMeta; via: "override" | "canonical_key"; joinKey?: CanonicalKey; override?: JoinOverride }> {
  const baseMeta = TABLE_REGISTRY[baseTable];
  if (!baseMeta) return [];

  const results: Array<{ table: TableMeta; via: "override" | "canonical_key"; joinKey?: CanonicalKey; override?: JoinOverride }> = [];

  for (const tableName of allAllowedTables) {
    if (tableName === baseTable) continue;
    const meta = TABLE_REGISTRY[tableName];
    if (!meta) continue;

    // Check explicit override first
    const override = findJoinOverride(baseTable, tableName);
    if (override) {
      results.push({ table: meta, via: "override", override });
      continue;
    }

    // Auto-detect via shared canonical key
    const sharedKey = baseMeta.businessKeys.find((k) => meta.businessKeys.includes(k));
    if (sharedKey) {
      results.push({ table: meta, via: "canonical_key", joinKey: sharedKey });
    }
  }

  return results;
}

/**
 * Build a compact schema context string for the LLM planner.
 * Includes table description, role, domains, and canonical keys — not raw column lists.
 * Raw columns come separately from schemaCatalog.
 */
export function buildRegistryContext(allowedTables: string[]): string {
  return allowedTables
    .map((name) => {
      const meta = TABLE_REGISTRY[name];
      if (!meta) return `${name}: (no metadata registered)`;
      return [
        `${name} [${meta.role}, ${meta.domain} domain]:`,
        `  Description: ${meta.description}`,
        `  Business keys: ${meta.businessKeys.join(", ")}`,
        `  Timestamps: ${meta.timestamps.join(", ") || "none"}`,
        `  Measures: ${meta.measures.join(", ") || "none"}`,
      ].join("\n");
    })
    .join("\n\n");
}
