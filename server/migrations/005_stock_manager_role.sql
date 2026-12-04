-- 'stock' = Manager login: works with the Owner's access (inventory, rates, payments, CRM),
-- but Team, Audit log and Backup stay with the real Owner, and every stock or payment
-- change the Manager makes is notified to the Owner (see lib/audit.ts).
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'stock';
