export function migrateOpportunityWorkflow(db){
 if(db.prepare('SELECT 1 FROM schema_version WHERE version=43').get())return;
 db.exec('BEGIN IMMEDIATE');
 try{
  db.exec(`ALTER TABLE opportunities ADD COLUMN requirement_summary TEXT NOT NULL DEFAULT '';
   ALTER TABLE opportunities ADD COLUMN primary_contact_id INTEGER REFERENCES contacts(id);
   ALTER TABLE opportunities ADD COLUMN commercial_basis TEXT NOT NULL DEFAULT '';
   ALTER TABLE opportunities ADD COLUMN signing_estimate_amount INTEGER CHECK(signing_estimate_amount IS NULL OR signing_estimate_amount>=0);
   ALTER TABLE opportunities ADD COLUMN signing_estimate_product_amount INTEGER CHECK(signing_estimate_product_amount IS NULL OR signing_estimate_product_amount>=0);
   ALTER TABLE opportunities ADD COLUMN workflow_revision INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE opportunities ADD COLUMN procurement_relation TEXT NOT NULL DEFAULT 'independent' CHECK(procurement_relation IN('independent','continuation'));
   UPDATE opportunities SET procurement_relation='continuation' WHERE parent_opportunity_id IS NOT NULL;
   DROP TRIGGER opportunities_required_classification_insert;
   CREATE TRIGGER opportunities_required_classification_insert BEFORE INSERT ON opportunities WHEN NEW.sale_type IS NULL OR (NEW.workflow_revision=0 AND NEW.order_type IS NULL) BEGIN SELECT RAISE(ABORT,'CRM opportunity classification is required'); END;
   DROP TRIGGER opportunities_required_cash_insert;
   DROP TRIGGER opportunities_required_cash_update;
   CREATE TRIGGER opportunities_required_cash_insert BEFORE INSERT ON opportunities WHEN NEW.product_amount IS NULL OR typeof(NEW.product_amount)<>'integer' OR NEW.product_amount<0 OR (NEW.stage!='赢单' AND NEW.product_amount>NEW.amount) BEGIN SELECT RAISE(ABORT,'CRM opportunity cash amount is required and must be between zero and estimate'); END;
   CREATE TRIGGER opportunities_required_cash_update BEFORE UPDATE ON opportunities WHEN (NEW.product_amount IS NULL AND OLD.product_amount IS NOT NULL) OR (NEW.product_amount IS NOT NULL AND (typeof(NEW.product_amount)<>'integer' OR NEW.product_amount<0 OR (NEW.stage!='赢单' AND NEW.product_amount>NEW.amount) OR (NEW.stage='赢单' AND NEW.signing_estimate_amount IS NOT NULL AND NEW.product_amount>NEW.signing_estimate_amount))) BEGIN SELECT RAISE(ABORT,'CRM opportunity known cash amount cannot be cleared or exceed its estimate'); END;
   INSERT INTO schema_version VALUES(43);
   UPDATE workspace_revision SET revision=revision+1 WHERE id=1;`);
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('商机流程升级外键检查失败');
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error;}
}
