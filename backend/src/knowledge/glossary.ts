/**
 * Fleet telemetry knowledge base — ECU names, DTC status meanings, transition definitions.
 * Used by the define/explain flow so that definitions come from a managed source,
 * not from prompt-embedded text.
 */

export interface GlossaryEntry {
  term: string;
  shortName?: string;
  category: "ecu" | "status" | "transition" | "concept" | "dtc";
  definition: string;
  whyItMatters: string;
  checkNext?: string;
}

// ─── ECU Glossary ─────────────────────────────────────────────────────────────

export const ecuGlossary: GlossaryEntry[] = [
  {
    term: "FRONT-ZONE",
    category: "ecu",
    shortName: "Front Zone Controller",
    definition: "Manages front-cabin climate, lighting, and seat electronics.",
    whyItMatters: "Faults here often affect driver comfort, HVAC, and ambient lighting simultaneously.",
    checkNext: "Check DTC codes from this ECU for climate or lighting fault patterns."
  },
  {
    term: "CRM",
    category: "ecu",
    shortName: "Comfort/Relay Module",
    definition: "Controls comfort features including power windows, mirrors, and door locks.",
    whyItMatters: "Repeated CRM faults may indicate a power supply issue or water ingress.",
    checkNext: "Review Is_Repeat_Occurrence for CRM DTCs."
  },
  {
    term: "EPS",
    category: "ecu",
    shortName: "Electric Power Steering",
    definition: "Replaces hydraulic steering with an electric motor-driven system.",
    whyItMatters: "EPS faults are a safety-critical category. They can affect steering responsiveness.",
    checkNext: "Any EPS DTC should be treated as high priority. Check VIN details and transition history."
  },
  {
    term: "HPC-V",
    category: "ecu",
    shortName: "High Performance Controller – Vehicle",
    definition: "Central vehicle dynamics compute unit coordinating acceleration, braking, and stability.",
    whyItMatters: "This ECU controls core driving behaviour. Faults may affect traction control and dynamic assists.",
    checkNext: "Correlate HPC-V events with vehicle speed data at transition time."
  },
  {
    term: "HUD",
    category: "ecu",
    shortName: "Head-Up Display",
    definition: "Projects speed, navigation, and alerts onto the windscreen.",
    whyItMatters: "HUD faults impact driver information but are generally low-safety-priority.",
    checkNext: "Check if HUD faults cluster with FRONT-ZONE faults — they may share a power bus."
  },
  {
    term: "WLC-R",
    category: "ecu",
    shortName: "Wireless Charging – Rear",
    definition: "Rear-seat wireless phone charger ECU.",
    whyItMatters: "Low severity, but persistent WLC faults can indicate power distribution issues.",
    checkNext: "Compare fault rate across vehicles — widespread WLC faults may indicate hardware batch issues."
  },
  {
    term: "WLC-F",
    category: "ecu",
    shortName: "Wireless Charging – Front",
    definition: "Front-console wireless phone charger ECU.",
    whyItMatters: "Similar to WLC-R. Useful for diagnosing power delivery faults in the centre console cluster.",
    checkNext: "Check if WLC-F and WLC-R faults co-occur on the same VIN."
  },
  {
    term: "FRM",
    category: "ecu",
    shortName: "Front Radar Module",
    definition: "Forward collision and adaptive cruise radar sensor ECU.",
    whyItMatters: "FRM faults affect ADAS features. May disable automatic emergency braking.",
    checkNext: "Check transition from FAULT to HEALED — radar faults often self-clear but may recur."
  },
  {
    term: "ICC",
    category: "ecu",
    shortName: "Intelligent Cruise Control",
    definition: "Adaptive cruise control with automatic speed and distance management.",
    whyItMatters: "ICC faults can degrade ADAS comfort features and impact driver workload on highways.",
    checkNext: "Correlate with FRM faults — they often fail together."
  },
  {
    term: "NAM",
    category: "ecu",
    shortName: "Network Access Module",
    definition: "Telematics gateway for remote connectivity and over-the-air firmware updates.",
    whyItMatters: "NAM faults can block remote diagnostics and OTA updates. Important for fleet management.",
    checkNext: "NAM faults in many VINs simultaneously may indicate a network infrastructure issue."
  },
  {
    term: "CCM",
    category: "ecu",
    shortName: "Central Control Module",
    definition: "Coordinates cross-domain vehicle functions across multiple ECU zones.",
    whyItMatters: "CCM is a hub ECU. A faulty CCM can cause secondary faults in many other ECUs.",
    checkNext: "If CCM has faults, check for co-occurring faults in FRONT-ZONE, MID-ZONE and other zone ECUs."
  },
  {
    term: "MID-ZONE",
    category: "ecu",
    shortName: "Mid Zone Controller",
    definition: "Climate and comfort control for the rear passenger zone.",
    whyItMatters: "Impacts rear-seat comfort. Often paired with FRONT-ZONE in multi-zone climate systems.",
    checkNext: "Compare MID-ZONE and FRONT-ZONE fault rates across vehicles."
  },
  {
    term: "AMP",
    category: "ecu",
    shortName: "Audio Amplifier",
    definition: "Drives the in-vehicle speaker and audio system.",
    whyItMatters: "Low-safety-priority. Persistent AMP faults may indicate grounding or power issues.",
    checkNext: "AMP faults rarely appear alone — check for co-occurring FRONT-ZONE or CCM faults."
  },
  {
    term: "SRS",
    category: "ecu",
    shortName: "Supplemental Restraint System",
    definition: "Controls airbags and seatbelt pre-tensioners.",
    whyItMatters: "Highest safety priority. Any SRS fault requires immediate investigation.",
    checkNext: "Check VIN history for all SRS events. Do not defer remediation."
  },
  {
    term: "OCDC",
    category: "ecu",
    shortName: "On-board Charger / DC-DC Converter",
    definition: "Charges the high-voltage traction battery and converts voltage for low-voltage systems in EVs/HEVs.",
    whyItMatters: "Critical for electric vehicle operation. OCDC faults may prevent charging or disable 12V systems.",
    checkNext: "Check Odometer at transition — charging faults often correlate with high-mileage cycles."
  },
  {
    term: "SBW",
    category: "ecu",
    shortName: "Shift-by-Wire",
    definition: "Electronic gear selector with no mechanical linkage to the transmission.",
    whyItMatters: "SBW faults can affect gear selection reliability and vehicle drivability.",
    checkNext: "Check repeat occurrence for SBW — intermittent faults are common."
  },
  {
    term: "HPC-AD",
    category: "ecu",
    shortName: "High Performance Controller – Autonomous Driving",
    definition: "Sensor fusion and path-planning compute unit for ADAS and autonomous driving features.",
    whyItMatters: "Safety-critical. Faults may disable lane assist, automatic parking, or highway pilot features.",
    checkNext: "Correlate with FRM and ICC faults — these ECUs form the ADAS sensor suite."
  },
  {
    term: "HPC-C",
    category: "ecu",
    shortName: "High Performance Controller – Chassis",
    definition: "Controls active suspension, braking, and stability management.",
    whyItMatters: "Chassis ECU faults affect handling and braking. They are high safety priority.",
    checkNext: "Check for repeated HPC-C faults on the same VIN — they may indicate hardware degradation."
  },
  {
    term: "BMS",
    category: "ecu",
    shortName: "Battery Management System",
    definition: "Monitors and balances the high-voltage traction battery in EVs and HEVs.",
    whyItMatters: "BMS faults are critical for battery safety, range, and longevity.",
    checkNext: "Correlate BMS faults with OCDC faults and Odometer values."
  },
  {
    term: "ESCL",
    category: "ecu",
    shortName: "Electronic Steering Column Lock",
    definition: "Locks the steering column electronically as an anti-theft measure.",
    whyItMatters: "ESCL faults can prevent vehicle start. Important for fleet availability.",
    checkNext: "Check if ESCL faults co-occur with immobiliser or key-system DTC codes."
  }
];

