import { env } from "../config/env";
import { queryJsonRows, queryJsonRowsInDb } from "./clickhouse";
import type { SchemaColumn, SchemaTable } from "../types/query";

const stubColumns: SchemaColumn[] = [
  { name: "VIN", type: "String" },
  { name: "From_Status", type: "String" },
  { name: "To_Status", type: "String" },
  { name: "event_time", type: "DateTime" }
];

let cachedCatalog: { expiresAt: number; tables: SchemaTable[] } | null = null;

function buildStubCatalog(allowedTables: string[]): SchemaTable[] {
  return allowedTables.map((tableName) => ({
    name: tableName,
    columns: stubColumns
  }));
}

/** Invalidate the schema cache — call this when a schema change is detected. */
export function invalidateSchemaCatalogCache(): void {
  cachedCatalog = null;
}

/** Returns current cache status for health/debug endpoints. */
export function getSchemaCacheStatus(): {
  hasCache: boolean;
  lastRefreshedAt: string | null;
  expiresAt: string | null;
  ageSeconds: number | null;
  tableCount: number;
} {
  if (!cachedCatalog) {
    return { hasCache: false, lastRefreshedAt: null, expiresAt: null, ageSeconds: null, tableCount: 0 };
  }
  const refreshedTs = cachedCatalog.expiresAt - env.CLICKHOUSE_SCHEMA_CACHE_TTL_MS;
  return {
    hasCache: true,
    lastRefreshedAt: new Date(refreshedTs).toISOString(),
    expiresAt: new Date(cachedCatalog.expiresAt).toISOString(),
    ageSeconds: Math.floor((Date.now() - refreshedTs) / 1000),
    tableCount: cachedCatalog.tables.length
  };
}

async function fetchColumnsFromDb(db: string, shortTableNames: string[]): Promise<SchemaTable[]> {
  if (shortTableNames.length === 0) return [];
  const rows = await queryJsonRowsInDb<{ table: string; name: string; type: string }>(
    db,
    `SELECT table, name, type FROM system.columns WHERE database = {database:String} ORDER BY table, position`,
    { database: db }
  );

  const byTable = new Map<string, SchemaColumn[]>();
  for (const row of rows) {
    if (!shortTableNames.includes(row.table)) continue;
    const cols = byTable.get(row.table) ?? [];
    cols.push({ name: row.name, type: row.type });
    byTable.set(row.table, cols);
  }

  return Array.from(byTable.entries()).map(([name, columns]) => ({ name, columns }));
}

export async function getApprovedSchemaCatalog(allowedTables: string[], forceRefresh = false): Promise<SchemaTable[]> {
  if (allowedTables.length === 0) {
    return [];
  }

  if (env.ANALYTICS_MODE === "stub") {
    return buildStubCatalog(allowedTables);
  }

  if (!forceRefresh && cachedCatalog && cachedCatalog.expiresAt > Date.now()) {
    return cachedCatalog.tables.filter((table) => allowedTables.includes(table.name));
  }

  // Separate tables by database: tables prefixed with gold db name go to gold client
  const goldDb = env.CLICKHOUSE_GOLD_DATABASE;
  const silverDb = env.CLICKHOUSE_DATABASE;

  type DbBucket = { db: string; shortNames: string[]; prefix: string };
  const buckets: DbBucket[] = [
    { db: silverDb, shortNames: [], prefix: "" },
    ...(goldDb ? [{ db: goldDb, shortNames: [], prefix: `${goldDb}.` }] : [])
  ];

  for (const tableName of allowedTables) {
    if (goldDb && tableName.startsWith(`${goldDb}.`)) {
      buckets[1].shortNames.push(tableName.slice(`${goldDb}.`.length));
    } else {
      buckets[0].shortNames.push(tableName);
    }
  }

  const allSections = await Promise.all(
    buckets.map(async (bucket) => {
      const tables = await fetchColumnsFromDb(bucket.db, bucket.shortNames);
      // Re-qualify table names for gold db so callers can distinguish them
      return tables.map((t) => ({
        name: bucket.prefix ? `${bucket.prefix}${t.name}` : t.name,
        columns: t.columns
      }));
    })
  );

  const tables = allSections.flat();
  cachedCatalog = {
    expiresAt: Date.now() + env.CLICKHOUSE_SCHEMA_CACHE_TTL_MS,
    tables
  };

  return tables;
}

export async function getTableSchema(tableName: string, allowedTables: string[]): Promise<SchemaTable | null> {
  const catalog = await getApprovedSchemaCatalog(allowedTables);
  return catalog.find((table) => table.name === tableName) ?? null;
}

/** Get schema for a set of fully-qualified table names (db.table format) regardless of allowed-list. */
export async function getMultiTableSchema(qualifiedNames: string[]): Promise<SchemaTable[]> {
  if (env.ANALYTICS_MODE === "stub") {
    return buildStubCatalog(qualifiedNames);
  }

  const goldDb = env.CLICKHOUSE_GOLD_DATABASE;
  const silverDb = env.CLICKHOUSE_DATABASE;

  // Group by db
  const byDb = new Map<string, string[]>();
  for (const fqn of qualifiedNames) {
    const dotIdx = fqn.indexOf(".");
    const db = dotIdx === -1 ? silverDb : fqn.slice(0, dotIdx);
    const shortName = dotIdx === -1 ? fqn : fqn.slice(dotIdx + 1);
    const list = byDb.get(db) ?? [];
    list.push(shortName);
    byDb.set(db, list);
  }

  const allSections = await Promise.all(
    Array.from(byDb.entries()).map(async ([db, shortNames]) => {
      const tables = await fetchColumnsFromDb(db, shortNames);
      const prefix = db === silverDb ? "" : `${db}.`;
      return tables.map((t) => ({
        name: prefix ? `${prefix}${t.name}` : t.name,
        columns: t.columns
      }));
    })
  );

  return allSections.flat();
}