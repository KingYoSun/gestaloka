CREATE TABLE IF NOT EXISTS withdrawal_authority (
  source TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, restore_after TEXT, restoring TEXT
);
CREATE TABLE IF NOT EXISTS story_review (
  authority TEXT REFERENCES withdrawal_authority(id), target TEXT, reason TEXT NOT NULL,
  suspended INTEGER NOT NULL, decided_at TEXT NOT NULL, PRIMARY KEY(authority,target)
);
CREATE TRIGGER IF NOT EXISTS story_block_insert BEFORE INSERT ON story_review
WHEN EXISTS(SELECT 1 FROM withdrawal_authority WHERE id=NEW.authority AND restoring IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'RESTORING'); END;
CREATE TABLE IF NOT EXISTS withdrawal_legacy_backup (
  authority TEXT NOT NULL REFERENCES withdrawal_authority(id), job TEXT NOT NULL,
  PRIMARY KEY(authority,job)
);
CREATE TABLE IF NOT EXISTS withdrawal_receipt (
  authority TEXT NOT NULL REFERENCES withdrawal_authority(id), receipt TEXT PRIMARY KEY,
  user_id TEXT, identity_id TEXT, keep TEXT NOT NULL, retention_days INTEGER NOT NULL,
  origin_host TEXT NOT NULL, confirmed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  structured_at TEXT, reviewed_at TEXT, erased_at TEXT, finished_at TEXT,
  rules TEXT NOT NULL DEFAULT '[]', UNIQUE(authority,user_id)
);
CREATE INDEX IF NOT EXISTS withdrawal_pending ON withdrawal_receipt(authority,confirmed_at) WHERE erased_at IS NULL;
-- 復元の確認から再公開まで、別ホストも含めて同じ台帳の更新を拒否する。
CREATE TRIGGER IF NOT EXISTS withdrawal_block_insert BEFORE INSERT ON withdrawal_receipt
WHEN EXISTS(SELECT 1 FROM withdrawal_authority WHERE id=NEW.authority AND restoring IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'RESTORING'); END;
CREATE TRIGGER IF NOT EXISTS withdrawal_block_update BEFORE UPDATE ON withdrawal_receipt
WHEN EXISTS(SELECT 1 FROM withdrawal_authority WHERE id=OLD.authority AND restoring IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'RESTORING'); END;
CREATE TRIGGER IF NOT EXISTS withdrawal_cutoff AFTER UPDATE OF finished_at ON withdrawal_receipt
WHEN OLD.finished_at IS NULL AND NEW.finished_at IS NOT NULL
BEGIN
  UPDATE withdrawal_authority SET restore_after=OLD.erased_at
  WHERE id=OLD.authority AND (restore_after IS NULL OR restore_after<OLD.erased_at);
END;
