export function migrateSalesAssistant(db){
 if(db.prepare('SELECT 1 FROM schema_version WHERE version=44').get())return;
 db.exec('BEGIN IMMEDIATE');
 try{
  db.exec(`CREATE TABLE assistant_tasks(
   id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL REFERENCES users(id),
   channel TEXT NOT NULL CHECK(channel IN('web','dingtalk')),status TEXT NOT NULL CHECK(status IN('queued','processing','needs_input','ready','confirmed','cancelled','failed','answered')),
   version INTEGER NOT NULL DEFAULT 1,batch_id INTEGER REFERENCES ai_import_batches(id),title TEXT NOT NULL DEFAULT '',error TEXT NOT NULL DEFAULT '',
   context TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(context)),result TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(result)),
   basis_hash TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,updated_at TEXT NOT NULL,confirmed_at TEXT);
  CREATE INDEX assistant_tasks_owner ON assistant_tasks(user_id,status,id);
  CREATE TABLE assistant_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,task_id INTEGER NOT NULL REFERENCES assistant_tasks(id),role TEXT NOT NULL CHECK(role IN('user','assistant')),content TEXT NOT NULL,files TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(files)),created_at TEXT NOT NULL);
  CREATE TABLE assistant_jobs(id INTEGER PRIMARY KEY AUTOINCREMENT,task_id INTEGER NOT NULL REFERENCES assistant_tasks(id),version INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN('queued','running','done','failed')),attempts INTEGER NOT NULL DEFAULT 0,available_at INTEGER NOT NULL DEFAULT 0,lease_until INTEGER NOT NULL DEFAULT 0,UNIQUE(task_id,version));
  CREATE TABLE assistant_events(id INTEGER PRIMARY KEY AUTOINCREMENT,source TEXT NOT NULL,event_id TEXT NOT NULL,task_id INTEGER REFERENCES assistant_tasks(id),user_id INTEGER REFERENCES users(id),result TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(result)),created_at TEXT NOT NULL,UNIQUE(source,event_id));
  CREATE TABLE assistant_deliveries(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER NOT NULL REFERENCES users(id),task_id INTEGER REFERENCES assistant_tasks(id),business_key TEXT NOT NULL UNIQUE,kind TEXT NOT NULL CHECK(kind IN('task','notification')),payload TEXT NOT NULL CHECK(json_valid(payload)),status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','sending','succeeded','failed','unknown','cancelled')),message_key TEXT NOT NULL DEFAULT '',error TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  ALTER TABLE ai_import_batches ADD COLUMN protocol_version INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE ai_import_batches ADD COLUMN assistant_task_id INTEGER REFERENCES assistant_tasks(id);
  INSERT INTO schema_version VALUES(44);`);
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('销售助手升级外键检查失败');
  db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error;}
}
