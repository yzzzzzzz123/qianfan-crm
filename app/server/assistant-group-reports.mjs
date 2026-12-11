import {createHash,randomUUID} from 'node:crypto';
import {all,one,run} from './database.mjs';
import {assert,now} from './domain.mjs';
import {businessDate} from './performance-ledger.mjs';
import {performanceInputs} from './performance-inputs.mjs';
import {performanceFor} from './modules/incentives.mjs';
import {isChinaWorkday,workdayCalendars} from './china-workdays.mjs';
import {matchesGroupSalesName,groupSalesNames,groupReportName,groupReportParams,sampleGroupReport} from '../public/modules/group-report-format.js';
const digest=x=>createHash('sha256').update(JSON.stringify(x??null)).digest('hex');
const chinaTime=value=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date(value));
const sum=(rows,key)=>rows.reduce((n,r)=>n+(r[key]||0),0);
export function createAssistantGroupReports({db,getRules,transport,deployment='local',clock=()=>Date.now()}){
 let timer,running,stopped=false;
 const admin=a=>{const u=one(db,"SELECT * FROM users WHERE id=? AND active=1 AND business_member=1 AND developer_admin=0 AND role='admin'",a.id);assert(u,'仅管理员可管理群推送',403);return u;};
 const config=()=>({enabled:false,conversation_id:'',robot_code:'',morning_template_id:'',evening_template_id:'',sales_ids:[],...JSON.parse(one(db,"SELECT value FROM settings WHERE key='assistant_group_report'")?.value||'{}')});
 const configHash=c=>digest([c.conversation_id,c.robot_code,c.morning_template_id,c.evening_template_id,c.sales_ids,c.identity_snapshot,groupSalesNames]);
 function members(c){
  assert(Array.isArray(c.sales_ids)&&c.sales_ids.length===4&&new Set(c.sales_ids).size===4,'请绑定四位不同的CRM销售');
  const users=c.sales_ids.map(id=>one(db,"SELECT * FROM users WHERE id=? AND active=1 AND business_member=1 AND developer_admin=0 AND role='sales'",id));
  assert(users.every((u,i)=>u && matchesGroupSalesName(groupSalesNames[i],u.name)),'销售绑定须依次为韦宇宁、王德丽、刘国庆、祝天，请核对当前账号');
  assert(users.every(u=>u.ding_user_id)&&new Set(users.map(u=>u.ding_user_id)).size===4,'四位销售须绑定各自唯一的企业钉钉账号');
  if(c.enabled&&c.identity_snapshot)assert(users.every((u,i)=>u.ding_user_id===c.identity_snapshot[i]?.ding_user_id),'销售钉钉绑定已变化，请重新核对群推送配置');
  return users.map((user,i)=>({...user, name:groupSalesNames[i]}));
 }
 function describe(a){admin(a);const c=config();let binding_error='';try{members(c);}catch(e){binding_error=e.message;}
  return {...c,group_name:groupReportName,sales_names:groupSalesNames,local:deployment!=='production',transport_configured:!!transport?.configured,binding_error,calendar_years:Object.keys(workdayCalendars),schedule:[{kind:'morning',time:'09:17',title:'每日工作大纲'},{kind:'evening',time:'18:12',title:'每日销售数据'}],timezone:'Asia/Shanghai',calendar:'法定工作日（含调休）',renewals_excluded:true};
 }
 function configure(a,b){
  a=admin(a);assert(Object.keys(b).every(k=>['enabled','conversation_id','robot_code','morning_template_id','evening_template_id','sales_ids','confirmed'].includes(k)),'群推送配置包含未知字段');assert(typeof b.enabled==='boolean','请选择群推送开关');
  const old=config(),c={...old,...b};delete c.confirmed;delete c.identity_snapshot;
  for(const key of ['conversation_id','robot_code','morning_template_id','evening_template_id'])assert(typeof c[key]==='string'&&c[key].length<=200&&!/[\r\n<>]/.test(c[key]),'群、机器人或模板配置无效');
  assert(!c.conversation_id||/^cid\S+$/.test(c.conversation_id),'请填写真实openConversationId');
  assert(Array.isArray(c.sales_ids)&&c.sales_ids.length===4&&c.sales_ids.every(id=>id===null||Number.isSafeInteger(id)&&id>0),'请按顺序选择四位销售');
  if(c.enabled){assert(deployment==='production','本地仅预览，正式群定时发送须在服务器启用',409);assert(transport?.configured&&c.conversation_id&&c.robot_code&&c.morning_template_id&&c.evening_template_id,'请先配置企业应用、群、机器人和两份已发布模板');members(c);assert(b.confirmed===true,'请核对正式群、四个真实@账号及手机电脑卡片显示后启用');isChinaWorkday(chinaTime(clock()).slice(0,10));}
  if(c.enabled)c.identity_snapshot=members(c).map(u=>({id:u.id,ding_user_id:u.ding_user_id}));
  c.enabled_since=c.enabled?old.enabled&&configHash(old)===configHash(c)?old.enabled_since:new Date(clock()).toISOString():null;c.operator_id=a.id;
  run(db,"INSERT INTO settings(key,value) VALUES('assistant_group_report',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",JSON.stringify(c));run(db,"INSERT INTO audit(user_id,action,entity,detail,created_at) VALUES(?,'配置销售群日报','assistant_group_report',?,?)",a.id,JSON.stringify({enabled:c.enabled,conversation_id:c.conversation_id,sales_ids:c.sales_ids}),now());return {message:c.enabled?'群推送已启用，将从下一发送时点开始；不追发此前的提醒':'群推送配置已保存，当前关闭'};
 }
 function build(c,day,kind,previous=null){
  assert(['morning','evening'].includes(kind),'群报类型无效');const people=members(c),generated_at=chinaTime(clock());
  if(kind==='morning')return {kind,day,generated_at,source:'crm',sales:people.map(u=>({id:u.id,name:u.name})),facts:[]};
  const inputs=performanceInputs(db),rules=getRules(),month=day.slice(0,7),floor=businessDate(c.enabled_since)||day,ids=new Set(people.map(u=>u.id)),facts=[];
  const add=(key,metric,owner_id,date,value)=>{date=businessDate(date);if(ids.has(owner_id)&&date>=floor&&date<=day)facts.push({key,metric,owner_id,date,value});};
  for(const row of all(db,'SELECT id,owner_id,created_at FROM customers'))add('customer:'+row.id,'customers',row.owner_id,row.created_at,1);
  for(const o of inputs.opportunities)if(!o.archived_at&&o.sale_type!=='续费'&&o.procurement_relation!=='continuation')add('opportunity:'+o.id,'funnel',o.created_owner_id??o.owner_id,o.created_at,o.initial_amount??o.amount);
  for(const p of all(db,"SELECT p.id,p.amount,p.pay_date,c.owner_id FROM payments p JOIN contracts c ON c.id=p.contract_id WHERE p.status='已到账' AND p.pay_date IS NOT NULL AND c.retired_at IS NULL"))add('receipt:'+p.id,'received',p.owner_id,p.pay_date,p.amount);
  for(const r of all(db,'SELECT r.id,r.amount,r.refund_date,c.owner_id FROM payment_refunds r JOIN payments p ON p.id=r.receipt_id JOIN contracts c ON c.id=p.contract_id WHERE r.voided_at IS NULL AND c.retired_at IS NULL'))add('refund:'+r.id,'refunds',r.owner_id,r.refund_date,r.amount);
  const sales=people.map(u=>{const p=performanceFor(db,rules,u,month,{inputs});const start=new Date(floor.slice(0,7)+'-01T12:00:00Z');for(let date=new Date(start);date.toISOString().slice(0,7)<=month;date.setUTCMonth(date.getUTCMonth()+1)){const m=date.toISOString().slice(0,7),score=m===month?p:performanceFor(db,rules,u,m,{inputs});for(const x of score.score_ledger||[])if(x.counted)add(`score:${u.id}:${x.kind}:${x.source_id}`,'points',u.id,x.date,x.points);}return {id:u.id,name:u.name,target:p.monthly_target||0,actual:p.actual||0,total:p.total??null,manual:p.final_score!=null,locked:p.status==='confirmed'};});
  for(const s of sales)for(const metric of ['customers','funnel','received','refunds','points'])s[metric]=Math.round(facts.filter(f=>f.owner_id===s.id&&f.metric===metric&&f.date===day).reduce((n,f)=>n+f.value,0)*100)/100;
  const corrections=[];
  if(previous){const old=new Map((previous.facts||[]).filter(f=>f.date>=floor&&f.date<day).map(f=>[f.key,f])),current=new Map(facts.filter(f=>f.date<day).map(f=>[f.key,f])),changes=new Map(sales.map(s=>[s.id,{id:s.id,name:s.name,customers:0,funnel:0,received:0,refunds:0,points:0}]));
   for(const key of new Set([...old.keys(),...current.keys()])){const a=old.get(key),b=current.get(key);if(digest(a)===digest(b))continue;for(const [f,sign]of [[a,-1],[b,1]])if(f&&changes.has(f.owner_id))changes.get(f.owner_id)[f.metric]+=sign*f.value;}
   for(const c of changes.values())if(['customers','funnel','received','refunds','points'].some(k=>c[k]!==0))corrections.push(c);
  }
  return {kind,day,generated_at,source:'crm',sales,corrections,facts:facts.sort((a,b)=>a.key.localeCompare(b.key)),totals:{...Object.fromEntries(['customers','funnel','received','refunds','actual','target'].map(k=>[k,sum(sales,k)])),target_missing:sales.some(p=>!p.target)}};
 }
 function preview(a,kind='evening'){admin(a);const c=config(),day=chinaTime(clock()).slice(0,10);let s,error='';try{s=build(c,day,kind);}catch(e){s=sampleGroupReport(kind,day);error=e.message;}return {snapshot:s,params:groupReportParams(s),sample:s.source==='example',binding_error:error};}
 function list(a){admin(a);return {reports:all(db,'SELECT id,day,kind,status,error,attempts,created_at,updated_at FROM assistant_group_reports ORDER BY id DESC LIMIT 100')};}
 function detail(a,id){admin(a);const r=one(db,'SELECT * FROM assistant_group_reports WHERE id=?',Number(id));assert(r,'群报不存在',404);const s=JSON.parse(r.snapshot);delete s.facts;return {...r,snapshot:s,params:s.sales?groupReportParams(s):null};}
 function retry(a,id,b){a=admin(a);assert(deployment==='production','本地不能补发正式群消息',409);const r=one(db,'SELECT * FROM assistant_group_reports WHERE id=?',Number(id));assert(r&&['failed','unknown'].includes(r.status),'此记录不能补发',409);if(r.status==='unknown')assert(b.confirmed_not_delivered===true,'先核对群内未收到此卡片再补发',409);assert(clock()-Date.parse(r.day+'T'+(r.kind==='morning'?'09:17':'18:12')+':00+08:00')<=600000,'已超过发送窗口，请查看原快照；补录数据在后续晚报补充',409);assert(config().enabled&&r.config_hash===configHash(config()),'群推送已关闭或配置已变化',409);run(db,"UPDATE assistant_group_reports SET status='queued',next_attempt_at=0,error='',updated_at=? WHERE id=?",now(),r.id);run(db,"INSERT INTO audit(user_id,action,entity,entity_id,detail,created_at) VALUES(?,'核对群报补发','assistant_group_report',?,?,?)",a.id,r.id,JSON.stringify({confirmed_not_delivered:b.confirmed_not_delivered===true}),now());return {id:r.id,message:'原卡片已排队补发，将沿用原快照和投递编号'};}
 async function tick(){
  if(stopped||deployment!=='production')return;if(running)return running;
  running=(async()=>{
   const c=config();if(!c.enabled)return;const stamp=chinaTime(clock()),day=stamp.slice(0,10),hash=configHash(c);
   run(db,"UPDATE assistant_group_reports SET status='unknown',error='发送期间服务中断，请先核对群内记录',updated_at=? WHERE status='sending' AND updated_at<?",now(),new Date(clock()-300000).toISOString());
   for(const [kind,time]of [['morning','09:17'],['evening','18:12']]){
    const due=Date.parse(day+'T'+time+':00+08:00');if(clock()<due||!c.enabled_since||Date.parse(c.enabled_since)>=due)continue;
    const existing=one(db,'SELECT * FROM assistant_group_reports WHERE day=? AND kind=? AND conversation_id=?',day,kind,c.conversation_id);if(existing)continue;
    let status='queued',error='',snapshot={};
    try{if(!isChinaWorkday(day))continue;if(clock()-due>600000){status='skipped';error='已超过发送时点，不追发过时提醒';}else{admin({id:c.operator_id});const previous=one(db,"SELECT snapshot FROM assistant_group_reports WHERE kind='evening' AND status='accepted' AND conversation_id=? AND config_hash=? ORDER BY day DESC LIMIT 1",c.conversation_id,hash);snapshot=build(c,day,kind,previous?JSON.parse(previous.snapshot):null);}}
    catch(e){status='blocked';error=e.status?e.message:'群报生成失败，请检查配置和业务数据';}
    run(db,'INSERT OR IGNORE INTO assistant_group_reports(day,kind,conversation_id,config_hash,out_track_id,snapshot,status,error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',day,kind,c.conversation_id,hash,'qf-daily-'+randomUUID(),JSON.stringify(snapshot),status,error,now(),now());
   }
   for(const row of all(db,"SELECT * FROM assistant_group_reports WHERE status='queued' AND next_attempt_at<=? ORDER BY id LIMIT 2",clock())){
    if(stopped)return;if(row.config_hash!==hash){run(db,"UPDATE assistant_group_reports SET status='cancelled',updated_at=? WHERE id=?",now(),row.id);continue;}
    if(clock()-Date.parse(row.day+'T'+(row.kind==='morning'?'09:17':'18:12')+':00+08:00')>600000){run(db,"UPDATE assistant_group_reports SET status='skipped',error='已超过发送窗口，不追发过时提醒',updated_at=? WHERE id=?",now(),row.id);continue;}
    try{admin({id:c.operator_id});const live=members(c),snapshot=JSON.parse(row.snapshot);assert(live.every((u,i)=>u.id===snapshot.sales[i].id),'销售绑定发生变化，请重新配置');
     assert(transport?.configured&&transport.sendGroup,'服务器群消息发送器未配置',503);const claim=run(db,"UPDATE assistant_group_reports SET status='sending',attempts=attempts+1,updated_at=? WHERE id=? AND status='queued'",now(),row.id);if(claim.changes!==1)continue;
     const result=await transport.sendGroup({config:c,report:row,snapshot,members:live,params:groupReportParams(snapshot)});assert(result?.accepted===true&&result.messageKey,'群投递回执未确认',502);run(db,"UPDATE assistant_group_reports SET status='accepted',message_key=?,updated_at=? WHERE id=?",result.messageKey,now(),row.id);
    }catch(e){const retryable=e.status===429&&row.attempts<2&&!e.ambiguous;run(db,'UPDATE assistant_group_reports SET status=?,error=?,next_attempt_at=?,updated_at=? WHERE id=?',retryable?'queued':e.ambiguous?'unknown':'failed',e.status?e.message:'群推送未完成，请核对服务器配置',clock()+30000,now(),row.id);}
   }
  })().finally(()=>{running=null;});return running;
 }
 return {config,describe,configure,preview,list,detail,retry,tick,build,
  start(){stopped=false;timer=setInterval(()=>void tick().catch(()=>{}),1000);timer.unref();return()=>{stopped=true;clearInterval(timer);};},
  async shutdown(){stopped=true;clearInterval(timer);await running;}};
}
