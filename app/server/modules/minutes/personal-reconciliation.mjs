import {createHash} from 'node:crypto';
import {one,run,transaction} from '../../database.mjs';
import {assert,now} from '../../domain.mjs';

const dayMs=86400000;
const epoch='1970-01-01T00:00:00.000Z';

// Incremental watermarks track creation time. A personal note can become
// visible later without changing its creation time. Walk the older, authorized
// listing separately, one page per regular run, and fetch only unknown IDs.
export async function reconcilePersonalMinutes({db,source,from,to,client,authorize,readRecords,saveRecords,audit}){
  if(from>=to)return;
  const key='minutes_personal_reconciliation:'+source.id;
  const previous=one(db,'SELECT value FROM settings WHERE key=?',key);
  let state=previous?JSON.parse(previous.value):null;
  if(state?.grant!==source.credential_key||state?.from!==from)state=null;
  if(state?.nextAt>Date.now())return;
  if(!state||state.status==='complete'){
    state={grant:source.credential_key,from,to,status:'running',cursor:null,visited:[],pages:0,imported:0,failures:0};
  }
  const persist=value=>run(db,'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,JSON.stringify(value));
  try{
    authorize();
    const page=await client.list({from:state.from===epoch?null:state.from,to:state.to,cursor:state.cursor});
    assert(Array.isArray(page.items)&&(page.next===null||typeof page.next==='string'&&page.next),'个人听记旧范围对账分页未完整返回',502);
    const tokenHash=page.next&&createHash('sha256').update(page.next).digest('base64url');
    assert(!tokenHash||!state.visited.includes(tokenHash),'个人听记旧范围对账返回了重复的游标',502);
    const records=await readRecords(page.items,state.from,state.to,true);
    transaction(db,()=>{
      authorize();
      saveRecords(records,null);
      const progress={...state,status:'running',cursor:page.next,visited:tokenHash?[...state.visited,tokenHash]:[],pages:state.pages+1,imported:state.imported+records.length,failures:0,nextAt:0};
      if(page.next===null){
        progress.status='complete';
        progress.completedAt=now();
        progress.nextAt=Date.now()+dayMs;
        audit(null,'个人听记旧范围对账完成',source.id,{from:progress.from,to:progress.to,pages:progress.pages,imported:progress.imported});
      }
      persist(progress);
    });
  }catch{
    // Keep a listing failure independent of the successful incremental run.
    // If consent changes while awaiting the provider, leave the old state alone.
    authorize();
    state.status='retrying';
    state.failures++;
    if(state.cursor&&state.failures===2){state.cursor=null;state.pages=0;state.visited=[];}
    state.nextAt=Date.now()+Math.min(3600000,300000*2**Math.min(4,state.failures-1));
    transaction(db,()=>{persist(state);if(state.failures===1)audit(null,'个人听记旧范围对账待重试',source.id,{from:state.from,to:state.to,pages:state.pages});});
  }
}
