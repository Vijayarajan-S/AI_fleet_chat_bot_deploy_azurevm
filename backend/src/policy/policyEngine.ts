import { clickHouseAllowedTables, clickHouseServiceAllowedTables } from "../config/env";
import type { ActorContext, RoleName, ToolName } from "../types/auth";

const serviceReadableColumns: Record<string, string[]> = {
  // Legacy table
  ComprDTCTracking: [
    "VIN", "DTCCode", "ECU", "From_Status", "To_Status",
    "Transition", "Transition_DateTime", "DTC_Occurrence_Count", "Is_Repeat_Occurrence"
  ],
  // DTC dashboard tables — service role has full read access to these
  fctDTCCode: [
    "VIN", "dtcCode", "dtcStatus", "DateTime", "Odometer_KM",
    "responseCode", "SoftwareVersion", "Vehicle_Speed_KMPH", "System", "ecu", "Date_Key"
  ],
  DimVIN:     ["VIN", "VehicleID", "VariantCode", "SoftwareVersion"],
  DimDTCCode: ["dtcCode", "dtcStatus", "System", "ecu"]
  // Multisignal tables (fctVehicleData, DimVin, DImSignal13793, MappingTable) are NOT listed
  // — getAllowedColumns returns [] for unlisted tables, blocking all access for service role
};

// Inspection role: DTC analytics only — no VIN or Odometer (privacy constraint)
const inspectionReadableColumns: Record<string, string[]> = {
  ComprDTCTracking: [
    "DTCCode", "ECU", "From_Status", "To_Status",
    "Transition", "Transition_DateTime", "DTC_Occurrence_Count", "Is_Repeat_Occurrence"
  ],
  fctDTCCode:  ["dtcCode", "dtcStatus", "DateTime", "System", "ecu", "Date_Key"],
  DimDTCCode:  ["dtcCode", "dtcStatus", "System", "ecu"]
};

const toolPolicy: Record<ToolName, RoleName[]> = {
  getTransitionCount: ["manager", "service", "platform_admin"],
  getSemanticQuery: ["manager", "service", "inspection", "platform_admin"]
};

export function canUseTool(actor: ActorContext, toolName: ToolName): boolean {
  const allowedRoles = toolPolicy[toolName];
  return actor.roles.some((role) => allowedRoles.includes(role));
}

export function getAllowedTables(actor: ActorContext): string[] {
  if (actor.roles.includes("platform_admin") || actor.roles.includes("manager")) {
    return clickHouseAllowedTables;
  }

  if (actor.roles.includes("service") || actor.roles.includes("inspection")) {
    return clickHouseServiceAllowedTables;
  }

  return [];
}

export function canAccessTable(actor: ActorContext, tableName: string): boolean {
  return getAllowedTables(actor).includes(tableName);
}

export function getAllowedColumns(actor: ActorContext, tableName: string, availableColumns: string[]): string[] {
  if (actor.roles.includes("platform_admin") || actor.roles.includes("manager")) {
    return availableColumns;
  }

  if (actor.roles.includes("service")) {
    const allowed = serviceReadableColumns[tableName];
    // undefined = table not in policy (deny all); empty array = allow all columns from schema
    if (allowed === undefined) return [];
    if (allowed.length === 0) return availableColumns;
    return availableColumns.filter((column) => allowed.includes(column));
  }

  if (actor.roles.includes("inspection")) {
    const allowed = inspectionReadableColumns[tableName];
    if (allowed === undefined) return [];
    if (allowed.length === 0) return availableColumns;
    return availableColumns.filter((column) => allowed.includes(column));
  }

  return [];
}

export function resolveRowFilters(actor: ActorContext): { tenantId: string } {
  return {
    tenantId: actor.tenantId
  };
}

export function shouldApplyTenantFilter(actor: ActorContext): boolean {
  return !actor.roles.includes("platform_admin");
}