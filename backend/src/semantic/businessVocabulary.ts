const statusAliases: Record<string, string> = {
  // Exact forms
  healed: "HEALED",
  "end of data": "END_OF_DATA",
  end_of_data: "END_OF_DATA",
  endofdata: "END_OF_DATA",
  open: "OPEN",
  closed: "CLOSED",
  inspection: "INSPECTION",
  service: "SERVICE",
  "n.a": "N.A",
  // Common variations
  fault: "FAULT",
  faulted: "FAULT",
  active: "ACTIVE",
  inactive: "INACTIVE",
  resolved: "RESOLVED",
  pending: "PENDING",
  validated: "VALIDATED",
  "in service": "IN_SERVICE",
  in_service: "IN_SERVICE",
  warning: "WARNING",
  critical: "CRITICAL",
  normal: "NORMAL",
  "end of life": "END_OF_DATA",
  eod: "END_OF_DATA"
};

const vinPattern = /\b[A-HJ-NPR-Z0-9]{17}\b/i;

export function parseBusinessStatuses(message: string): string[] {
  const normalized = message.toLowerCase();
  const matches = new Set<string>();

  for (const [alias, status] of Object.entries(statusAliases)) {
    if (normalized.includes(alias)) {
      matches.add(status);
    }
  }

  return Array.from(matches);
}

export function parseVinReference(message: string): string | undefined {
  return message.match(vinPattern)?.[0]?.toUpperCase();
}

export function mentionsAffectedVehicles(message: string): boolean {
  return /affected vehicles?|show me the vehicles?|show the vehicles?|list the vehicles?|which vehicles?|impacted vehicles?/i.test(message);
}

export function mentionsDtcCodes(message: string): boolean {
  return /\bdtc\b|dtc\s*code|fault\s*code|issue\s*code|diagnostic\s*code|error\s*code|trouble\s*code/i.test(message);
}

export function mentionsEcu(message: string): boolean {
  return /\becu\b|control\s*unit|electronic\s*control|module\b/i.test(message);
}

export function mentionsRepeatedOccurrence(message: string): boolean {
  return /repeat(?:ed)?\s*occurrence|repeated\s*vehicles?|repeat\s*cases?|reoccurring|recurring/i.test(message);
}

export function mentionsTransition(message: string): boolean {
  return /transition|status\s*change|moved?\s*(?:from|to)|event|switched?/i.test(message);
}

export function mentionsOdometer(message: string): boolean {
  return /odometer|mileage|distance|km|kilometer|travelled/i.test(message);
}

export function mentionsTopOrRanking(message: string): boolean {
  return /top|most\s*common|most\s*frequent|highest|ranked|worst|leading|dominant/i.test(message);
}

export function extractLimitFromMessage(message: string): number | undefined {
  const match = message.match(/\b(?:top|show|list|first|get)?\s*(\d{1,3})\b/i)?.[1];
  return match ? Math.min(Number.parseInt(match, 10), 100) : undefined;
}

// ─── Signal / Telemetry synonyms ─────────────────────────────────────────────

export function mentionsSignal(message: string): boolean {
  return /\bsignal\b|signaluid|signal\s*uid|signal\s*id|signal\s*identifier|fctvehicledata|fct\s*vehicle/i.test(message);
}

export function mentionsTrackingName(message: string): boolean {
  return /tracking\s*name|signal\s*label|signal\s*name|signal\s*description|signal\s*category/i.test(message);
}

export function mentionsPhysicalValue(message: string): boolean {
  return /physical\s*value|measured\s*value|sensor\s*value|sensor\s*reading|signal\s*value|reading/i.test(message);
}

export function mentionsThermal(message: string): boolean {
  return /\bthermal\b|temperature\s*signal|heat\s*signal|thermal\s*signal|thermal\s*management/i.test(message);
}

export function mentionsSoftwareVersion(message: string): boolean {
  return /software\s*version|firmware\s*version|sw\s*version|software\s*release/i.test(message);
}

export function mentionsVariant(message: string): boolean {
  return /\bvariant\b|variant\s*code|vehicle\s*model|model\s*variant|model\s*type/i.test(message);
}

/**
 * Natural-language synonym map for column names.
 * Returns the canonical column alias expected by the planner/executor, or undefined.
 */
export const COLUMN_SYNONYMS: Record<string, string> = {
  // Signal columns
  "signal uid":          "SignalUID",
  "signal id":           "SignalUID",
  "signaluid":           "SignalUID",
  "tracking name":       "Tracking Name",
  "signal label":        "Tracking Name",
  "signal name":         "Tracking Name",
  "signal description":  "Tracking Name",
  "physical value":      "Physical_Value",
  "measured value":      "Physical_Value",
  "sensor value":        "Physical_Value",
  "sensor reading":      "Physical_Value",
  "reading":             "Physical_Value",
  // DTC columns
  "fault code":          "dtcCode",
  "dtc code":            "dtcCode",
  "error code":          "dtcCode",
  "trouble code":        "dtcCode",
  "dtc status":          "dtcStatus",
  "fault status":        "dtcStatus",
  // Vehicle columns
  "vehicle vin":         "VIN",
  "vehicle id":          "VIN",
  "chassis number":      "VIN",
  "variant code":        "VariantCode",
  "model variant":       "VariantCode",
  "vehicle model":       "VariantCode",
  "software version":    "SoftwareVersion",
  "firmware version":    "SoftwareVersion",
  "sw version":          "SoftwareVersion",
  "odometer km":         "Odometer_KM",
  "mileage":             "Odometer_KM",
  "distance":            "Odometer_KM",
  // Transition columns
  "from status":         "From_Status",
  "source status":       "From_Status",
  "to status":           "To_Status",
  "target status":       "To_Status",
  "destination status":  "To_Status",
  // Tables
  "signal table":        "DImSignal13793",
  "signal reference":    "DImSignal13793",
  "vehicle data table":  "fctVehicleData",
  "dtc codes table":     "fctDTCCode",
};