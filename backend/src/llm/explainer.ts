import type { AnalyticsResult } from "../types/query";

// ─── helpers ──────────────────────────────────────────────────────────────────

function fmt(v: unknown): string {
  if (v == null) return "—";
  const n = Number(v);
  if (!Number.isNaN(n) && String(v).trim() !== "") {
    return n.toLocaleString("en-US");
  }
  return String(v);
}

function topRows(rows: Array<Record<string, unknown>> | undefined, n: number): Array<Record<string, unknown>> {
  return (rows ?? []).slice(0, n);
}

// ─── Rich fallback explainers (used when LLM composer is unavailable) ─────────

interface TransitionCountExplanationInput {
  totalVins: number;
  fromStatus: string;
  toStatus: string;
  isStub: boolean;
}

export function explainTransitionCount(input: TransitionCountExplanationInput): string {
  const count = fmt(input.totalVins);
  const base = `${count} unique vehicle${input.totalVins === 1 ? "" : "s"} transitioned from ${input.fromStatus} to ${input.toStatus}.`;
  return input.isStub ? `${base} (prototype stub mode — connect to ClickHouse for live data)` : base;
}

export function explainFromResult(result: AnalyticsResult): string {
  switch (result.operation) {
    case "count": {
      const n = result.summary?.totalVehicles ?? result.summary?.totalRows ?? result.summary?.totalEntities ?? 0;
      const label =
        result.subject === "vehicles" ? "unique vehicle" :
        result.subject === "dtc_codes" ? "distinct DTC code" :
        result.subject === "ecus" ? "distinct ECU" : "record";
      return `Found ${fmt(n)} ${label}${Number(n) === 1 ? "" : "s"} matching your query.`;
    }

    case "list": {
      const total = result.summary?.totalVehicles ?? result.summary?.totalVins ?? 0;
      const shown = (result.rows ?? []).length;
      const vins = topRows(result.rows, 5).map((r) => String(r.VIN ?? "")).filter(Boolean);
      const vinList = vins.length ? `\nFirst ${vins.length}: ${vins.join(", ")}${shown > vins.length ? "…" : ""}` : "";
      return `Found ${fmt(total)} matching vehicle${Number(total) === 1 ? "" : "s"}. Showing ${shown}.${vinList}`;
    }

    case "top": {
      const dim = result.subject === "dtc_codes" ? "DTCCode" : "ECU";
      const rows = result.rows ?? [];
      if (!rows.length) return "No results found for that query.";
      const first = rows[0];
      const topLine = `Top ${dim}: ${fmt(first[dim])} — ${fmt(first.affectedVehicles)} vehicle${Number(first.affectedVehicles) === 1 ? "" : "s"}, ${fmt(first.totalEvents)} event${Number(first.totalEvents) === 1 ? "" : "s"}.`;
      const rest = rows.slice(1, 3).map((r, i) => `${i + 2}. ${fmt(r[dim])}: ${fmt(r.affectedVehicles)} vehicles`).join("  ");
      return `${topLine}${rest ? `  ${rest}` : ""}  (${rows.length} groups total)`;
    }

    case "aggregate": {
      const groupBy = String(result.summary?.groupBy ?? "group");
      const metric = String(result.summary?.metricAlias ?? result.summary?.metric ?? "value");
      const rows = result.rows ?? [];
      if (!rows.length) return "No results found for that query.";
      const outlierGroup = result.summary?.outlierGroup;
      const outlierMetricValue = result.summary?.outlierMetricValue;
      const averageMetricValue = result.summary?.averageMetricValue;
      const outlierRatio = result.summary?.outlierRatio;

      if (outlierGroup && outlierMetricValue != null && averageMetricValue != null && outlierRatio != null) {
        return `${groupBy} ${fmt(outlierGroup)} stands out with ${fmt(outlierMetricValue)} ${metric} — about ${fmt(outlierRatio)}x the average of ${fmt(averageMetricValue)}.`;
      }

      const lines = topRows(rows, 3)
        .map((r, i) => `${i + 1}. ${fmt(r[groupBy])}: ${fmt(r.metricValue)}`)
        .join("  ");
      return `${metric} by ${groupBy} — ${rows.length} groups.  ${lines}`;
    }

    case "latest": {
      const row = result.rows?.[0];
      if (!row) return "No records found.";
      const vin = row.VIN ? `VIN ${fmt(row.VIN)}` : "record";
      const ts = row.Transition_DateTime ?? row.event_time ?? row.created_at;
      return `Latest ${vin}: ${ts ? `recorded at ${fmt(ts)}` : "found"}.${row.From_Status ? `  Status: ${fmt(row.From_Status)} → ${fmt(row.To_Status ?? "")}` : ""}${row.DTCCode ? `  DTC: ${fmt(row.DTCCode)}` : ""}${row.ECU ? `  ECU: ${fmt(row.ECU)}` : ""}`;
    }

    case "details": {
      const rows = result.rows ?? [];
      if (!rows.length) return "No records found for that vehicle.";
      const row = rows[0];
      const vin = row.VIN ? `VIN ${fmt(row.VIN)}` : "record";
      return `${rows.length} record${rows.length === 1 ? "" : "s"} for ${vin}. Most recent: ${row.DTCCode ? `DTC ${fmt(row.DTCCode)}` : ""}${row.ECU ? ` — ECU ${fmt(row.ECU)}` : ""}${row.From_Status ? ` — ${fmt(row.From_Status)} → ${fmt(row.To_Status ?? "")}` : ""}.`;
    }

    case "schema": {
      const cols = result.columns ?? [];
      if (!cols.length) return "No columns found.";
      const list = cols.slice(0, 10).join(", ");
      return `Dataset has ${cols.length} column${cols.length === 1 ? "" : "s"}: ${list}${cols.length > 10 ? " …" : ""}.`;
    }

    case "sample": {
      const rows = result.rows ?? [];
      const cols = result.columns ?? [];
      if (!rows.length) return "No records found.";
      return `Showing ${rows.length} sample record${rows.length === 1 ? "" : "s"} with ${cols.length} column${cols.length === 1 ? "" : "s"}: ${cols.slice(0, 6).join(", ")}${cols.length > 6 ? " …" : ""}.`;
    }

    case "define": {
      const term = String(result.rows?.[0]?.term ?? "the requested term");
      return `"${term}" is a fleet telemetry status or transition value. Check the domain glossary or ask "what does ${term} mean?" for a detailed explanation.`;
    }

    case "explain": {
      return [
        "Here's what I can help you with:",
        "• Count — 'How many vehicles are in FAULT status?'",
        "• Top N — 'Which DTC codes affect the most vehicles?'",
        "• Aggregate — 'Average odometer per ECU'",
        "• Latest — 'Show the most recent transition record'",
        "• List — 'List all vehicles with odometer > 5000 km'",
        "• Details — 'Show details for VIN MA1VP271BR6K81724'",
        "• Schema — 'What columns are in the dataset?'",
        "• Define — 'What does HEALED mean?' or 'What is HISTORY → END_OF_DATA?'",
        "Just ask in plain English and I'll handle the rest."
      ].join("\n");
    }

    default:
      return "Query completed. See the data table for full results.";
  }
}