// ─── Status Glossary ──────────────────────────────────────────────────────────

export const statusGlossary: GlossaryEntry[] = [
  {
    term: "HEALED",
    category: "status",
    definition: "The fault registered by this DTC has been resolved and cleared by the ECU.",
    whyItMatters: "HEALED is a positive signal — the vehicle self-recovered. However, repeated HEALED cycles may indicate an intermittent fault.",
    checkNext: "If Is_Repeat_Occurrence is 1, the fault likely recurs. Investigate root cause."
  },
  {
    term: "END_OF_DATA",
    category: "status",
    definition: "No further telemetry signals have been received for this DTC from this vehicle.",
    whyItMatters: "This may indicate the vehicle went off-network, was decommissioned, or simply has no new fault activity.",
    checkNext: "Check the most recent Transition_DateTime to see when activity stopped."
  },
  {
    term: "FAULT",
    category: "status",
    definition: "An active fault is currently detected for this DTC on this ECU.",
    whyItMatters: "Vehicles in FAULT status need attention. High counts of vehicles stuck here indicate fleet-level issues.",
    checkNext: "Count distinct VINs in FAULT status and check which ECUs are most affected."
  },
  {
    term: "OPEN",
    category: "status",
    definition: "The fault has been detected and is currently open/unresolved.",
    whyItMatters: "OPEN faults represent active diagnostic cases. They are similar to FAULT but may be earlier in the diagnostic workflow.",
    checkNext: "Check DTC_Occurrence_Count to gauge severity."
  },
  {
    term: "HISTORY",
    category: "status",
    definition: "This is a historical or archived record from a prior period. The DTC was active at some point but this record has been archived.",
    whyItMatters: "HISTORY records are useful for trend analysis — how many faults occurred in the past.",
    checkNext: "Filter by Transition_DateTime to understand when the historical pattern occurred."
  },
  {
    term: "PENDING",
    category: "status",
    definition: "The DTC has been detected but is awaiting confirmation before being classified as a full fault.",
    whyItMatters: "PENDING status can signal early fault detection. Vehicles with many PENDING DTCs may escalate soon.",
    checkNext: "Monitor PENDING vehicles for escalation to FAULT."
  },
  {
    term: "N.A",
    category: "status",
    definition: "Not applicable — used as a placeholder when no meaningful status value exists for this field.",
    whyItMatters: "N.A in From_Status typically means this is the first known state for this DTC on this vehicle.",
    checkNext: "No action needed — this is a data marker, not a fault state."
  }
];

