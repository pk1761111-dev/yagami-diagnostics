-- 1) Payment is tracked separately from where the goods are.
--    Money is "on hold" until credited_at is set, whatever the delivery status.
--    Online money needs a UTR; cash does not. COD (courier remittance) is always online.
ALTER TABLE sales ADD COLUMN credit_method text CHECK (credit_method IN ('online', 'cash'));
UPDATE sales SET credit_method = 'online' WHERE credited_at IS NOT NULL;
-- 'credited' is no longer a delivery status: those orders were delivered.
UPDATE sales SET status = 'delivered' WHERE status = 'credited';
ALTER TABLE sales ADD CONSTRAINT sales_online_needs_utr
  CHECK (credited_at IS NULL OR credit_method = 'cash' OR credit_utr IS NOT NULL);

CREATE OR REPLACE FUNCTION sale_held(s sale_status, credited timestamptz) RETURNS boolean AS $$
  SELECT credited IS NULL AND s IN ('packed', 'shipped', 'delivered')
$$ LANGUAGE sql IMMUTABLE;

-- 2) Weekly physical stock count. Counting is blind (the counter never sees the app's
--    number). Every difference becomes a discrepancy that stays open — and keeps
--    alerting the Owner — until someone marks it found or the Owner writes it off.
CREATE SEQUENCE stock_check_no_seq START 1;
CREATE TABLE stock_checks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  check_no     text NOT NULL UNIQUE DEFAULT ('SC-' || nextval('stock_check_no_seq')),
  counted_by   uuid NOT NULL REFERENCES users(id),
  note         text,
  items        int NOT NULL DEFAULT 0,
  short_value  numeric(14,2) NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_check_lines (
  id          bigserial PRIMARY KEY,
  check_id    uuid NOT NULL REFERENCES stock_checks(id),
  product_id  uuid NOT NULL REFERENCES products(id),
  system_qty  numeric(14,3) NOT NULL,
  counted_qty numeric(14,3) NOT NULL CHECK (counted_qty >= 0),
  diff        numeric(14,3) NOT NULL          -- counted - system (negative = missing)
);
CREATE INDEX stock_check_lines_check_idx ON stock_check_lines(check_id);

CREATE TYPE discrepancy_status AS ENUM ('open', 'found', 'written_off');
CREATE TABLE stock_discrepancies (
  id            bigserial PRIMARY KEY,
  check_id      uuid NOT NULL REFERENCES stock_checks(id),
  product_id    uuid NOT NULL REFERENCES products(id),
  diff          numeric(14,3) NOT NULL CHECK (diff <> 0),   -- negative = missing, positive = extra
  rate          numeric(14,2) NOT NULL,
  status        discrepancy_status NOT NULL DEFAULT 'open',
  resolved_by   uuid REFERENCES users(id),
  resolved_at   timestamptz,
  resolution    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_discrepancies_open_idx ON stock_discrepancies(status) WHERE status = 'open';
