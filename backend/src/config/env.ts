import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(4000),
  LOG_LEVEL: z.string().default("info"),
  FRONTEND_ORIGIN: z.string().default("http://127.0.0.1:5173,http://127.0.0.1:5174,http://localhost:5173,http://localhost:5174"),
  IDENTITY_DB_HOST: z.string().min(1),
  IDENTITY_DB_PORT: z.coerce.number().default(3306),
  IDENTITY_DB_USER: z.string().min(1),
  IDENTITY_DB_PASSWORD: z.string().default(""),
  IDENTITY_DB_NAME: z.string().default("identity_db"),
  JWT_SECRET: z.string().min(16),
  JWT_EXPIRES_IN: z.string().default("12h"),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_ENDPOINT: z.string().optional(),
  OPENAI_MODEL: z.string().optional(),
  OPENAI_API_VERSION: z.string().default("2024-10-21"),
  ANALYTICS_MODE: z.enum(["stub", "clickhouse"]).default("stub"),
  CLICKHOUSE_HOST: z.string().optional(),
  CLICKHOUSE_PORT: z.coerce.number().optional(),
  CLICKHOUSE_URL: z.string().default("http://127.0.0.1:8123"),
  CLICKHOUSE_USER: z.string().optional(),
  CLICKHOUSE_USERNAME: z.string().default("default"),
  CLICKHOUSE_PASS: z.string().optional(),
  CLICKHOUSE_PASSWORD: z.string().default(""),
  CLICKHOUSE_DATABASE: z.string().default("default"),
  CLICKHOUSE_GOLD_DATABASE: z.string().default(""),
  CLICKHOUSE_ALLOWED_TABLES: z.string().default(""),
  CLICKHOUSE_SERVICE_ALLOWED_TABLES: z.string().default(""),
  CLICKHOUSE_DEFAULT_ROW_LIMIT: z.coerce.number().default(25),
  CLICKHOUSE_MAX_ROW_LIMIT: z.coerce.number().default(100),
  CLICKHOUSE_QUERY_TIMEOUT_MS: z.coerce.number().default(10000),
  CLICKHOUSE_SCHEMA_CACHE_TTL_MS: z.coerce.number().default(300000),
  CLICKHOUSE_TRANSITIONS_TABLE: z.string().default("vehicle_transitions")
});

export const env = envSchema.parse(process.env);

function parseCsv(value: string): string[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export const clickHouseAllowedTables = parseCsv(env.CLICKHOUSE_ALLOWED_TABLES);
export const clickHouseServiceAllowedTables = parseCsv(env.CLICKHOUSE_SERVICE_ALLOWED_TABLES);

export const hasAzureOpenAiConfig = Boolean(env.OPENAI_API_KEY && env.OPENAI_ENDPOINT && env.OPENAI_MODEL);

export const clickHouseUrl = env.CLICKHOUSE_HOST
  ? `http://${env.CLICKHOUSE_HOST}:${env.CLICKHOUSE_PORT ?? 8123}`
  : env.CLICKHOUSE_URL;

export const clickHouseUsername = env.CLICKHOUSE_USER ?? env.CLICKHOUSE_USERNAME;
export const clickHousePassword = env.CLICKHOUSE_PASS ?? env.CLICKHOUSE_PASSWORD;