// ─── Transition Glossary ──────────────────────────────────────────────────────

export const transitionGlossary: GlossaryEntry[] = [
  {
    term: "HEALED -> END_OF_DATA",
    category: "transition",
    definition: "The fault was resolved, and no further telemetry was received after healing.",
    whyItMatters: "This is the ideal lifecycle for a fault. It resolved and closed cleanly.",
    checkNext: "If Is_Repeat_Occurrence is 1, the fault likely appeared again elsewhere in the history."
  },
  {
    term: "FAULT -> HEALED",
    category: "transition",
    definition: "An active fault was detected and then cleared by the ECU or a technician.",
    whyItMatters: "Positive resolution. Check if this transition happens repeatedly — recurring fault-heal cycles indicate a persistent underlying issue.",
    checkNext: "Count how many times this VIN shows this transition pattern."
  },
  {
    term: "HISTORY -> END_OF_DATA",
    category: "transition",
    definition: "A historical fault record reached its end state — no further activity after archiving.",
    whyItMatters: "This is a closed historical case. It's useful for understanding past fault patterns.",
    checkNext: "No immediate action. Use for trend reporting."
  },
  {
    term: "N.A -> END_OF_DATA",
    category: "transition",
    definition: "The DTC appeared for the first time and then immediately ended with no further data.",
    whyItMatters: "This may indicate a very brief or single-event fault. It could also mean the vehicle disconnected soon after the event.",
    checkNext: "Check the Transition_Odometer and Transition_DateTime for context."
  },
  {
    term: "OPEN -> FAULT",
    category: "transition",
    definition: "A pending open fault escalated into a confirmed fault state.",
    whyItMatters: "This transition marks the moment a potential issue became confirmed. Important for early warning analysis.",
    checkNext: "Track how long it takes for OPEN faults to escalate — early detection value."
  }
];

