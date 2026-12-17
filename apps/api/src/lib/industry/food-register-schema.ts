// Static, additive SQL for the single ordered database release. No legacy
// service_event or event_actuals rows are backfilled into the till ledger.
export const FOOD_REGISTER_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS food_register_drawers (
  tenant_id varchar(36) NOT NULL REFERENCES tenants(id),
  id varchar(36) NOT NULL,
  cashier_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
  float_cents integer NOT NULL CHECK (float_cents BETWEEN 0 AND 999999999),
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  PRIMARY KEY (tenant_id,id)
);
CREATE TABLE IF NOT EXISTS food_register_orders (
  tenant_id varchar(36) NOT NULL,
  drawer_id varchar(36) NOT NULL,
  id varchar(36) NOT NULL,
  total_cents integer NOT NULL CHECK (total_cents BETWEEN 0 AND 999999999),
  remaining_cents integer NOT NULL CHECK (remaining_cents BETWEEN 0 AND total_cents),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  quote jsonb NOT NULL CHECK (jsonb_typeof(quote) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,drawer_id,id),
  FOREIGN KEY (tenant_id,drawer_id) REFERENCES food_register_drawers(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS food_register_cash_postings (
  tenant_id varchar(36) NOT NULL,
  drawer_id varchar(36) NOT NULL,
  order_id varchar(36) NOT NULL,
  operation_id varchar(96) NOT NULL,
  actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
  expected_version integer NOT NULL CHECK (expected_version > 0),
  received_cents integer NOT NULL CHECK (received_cents BETWEEN 1 AND 999999999),
  applied_cents integer NOT NULL CHECK (applied_cents BETWEEN 1 AND received_cents),
  remaining_cents integer NOT NULL CHECK (remaining_cents BETWEEN 0 AND 999999999),
  receipt_id varchar(36),
  receipt_quote jsonb,
  posted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,drawer_id,order_id,operation_id),
  UNIQUE (tenant_id,receipt_id),
  CONSTRAINT food_register_posting_order_version_key UNIQUE (tenant_id,drawer_id,order_id,expected_version),
  CHECK ((remaining_cents = 0) = (receipt_id IS NOT NULL)),
  CHECK ((receipt_id IS NOT NULL) = (receipt_quote IS NOT NULL)),
  CHECK (receipt_quote IS NULL OR jsonb_typeof(receipt_quote) = 'object'),
  CONSTRAINT food_register_posting_order_fkey FOREIGN KEY (tenant_id,drawer_id,order_id) REFERENCES food_register_orders(tenant_id,drawer_id,id)
);
CREATE INDEX IF NOT EXISTS food_register_drawers_cashier_idx ON food_register_drawers(cashier_id);
CREATE INDEX IF NOT EXISTS food_register_cash_postings_actor_idx ON food_register_cash_postings(actor_id);
CREATE UNIQUE INDEX IF NOT EXISTS food_register_one_receipt_per_order
  ON food_register_cash_postings(tenant_id,drawer_id,order_id) WHERE receipt_id IS NOT NULL;
`;
