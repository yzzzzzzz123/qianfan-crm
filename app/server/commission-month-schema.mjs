export function migrateCommissionMonths(db) {
  if(db.prepare('SELECT 1 FROM schema_version WHERE version=39').get())return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE commission_month_closures(
      id INTEGER PRIMARY KEY AUTOINCREMENT,sales_id INTEGER NOT NULL REFERENCES users(id),
      period TEXT NOT NULL CHECK(period GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
      version INTEGER NOT NULL CHECK(version>0),action TEXT NOT NULL CHECK(action IN('confirm','adjust','recalculate')),
      snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),total INTEGER NOT NULL CHECK(typeof(total)='integer'),
      source_fingerprint TEXT NOT NULL,created_by INTEGER NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,reason TEXT NOT NULL DEFAULT '',
      UNIQUE(sales_id,period,version));
      CREATE TRIGGER commission_month_immutable_update BEFORE UPDATE ON commission_month_closures BEGIN SELECT RAISE(ABORT,'月度封账历史不可覆盖，请追加管理员调整记录'); END;
      CREATE TRIGGER commission_month_immutable_delete BEFORE DELETE ON commission_month_closures BEGIN SELECT RAISE(ABORT,'月度封账历史不可删除'); END;
      CREATE TRIGGER commission_month_revision AFTER INSERT ON commission_month_closures BEGIN UPDATE workspace_revision SET revision=revision+1 WHERE id=1; END;
      INSERT INTO schema_version VALUES(39);UPDATE workspace_revision SET revision=revision+1 WHERE id=1;COMMIT;`);
  }catch(error){db.exec('ROLLBACK');throw error;}
}
