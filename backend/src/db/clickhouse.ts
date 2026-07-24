import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { clickHousePassword, clickHouseUrl, clickHouseUsername, env } from "../config/env";

let clickHouseClient: ClickHouseClient | null = null;
let clickHouseGoldClient: ClickHouseClient | null = null;

export function getClickHouseClient(): ClickHouseClient {
  if (!clickHouseClient) {
    clickHouseClient = createClient({
      url: clickHouseUrl,
      username: clickHouseUsername,
      password: clickHousePassword,
      database: env.CLICKHOUSE_DATABASE,
      // Enforce query timeout from env so long-running queries do not block routes
      request_timeout: env.CLICKHOUSE_QUERY_TIMEOUT_MS
    });
  }

  return clickHouseClient;
}

/** Client pointed at the gold database (DWIN_AUTO_GOLD). Falls back to default client if gold db not configured. */
export function getClickHouseGoldClient(): ClickHouseClient {
  if (!env.CLICKHOUSE_GOLD_DATABASE) {
    return getClickHouseClient();
  }

  if (!clickHouseGoldClient) {
    clickHouseGoldClient = createClient({
      url: clickHouseUrl,
      username: clickHouseUsername,
      password: clickHousePassword,
      database: env.CLICKHOUSE_GOLD_DATABASE,
      request_timeout: env.CLICKHOUSE_QUERY_TIMEOUT_MS
    });
  }

  return clickHouseGoldClient;
}

/** Run a raw query against a specific database (by fully-qualified db name string). */
export async function queryJsonRowsInDb<T>(db: string, query: string, queryParams?: Record<string, string | number>): Promise<T[]> {
  const client = db === env.CLICKHOUSE_GOLD_DATABASE ? getClickHouseGoldClient() : getClickHouseClient();
  const result = await client.query({
    query,
    format: "JSONEachRow",
    query_params: queryParams
  });

  return ((await result.json()) as T[]) ?? [];
}

export async function pingAnalyticsDb(): Promise<void> {
  if (env.ANALYTICS_MODE !== "clickhouse") {
    return;
  }

  const client = getClickHouseClient();
  await client.ping();
}

export async function queryJsonRows<T>(query: string, queryParams?: Record<string, string | number>): Promise<T[]> {
  const client = getClickHouseClient();
  const result = await client.query({
    query,
    format: "JSONEachRow",
    query_params: queryParams
  });

  return ((await result.json()) as T[]) ?? [];
}