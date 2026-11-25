export function migrateSalesMap(db){
 if(db.prepare('SELECT 1 FROM schema_version WHERE version=40').get())return;
 db.exec('BEGIN IMMEDIATE');
 try{db.exec(`
  ALTER TABLE customers ADD COLUMN detailed_address TEXT NOT NULL DEFAULT '';
  ALTER TABLE customers ADD COLUMN address_note TEXT NOT NULL DEFAULT '';
  CREATE TABLE customer_locations(
   id INTEGER PRIMARY KEY AUTOINCREMENT,customer_id INTEGER NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
   matched_address TEXT NOT NULL,longitude REAL NOT NULL CHECK(longitude BETWEEN -180 AND 180),latitude REAL NOT NULL CHECK(latitude BETWEEN -90 AND 90),
   coordinate_type TEXT NOT NULL DEFAULT 'gcj02' CHECK(coordinate_type='gcj02'),source TEXT NOT NULL CHECK(source IN('manual','amap')),
   poi_name TEXT NOT NULL DEFAULT '',poi_id TEXT NOT NULL DEFAULT '',precision TEXT NOT NULL DEFAULT '',
   verified_by INTEGER NOT NULL REFERENCES users(id),verified_at TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'confirmed' CHECK(state IN('confirmed','needs_review'))
  );
  CREATE TRIGGER customer_address_stale AFTER UPDATE OF detailed_address ON customers WHEN NEW.detailed_address!=OLD.detailed_address BEGIN
   UPDATE customer_locations SET state='needs_review' WHERE customer_id=NEW.id;
  END;
  CREATE TRIGGER customer_location_revision_insert AFTER INSERT ON customer_locations BEGIN UPDATE workspace_revision SET revision=revision+1 WHERE id=1; END;
  CREATE TRIGGER customer_location_revision_update AFTER UPDATE ON customer_locations BEGIN UPDATE workspace_revision SET revision=revision+1 WHERE id=1; END;
  CREATE TRIGGER customer_location_revision_delete AFTER DELETE ON customer_locations BEGIN UPDATE workspace_revision SET revision=revision+1 WHERE id=1; END;
  INSERT INTO schema_version VALUES(40);UPDATE workspace_revision SET revision=revision+1 WHERE id=1;COMMIT;
 `);}catch(e){db.exec('ROLLBACK');throw e;}
}
