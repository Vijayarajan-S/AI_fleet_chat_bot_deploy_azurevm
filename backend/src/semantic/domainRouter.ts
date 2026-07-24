/**
 * Domain Router — classifies a user question into a data domain before any
 * join logic or SQL generation runs.
 *
 * Domains:
 *   dtc        — DTC fault events, ECU faults, status transitions, odometer
 *   signal     — Vehicle sensor signals, tracking names, physical values
 *   vehicle    — Vehicle identity, variant, software version (profile-only questions)
 *   cross      — Questions that clearly need data from more than one domain
 *   unknown    — Cannot be classified; will go to LLM planner for clarification
 *
 * The router uses keyword matching + canonical key hints from the planner.
 * For cross-domain questions it identifies WHICH domains are involved so the
 * join resolver can pick base table + required joins in the right order.
 */

import type { CanonicalKey } from "./tableRegistry";

export type DataDomain = "dtc" | "signal" | "vehicle" | "cross" | "unknown";

export interface DomainClassification {
  primary: DataDomain;
  /** Secondary domains involved — non-empty only for cross-domain */
  secondary: DataDomain[];
  /** Confidence score 0–1 */
  confidence: number;
  /** Canonical keys detected in the question */
  detectedKeys: CanonicalKey[];
  /** Reason for classification — useful for observability logging */
  reason: string;
}

// ─── Keyword signal maps ──────────────────────────────────────────────────────

const DTC_SIGNALS = [
  /\bdtc\b/i, /\bfault\b/i, /\berror\s*code\b/i, /\btrouble\s*code\b/i,
  /\bdiagnostic\b/i, /\bdtccode\b/i, /\bdtcstatus\b/i, /\bhealed\b/i,
  /\bend.of.data\b/i, /\bfctdtccode\b/i, /\bodometer\b/i, /\bmileage\b/i,
  /\btransition\b/i, /\bfrom.status\b/i, /\bto.status\b/i, /\bstatus\b/i,
  /\boccurrence\b/i, /\brepeat\b/i, /\bpending\b/i, /\bfault\s*event\b/i,
  /\becu\b/i, /\belectronic\s*control\b/i, /\bcontrol\s*module\b/i,
  /\bsoftware\s*version\b/i, /\bfirmware\b/i,
];

const SIGNAL_SIGNALS = [
  /\bsignal\b/i, /\bsensor\b/i, /\bphysical.value\b/i, /\btracking.name\b/i,
  /\bsignal.uid\b/i, /\bsignaluid\b/i, /\bfctvehicledata\b/i,
  /\bthermal\b/i, /\btemperature\b/i, /\bbattery\b/i, /\bvoltage\b/i,
  /\bspeed\s*signal\b/i, /\bsensor\s*reading\b/i, /\bmeasured.value\b/i,
  /\bdimsignal\b/i, /\b13793\b/i, /\breadings?\b/i,
];

const VEHICLE_SIGNALS = [
  /\bvariant\b/i, /\bvariantcode\b/i, /\bmodel\b/i, /\bvehicle\s*profile\b/i,
  /\bdimvin\b/i, /\bdimvehicle\b/i, /\bvehicle\s*attribute\b/i,
];

// Keys that are not domain-specific (present in both DTC and signal domains)
const NEUTRAL_SIGNALS = [
  /\bvin\b/i, /\bvehicle\b/i, /\bcount\b/i, /\bhow\s*many\b/i,
  /\blist\b/i, /\bshow\b/i, /\blatest\b/i, /\btop\b/i,
];

// ─── Canonical key detection ──────────────────────────────────────────────────

const KEY_PATTERNS: Array<{ keys: CanonicalKey[]; pattern: RegExp }> = [
  { keys: ["vehicle"],   pattern: /\bvin\b|\bvehicle\b|\bchassis\b/i },
  { keys: ["dtc"],       pattern: /\bdtc\b|\bfault.code\b|\berror.code\b|\btrouble.code\b/i },
  { keys: ["ecu"],       pattern: /\becu\b|\bcontrol.unit\b|\bmodule\b/i },
  { keys: ["signal"],    pattern: /\bsignal\b|\bsignaluid\b|\bsignal.uid\b|\btracking.name\b/i },
  { keys: ["tenant"],    pattern: /\btenant\b/i },
  { keys: ["variant"],   pattern: /\bvariant\b|\bvariantcode\b|\bmodel.variant\b/i },
  { keys: ["software"],  pattern: /\bsoftware.version\b|\bfirmware\b|\bsw.version\b/i },
  { keys: ["timestamp"], pattern: /\btime\b|\bdate\b|\btimestamp\b|\brecent\b|\blatest\b|\blast\s+\d/i },
];

