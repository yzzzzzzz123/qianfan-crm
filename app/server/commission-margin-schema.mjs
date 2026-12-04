export function migrateCommissionMarginReviews(db){
 if(db.prepare('SELECT 1 FROM schema_version WHERE version=42').get())return;
 db.exec('BEGIN IMMEDIATE');
 try{
  db.exec(`CREATE TABLE commission_margin_reviews(
   id INTEGER PRIMARY KEY AUTOINCREMENT,period TEXT NOT NULL,sales_id INTEGER NOT NULL REFERENCES users(id),
   contract_id INTEGER NOT NULL REFERENCES contracts(id),payment_id INTEGER NOT NULL REFERENCES payments(id),item_id INTEGER NOT NULL REFERENCES contract_items(id),
   version INTEGER NOT NULL CHECK(version>0),action TEXT NOT NULL CHECK(action IN('set','restore')),
   system_margin INTEGER CHECK(system_margin IS NULL OR typeof(system_margin)='integer'),
   margin INTEGER CHECK(margin IS NULL OR typeof(margin)='integer'),source_fingerprint TEXT NOT NULL,
   source_value TEXT NOT NULL CHECK(json_valid(source_value)),previous_id INTEGER REFERENCES commission_margin_reviews(id),
   reason TEXT NOT NULL,created_by INTEGER NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,
   CHECK((action='set' AND margin IS NOT NULL) OR (action='restore' AND margin IS NULL)),UNIQUE(period,payment_id,item_id,version));
   CREATE INDEX commission_margin_period ON commission_margin_reviews(period,payment_id,item_id,id);
   CREATE TRIGGER commission_margin_immutable_update BEFORE UPDATE ON commission_margin_reviews BEGIN SELECT RAISE(ABORT,'毛利核定记录不可覆盖，请新增核定版本'); END;
   CREATE TRIGGER commission_margin_immutable_delete BEFORE DELETE ON commission_margin_reviews BEGIN SELECT RAISE(ABORT,'毛利核定记录不可删除，请恢复系统计算'); END;
   CREATE TRIGGER commission_margin_revision AFTER INSERT ON commission_margin_reviews BEGIN UPDATE workspace_revision SET revision=revision+1 WHERE id=1; END;`);
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('毛利核定升级外键检查失败');
  db.exec('INSERT INTO schema_version VALUES(42);UPDATE workspace_revision SET revision=revision+1 WHERE id=1;COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
}