// ─── Legacy thin explainers (kept for backward compat) ────────────────────────

export function explainSemanticCount(tableName: string, totalRows: number, isStub: boolean): string {
  return `${tableName} contains ${fmt(totalRows)} row${totalRows === 1 ? "" : "s"}${isStub ? " (stub mode)" : ""}.`;
}

export function explainSemanticColumns(tableName: string, columnCount: number): string {
  return `${tableName} exposes ${columnCount} columns in the approved schema.`;
}

export function explainSemanticSample(tableName: string, rowCount: number, isStub: boolean): string {
  return `Showing ${rowCount} sample row${rowCount === 1 ? "" : "s"} from ${tableName}${isStub ? " (stub mode)" : ""}.`;
}

export function explainVinList(rowCount: number, totalRows?: number): string {
  return typeof totalRows === "number"
    ? `Found ${fmt(totalRows)} matching vehicle${totalRows === 1 ? "" : "s"}. Showing first ${rowCount}.`
    : `Showing ${rowCount} matching vehicle${rowCount === 1 ? "" : "s"}.`;
}

export function explainLatestVin(): string {
  return "Here is the most recent matching record.";
}

export function explainVinDetails(vin: string, rowCount: number): string {
  return `Showing ${rowCount} recent record${rowCount === 1 ? "" : "s"} for VIN ${vin}.`;
}

export function explainTopDtcCodes(rowCount: number): string {
  return `Here are the top ${rowCount} DTC codes ranked by affected vehicles.`;
}

export function explainTopEcus(rowCount: number): string {
  return `Here are the top ${rowCount} ECUs ranked by affected vehicles.`;
}

export function explainRepeatedVehicles(rowCount: number): string {
  return `Found ${rowCount} vehicle${rowCount === 1 ? "" : "s"} with repeated DTC occurrences.`;
}

export function explainDashboardHint(): string {
  return "Open the dashboard for full record-level drill-down and filtering.";
}

export function explainAggregate(groupBy: string, metric: string, rowCount: number): string {
  return `${metric} by ${groupBy} — ${rowCount} group${rowCount === 1 ? "" : "s"} returned.`;
}
