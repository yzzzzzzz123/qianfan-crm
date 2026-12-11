import {createHash,randomUUID} from 'node:crypto';
import {all,one,run} from './database.mjs';
import {assert,now,text} from './domain.mjs';
import {validateUpload,inputHash} from './ai-intake.mjs';
import {intakeCatalog,saveIntake,readBatch,handleAIImports} from './modules/ai-imports.mjs';
import {intakeSchema,intakeTypes} from '../public/modules/intake-schema.js';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const parse=JSON.parse;
const allowedTypes=new Set(['customer','contact','opportunity','activity','quote','contract','contract_attachment','contract_archive','payment','payment_receive','payment_checkpoint']);
const statuses=['queued','processing','needs_input','ready','confirmed','cancelled','failed','answered'];
const editable=new Set(['needs_input','ready','failed','queued','processing']);
const meaning=operations=>operations.map(o=>({type:o.type,action:o.action,target_id:o.target_id||null,data:o.data}));
const failure=error=>error.status?error.message:'助手处理未完成，业务资料尚未入库，请重试';

// All entry points receive a verified CRM actor. No message or model may choose it.
export function createSalesAssistant({db,ai,context,write,afterCommit=()=>{},transport,deployment='local',env={},clock=()=>Date.now()}){
 let stopped=false,timer=null,running=null;
 const actor=id=>{const a=one(db,"SELECT * FROM users WHERE id=? AND active=1 AND business_member=1 AND developer_admin=0 AND role IN('sales','admin')",id);assert(a,'当前成员不可使用销售助手',403);return a;};
 function task(user,id,{edit=false}={}){
  const current=actor(user.id),row=one(db,'SELECT * FROM assistant_tasks WHERE id=?',Number(id));
  assert(row&&(row.user_id===current.id||!edit&&current.role==='admin'),'助手任务不存在或无权访问',404);return row;
 }
 function config(){return {channel_enabled:env.CRM_ASSISTANT_ENABLED==='true',robot_code:env.CRM_ASSISTANT_ROBOT_CODE||'',card_template_id:env.CRM_ASSISTANT_CARD_TEMPLATE_ID||'',...parse(one(db,"SELECT value FROM settings WHERE key='sales_assistant'")?.value||'{}')};}
 function describe(user){
  const c=config(),a=actor(user.id);
  return {name:c.name||'千帆销售助手',ai_configured:!!ai.configured,channel_enabled:!!c.channel_enabled,channel_configured:!!transport?.configured,channel_state:transport?.status?.()||'unconfigured',local:deployment!=='production',daily_status:'awaiting_rules',daily_time:c.daily_time||'09:00',...(a.role==='admin'?{robot_code:c.robot_code||env.CRM_ASSISTANT_ROBOT_CODE||'',card_template_id:c.card_template_id||env.CRM_ASSISTANT_CARD_TEMPLATE_ID||'',corp_configured:!!env.DINGTALK_CORP_ID}: {})};
 }
 function detail(user,id){
  const t=task(user,id),batch=t.batch_id?readBatch(db,t.batch_id,user):null;
  return {...t,context:parse(t.context),result:parse(t.result),basis_hash:undefined,
   can_confirm:t.user_id===user.id&&t.status==='ready',can_edit:t.user_id===user.id&&editable.has(t.status),
   messages:all(db,'SELECT id,role,content,files,created_at FROM assistant_messages WHERE task_id=? ORDER BY id',t.id).map(m=>({...m,files:parse(m.files).map(f=>({name:f.name,bytes:Buffer.from(f.base64,'base64').length}))})),batch};
 }
 function list(user,query={}){
  const a=actor(user.id);assert(!query.status||statuses.includes(query.status),'任务状态无效');
  const team=query.scope==='team';assert(!team||a.role==='admin','仅管理员可查看团队任务',403);
  return {config:describe(a),tasks:all(db,'SELECT t.id,t.user_id,u.name user_name,t.channel,t.status,t.version,t.title,t.error,t.created_at,t.updated_at FROM assistant_tasks t JOIN users u ON u.id=t.user_id WHERE (? OR t.user_id=?) ORDER BY t.id DESC LIMIT 200',team?1:0,a.id).filter(t=>!query.status||t.status===query.status)};
 }
 function delivery(t){
  if(t.channel!=='dingtalk')return;
  const key=`task:${t.id}:${t.version}:${t.status}`;
  run(db,"INSERT OR IGNORE INTO assistant_deliveries(user_id,task_id,business_key,kind,payload,created_at,updated_at) VALUES(?,?,?,'task',?,?,?)",t.user_id,t.id,key,JSON.stringify({task_id:t.id,version:t.version,status:t.status,track_id:'qf-assistant-'+randomUUID()}),now(),now());
 }
 function create(user,b,{channel='web',eventId}={}){
  const a=actor(user.id);assert(Object.keys(b).every(k=>['text','files','context'].includes(k)),'助手消息包含不支持字段');validateUpload(b);
  return write(a,()=>{
   if(eventId){const e=one(db,'SELECT * FROM assistant_events WHERE source=? AND event_id=?','dingtalk',eventId);if(e){assert(e.user_id===a.id,'消息身份不一致',403);return {id:e.task_id,replayed:true};}}
   assert(one(db,"SELECT COUNT(*) n FROM assistant_tasks WHERE user_id=? AND status IN('queued','processing')",a.id).n<10,'你的待处理任务较多，请稍后继续',429);
   const id=context(a).insert('assistant_tasks',{user_id:a.id,channel,status:'queued',title:(b.text||b.files?.[0]?.name||'资料识别').slice(0,100),context:JSON.stringify(b.context||{}),created_at:now(),updated_at:now()});
   context(a).insert('assistant_messages',{task_id:id,role:'user',content:b.text||'',files:JSON.stringify(b.files||[]),created_at:now()});
   run(db,'INSERT INTO assistant_jobs(task_id,version) VALUES(?,1)',id);
   if(eventId)context(a).insert('assistant_events',{source:'dingtalk',event_id:eventId,task_id:id,user_id:a.id,created_at:now()});
   context(a).audit(a,'创建销售助手任务','assistant',id,{channel});delivery(task(a,id));return {id,message:'已接收，正在排队整理资料'};
  });
 }
 function reply(user,id,b){
  const t=task(user,id,{edit:true});assert(Object.keys(b).every(k=>['text','files','version'].includes(k)),'补充消息包含不支持字段');assert(b.version===t.version,'任务已更新，请查看最新内容',409);assert(editable.has(t.status),'当前任务不能继续补充',409);validateUpload(b);
  const messages=all(db,"SELECT files FROM assistant_messages WHERE task_id=? AND role='user'",t.id),files=messages.flatMap(m=>parse(m.files));validateUpload({text:b.text,files:[...files,...b.files||[]]});
  return write(actor(user.id),()=>{
   context(user).insert('assistant_messages',{task_id:t.id,role:'user',content:b.text||'',files:JSON.stringify(b.files||[]),created_at:now()});
   run(db,"UPDATE assistant_tasks SET version=version+1,status='queued',error='',updated_at=? WHERE id=?",now(),t.id);
   run(db,'INSERT INTO assistant_jobs(task_id,version) VALUES(?,?)',t.id,t.version+1);return {id:t.id,message:'补充内容已接收，将重新整理并生成新草稿'};
  });
 }
 function scopedContext(a,id){return {...context(a),assistantTask:id};}
 function basis(operations,a){
  const rows=new Map(),add=(table,id)=>{if(!Number.isSafeInteger(Number(id))||Number(id)<=0)return;const key=table+':'+id;if(rows.has(key))return;const r=one(db,`SELECT * FROM ${table} WHERE id=?`,Number(id));rows.set(key,r||null);return r;};
  const addContract=id=>{const c=add('contracts',id);if(!c)return;add('customers',c.customer_id);if(c.opportunity_id)add('opportunities',c.opportunity_id);
   for(const table of ['contract_items','payments'])rows.set(table+':contract:'+id,all(db,`SELECT * FROM ${table} WHERE contract_id=? ORDER BY id`,id));
   rows.set('allocations:'+id,all(db,'SELECT a.* FROM payment_item_allocations a JOIN payments p ON p.id=a.receipt_id WHERE p.contract_id=? ORDER BY a.receipt_id,a.item_id',id));
  };
  for(const o of operations){
   const d=o.data||{},table=intakeSchema[o.type]?.table;
   if(o.target_id){if(table)add(table,o.target_id);if(o.type.startsWith('payment')){const p=add('payments',o.target_id);if(p)addContract(p.contract_id);}if(o.type==='contract_item'){const i=add('contract_items',o.target_id);if(i)addContract(i.contract_id);}if(o.type==='contract')addContract(o.target_id);}
   if(d.customer_id)add('customers',d.customer_id);if(d.opportunity_id){const o=add('opportunities',d.opportunity_id);if(o)add('customers',o.customer_id);}if(d.primary_contact_id)add('contacts',d.primary_contact_id);if(d.contract_id)addContract(d.contract_id);
   for(const id of [...(d.product_ids||[]),...(d.items||[]).map(i=>i.product_id)].filter(Boolean))add('product_catalog',id);
  }
  rows.set('rules',one(db,"SELECT value FROM settings WHERE key='rules'")?.value);rows.set('actor',{id:a.id,role:a.role,ding_user_id:a.ding_user_id});return hash([...rows].sort(([a],[b])=>a.localeCompare(b)));
 }
 function normalise(prepared,a){
  assert(prepared&&Array.isArray(prepared.operations)&&Array.isArray(prepared.questions),'助手识别结果无效');
  assert(prepared.operations.length<=50,'单个助手任务最多50条操作，请拆分资料');
  return {...prepared,operations:prepared.operations.map(op=>{
   assert(allowedTypes.has(op.type),'该管理操作暂不通过销售助手处理，请前往后台');
   assert(op.action==='create'||['customer','contact','opportunity','contract'].includes(op.type)&&op.action==='update','此项修改请在对应业务页面核对');
   const data={...op.data};
   if(['customer','opportunity','contract'].includes(op.type)&&op.action==='create'){
    assert(data.owner_id===undefined||Number(data.owner_id)===a.id,'助手只能为当前成员登记资料',403);data.owner_id=a.id;delete data.owner_name;
   }
   if(op.type==='activity'){
    if(data.update_plan===undefined)data.update_plan=false;
    if(data.update_plan===true){const o=one(db,'SELECT next_action,follow_date,updated_at FROM opportunities WHERE id=?',Number(data.opportunity_id));assert(o,'先明确本次跟进的商机');data.expected_plan={...o};data.plan_confirmed=true;}
   }
   return {...op,data};
  })};
 }
 function query(a,q){
  assert(q&&Object.keys(q).every(k=>['type','q','month'].includes(k)),'查询条件无效');const types={customers:'客户',opportunities:'商机',contracts:'合同',collections:'回款',commissions:'提成'};assert(Object.hasOwn(types,q.type),'暂不支持此类查询');
  const keyword=text(q.q||'','查询关键词',100,false).trim().toLowerCase();assert(!q.month||/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month),'查询月份无效');
  const S=context(a).state(a,q.month?{commissionPeriod:q.month}:{}),cash=n=>typeof n==='number'?'¥'+(n/100).toLocaleString('zh-CN',{maximumFractionDigits:2}):'待核对';
  let records=[];
  if(q.type==='customers')records=S.customers.map(c=>({label:c.name,summary:c.detailed_address||c.region||'地址待补充',route:'customers',entity:'customer',id:c.id}));
  if(q.type==='opportunities')records=S.opportunities.map(o=>({label:o.name,summary:`${o.stage} · ${o.next_action||'行动待安排'}`,route:'opportunities',entity:'opportunity',id:o.id}));
  if(q.type==='contracts')records=S.contracts.map(c=>({label:c.name,summary:`${c.contract_no||c.code} · 合同 ${cash(c.amount)} · 待回款 ${cash(c.outstanding)}`,route:'contracts',entity:'contract',id:c.id}));
  if(q.type==='collections')records=S.contracts.flatMap(c=>c.payments.filter(p=>!q.month||String(p.pay_date||p.promise_date||'').startsWith(q.month)).map(p=>({label:c.name,summary:`${p.status} · ${cash(p.amount)} · ${p.pay_date||p.promise_date||'日期待补'}`,route:'collections',entity:'contract',id:c.id})));
  if(q.type==='commissions')records=(S.commission.realtime_previews||[]).filter(p=>p.sales_id===a.id).map(p=>({label:p.kind==='management'?'团队管理提成':'个人提成',summary:`${S.commission.period} · ${cash(p.total)}${p.partial?' · 仍有待核对事项':''}`,route:'commissions'}));
  const matches=records.filter(r=>(r.label+' '+r.summary).toLowerCase().includes(keyword));return {summary:`找到${matches.length}项${types[q.type]}，仅包含当前账号有权查看的数据。`,records:matches.slice(0,30),truncated:matches.length>30};
 }
 async function processJob(job){
  const t=one(db,'SELECT * FROM assistant_tasks WHERE id=?',job.task_id);if(!t||t.version!==job.version||t.status!=='queued'){run(db,"UPDATE assistant_jobs SET status='done' WHERE id=?",job.id);return;}
  const claim=run(db,"UPDATE assistant_jobs SET status='running',attempts=attempts+1,lease_until=? WHERE id=? AND status='queued'",clock()+300000,job.id);if(claim.changes!==1)return;run(db,"UPDATE assistant_tasks SET status='processing',updated_at=? WHERE id=?",now(),t.id);
  try{
   const a=actor(t.user_id),messages=all(db,"SELECT content,files FROM assistant_messages WHERE task_id=? AND role='user' ORDER BY id",t.id),body={text:messages.map(m=>m.content).filter(Boolean).join('\n用户补充：\n'),files:messages.flatMap(m=>parse(m.files)),context:parse(t.context)};
   validateUpload(body);const catalog={...intakeCatalog(context(a).state(a)),assistant_mode:true,assistant_history:all(db,'SELECT role,content FROM assistant_messages WHERE task_id=? ORDER BY id DESC LIMIT 20',t.id).reverse(),last_questions:t.batch_id?readBatch(db,t.batch_id,a).questions:[]};
   const prepared=await ai.prepare(body,catalog);if(stopped)return;
   const current=actor(t.user_id),latest=one(db,'SELECT * FROM assistant_tasks WHERE id=?',t.id);if(latest.version!==job.version||latest.status!=='processing'){run(db,"UPDATE assistant_jobs SET status='done' WHERE id=?",job.id);return;}
   write(current,()=>{
    if(prepared.query){assert(!prepared.operations?.length,'查询和写入请分为两个任务');const result=query(current,prepared.query);run(db,"UPDATE assistant_tasks SET status='answered',result=?,error='',updated_at=? WHERE id=?",JSON.stringify(result),now(),t.id);}
    else{
     const normal=normalise(prepared,current),ctx=scopedContext(current,t.id),saved=saveIntake(ctx,body,normal),batch=readBatch(db,saved.id,current);
     assert(batch.assistant_task_id===t.id,'相同资料已存在，请查看原接收记录，避免重复录入',409);
     if(t.batch_id&&t.batch_id!==batch.id)run(db,"UPDATE ai_import_batches SET state='cancelled' WHERE id=? AND state='draft'",t.batch_id);
     run(db,'UPDATE assistant_tasks SET status=?,batch_id=?,error=?,basis_hash=?,updated_at=? WHERE id=?',batch.errors.length?'needs_input':'ready',batch.id,'',basis(batch.operations,current),now(),t.id);
    }
    const done=task(current,t.id),b=done.batch_id?readBatch(db,done.batch_id,current):null;context(current).insert('assistant_messages',{task_id:t.id,role:'assistant',content:done.status==='answered'?parse(done.result).summary:[b.summary,...new Set([...b.questions,...b.errors.map(e=>e.message)])].join('\n'),created_at:now()});run(db,"UPDATE assistant_jobs SET status='done' WHERE id=?",job.id);delivery(done);
   });
  }catch(error){
   if(stopped)return;const latest=one(db,'SELECT * FROM assistant_tasks WHERE id=?',t.id);if(!latest||latest.version!==job.version||latest.status==='cancelled')return;
   if(error.status===429&&job.attempts<3){run(db,"UPDATE assistant_jobs SET status='queued',available_at=?,lease_until=0 WHERE id=?",clock()+3000*(job.attempts+1),job.id);run(db,"UPDATE assistant_tasks SET status='queued',error=?,updated_at=? WHERE id=?",failure(error),now(),t.id);}
   else {run(db,"UPDATE assistant_jobs SET status='failed' WHERE id=?",job.id);run(db,"UPDATE assistant_tasks SET status='failed',error=?,updated_at=? WHERE id=?",failure(error),now(),t.id);delivery(latest&&{...latest,status:'failed'});}
  }
 }
 function revalidate(a,t){
  const ctx=scopedContext(a,t.id);handleAIImports({...ctx,path:`/api/ai/batches/${t.batch_id}/validate`,method:'POST',b:{}});return readBatch(db,t.batch_id,a);
 }
 function confirm(user,id,version){
  const t=task(user,id,{edit:true});if(t.status==='confirmed')return {id:t.id,message:'本任务已入库，未重复执行',result:parse(t.result)};
  assert(t.status==='ready'&&t.version===version,'草稿已变化或尚未补齐，请核对最新任务',409);
  const result=write(actor(user.id),()=>{
   const a=actor(user.id),original=readBatch(db,t.batch_id,a),changed=basis(original.operations,a)!==t.basis_hash;
   const fresh=revalidate(a,t);
   if(changed||fresh.errors.length||hash(meaning(fresh.operations))!==hash(meaning(original.operations))){
    run(db,'UPDATE assistant_tasks SET status=?,version=version+1,basis_hash=?,updated_at=? WHERE id=?',fresh.errors.length?'needs_input':'ready',basis(fresh.operations,a),now(),t.id);delivery(task(a,t.id));return {id:t.id,requires_confirmation:true,message:'关联资料或校验结果已更新，请查看最新草稿后再确认'};
   }
   const result=handleAIImports({...scopedContext(a,t.id),path:`/api/ai/batches/${t.batch_id}/confirm`,method:'POST',b:{version:fresh.version,acknowledged:true}});
   run(db,"UPDATE assistant_tasks SET status='confirmed',version=version+1,result=?,confirmed_at=?,updated_at=? WHERE id=?",JSON.stringify(result),now(),now(),t.id);context(a).audit(a,'确认销售助手入库','assistant',t.id,{batch_id:t.batch_id});delivery(task(a,t.id));return {...result,id:t.id,batch_id:t.batch_id};
  });
  queueMicrotask(()=>{Promise.resolve().then(afterCommit).catch(()=>{});});return result;
 }
 function cancel(user,id,version){const t=task(user,id,{edit:true});assert(t.version===version&&!['confirmed','cancelled','answered'].includes(t.status),'任务已处理或版本已变化',409);return write(actor(user.id),()=>{run(db,"UPDATE assistant_tasks SET status='cancelled',version=version+1,updated_at=? WHERE id=?",now(),t.id);if(t.batch_id)run(db,"UPDATE ai_import_batches SET state='cancelled' WHERE id=? AND state='draft'",t.batch_id);delivery(task(user,t.id));return {id:t.id,message:'任务已取消，业务资料未入库'};});}
 function configure(user,b){const a=actor(user.id);assert(a.role==='admin','仅管理员可配置助手',403);assert(Object.keys(b).every(k=>['name','channel_enabled','robot_code','card_template_id','daily_time'].includes(k)),'配置包含不支持字段');assert(typeof b.channel_enabled==='boolean','请选择钉钉接入状态');assert(/^([01]\d|2[0-3]):[0-5]\d$/.test(b.daily_time||'09:00'),'推送时间格式无效');if(b.channel_enabled)assert(transport?.configured,'请先在服务器配置钉钉应用凭据',422);const value={name:text(b.name||'千帆销售助手','助手名称',40),channel_enabled:b.channel_enabled,robot_code:text(b.robot_code||'','机器人编码',200,false),card_template_id:text(b.card_template_id||'','确认卡片模板ID',200,false),daily_time:b.daily_time||'09:00'};run(db,"INSERT INTO settings(key,value) VALUES('sales_assistant',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",JSON.stringify(value));context(a).audit(a,'配置销售助手','assistant',null,{...value});return {message:'配置已保存；机器人连接配置需重载服务生效，每日推送等待定义内容'};}
 async function kick(){
  if(stopped)return;if(running)return running;
  running=(async()=>{run(db,"UPDATE assistant_jobs SET status='queued',lease_until=0 WHERE status='running' AND lease_until<?",clock());run(db,"UPDATE assistant_tasks SET status='queued' WHERE status='processing' AND id IN(SELECT task_id FROM assistant_jobs WHERE status='queued' AND version=assistant_tasks.version)");
   const jobs=all(db,"SELECT * FROM assistant_jobs WHERE status='queued' AND available_at<=? ORDER BY id LIMIT 2",clock());await Promise.allSettled(jobs.map(processJob));if(!stopped)await flushDeliveries();
  })().finally(()=>{running=null;});return running;
 }
 async function flushDeliveries(){
  if(deployment!=='production'||!config().channel_enabled||!transport?.configured)return;
  run(db,"UPDATE assistant_deliveries SET status='unknown',error='服务中断期间投递结果未确认，请先核对钉钉记录',updated_at=? WHERE status='sending' AND updated_at<?",now(),new Date(clock()-300000).toISOString());
  const rows=all(db,"SELECT * FROM assistant_deliveries WHERE status='pending' ORDER BY id LIMIT 10");
  for(const row of rows){
   try{const a=actor(row.user_id),payload=parse(row.payload),current=row.task_id?detail(a,row.task_id):null;
    if(current&&(current.version!==payload.version||current.status!==payload.status)){run(db,"UPDATE assistant_deliveries SET status='cancelled',updated_at=? WHERE id=? AND status='pending'",now(),row.id);continue;}
    assert(a.ding_user_id,'销售尚未绑定钉钉企业身份',422);const claimed=run(db,"UPDATE assistant_deliveries SET status='sending',updated_at=? WHERE id=? AND status='pending'",now(),row.id);if(claimed.changes!==1)continue;
    const result=await transport.send({actor:a,task:current,delivery:{...row,payload},config:config()});
    assert(result?.accepted===true&&result.messageKey,'钉钉尚未确认接纳该条消息',502);run(db,"UPDATE assistant_deliveries SET status='succeeded',message_key=?,updated_at=? WHERE id=?",result.messageKey,now(),row.id);
   }catch(error){run(db,'UPDATE assistant_deliveries SET status=?,error=?,updated_at=? WHERE id=?',error.ambiguous?'unknown':'failed',failure(error),now(),row.id);}
  }
 }
 function resolveIdentity(corpId,userId){
  assert(corpId===env.DINGTALK_CORP_ID&&typeof userId==='string'&&userId.length>0,'钉钉消息身份无效',403);
  const candidates=all(db,"SELECT * FROM users WHERE ding_user_id=? AND active=1 AND business_member=1 AND developer_admin=0 AND role IN('sales','admin')",userId);assert(candidates.length===1,'该钉钉成员尚未唯一绑定CRM账号',403);return actor(candidates[0].id);
 }
 function receive({corpId,userId,eventId,text:content,files=[]}){
  assert(deployment==='production'&&config().channel_enabled,'当前环境未启用钉钉助手接收',403);assert(typeof eventId==='string'&&eventId.length>0&&eventId.length<=300,'钉钉消息编号无效',403);const a=resolveIdentity(corpId,userId);
  return write(a,()=>receiveVerified(a,eventId,content,files));
 }
 function receiveVerified(a,eventId,content,files){
  const replay=one(db,"SELECT * FROM assistant_events WHERE source='dingtalk' AND event_id=?",eventId);if(replay){assert(replay.user_id===a.id,'消息身份不一致',403);return parse(replay.result||'{}').id?parse(replay.result):{id:replay.task_id,replayed:true};}
  const cmd=String(content||'').trim().match(/^(确认|取消|补充)\s*#?(\d+)(?:[\/\-](\d+))?(?:\s+([\s\S]+))?$/);
  if(cmd){const t=task(a,Number(cmd[2]),{edit:true});const version=Number(cmd[3]);assert(Number.isInteger(version)&&version>0,'请使用助手消息中包含版本号的确认／补充指令');const result=cmd[1]==='确认'?confirm(a,t.id,version):cmd[1]==='取消'?cancel(a,t.id,version):reply(a,t.id,{text:cmd[4]||'',files,version});context(a).insert('assistant_events',{source:'dingtalk',event_id:eventId,task_id:t.id,user_id:a.id,result:JSON.stringify(result),created_at:now()});return result;}
  const active=all(db,"SELECT * FROM assistant_tasks WHERE user_id=? AND channel='dingtalk' AND status IN('needs_input','ready','queued','processing','failed') ORDER BY id DESC LIMIT 2",a.id),explicitNew=/^新任务[：:\s]/.test(content||'');
  if(!explicitNew&&active.length===1){
   const current=active[0];
   if(/^(确认|好的|可以了|取消)$/.test(String(content).trim())){
    const result={id:current.id,confirmation_required:true};queueNotification(a.id,{businessKey:'clarify:'+eventId,title:'请确认当前版本',body:`请点击任务卡片按钮，或回复：确认 ${current.id}/${current.version}；取消请回复：取消 ${current.id}/${current.version}`,route:'intake'});context(a).insert('assistant_events',{source:'dingtalk',event_id:eventId,task_id:current.id,user_id:a.id,result:JSON.stringify(result),created_at:now()});return result;
   }
   const result=reply(a,current.id,{text:content||'',files,version:current.version});context(a).insert('assistant_events',{source:'dingtalk',event_id:eventId,task_id:current.id,user_id:a.id,result:JSON.stringify(result),created_at:now()});return result;
  }
  if(!explicitNew&&active.length>1){const result={selection_required:true};queueNotification(a.id,{businessKey:'select:'+eventId,title:'请选择要继续的任务',body:active.map(t=>`#${t.id} · ${t.title}；补充请回复：补充 ${t.id}/${t.version} 你的内容`).join('\n')+'\n也可回复“新任务：你的内容”开始另一项。',route:'intake'});context(a).insert('assistant_events',{source:'dingtalk',event_id:eventId,user_id:a.id,result:JSON.stringify(result),created_at:now()});return result;}
  return create(a,{text:explicitNew?String(content).replace(/^新任务[：:\s]+/,''):content||'',files},{channel:'dingtalk',eventId});
 }
 function cardAction({corpId,userId,eventId,outTrackId,action}){
  assert(['confirm','cancel'].includes(action),'卡片动作无效');const d=all(db,"SELECT * FROM assistant_deliveries WHERE kind='task' AND status='succeeded'").find(d=>parse(d.payload).track_id===outTrackId);assert(d,'确认卡片不存在或未成功发送',404);const p=parse(d.payload);return receive({corpId,userId,eventId,text:`${action==='confirm'?'确认':'取消'} ${d.task_id}/${p.version}`});
 }
 function queueNotification(userId,{businessKey,title,body,route}){
  const a=actor(userId);assert(typeof businessKey==='string'&&businessKey.length<=400,'推送标识无效');text(title,'推送标题',100);text(body,'推送内容',5000);assert(['intake','workbench','customers','opportunities','contracts','collections','commissions'].includes(route),'推送入口无效');
  run(db,"INSERT OR IGNORE INTO assistant_deliveries(user_id,business_key,kind,payload,created_at,updated_at) VALUES(?,?,'notification',?,?,?)",a.id,'notice:'+a.id+':'+businessKey,JSON.stringify({title,body,route}),now(),now());
 }
 function deliveryLog(user){const a=actor(user.id);return all(db,'SELECT d.id,d.user_id,u.name user_name,d.task_id,d.kind,d.status,d.message_key,d.error,d.created_at,d.updated_at FROM assistant_deliveries d JOIN users u ON u.id=d.user_id WHERE (? OR d.user_id=?) ORDER BY d.id DESC LIMIT 100',a.role==='admin'?1:0,a.id);}
 return {create,reply,confirm,cancel,detail,list,describe,configure,receive,resolveIdentity,cardAction,queueNotification,deliveryLog,kick,config,
  start(){stopped=false;if(!timer){timer=setInterval(()=>void kick().catch(()=>{}),1000);timer.unref();}return ()=>{stopped=true;clearInterval(timer);timer=null;};},
  async shutdown(){stopped=true;clearInterval(timer);timer=null;await running;await transport?.stop?.();},
  async afterWrite(){afterCommit();await kick();}};
}