// ─── Concept Glossary ─────────────────────────────────────────────────────────

export const conceptGlossary: GlossaryEntry[] = [
  {
    term: "COE",
    category: "concept",
    shortName: "Center of Excellence",
    definition: "In this fleet telemetry platform, CoE (Center of Excellence) refers to a domain-focused analytics group responsible for monitoring and improving a specific vehicle subsystem. Each CoE owns a set of error states, DTC codes, and signal thresholds relevant to their domain. For example, the Thermal CoE is the group responsible for all fault conditions related to the vehicle's thermal management system — including cooling fan speed (FANSPD), outlet temperature (OUTTEMP), discharge pressure (DISCHARGEPR), battery thermal state (BMSTHSYS), and battery state of charge conditions (IBSSOC).",
    whyItMatters: "Understanding which CoE owns a fault pattern helps route diagnostics to the right engineering team. When the Thermal CoE shows frequent error states, it means the thermal management subsystem needs investigation — not just an individual DTC.",
    checkNext: "Ask: 'What are the most frequent error states in the Thermal CoE?' or filter DTC/signal data by the conditions that define the CoE's scope (e.g. OUTTEMP, FANSPD, BMSTHSYS for the Thermal CoE)."
  },
  {
    term: "THERMAL COE",
    category: "concept",
    shortName: "Thermal Center of Excellence",
    definition: "The Thermal CoE is the Center of Excellence responsible for vehicle thermal management fault analysis. It covers all error states and DTC conditions related to: fan speed thresholds (FANSPD), outlet temperature limits (OUTTEMP), discharge pressure (DISCHARGEPR), battery thermal subsystem values (BMSTHSYS), battery state of charge during wake-up cycles (IBSSOC / WAKEUP), and DC link voltage (DCLV). These appear as compound condition labels in the error state column of the dataset (e.g. 'FANSPD=90+OUTTEMP>55', 'IBSSOC<76+WAKEUP=2+DCLV<10').",
    whyItMatters: "Thermal management is critical for EV battery longevity and motor reliability. Frequent Thermal CoE errors — especially IBSSOC, OUTTEMP, or BMSTHSYS combinations — indicate fleet-level thermal stress that may cause premature battery degradation or cooling system failures.",
    checkNext: "Filter error state values containing 'OUTTEMP', 'FANSPD', 'BMSTHSYS', or 'IBSSOC' to see which specific thermal conditions are most prevalent. Correlate with VIN odometer to check if high-mileage vehicles are more affected."
  },
  {
    term: "MULTISIGNAL",
    category: "concept",
    shortName: "Vehicle Signal Investigation Profile",
    definition: "In this project, multisignal refers to the VIN-based signal telemetry investigation flow. It combines raw vehicle signal readings from fctVehicleData with vehicle attributes from DimVin, signal definitions from DImSignal13793, and optional mapping metadata from MappingTable.",
    whyItMatters: "Multisignal is the path used when you want to investigate signal-level behaviour for a vehicle, not just DTC fault events. It gives a wider telemetry view across signal readings and signal reference data.",
    checkNext: "Ask to investigate a VIN with the multisignal family, or query fctVehicleData joined with DImSignal13793 when you need signal names and measured values."
  },
  {
    term: "DTC",
    category: "concept",
    shortName: "Diagnostic Trouble Code",
    definition: "A standardised code generated by an ECU when it detects a fault. Format is typically alphanumeric (e.g. U222F96, P0300).",
    whyItMatters: "DTCs are the primary diagnostic signal in telematics data. High frequency or repeated DTCs on a vehicle are strong indicators of maintenance needs.",
    checkNext: "Ask: which DTC codes are most common? Which ECU is most impacted?"
  },
  {
    term: "VIN",
    category: "concept",
    shortName: "Vehicle Identification Number",
    definition: "A unique 17-character identifier assigned to every vehicle at manufacture.",
    whyItMatters: "VIN is the primary key for vehicle-level analysis. All fault, ECU and transition data links back to a VIN.",
    checkNext: "You can filter any query by VIN, or aggregate across all VINs."
  },
  {
    term: "IS_REPEAT_OCCURRENCE",
    category: "concept",
    definition: "A flag (0 or 1) indicating whether this DTC fault has been seen before on this vehicle.",
    whyItMatters: "Repeat occurrences are a strong signal of unresolved root causes. Vehicles with many repeat occurrences need priority investigation.",
    checkNext: "List vehicles with Is_Repeat_Occurrence = 1 to build a priority list."
  },
  {
    term: "DTC_OCCURRENCE_COUNT",
    category: "concept",
    definition: "The number of times this specific DTC has occurred on this vehicle.",
    whyItMatters: "High occurrence counts indicate chronic faults. Compare across vehicles to identify systemic issues.",
    checkNext: "Average DTC_Occurrence_Count per VIN or per ECU for a fleet health overview."
  },
  {
    term: "TRANSITION",
    category: "concept",
    definition: "A status change event for a specific DTC and ECU on a vehicle, recorded at a point in time with odometer and speed values.",
    whyItMatters: "The transition record is the core event in this dataset. Every status change generates one row.",
    checkNext: "The Transition_DateTime and Transition_DateTime_Odometer give you time and usage context for each event."
  }
];

