export type AnalysisOperation = "count" | "list" | "latest" | "details" | "top" | "schema" | "sample" | "aggregate" | "define" | "explain" | "investigate" | "vin_overlap" | "sql_result";

export type AnalysisSubject = "vehicles" | "dtc_codes" | "ecus" | "rows" | "columns" | "term" | "system";

export type FilterOperator = "eq" | "contains" | "gt" | "gte" | "lt" | "lte" | "last_n_days";

export type AggregateMetric = "count" | "avg" | "sum" | "min" | "max" | "uniq";

export interface AnalysisFilter {
  field: string;
  operator: FilterOperator;
  value: string | number;
}

export interface AnalysisSort {
  field: string;
  direction: "asc" | "desc";
}

export interface AnalysisSpec {
  operation: AnalysisOperation;
  subject: AnalysisSubject;
  tableHint?: string;
  /** Additional tables whose columns are needed — join resolver picks paths from registry */
  requiredTables?: string[];
  filters?: AnalysisFilter[];
  limit?: number;
  sort?: AnalysisSort;
  /** aggregate operation fields */
  groupBy?: string;
  metric?: AggregateMetric;
  metricField?: string;
  /** top operation: dimension column to rank by */
  dimensionField?: string;
  /** investigate operation fields */
  investigationFamily?: string;
  entityType?: "vin" | "model";
  entityValue?: string;
}

export type QueryIntent = AnalysisOperation;

export interface SchemaColumn {
  name: string;
  type: string;
}

export interface SchemaTable {
  name: string;
  columns: SchemaColumn[];
}

/** Result returned by the analytics executor — used by the answer composer. */
export interface AnalyticsResult {
  operation: AnalysisOperation;
  subject: AnalysisSubject;
  tableName?: string;
  columns?: string[];
  rows?: Array<Record<string, unknown>>;
  summary?: Record<string, number | string>;
  warnings: string[];
  /** Populated for investigate operations — named sections of evidence per table */
  investigationSections?: Record<string, Array<Record<string, unknown>>>;
}

export interface ChatQueryContext {
  sessionId: string;
  userId: string;
  tenantId: string;
  tableName: string;
  intent: QueryIntent;
  subject: AnalysisSubject;
  filters: AnalysisFilter[];
  limit?: number;
  sort?: AnalysisSort;
  entityColumn?: string;
  timestampColumn?: string;
}

export interface DataScopeRule {
  tableName: string;
  scopeType: "vin" | "vin_prefix" | "ecu" | "dtc";
  scopeValue: string;
}