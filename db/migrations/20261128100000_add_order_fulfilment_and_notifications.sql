ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS contact_name TEXT,
  ADD COLUMN IF NOT EXISTS contact_phone TEXT,
  ADD COLUMN IF NOT EXISTS shipping_address_json JSONB,
  ADD COLUMN IF NOT EXISTS delivery_notes TEXT,
  ADD COLUMN IF NOT EXISTS pallet_count INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS fulfilment_status TEXT NOT NULL DEFAULT 'awaiting_payment',
  ADD COLUMN IF NOT EXISTS carrier_name TEXT,
  ADD COLUMN IF NOT EXISTS consignment_number TEXT,
  ADD COLUMN IF NOT EXISTS tracking_url TEXT,
  ADD COLUMN IF NOT EXISTS estimated_delivery_date TEXT,
  ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS internal_notes TEXT,
  ADD COLUMN IF NOT EXISTS admin_acknowledged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS admin_notified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS customer_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS dispatch_notified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS fulfilment_events_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS notifications_json JSONB NOT NULL DEFAULT '[]'::jsonb;

UPDATE orders
SET fulfilment_status = CASE
  WHEN LOWER(status) IN ('delivered', 'completed') THEN 'delivered'
  WHEN LOWER(status) = 'dispatched' THEN 'dispatched'
  WHEN LOWER(status) = 'paid' THEN 'queued_workshop'
  WHEN LOWER(status) IN ('cancelled', 'canceled') THEN 'cancelled'
  ELSE 'awaiting_payment'
END
WHERE fulfilment_status = 'awaiting_payment' AND LOWER(status) <> 'invoiced' AND LOWER(status) <> 'pending';

CREATE INDEX IF NOT EXISTS idx_orders_fulfilment_status ON orders (fulfilment_status);
