export function migrateBusinessClosure(db) {
  if (db.prepare('SELECT 1 FROM schema_version WHERE version=38').get()) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      ALTER TABLE contracts ADD COLUMN termination_receivable INTEGER CHECK(termination_receivable IS NULL OR (typeof(termination_receivable)='integer' AND termination_receivable BETWEEN 0 AND amount));
      ALTER TABLE contracts ADD COLUMN renewal_resolution TEXT NOT NULL DEFAULT '' CHECK(renewal_resolution IN('','renewed','declined'));
      ALTER TABLE contracts ADD COLUMN renewal_contract_id INTEGER REFERENCES contracts(id);
      ALTER TABLE contracts ADD COLUMN renewal_note TEXT NOT NULL DEFAULT '';
      ALTER TABLE opportunities ADD COLUMN parent_opportunity_id INTEGER REFERENCES opportunities(id);
      ALTER TABLE opportunities ADD COLUMN remainder_resolved_at TEXT;
      ALTER TABLE opportunities ADD COLUMN remainder_resolution TEXT NOT NULL DEFAULT '';
      CREATE UNIQUE INDEX opportunity_followup_once ON opportunities(parent_opportunity_id) WHERE parent_opportunity_id IS NOT NULL;
      CREATE TABLE monthly_targets(user_id INTEGER NOT NULL REFERENCES users(id),month TEXT NOT NULL,amount INTEGER NOT NULL CHECK(typeof(amount)='integer' AND amount>=0),PRIMARY KEY(user_id,month));
      CREATE TABLE receipt_verifications(receipt_id INTEGER PRIMARY KEY REFERENCES payments(id),pay_date TEXT NOT NULL,sign_date TEXT NOT NULL,reason TEXT NOT NULL,verified_by INTEGER NOT NULL REFERENCES users(id),verified_at TEXT NOT NULL);
      CREATE TABLE payment_refunds(
        id INTEGER PRIMARY KEY AUTOINCREMENT,receipt_id INTEGER NOT NULL REFERENCES payments(id),
        amount INTEGER NOT NULL CHECK(typeof(amount)='integer' AND amount>0),
        product_amount INTEGER NOT NULL CHECK(typeof(product_amount)='integer' AND product_amount BETWEEN 0 AND amount),
        refund_date TEXT NOT NULL,reason TEXT NOT NULL,reference_no TEXT NOT NULL DEFAULT '',
        commission_snapshot TEXT NOT NULL CHECK(json_valid(commission_snapshot)),recorded_after_payment_id INTEGER NOT NULL,
        created_by INTEGER NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,
        voided_at TEXT,void_reason TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX refunds_receipt ON payment_refunds(receipt_id,voided_at);
      CREATE UNIQUE INDEX refunds_reference ON payment_refunds(reference_no) WHERE reference_no!='' AND voided_at IS NULL;
      CREATE VIEW net_receipts AS SELECT p.id,p.contract_id,p.status,p.pay_date,p.promise_date,p.checkpoint_date,p.note,p.created_at,p.reference_no,
        p.amount AS original_amount,p.product_amount AS original_product_amount,
        p.amount-COALESCE(r.refunded_amount,0) AS amount,
        p.product_amount-COALESCE(r.refunded_product,0) AS product_amount,
        COALESCE(r.refunded_amount,0) AS refunded_amount
        FROM payments p LEFT JOIN (SELECT receipt_id,SUM(amount) refunded_amount,SUM(product_amount) refunded_product FROM payment_refunds WHERE voided_at IS NULL GROUP BY receipt_id) r ON r.receipt_id=p.id
        WHERE p.status='已到账';
      CREATE TRIGGER refunds_validate BEFORE INSERT ON payment_refunds WHEN NOT EXISTS(
        SELECT 1 FROM net_receipts p WHERE p.id=NEW.receipt_id AND NEW.refund_date>=p.pay_date AND NEW.amount<=p.amount
        AND p.product_amount IS NOT NULL AND NEW.product_amount<=p.product_amount AND NEW.amount-NEW.product_amount<=p.amount-p.product_amount
      ) BEGIN SELECT RAISE(ABORT,'退款日期、产品分配或可退余额无效'); END;
      CREATE TRIGGER refunded_receipt_guard BEFORE UPDATE ON payments WHEN EXISTS(SELECT 1 FROM payment_refunds WHERE receipt_id=OLD.id AND voided_at IS NULL)
        AND (NEW.contract_id!=OLD.contract_id OR NEW.amount!=OLD.amount OR NEW.pay_date IS NOT OLD.pay_date OR NEW.product_amount IS NOT OLD.product_amount OR NEW.status!=OLD.status)
        BEGIN SELECT RAISE(ABORT,'本笔到账已关联退款，请先核对退款记录'); END;
      CREATE TABLE business_tasks(
        id INTEGER PRIMARY KEY AUTOINCREMENT,entity TEXT NOT NULL CHECK(entity IN('contract','opportunity')),entity_id INTEGER NOT NULL,
        summary TEXT NOT NULL,assigned_to INTEGER NOT NULL REFERENCES users(id),due_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK(status IN('open','done')),result TEXT NOT NULL DEFAULT '',
        created_by INTEGER NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,updated_at TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1
      );
    `);
    for (const table of ['contracts','customers','opportunities']) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
        CREATE TRIGGER ${table}_version AFTER UPDATE ON ${table} WHEN NEW.version=OLD.version BEGIN UPDATE ${table} SET version=OLD.version+1 WHERE id=NEW.id; END;`);
    }
    for (const operation of ['INSERT','UPDATE']) {
      const suffix=operation.toLowerCase();
      for (const table of ['payments','contracts']) db.exec(`DROP TRIGGER ${table}_acceptance_${suffix}`);
      db.exec(`CREATE TRIGGER payments_acceptance_${suffix} BEFORE ${operation} ON payments WHEN NEW.status='已到账'
        AND NEW.amount+(SELECT COALESCE(SUM(amount),0) FROM net_receipts WHERE contract_id=NEW.contract_id AND id!=NEW.id)
        -COALESCE((SELECT SUM(amount) FROM payment_refunds WHERE receipt_id=NEW.id AND voided_at IS NULL),0)>(SELECT amount FROM contracts WHERE id=NEW.contract_id)
        BEGIN SELECT RAISE(ABORT,'CRM relationship or amount integrity violation: payments'); END;
        CREATE TRIGGER contracts_acceptance_${suffix} BEFORE ${operation} ON contracts WHEN typeof(NEW.amount)<>'integer'
        OR NEW.amount<(SELECT COALESCE(SUM(amount),0) FROM net_receipts WHERE contract_id=NEW.id)
        BEGIN SELECT RAISE(ABORT,'CRM relationship or amount integrity violation: contracts'); END;`);
    }
    for(const table of ['monthly_targets','receipt_verifications','payment_refunds','business_tasks'])for(const op of ['INSERT','UPDATE','DELETE'])db.exec(`CREATE TRIGGER ${table}_revision_${op.toLowerCase()} AFTER ${op} ON ${table} BEGIN UPDATE workspace_revision SET revision=revision+1 WHERE id=1; END;`);
    if(db.prepare('PRAGMA foreign_key_check').all().length)throw new Error('业务闭环升级外键检查失败');
    db.exec('INSERT INTO schema_version VALUES(38); UPDATE workspace_revision SET revision=revision+1 WHERE id=1; COMMIT');
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}
