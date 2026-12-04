-- Dedicated login for the person who manages inventory and dispatch.
-- Sees only the Inventory section (plus alerts); cannot open CRM leads or payments.
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'stock';
