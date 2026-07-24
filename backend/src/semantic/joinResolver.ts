/**
 * Join Resolver — deterministically resolves the minimal set of approved
 * table joins needed to satisfy a semantic query plan.
 *
 * Rules:
 *  1. Always checks JOIN_OVERRIDES first (explicit approved relationships).
 *  2. Falls back to canonical key matching for tables that share a business key.
 *  3. Never invents join conditions — if no approved path exists, the join is rejected.
 *  4. Returns an ordered list of JoinSpec objects ready for the SQL builder.
 *
 * Security:
 *  - Only tables in the caller's allowedTables list can appear in joins.
 *  - The base table is always the domain's primary fact table.
 *  - Reference/dimension tables are added only when a field they uniquely
 *    provide is needed by the query plan.
 */

import {
  TABLE_REGISTRY,
  JOIN_OVERRIDES,
  findJoinOverride,
  type TableMeta,
  type CanonicalKey,
} from "./tableRegistry";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface JoinSpec {
  table: string;
  alias: string;
  joinType: "INNER" | "LEFT";
  /** Condition written with safe quoted identifiers, e.g. `f`.`VIN` = `d`.`VIN` */
  onCondition: string;
  /** Source of this join decision for observability logging */
  via: "override" | "canonical_key";
}

export interface ResolvedJoinPlan {
  /** Base table — always the primary fact for the domain */
  baseTable: string;
  /** Alias for the base table, e.g. "f" */
  baseAlias: string;
  /** Ordered list of additional joins */
  joins: JoinSpec[];
  /** All table aliases available for column reference (base + joined) */
  tableAliases: Record<string, string>;
  /** Warnings for tables that were needed but could not be joined */
  warnings: string[];
}

// ─── Alias generator ──────────────────────────────────────────────────────────

const ALIAS_MAP: Record<string, string> = {
  fctDTCCode:     "f",
  DimVIN:         "dv",
  DimDTCCode:     "dd",
  fctVehicleData: "v",
  DImSignal13793: "s",
  DimVin:         "dimv",
  MappingTable:   "m",
};

function getAlias(tableName: string, used: Set<string>): string {
  const preferred = ALIAS_MAP[tableName];
  if (preferred && !used.has(preferred)) {
    used.add(preferred);
    return preferred;
  }
  // Generate fallback alias from first letters
  const fallback = tableName.replace(/[^A-Za-z]/g, "").slice(0, 3).toLowerCase();
  let candidate = fallback;
  let i = 1;
  while (used.has(candidate)) {
    candidate = `${fallback}${i++}`;
  }
  used.add(candidate);
  return candidate;
}

function q(name: string): string {
  return `\`${name}\``;
}

// ─── Join resolver ────────────────────────────────────────────────────────────

/**
 * Resolve which tables need to be joined to answer a query that requires
 * fields from the given requiredTables list.
 *
 * @param baseTable      Primary fact table (already approved and domain-matched)
 * @param requiredTables Additional tables whose fields are needed by the plan
 * @param allowedTables  Tables approved for this actor
 */
