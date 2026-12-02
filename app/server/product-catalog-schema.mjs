export function migrateProductCatalog(db){
 if(db.prepare('SELECT 1 FROM schema_version WHERE version=41').get())return;
 db.exec('BEGIN IMMEDIATE');
 try{
  db.exec(`CREATE TABLE product_catalog(id INTEGER PRIMARY KEY AUTOINCREMENT,code TEXT NOT NULL UNIQUE,name TEXT NOT NULL,business_line TEXT NOT NULL CHECK(business_line IN('dingtalk','sparnow','other')),kind TEXT NOT NULL CHECK(kind IN('标品','实施','交付','定开','运维')),commission_mode TEXT NOT NULL CHECK(commission_mode IN('legacy','fixed')),commission_rate REAL CHECK(commission_rate IS NULL OR commission_rate BETWEEN 0 AND 1),keywords TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(keywords)),active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)),version INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL);
  ALTER TABLE opportunities ADD COLUMN catalog_product_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(catalog_product_ids));
  ALTER TABLE contract_items ADD COLUMN product_id INTEGER REFERENCES product_catalog(id);
  ALTER TABLE contract_items ADD COLUMN business_line TEXT NOT NULL DEFAULT 'dingtalk';
  ALTER TABLE contract_items ADD COLUMN commission_mode TEXT NOT NULL DEFAULT 'legacy';
  ALTER TABLE contract_items ADD COLUMN fixed_commission_rate REAL CHECK(fixed_commission_rate IS NULL OR fixed_commission_rate BETWEEN 0 AND 1);
  ALTER TABLE contract_items ADD COLUMN product_rule_version INTEGER;
  CREATE TABLE payment_item_allocations(receipt_id INTEGER NOT NULL REFERENCES payments(id),item_id INTEGER NOT NULL REFERENCES contract_items(id),amount INTEGER NOT NULL CHECK(typeof(amount)='integer' AND amount>=0),PRIMARY KEY(receipt_id,item_id));
  CREATE TABLE refund_item_allocations(refund_id INTEGER NOT NULL REFERENCES payment_refunds(id),item_id INTEGER NOT NULL REFERENCES contract_items(id),amount INTEGER NOT NULL CHECK(typeof(amount)='integer' AND amount>=0),PRIMARY KEY(refund_id,item_id));
  CREATE TABLE product_rule_changes(id INTEGER PRIMARY KEY AUTOINCREMENT,item_id INTEGER NOT NULL REFERENCES contract_items(id),before_value TEXT NOT NULL,after_value TEXT NOT NULL,reason TEXT NOT NULL,actor_id INTEGER NOT NULL REFERENCES users(id),created_at TEXT NOT NULL);
  `);
  const seeds=[['ding-product','钉钉产品授权','dingtalk','标品','legacy',null,['钉钉专业版','钉钉专属版','钉钉标准版']],['ding-delivery','钉钉实施交付','dingtalk','交付','legacy',null,['钉钉实施','钉钉交付']],['ding-development','钉钉定制开发','dingtalk','定开','legacy',null,['钉钉定开']],['ding-maintenance','钉钉运维服务','dingtalk','运维','legacy',null,['钉钉运维']],['custom-service','自定义产品／服务','other','定开','legacy',null,[]],['sparnow-credits','sparnow 积分包','sparnow','标品','fixed',.10,['sparnow积分','sparnow 积分','sparnow积分包','sparnow 积分包']],['sparnow-delivery','sparnow 实施交付','sparnow','交付','fixed',.15,['sparnow实施','sparnow 实施','sparnow交付','sparnow 交付']]];
  const stmt=db.prepare('INSERT INTO product_catalog(code,name,business_line,kind,commission_mode,commission_rate,keywords,updated_at) VALUES(?,?,?,?,?,?,?,?)');
  for(const row of seeds)stmt.run(...row.slice(0,6),JSON.stringify(row[6]),new Date().toISOString());
  for(const table of ['product_catalog','payment_item_allocations','refund_item_allocations','product_rule_changes'])for(const op of ['INSERT','UPDATE','DELETE'])db.exec(`CREATE TRIGGER ${table}_revision_${op.toLowerCase()} AFTER ${op} ON ${table} BEGIN UPDATE workspace_revision SET revision=revision+1 WHERE id=1; END;`);
  db.exec("CREATE TRIGGER product_rule_changes_immutable_update BEFORE UPDATE ON product_rule_changes BEGIN SELECT RAISE(ABORT,'产品规则变更记录不可覆盖'); END; CREATE TRIGGER product_rule_changes_immutable_delete BEFORE DELETE ON product_rule_changes BEGIN SELECT RAISE(ABORT,'产品规则变更记录不可删除'); END;");
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('产品目录升级外键检查失败');
  db.exec('INSERT INTO schema_version VALUES(41); UPDATE workspace_revision SET revision=revision+1 WHERE id=1; COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
}
