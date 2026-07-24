-- Template: promote an existing registered user to platform_admin
-- Replace the placeholder email before running.
-- This file is intentionally not a default seed.

USE identity_db;

SET @bootstrap_email = 'replace-with-admin-email@example.com';

SELECT u.id, ut.tenant_id
INTO @user_id, @tenant_id
FROM users u
JOIN user_tenants ut ON ut.user_id = u.id AND ut.is_default = 1
WHERE u.email = @bootstrap_email
LIMIT 1;

INSERT IGNORE INTO user_roles (user_id, tenant_id, role_id)
SELECT @user_id, @tenant_id, r.id
FROM roles r
WHERE r.name = 'platform_admin';

INSERT INTO auth_audit_logs (user_id, tenant_id, event_type, event_message)
VALUES (@user_id, @tenant_id, 'role_bootstrap', 'User promoted to platform_admin via deployment bootstrap template');