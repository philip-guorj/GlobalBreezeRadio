-- iOS 订阅换绑支持：记录上报设备，同设备换 App 账号允许转移订阅归属。
-- 防转播策略不变：不同设备上报同一订阅（收据外泄他人）一律拒绝。
ALTER TABLE iap_transactions ADD COLUMN IF NOT EXISTS device_id VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_iap_tx_orig ON iap_transactions (original_transaction_id);
