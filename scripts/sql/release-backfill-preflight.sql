-- OperatorOS release preflight: aggregate counts only; no identifiers, writes or provider calls.
-- Compare against source saas-db-init.ts: ensurePersonalTenantWithDatabase and backfillPersonalTenants.
-- This is not a complete migration or restore check. Nonzero counts require review.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SELECT current_setting('transaction_read_only') AS read_only;
WITH personal AS (
 SELECT u.id, u.current_tenant_id, t.id AS personal_id, t.owner_user_id, t.type
 FROM users u LEFT JOIN tenants t ON t.slug = 'personal-' || u.id
), workspaces_after AS (
 SELECT w.id, (w.tenant_id IS NOT NULL OR u.id IS NOT NULL) AS has_tenant_after
 FROM saas_workspaces w LEFT JOIN users u ON u.id = w.owner_id
), projects_after AS (
 SELECT p.id, (p.tenant_id IS NOT NULL OR COALESCE(w.has_tenant_after,false)) AS has_tenant_after
 FROM saas_projects p LEFT JOIN workspaces_after w ON w.id=p.workspace_id
)
SELECT metric,n FROM (
 SELECT 'users.total' metric,count(*) n FROM personal
 UNION ALL SELECT 'personal_tenant.missing',count(*) FROM personal WHERE personal_id IS NULL
 UNION ALL SELECT 'personal_tenant.wrong_type_or_owner',count(*) FROM personal WHERE personal_id IS NOT NULL AND (type IS DISTINCT FROM 'personal' OR owner_user_id IS DISTINCT FROM id)
 UNION ALL SELECT 'personal_tenant.missing_membership',count(*) FROM personal p WHERE personal_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tenant_users m WHERE m.tenant_id=p.personal_id AND m.user_id=p.id)
 UNION ALL SELECT 'personal_tenant.non_owner_membership',count(*) FROM personal p JOIN tenant_users m ON m.tenant_id=p.personal_id AND m.user_id=p.id WHERE m.role IS DISTINCT FROM 'owner'
 UNION ALL SELECT 'users.current_tenant_unset',count(*) FROM personal WHERE current_tenant_id IS NULL
 UNION ALL SELECT 'subscriptions.null_eligible',count(*) FROM subscriptions r JOIN users u ON u.id=r.user_id WHERE r.tenant_id IS NULL
 UNION ALL SELECT 'addon_subscriptions.null_eligible',count(*) FROM addon_subscriptions r JOIN users u ON u.id=r.user_id WHERE r.tenant_id IS NULL
 UNION ALL SELECT 'entitlement_overrides.null_eligible',count(*) FROM entitlement_overrides r JOIN users u ON u.id=r.user_id WHERE r.tenant_id IS NULL
 UNION ALL SELECT 'billing_events.null_eligible',count(*) FROM billing_events r JOIN users u ON u.id=r.user_id WHERE r.tenant_id IS NULL
 UNION ALL SELECT 'admin_audit_logs.null_eligible',count(*) FROM admin_audit_logs r JOIN users u ON u.id=r.admin_id WHERE r.tenant_id IS NULL
 UNION ALL SELECT 'saas_workspaces.null_eligible',count(*) FROM saas_workspaces r JOIN users u ON u.id=r.owner_id WHERE r.tenant_id IS NULL
 UNION ALL SELECT 'notes.null_eligible',count(*) FROM notes r JOIN users u ON u.id=r.user_id WHERE r.tenant_id IS NULL
 UNION ALL SELECT 'activity_feed.null_eligible',count(*) FROM activity_feed r JOIN users u ON u.id=r.user_id WHERE r.tenant_id IS NULL
 UNION ALL SELECT 'usage_tracking.null_eligible',count(*) FROM usage_tracking r JOIN users u ON u.id=r.user_id WHERE r.tenant_id IS NULL
 UNION ALL SELECT 'ai_prompt_templates.null_eligible',count(*) FROM ai_prompt_templates r JOIN users u ON u.id=r.user_id WHERE r.tenant_id IS NULL
 UNION ALL SELECT 'ai_actions_log.null_eligible',count(*) FROM ai_actions_log r JOIN users u ON u.id=r.user_id WHERE r.tenant_id IS NULL
 UNION ALL SELECT 'sso_handoff_tokens.null_eligible',count(*) FROM sso_handoff_tokens r JOIN users u ON u.id=r.user_id WHERE r.tenant_id IS NULL
 UNION ALL SELECT 'saas_projects.null_eligible_after_workspace_backfill',count(*) FROM saas_projects p JOIN workspaces_after w ON w.id=p.workspace_id WHERE p.tenant_id IS NULL AND w.has_tenant_after
 UNION ALL SELECT 'saas_tasks.null_eligible_after_project_backfill',count(*) FROM saas_tasks t JOIN projects_after p ON p.id=t.project_id WHERE t.tenant_id IS NULL AND p.has_tenant_after
) a ORDER BY metric;
ROLLBACK;
