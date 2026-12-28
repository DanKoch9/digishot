ALTER TABLE shop_orders ADD COLUMN packeta_point_id TEXT NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN packeta_point_name TEXT NOT NULL DEFAULT '';
ALTER TABLE shop_orders ADD COLUMN packeta_packet_id TEXT;
ALTER TABLE shop_orders ADD COLUMN packeta_barcode TEXT;
ALTER TABLE shop_orders ADD COLUMN packeta_status TEXT
    CHECK (packeta_status IN ('pending', 'creating', 'created', 'failed', 'uncertain'));
ALTER TABLE shop_orders ADD COLUMN packeta_error TEXT;
ALTER TABLE shop_orders ADD COLUMN packeta_claimed_at INTEGER;

CREATE UNIQUE INDEX idx_shop_orders_packeta_packet ON shop_orders(packeta_packet_id)
    WHERE packeta_packet_id IS NOT NULL;