function detectCanonicalKeys(message: string): CanonicalKey[] {
  const detected = new Set<CanonicalKey>();
  for (const { keys, pattern } of KEY_PATTERNS) {
    if (pattern.test(message)) {
      keys.forEach((k) => detected.add(k));
    }
  }
  return Array.from(detected);
}

// ─── Score calculator ─────────────────────────────────────────────────────────

function score(message: string, patterns: RegExp[]): number {
  return patterns.filter((p) => p.test(message)).length;
}

// ─── Main classifier ──────────────────────────────────────────────────────────

export function classifyDomain(message: string): DomainClassification {
  const detectedKeys = detectCanonicalKeys(message);
  const dtcScore    = score(message, DTC_SIGNALS);
  const signalScore = score(message, SIGNAL_SIGNALS);
  const vehicleScore = score(message, VEHICLE_SIGNALS);
  const neutralScore = score(message, NEUTRAL_SIGNALS);

  // Strong cross-domain: explicit signals from both DTC and signal domains
  if (dtcScore >= 2 && signalScore >= 2) {
    return {
      primary: "cross",
      secondary: ["dtc", "signal"],
      confidence: 0.85,
      detectedKeys,
      reason: `Cross-domain: dtcScore=${dtcScore}, signalScore=${signalScore}`,
    };
  }

  // Weak cross-domain: one from each
  if (dtcScore >= 1 && signalScore >= 1) {
    return {
      primary: "cross",
      secondary: ["dtc", "signal"],
      confidence: 0.65,
      detectedKeys,
      reason: `Possible cross-domain: dtcScore=${dtcScore}, signalScore=${signalScore}`,
    };
  }

  if (dtcScore >= 2) {
    return {
      primary: "dtc",
      secondary: [],
      confidence: Math.min(0.5 + dtcScore * 0.08, 0.99),
      detectedKeys,
      reason: `DTC domain: dtcScore=${dtcScore}`,
    };
  }

  if (signalScore >= 2) {
    return {
      primary: "signal",
      secondary: [],
      confidence: Math.min(0.5 + signalScore * 0.08, 0.99),
      detectedKeys,
      reason: `Signal domain: signalScore=${signalScore}`,
    };
  }

  if (dtcScore === 1 && signalScore === 0) {
    return {
      primary: "dtc",
      secondary: [],
      confidence: 0.55,
      detectedKeys,
      reason: `Likely DTC: dtcScore=1, no signal keywords`,
    };
  }

  if (signalScore === 1 && dtcScore === 0) {
    return {
      primary: "signal",
      secondary: [],
      confidence: 0.55,
      detectedKeys,
      reason: `Likely signal: signalScore=1, no DTC keywords`,
    };
  }

  if (vehicleScore >= 1 && dtcScore === 0 && signalScore === 0) {
    return {
      primary: "vehicle",
      secondary: [],
      confidence: 0.6,
      detectedKeys,
      reason: `Vehicle profile question: vehicleScore=${vehicleScore}`,
    };
  }

  // Neutral keyword only — default to DTC as primary domain for this fleet platform
  if (neutralScore >= 1) {
    return {
      primary: "dtc",
      secondary: [],
      confidence: 0.4,
      detectedKeys,
      reason: `Neutral keywords only, defaulting to DTC domain`,
    };
  }

  return {
    primary: "unknown",
    secondary: [],
    confidence: 0.0,
    detectedKeys,
    reason: "No domain signals detected",
  };
}

/**
 * Pick the best base fact table for a domain + allowed tables combination.
 * Returns the first fact table in the allowed list that matches the domain.
 * Falls back to the first allowed table.
 */
export function pickBaseFact(
  domain: DataDomain,
  allowedTables: string[],
  registry: Record<string, { role: string; domain: string }>
): string | null {
  // Prefer domain-matching fact tables
  const domainFact = allowedTables.find((t) => {
    const m = registry[t];
    return m?.role === "fact" && m?.domain === domain;
  });
  if (domainFact) return domainFact;

  // Fall back to any fact table in allowed list
  const anyFact = allowedTables.find((t) => registry[t]?.role === "fact");
  if (anyFact) return anyFact;

  return allowedTables[0] ?? null;
}