// ─── Signal / Telemetry Glossary ─────────────────────────────────────────────

export const signalGlossary: GlossaryEntry[] = [
  {
    term: "SIGNALUID",
    category: "concept",
    shortName: "Signal UID",
    definition: "A unique numeric identifier assigned to each distinct vehicle signal parameter in the telemetry system. Every sensor reading published from the vehicle is tagged with a SignalUID.",
    whyItMatters: "SignalUID is the primary key for signal-level analysis. It links raw fctVehicleData readings to their human-readable names and units in the DImSignal13793 dimension table.",
    checkNext: "Join fctVehicleData.SignalUID → DImSignal13793.SignalUID to get the Tracking Name and unit for each signal."
  },
  {
    term: "TRACKING NAME",
    category: "concept",
    shortName: "Signal Label",
    definition: "The human-readable label for a vehicle signal parameter, stored in the DImSignal13793 reference table. Examples include 'Battery Voltage', 'Thermal Management Temp', 'Vehicle Speed CAN'.",
    whyItMatters: "Tracking Name translates raw SignalUIDs into understandable descriptions. It is the main way to search for what a signal represents.",
    checkNext: "Filter DImSignal13793 by Tracking Name using a contains filter (e.g. 'thermal') to find all thermally-related signals."
  },
  {
    term: "PHYSICAL_VALUE",
    category: "concept",
    shortName: "Physical Value / Measured Reading",
    definition: "The actual numeric measurement recorded by the sensor at the time of sampling, stored in fctVehicleData. Units depend on the signal (e.g. °C for temperature, km/h for speed, V for voltage).",
    whyItMatters: "Physical_Value is the core measurement column. Aggregating it (avg, min, max) over time or across VINs reveals fleet-level sensor behaviour.",
    checkNext: "Use aggregate with metric:avg and metricField:Physical_Value grouped by SignalUID to compare signal averages across the fleet."
  },
  {
    term: "FCTVEHICLEDATA",
    category: "concept",
    shortName: "Vehicle Signal Fact Table",
    definition: "The main time-series table in DWIN_AUTO_SILVER storing one row per signal sample: vin, DateTime, SignalUID, Physical_Value. It is the source of all vehicle sensor readings.",
    whyItMatters: "This is where all real-time and historical signal data lives. Every voltage reading, temperature sample, and speed measurement is a row here.",
    checkNext: "Join fctVehicleData with DImSignal13793 on SignalUID to enrich signal readings with labels and units."
  },
  {
    term: "DIMSIGNAL13793",
    category: "concept",
    shortName: "Signal Dimension Table",
    definition: "A reference/dimension table with 13,793 signal definitions. Contains SignalUID and Tracking Name (and possibly unit, group, or category columns) for every known signal parameter.",
    whyItMatters: "It is the dictionary for all signal identifiers. Without it, SignalUIDs are opaque numbers. Use it to discover which signals exist and what they measure.",
    checkNext: "Filter by Tracking Name with a 'contains' search to find signals by keyword (e.g. 'thermal', 'battery', 'speed')."
  },
  {
    term: "DATETIME",
    category: "concept",
    shortName: "Signal Timestamp",
    definition: "The timestamp column in fctVehicleData recording exactly when a signal sample was captured on the vehicle.",
    whyItMatters: "DateTime enables time-series analysis of signal behaviour. Use last_n_days filters or sort by DateTime DESC to find the most recent readings.",
    checkNext: "Use latest operation to find the most recent sample for a given VIN or signal."
  },
  {
    term: "DIMVIN",
    category: "concept",
    shortName: "VIN Dimension Table (Multisignal)",
    definition: "A dimension table in DWIN_AUTO_SILVER that stores vehicle attributes keyed by vin (lowercase). Fields include vehicle model, variant, and other static metadata.",
    whyItMatters: "DimVin enriches signal data with vehicle metadata. It is used in the multisignal investigation profile to add context to raw signal readings.",
    checkNext: "Query DimVin for a specific vin to see the vehicle's model and variant details."
  },
  {
    term: "VARIANTCODE",
    category: "concept",
    shortName: "Vehicle Model Variant",
    definition: "A code identifying the specific model variant of a vehicle (e.g. trim level, powertrain type). Stored in DimVIN and used to group vehicles by model type.",
    whyItMatters: "Grouping or filtering by VariantCode lets you compare fault and signal behaviour across different vehicle models.",
    checkNext: "Aggregate DTC counts or signal averages grouped by VariantCode to find which model variants have the most issues."
  },
  {
    term: "SOFTWAREVERSION",
    category: "concept",
    shortName: "ECU Software Version",
    definition: "The firmware/software version string loaded on the ECU at the time of the fault or DTC event. Stored in fctDTCCode and DimVIN.",
    whyItMatters: "Software version helps correlate faults to specific firmware releases. Clusters of faults on a single version often indicate a software regression.",
    checkNext: "Aggregate fault counts grouped by SoftwareVersion to find which firmware versions have the most reported DTCs."
  },
  {
    term: "THERMAL",
    category: "concept",
    shortName: "Thermal Signal",
    definition: "A signal parameter related to temperature measurement or thermal management in the vehicle. In DImSignal13793, thermal signals have 'thermal' or 'temp' in their Tracking Name (e.g. 'Thermal Management Temp', 'Battery Thermal State').",
    whyItMatters: "Thermal signals are critical for battery health, motor cooling, and cabin climate in EVs. Anomalies in thermal data often precede component failures.",
    checkNext: "Filter DImSignal13793 where Tracking Name contains 'thermal' to list all thermally-related signal UIDs, then join with fctVehicleData to see readings."
  },
  {
    term: "ODOMETER_KM",
    category: "concept",
    shortName: "Vehicle Odometer (km)",
    definition: "The total distance the vehicle has travelled at the point a DTC event was recorded, in kilometres. Stored as Odometer_KM in fctDTCCode.",
    whyItMatters: "Odometer at fault time helps identify mileage-correlated failure patterns, such as components that degrade after a specific usage threshold.",
    checkNext: "Filter fctDTCCode with odometer > X km to find vehicles that developed faults only after high usage."
  }
];

