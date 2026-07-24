/**
 * Family-based investigation profiles.
 * Each family describes a set of tables to query in parallel when a user asks a holistic
 * question about a VIN or model (e.g. "tell me everything about VIN X", "investigate VIN Y").
 *
 * db: fully-qualified ClickHouse database name
 * table: short table name within that database
 * filterField: column used to scope query to the entity (null = reference table, no WHERE filter)
 * role: human identifier for this table's contribution to the merged result
 * optional: if true, a failure or empty result from this table is silently ignored
 */

export interface InvestigationTableConfig {
  db: string;
  table: string;
  /** Column name to filter by entity value (e.g. "VIN"). Null for lookup/reference tables. */
  filterField: string | null;
  /** Human-readable role in merged result */
  role: string;
  optional?: boolean;
  /** Max rows to pull from this table per investigation */
  limit?: number;
}

export interface InvestigationProfile {
  tables: InvestigationTableConfig[];
  /** Supported entity types for this family */
  entityTypes: Array<"vin" | "model">;
  description: string;
}

export const INVESTIGATION_PROFILES: Record<string, InvestigationProfile> = {
  multisignal: {
    description: "Vehicle signal telemetry profile — combines signal readings, VIN attributes, signal definitions, and mapping metadata.",
    entityTypes: ["vin"],
    tables: [
      {
        db: "DWIN_AUTO_SILVER",
        table: "fctVehicleData",
        filterField: "vin",   // fctVehicleData uses lowercase 'vin'
        role: "vehicleSignals",
        limit: 50
      },
      {
        db: "DWIN_AUTO_SILVER",
        table: "DimVin",      // DimVin (lowercase n) — multisignal VIN dimension
        filterField: "vin",   // DimVin uses lowercase 'vin'
        role: "vehicleProfile",
        limit: 1
      },
      {
        db: "DWIN_AUTO_SILVER",
        table: "DImSignal13793",
        filterField: null,
        role: "signalReference",
        optional: true,
        limit: 100
      },
      {
        db: "DWIN_AUTO_SILVER",
        table: "MappingTable",
        filterField: null,
        role: "signalMapping",
        optional: true,
        limit: 100
      }
    ]
  },

  dtc: {
    description: "DTC diagnostic profile — combines DTC events for a VIN, DTC code definitions, and gold-layer mapping rules.",
    entityTypes: ["vin"],
    tables: [
      {
        db: "DWIN_AUTO_SILVER",
        table: "fctDTCCode",  // main DTC fact table — filter by VIN
        filterField: "VIN",
        role: "dtcEvents",
        limit: 50
      },
      {
        db: "DWIN_AUTO_SILVER",
        table: "DimVIN",      // DimVIN (uppercase N) — DTC VIN dimension
        filterField: "VIN",
        role: "vehicleProfile",
        limit: 1
      },
      {
        db: "DWIN_AUTO_SILVER",
        table: "DimDTCCode",
        filterField: null,
        role: "dtcReference",
        optional: true,
        limit: 200
      },
      {
        db: "DWIN_AUTO_GOLD",
        table: "MappingTable_DTC",
        filterField: null,
        role: "dtcMapping",
        optional: true,
        limit: 100
      },
      {
        db: "DWIN_AUTO_GOLD",
        table: "MappingRules_DTC_Dim",
        filterField: null,
        role: "dtcRules",
        optional: true,
        limit: 100
      }
    ]
  }
};

export type InvestigationFamily = keyof typeof INVESTIGATION_PROFILES;
