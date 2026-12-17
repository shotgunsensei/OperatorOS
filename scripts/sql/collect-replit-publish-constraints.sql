-- OperatorOS safe evidence collection: pg_catalog metadata only.
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '5s';
SET LOCAL lock_timeout = '1s';
SET LOCAL search_path = pg_catalog;

WITH expected(table_name, constraint_name) AS (
  VALUES
    ('pulsedesk_departments', 'pulsedesk_departments_name_check'),
    ('pulsedesk_requests', 'pulsedesk_requests_summary_check'),
    ('callcommand_tenant_runtime_settings', 'callcommand_runtime_lease_check'),
    ('callcommand_number_billing_entitlements', 'callcommand_number_billing_quantity_check'),
    ('techdeck_resolution_raw_exports', 'tdri_raw_exports_size_ck')
), evidence AS (
  SELECT e.table_name AS "tableName", e.constraint_name AS "constraintName",
         t.oid IS NOT NULL AS "tableExists",
         CASE WHEN c.oid IS NOT NULL THEN pg_catalog.pg_get_constraintdef(c.oid,false) END AS definition,
         c.contype::text AS kind, c.convalidated AS validated, c.conislocal AS local, c.connoinherit AS "noInherit",
         to_jsonb(c)->'conenforced' AS enforced
  FROM expected e
  LEFT JOIN pg_catalog.pg_namespace n ON n.nspname='public'
  LEFT JOIN pg_catalog.pg_class t ON t.relnamespace=n.oid AND t.relname=e.table_name AND t.relkind IN ('r','p')
  LEFT JOIN pg_catalog.pg_constraint c ON c.conrelid=t.oid AND c.conname=e.constraint_name
)
SELECT jsonb_build_object(
  'format',1,
  'readOnly',current_setting('transaction_read_only')='on',
  'serverMajor',current_setting('server_version_num')::int / 10000,
  'schema','public',
  'constraints',(SELECT jsonb_agg(to_jsonb(e) ORDER BY "tableName","constraintName") FROM evidence e)
);
ROLLBACK;
