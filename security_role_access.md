# Security & Role-Level Access

## Current Implementation

### Access Model (Tiered RBAC + CLS + RLS)

| Role | Tables | Family |
|---|---|---|
| `manager` / `platform_admin` | All 7 tables | DTC + Multisignal |
| `service` | `fctDTCCode`, `DimVIN`, `DimDTCCode` | DTC only |
| `inspection` | `fctDTCCode` (no VIN), `DimDTCCode` | DTC analytics only |

### Patterns in Use

| Pattern | Industry Name | Where Enforced |
|---|---|---|
| Roles control which tables are visible | RBAC (Role-Based Access Control) | `policyEngine.ts` → `getAllowedTables()` |
| Column-level filtering per role | Column-Level Security (CLS) | `policyEngine.ts` → `getAllowedColumns()` |
| `tenant_id` filter on every query | Row-Level Security (RLS) | `analyticsExecutor.ts` → `shouldApplyTenantFilter()` |
| VIN/ECU-level row scoping per user | ABAC (Attribute-Based Access Control) | `accessScopeService.ts` → `loadUserDataScopes()` |
| Parameterised SQL, no string interpolation | SQL Injection Prevention | `sqlValidator.ts` |
| Identifier validation before SQL | Input Sanitisation | `assertSafeIdentifier()` |
| JWT with roles embedded | Claims-Based Identity | `token.ts` |

### Table-to-Role Mapping (`.env`)

```
# Manager / platform_admin — all tables
CLICKHOUSE_ALLOWED_TABLES=DimDTCCode,DImSignal13793,DimVin,DimVIN,fctDTCCode,fctVehicleData,MappingTable

# Service — DTC family only
CLICKHOUSE_SERVICE_ALLOWED_TABLES=fctDTCCode,DimVIN,DimDTCCode
```

### Column-Level Policy (`policyEngine.ts`)

**Service role — DTC tables only:**
```
fctDTCCode:  VIN, dtcCode, dtcStatus, DateTime, Odometer_KM, responseCode,
             SoftwareVersion, Vehicle_Speed_KMPH, System, ecu, Date_Key
DimVIN:      VIN, VehicleID, VariantCode, SoftwareVersion
DimDTCCode:  dtcCode, dtcStatus, System, ecu
```
Multisignal tables (`fctVehicleData`, `DimVin`, `DImSignal13793`, `MappingTable`) — not listed → access denied for service.

**Inspection role — DTC analytics, no VIN:**
```
fctDTCCode:  dtcCode, dtcStatus, DateTime, System, ecu, Date_Key
DimDTCCode:  dtcCode, dtcStatus, System, ecu
```

**Manager / platform_admin:** All columns in all tables.

---

## Alternative Approaches Considered

### 1. Database-Native Permissions (ClickHouse roles)
Push policy into ClickHouse itself using native GRANT statements.
```sql
CREATE ROLE dtc_service;
GRANT SELECT ON DWIN_AUTO_SILVER.fctDTCCode TO dtc_service;
GRANT SELECT ON DWIN_AUTO_SILVER.DimVIN TO dtc_service;

CREATE ROLE manager_full;
GRANT SELECT ON DWIN_AUTO_SILVER.* TO manager_full;
```
**Pros:** True defense-in-depth — DB rejects queries even if app policy is bypassed.  
**Cons:** Requires ClickHouse admin access, doesn't integrate with JWT sessions easily.  
**Recommendation:** Add as a second layer alongside current app-level policy.

### 2. OPA — Open Policy Agent
Externalize all policy decisions to a dedicated policy engine.
```
Request → Backend → OPA → ClickHouse
```
**Pros:** Policy-as-code, auditable, works across microservices (used by Netflix, Cloudflare).  
**Cons:** Extra infrastructure, overkill for single-service app.

### 3. View-Based Access
Create ClickHouse views per role that pre-filter columns and rows.
```sql
CREATE VIEW service_dtc AS
  SELECT VIN, dtcCode, dtcStatus, ecu, DateTime FROM fctDTCCode;
```
**Pros:** Very transparent, works with any query tool.  
**Cons:** View proliferation, schema changes require view updates, no dynamic tenant filters.

### 4. Data Mesh / Product-Level Access
Grant access to named logical data products, not physical tables.
```
service   → subscribes to "DTC Events" product
manager   → subscribes to "DTC Events" + "Vehicle Signals" products
```
**Pros:** Business-friendly, decoupled from physical schema (used by Databricks Unity Catalog, AWS Lake Formation).  
**Cons:** Requires a data catalog layer, significant investment.

---

## Comparison Table

| Approach | Complexity | Runtime Safety | Dynamic | Best For |
|---|---|---|---|---|
| Current (RBAC in app) | Low | Medium | Yes | Startups, single-service APIs |
| DB-native permissions | Medium | High | Partial | Multi-client platform |
| OPA / Policy engine | High | High | Yes | Microservices, enterprise |
| Database views | Low | High | No | BI tools, multiple consumers |
| Data mesh products | Very High | High | Yes | Large org, many teams |

---

## Recommended Next Step

Add **ClickHouse-native role grants** (Option 1) as a second security layer.  
This is a one-time config change (~30 min) that ensures the database itself enforces the same policy as the app — true defense-in-depth with no code changes to the backend.
