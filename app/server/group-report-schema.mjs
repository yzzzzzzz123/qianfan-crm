export function migrateGroupReports(db){
 if(db.prepare('SELECT 1 FROM schema_version WHERE version=45').get())return;db.exec('BEGIN IMMEDIATE');
 try{db.exec(`CREATE TABLE assistant_group_reports(
 id INTEGER PRIMARY KEY AUTOINCREMENT,day TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN('morning','evening')),conversation_id TEXT NOT NULL,
 config_hash TEXT NOT NULL,out_track_id TEXT NOT NULL UNIQUE,snapshot TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(snapshot)),
 status TEXT NOT NULL CHECK(status IN('queued','sending','accepted','failed','unknown','skipped','cancelled','blocked')),
 attempts INTEGER NOT NULL DEFAULT 0,next_attempt_at INTEGER NOT NULL DEFAULT 0,error TEXT NOT NULL DEFAULT '',message_key TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(day,kind,conversation_id));
 CREATE INDEX assistant_group_reports_pending ON assistant_group_reports(status,next_attempt_at);
 INSERT INTO schema_version VALUES(45);`);if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('群推送升级外键校验失败');db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
}