// ─── Combined lookup ──────────────────────────────────────────────────────────

const allEntries: GlossaryEntry[] = [
  ...ecuGlossary,
  ...statusGlossary,
  ...transitionGlossary,
  ...conceptGlossary,
  ...signalGlossary
];

function normalizeGlossaryMatchSource(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function includesNormalizedPhrase(haystack: string, needle: string): boolean {
  if (!haystack || !needle) {
    return false;
  }

  const paddedHaystack = ` ${haystack} `;
  const paddedNeedle = ` ${needle} `;
  return paddedHaystack.includes(paddedNeedle);
}

function pushUniqueGlossaryEntry(entries: GlossaryEntry[], entry: GlossaryEntry | null): void {
  if (!entry) {
    return;
  }

  if (!entries.some((existing) => existing.term === entry.term)) {
    entries.push(entry);
  }
}

/**
 * Synonym map — maps common user phrases to canonical glossary term keys.
 * Keys are lowercased for matching. Values must match GlossaryEntry.term exactly.
 */
const SYNONYMS: Record<string, string> = {
  // CoE / fleet groupings
  "coe":                        "COE",
  "center of excellence":       "COE",
  "centre of excellence":       "COE",
  "category of error":          "COE",
  "coordination of errors":     "COE",
  "what is coe":                "COE",
  "what does coe mean":         "COE",
  "thermal coe":                "THERMAL COE",
  "thermal center of excellence": "THERMAL COE",
  "thermal centre of excellence": "THERMAL COE",
  "thermal category of error":  "THERMAL COE",
  "thermal errors":             "THERMAL COE",
  "multisignal":                "MULTISIGNAL",
  "multi signal":              "MULTISIGNAL",
  "multisignal profile":       "MULTISIGNAL",
  "signal investigation":      "MULTISIGNAL",
  "signal telemetry profile":  "MULTISIGNAL",
  // Signal concepts
  "signal uid":          "SIGNALUID",
  "signal id":           "SIGNALUID",
  "signaluid":           "SIGNALUID",
  "signal identifier":   "SIGNALUID",
  "tracking name":       "TRACKING NAME",
  "signal label":        "TRACKING NAME",
  "signal name":         "TRACKING NAME",
  "signal description":  "TRACKING NAME",
  "physical value":      "PHYSICAL_VALUE",
  "measured value":      "PHYSICAL_VALUE",
  "sensor value":        "PHYSICAL_VALUE",
  "sensor reading":      "PHYSICAL_VALUE",
  "signal value":        "PHYSICAL_VALUE",
  "reading":             "PHYSICAL_VALUE",
  "thermal":             "THERMAL",
  "temperature signal":  "THERMAL",
  "thermal signal":      "THERMAL",
  "heat signal":         "THERMAL",
  "fctvehicledata":      "FCTVEHICLEDATA",
  "vehicle signal table":"FCTVEHICLEDATA",
  "signal data":         "FCTVEHICLEDATA",
  "dimsignal":           "DIMSIGNAL13793",
  "dimsignal13793":      "DIMSIGNAL13793",
  "signal reference":    "DIMSIGNAL13793",
  "signal dimension":    "DIMSIGNAL13793",
  "signal table":        "DIMSIGNAL13793",
  "dimvin":              "DIMVIN",
  "vin dimension":       "DIMVIN",
  "vehicle dimension":   "DIMVIN",
  // DTC/vehicle concepts
  "diagnostic trouble code": "DTC",
  "fault code":          "DTC",
  "error code":          "DTC",
  "trouble code":        "DTC",
  "issue code":          "DTC",
  "vehicle id":          "VIN",
  "vehicle number":      "VIN",
  "chassis number":      "VIN",
  "repeat occurrence":   "IS_REPEAT_OCCURRENCE",
  "repeated fault":      "IS_REPEAT_OCCURRENCE",
  "recurring fault":     "IS_REPEAT_OCCURRENCE",
  "occurrence count":    "DTC_OCCURRENCE_COUNT",
  "fault count":         "DTC_OCCURRENCE_COUNT",
  "variant":             "VARIANTCODE",
  "model variant":       "VARIANTCODE",
  "vehicle model":       "VARIANTCODE",
  "software version":    "SOFTWAREVERSION",
  "firmware version":    "SOFTWAREVERSION",
  "sw version":          "SOFTWAREVERSION",
  "odometer":            "ODOMETER_KM",
  "mileage":             "ODOMETER_KM",
  "km":                  "ODOMETER_KM",
  "distance":            "ODOMETER_KM",
};

/**
 * Look up a glossary entry by exact term, synonym, or fuzzy match.
 * Returns null if not found.
 */
export function lookupGlossary(term: string): GlossaryEntry | null {
  const normalized = term.trim().toUpperCase();
  const synonymResolved = SYNONYMS[term.trim().toLowerCase()];

  return (
    // 1. Exact match
    allEntries.find((e) => e.term.toUpperCase() === normalized) ??
    // 2. Synonym map match
    (synonymResolved ? allEntries.find((e) => e.term.toUpperCase() === synonymResolved.toUpperCase()) : null) ??
    // 3. Fuzzy: term contains entry or entry contains term
    allEntries.find((e) => e.term.toUpperCase().includes(normalized) || normalized.includes(e.term.toUpperCase())) ??
    // 4. shortName match
    allEntries.find((e) => e.shortName?.toUpperCase().includes(normalized)) ??
    null
  );
}

/**
 * Look up multiple comma-separated terms.
 * Returns matched entries only.
 */
export function lookupMultipleGlossary(termsCsv: string): GlossaryEntry[] {
  const terms = termsCsv.split(",").map((t) => t.trim()).filter(Boolean);
  return terms
    .map((t) => lookupGlossary(t))
    .filter((e): e is GlossaryEntry => e !== null);
}

/**
 * Find glossary entries relevant to a free-form question without sending the full glossary.
 * Matches exact terms, short names, and known synonyms contained in the question text.
 */
export function findRelevantGlossaryEntries(text: string, maxEntries = 6): GlossaryEntry[] {
  const normalizedText = normalizeGlossaryMatchSource(text);
  if (!normalizedText) {
    return [];
  }

  const matches: GlossaryEntry[] = [];
  pushUniqueGlossaryEntry(matches, lookupGlossary(text));

  for (const [synonym, canonicalTerm] of Object.entries(SYNONYMS)) {
    if (includesNormalizedPhrase(normalizedText, normalizeGlossaryMatchSource(synonym))) {
      pushUniqueGlossaryEntry(matches, lookupGlossary(canonicalTerm));
      if (matches.length >= maxEntries) {
        return matches.slice(0, maxEntries);
      }
    }
  }

  for (const entry of allEntries) {
    const matchCandidates = [entry.term, entry.shortName].filter((candidate): candidate is string => Boolean(candidate));
    if (matchCandidates.some((candidate) => includesNormalizedPhrase(normalizedText, normalizeGlossaryMatchSource(candidate)))) {
      pushUniqueGlossaryEntry(matches, entry);
      if (matches.length >= maxEntries) {
        return matches.slice(0, maxEntries);
      }
    }
  }

  return matches.slice(0, maxEntries);
}

/**
 * Format a single glossary entry as a readable string for the LLM composer.
 */
export function formatGlossaryEntry(entry: GlossaryEntry): string {
  const parts = [
    `**${entry.term}**${entry.shortName ? ` (${entry.shortName})` : ""}`,
    entry.definition,
    `Why it matters: ${entry.whyItMatters}`
  ];
  if (entry.checkNext) {
    parts.push(`What to check next: ${entry.checkNext}`);
  }
  return parts.join(" | ");
}

/**
 * Format multiple glossary entries as a bullet list for the LLM.
 */
export function formatGlossaryEntries(entries: GlossaryEntry[]): string {
  return entries.map((e) => `• ${formatGlossaryEntry(e)}`).join("\n");
}