export function resolveJoinPlan(
  baseTable: string,
  requiredTables: string[],
  allowedTables: string[]
): ResolvedJoinPlan {
  const warnings: string[] = [];
  const usedAliases = new Set<string>();
  const tableAliases: Record<string, string> = {};

  const baseAlias = getAlias(baseTable, usedAliases);
  tableAliases[baseTable] = baseAlias;

  const joins: JoinSpec[] = [];

  for (const targetTable of requiredTables) {
    if (targetTable === baseTable) continue;

    // Security: reject tables not in the actor's allowed list
    if (!allowedTables.includes(targetTable)) {
      warnings.push(`Table '${targetTable}' is not in the approved table list — join skipped.`);
      continue;
    }

    const targetMeta = TABLE_REGISTRY[targetTable];
    if (!targetMeta) {
      warnings.push(`Table '${targetTable}' is not registered in the semantic registry — join skipped.`);
      continue;
    }

    const targetAlias = getAlias(targetTable, usedAliases);
    tableAliases[targetTable] = targetAlias;

    // 1. Check explicit override first
    const override = findJoinOverride(baseTable, targetTable);
    if (override) {
      const [srcCol, tgtCol] = override.sourceTable === baseTable
        ? [override.sourceColumn, override.targetColumn]
        : [override.targetColumn, override.sourceColumn];

      joins.push({
        table: targetTable,
        alias: targetAlias,
        joinType: override.joinType,
        onCondition: `${q(baseAlias)}.${q(srcCol)} = ${q(targetAlias)}.${q(tgtCol)}`,
        via: "override",
      });
      continue;
    }

    // 2. Auto-detect via canonical key
    const baseMeta = TABLE_REGISTRY[baseTable];
    if (!baseMeta) {
      warnings.push(`Base table '${baseTable}' not in registry — cannot auto-detect join to '${targetTable}'.`);
      continue;
    }

    const sharedKey = baseMeta.businessKeys.find((k) => targetMeta.businessKeys.includes(k)) as CanonicalKey | undefined;
    if (!sharedKey) {
      warnings.push(`No approved join path between '${baseTable}' and '${targetTable}' — join skipped.`);
      continue;
    }

    const srcColName = baseMeta.physicalKeyMap[sharedKey];
    const tgtColName = targetMeta.physicalKeyMap[sharedKey];

    if (!srcColName || !tgtColName) {
      warnings.push(
        `Canonical key '${sharedKey}' shared between '${baseTable}' and '${targetTable}' but physical column not mapped — join skipped.`
      );
      continue;
    }

    joins.push({
      table: targetTable,
      alias: targetAlias,
      joinType: "LEFT",
      onCondition: `${q(baseAlias)}.${q(srcColName)} = ${q(targetAlias)}.${q(tgtColName)}`,
      via: "canonical_key",
    });
  }

  return { baseTable, baseAlias, joins, tableAliases, warnings };
}

/**
 * Given a set of required canonical keys + a base fact table, find which
 * additional dimension/reference tables are needed to resolve those keys.
 *
 * Example: base=fctDTCCode, needed keys=[variant] → needs DimVIN
 *          base=fctVehicleData, needed keys=[signal label] → needs DImSignal13793
 */
export function findRequiredTablesForKeys(
  baseTable: string,
  neededKeys: CanonicalKey[],
  allowedTables: string[]
): string[] {
  const baseMeta = TABLE_REGISTRY[baseTable];
  if (!baseMeta) return [];

  // Keys already in base table — no join needed
  const alreadyCovered = new Set(baseMeta.businessKeys);
  const missing = neededKeys.filter((k) => !alreadyCovered.has(k));

  if (missing.length === 0) return [];

  const needed = new Set<string>();

  for (const key of missing) {
    // Find smallest/most specific table that provides this key
    // Prefer dimension > reference > bridge (avoid adding another fact)
    const candidates = allowedTables
      .filter((t) => t !== baseTable && TABLE_REGISTRY[t]?.businessKeys.includes(key))
      .sort((a, b) => {
        const roleOrder: Record<string, number> = { dimension: 0, reference: 1, bridge: 2, gold: 3, fact: 4 };
        return (roleOrder[TABLE_REGISTRY[a]?.role ?? ""] ?? 5) - (roleOrder[TABLE_REGISTRY[b]?.role ?? ""] ?? 5);
      });

    if (candidates[0]) {
      needed.add(candidates[0]);
    }
  }

  return Array.from(needed);
}

/**
 * Build join SQL fragment from a resolved plan.
 * Returns a string like:
 *   LEFT JOIN `DimVIN` AS `dv` ON `f`.`VIN` = `dv`.`VIN`
 *   LEFT JOIN `DimDTCCode` AS `dd` ON `f`.`dtcCode` = `dd`.`dtcCode`
 */
export function buildJoinSql(plan: ResolvedJoinPlan): string {
  return plan.joins
    .map((j) => `${j.joinType} JOIN \`${j.table}\` AS ${q(j.alias)} ON ${j.onCondition}`)
    .join("\n");
}
