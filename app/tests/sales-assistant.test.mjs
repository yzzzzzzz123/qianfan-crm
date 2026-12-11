import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './helpers/fixture.mjs';
import {all,one,run} from '../server/database.mjs';
import {today,dateAdd} from '../server/domain.mjs';
const op=(type,data,extra={})=>({type,action:'create',ref:type+'1',data,source_file:'粘贴内容',evidence:'本次销售明确提供的资料',...extra});
function provider(operations=[]){return {configured:true,model:'isolated-assistant',operations,questions:[],calls:0,async prepare(){this.calls++;return {summary:'已整理本次资料',operations:structuredClone(this.operations),questions:this.questions,model:this.model,usage:{}};}};}
async function setup(t,ai=provider(),opts={}){const f=await fixture(t,{aiProvider:ai,...opts});return {...f,ai,sales:await f.login(2),other:await f.login(3),admin:await f.login(1)};}
async function create(f,body={}){const r=await f.request('/assistant/tasks',{actor:f.sales,method:'POST',body:{text:'明确的业务指令 '+randomUUID(),...body}});assert.equal(r.status,200,JSON.stringify(r.body));await f.service.assistant.kick();const d=await f.request('/assistant/tasks/'+r.body.id,{actor:f.sales});assert.equal(d.status,200);return d.body;}
const confirm=(f,t,actor=f.sales)=>f.request('/assistant/tasks/'+t.id+'/confirm',{actor,method:'POST',body:{version:t.version,acknowledged:true}});

test('只生成草稿，详细地址可入库，确认只写一次并保留来源回执',async t=>{
 const f=await setup(t,provider([op('customer',{name:'助手隔离新客户有限公司',detailed_address:'深圳市测试路1号',address_note:'前台登记'})]));
 const task=await create(f);assert.equal(task.status,'ready',JSON.stringify(task));assert.equal(one(f.db,'SELECT id FROM customers WHERE name=?','助手隔离新客户有限公司'),undefined);
 const r=await confirm(f,task);assert.equal(r.status,200,JSON.stringify(r.body));const c=one(f.db,'SELECT * FROM customers WHERE name=?','助手隔离新客户有限公司');assert.equal(c.owner_id,2);assert.equal(c.detailed_address,'深圳市测试路1号');
 assert.equal((await confirm(f,task)).status,200);assert.equal(one(f.db,'SELECT COUNT(*) n FROM customers WHERE name=?',c.name).n,1);
 const d=(await f.request('/assistant/tasks/'+task.id,{actor:f.sales})).body;assert.equal(d.status,'confirmed');assert.equal(d.batch.records[0].record_id,c.id);
});
test('销售不能看或确认他人任务；管理员能审查但不能冒用销售确认',async t=>{
 const f=await setup(t,provider([op('customer',{name:'独立任务企业'})])),task=await create(f);
 assert.equal((await f.request('/assistant/tasks/'+task.id,{actor:f.other})).status,404);
 assert.equal((await confirm(f,task,f.other)).status,404);assert.equal((await confirm(f,task,f.admin)).status,404);
 const admin=(await f.request('/assistant/tasks/'+task.id,{actor:f.admin})).body;assert.equal(admin.can_confirm,false);
 assert.equal((await f.request('/assistant/tasks?scope=team',{actor:f.other})).status,403);
});
test('助手严格遵守最新商务必填，模型输出缺项不能绕过',async t=>{
 const f=await setup(t,provider([op('opportunity',{customer_id:1,name:'商务缺项',stage:'商务',amount:100000,product_amount:10000,sale_type:'新签自建',next_action:'跟进',follow_date:dateAdd(2)})])),task=await create(f);
 assert.equal(task.status,'needs_input');assert.match(task.batch.errors.map(e=>e.message).join(),/需求摘要/);assert.match(task.batch.errors.map(e=>e.message).join(),/销售产品归属/);assert.equal((await confirm(f,task)).status,409);
 assert.equal(one(f.db,'SELECT id FROM opportunities WHERE name=?','商务缺项'),undefined);
});
test('补充生成新版，旧确认和原AI确认入口都不能写入',async t=>{
 const ai=provider([op('customer',{name:'补充后客户'})]);ai.questions=['请核对客户详细地址'];const f=await setup(t,ai),old=await create(f);assert.equal(old.status,'needs_input');
 ai.questions=[];ai.operations=[op('customer',{name:'补充后客户',detailed_address:'明确的新地址'})];
 const reply=await f.request('/assistant/tasks/'+old.id+'/reply',{actor:f.sales,method:'POST',body:{version:old.version,text:'详细地址是明确的新地址'}});assert.equal(reply.status,200);await f.service.assistant.kick();
 const fresh=(await f.request('/assistant/tasks/'+old.id,{actor:f.sales})).body;assert.equal(fresh.status,'ready');assert.equal(fresh.version,old.version+1);
 assert.equal((await confirm(f,old)).status,409);
 const direct=await f.request('/ai/batches/'+fresh.batch.id+'/confirm',{actor:f.sales,method:'POST',body:{version:fresh.batch.version,acknowledged:true}});assert.equal(direct.status,409);
 const confirmed=await confirm(f,fresh);assert.equal(confirmed.status,200);assert.equal(confirmed.body.id,fresh.id);assert.equal(confirmed.body.batch_id,fresh.batch.id);assert.notEqual(fresh.id,fresh.batch.id);assert.equal(one(f.db,'SELECT COUNT(*) n FROM customers WHERE name=?','补充后客户').n,1);
});
test('无关业务变化不打断确认，关联资料变化会生成新版要求重新核对',async t=>{
 const ai=provider([op('customer',{name:'无关变化仍可确认'})]),f=await setup(t,ai),task=await create(f);
 await f.request('/customers',{actor:f.other,method:'POST',body:{name:'其他销售独立客户'}});assert.equal((await confirm(f,task)).status,200);
 ai.operations=[op('contract',{customer_id:1,name:'关联变化合同',sign_date:today(),items:[{name:'交付',kind:'交付',amount:1000,product_id:2}]})];
 const c=await create(f);assert.equal(c.status,'ready');await f.request('/customers/1',{actor:f.sales,method:'PATCH',body:{note:'客户资料发生变化'}});
 const changed=await confirm(f,c);assert.equal(changed.status,200);assert.equal(changed.body.requires_confirmation,true);assert.equal(one(f.db,'SELECT id FROM contracts WHERE name=?','关联变化合同'),undefined);
 const fresh=(await f.request('/assistant/tasks/'+c.id,{actor:f.sales})).body;assert.equal(fresh.version,c.version+1);assert.equal((await confirm(f,fresh)).status,200);
});
test('标准产品与同批混合回款逐项分配，接入后使用后台固定比例',async t=>{
 const ai=provider([op('contract',{customer_id:1,name:'AI混售合同',sign_date:today(),items:[{name:'积分包',kind:'标品',product_id:6,amount:10000},{name:'实施服务',kind:'交付',product_id:7,amount:10000,business_expense:100}]}),op('payment',{contract_id:'$contract1',amount:3000,status:'已到账',pay_date:today(),item_allocations:[{item_id:'$contract1:1',amount:2000},{item_id:'$contract1:2',amount:1000}]})]);
 const f=await setup(t,ai),task=await create(f);assert.equal(task.status,'ready',JSON.stringify(task.batch?.errors));const r=await confirm(f,task);assert.equal(r.status,200,JSON.stringify(r.body));
 const c=one(f.db,'SELECT * FROM contracts WHERE name=?','AI混售合同'),items=all(f.db,'SELECT * FROM contract_items WHERE contract_id=? ORDER BY id',c.id);assert.deepEqual(items.map(i=>i.fixed_commission_rate),[.1,.15]);
 const pay=one(f.db,'SELECT * FROM payments WHERE contract_id=?',c.id);assert.equal(pay.amount,300000);assert.deepEqual(all(f.db,'SELECT amount FROM payment_item_allocations WHERE receipt_id=? ORDER BY item_id',pay.id).map(a=>a.amount),[200000,100000]);
});
test('只读查询由服务端返回授权真实记录，不能混合写入或执行SQL',async t=>{
 const ai=provider(),f=await setup(t,ai);ai.prepare=async()=>({summary:'模型不提供真实金额',questions:[],operations:[],query:{type:'contracts',q:''},model:'test',usage:{}});
 const task=await create(f);assert.equal(task.status,'answered');const ids=new Set(f.service.state(one(f.db,'SELECT * FROM users WHERE id=2')).contracts.map(c=>c.id));assert.ok(task.result.records.every(r=>ids.has(r.id)));
 ai.prepare=async()=>({summary:'',questions:[],operations:[],query:{type:'sql',q:'SELECT * FROM users'},model:'test',usage:{}});assert.equal((await create(f)).status,'failed');
});
test('账号停用或AI解析过程中取消后，迟到结果不生成草稿',async t=>{
 let resolve;const ai=provider();ai.prepare=()=>new Promise(r=>resolve=r);const f=await setup(t,ai);
 const r=await f.request('/assistant/tasks',{actor:f.sales,method:'POST',body:{text:'等待中的任务'}});assert.equal(r.status,200);
 const t0=one(f.db,'SELECT * FROM assistant_tasks WHERE id=?',r.body.id);const cancelled=await f.request('/assistant/tasks/'+t0.id+'/cancel',{actor:f.sales,method:'POST',body:{version:t0.version}});assert.equal(cancelled.status,200);
 resolve({summary:'不应入库',questions:[],operations:[op('customer',{name:'取消后不得生成'})],model:'test',usage:{}});await f.service.assistant.kick();
 assert.equal(one(f.db,'SELECT status FROM assistant_tasks WHERE id=?',t0.id).status,'cancelled');assert.equal(one(f.db,'SELECT COUNT(*) n FROM ai_import_batches WHERE assistant_task_id=?',t0.id).n,0);
});
test('管理操作和替他人指定归属被拒；每日推送不因只设时间而启动',async t=>{
 const f=await setup(t,provider([op('rules',{commission:{low_rate:1}})]));assert.equal((await create(f)).status,'failed');f.ai.operations=[op('customer',{name:'冒用归属',owner_id:3})];assert.equal((await create(f)).status,'failed');
 const r=await f.request('/assistant/config',{actor:f.admin,method:'PATCH',body:{name:'千帆销售助手',daily_time:'08:30',channel_enabled:false}});assert.equal(r.status,200);assert.equal((await f.request('/assistant/config',{actor:f.sales})).body.daily_status,'awaiting_rules');assert.equal(one(f.db,'SELECT COUNT(*) n FROM assistant_deliveries').n,0);
});
test('助手补录跟进默认不覆盖行动计划，明确要求同步才更新',async t=>{
 const ai=provider([op('activity',{opportunity_id:1,summary:'客户明确补充采购场景',activity_type:'手动跟进',activity_date:today(),action:'准备新方案',follow_date:dateAdd(6)})]),f=await setup(t,ai);
 const before=one(f.db,'SELECT next_action,follow_date FROM opportunities WHERE id=1'),draft=await create(f);assert.equal(draft.status,'ready',JSON.stringify(draft));assert.equal((await confirm(f,draft)).status,200);assert.deepEqual(one(f.db,'SELECT next_action,follow_date FROM opportunities WHERE id=1'),before);
 ai.operations=[op('activity',{opportunity_id:1,summary:'明确要求更新下一步安排',activity_type:'手动跟进',activity_date:today(),action:'准备新方案',follow_date:dateAdd(6),update_plan:true})];const fresh=await create(f);assert.equal(fresh.status,'ready',JSON.stringify(fresh.batch?.errors));assert.equal((await confirm(f,fresh)).status,200);assert.equal(one(f.db,'SELECT next_action FROM opportunities WHERE id=1').next_action,'准备新方案');
});
test('助手确认不能绕过销售月度封账，失败后整批业务均不写入',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,10,25,4)});const f=await setup(t);
 const post=async(path,body,actor=f.sales)=>{const r=await f.request(path,{actor,method:'POST',body});assert.equal(r.status,200,JSON.stringify(r.body));return r.body;};
 await post('/targets',{user_id:2,quarter:'2026Q4',amount:300000},f.admin);await post('/performance/review',{user_id:2,month:'2026-10',final_score:95,reason:'隔离封账核验',status:'draft'},f.admin);
 const c=await post('/contracts',{customer_id:1,name:'助手封账前合同',sign_date:'2026-10-10',items:[{name:'产品授权',kind:'标品',amount:100000,margin:30000}]});await post('/payments',{contract_id:c.id,amount:100000,status:'已到账',pay_date:'2026-10-15'});
 const s=(await f.request('/state?commissionPeriod=2026-10',{actor:f.sales})).body,a=s.commission.month_accounts.find(a=>a.sales_id===2);await post('/commissions/month-close',{sales_id:2,period:'2026-10',fingerprint:a.fingerprint,acknowledged:true});
 f.ai.operations=[op('customer',{name:'封账失败不得留下新客户'}),op('contract',{customer_id:1,name:'封账失败不得留下新合同',sign_date:'2026-10-20',items:[{name:'标品',kind:'标品',amount:10000,margin:3000}]}),op('payment',{contract_id:'$contract1',amount:1000,status:'已到账',pay_date:'2026-10-20'})];const draft=await create(f);assert.equal(draft.status,'ready',JSON.stringify(draft));const result=await confirm(f,draft);assert.equal(result.status,409,JSON.stringify(result.body));assert.match(result.body.error,/封账/);assert.equal(one(f.db,'SELECT id FROM customers WHERE name=?','封账失败不得留下新客户'),undefined);assert.equal(one(f.db,'SELECT id FROM contracts WHERE name=?','封账失败不得留下新合同'),undefined);assert.equal(one(f.db,'SELECT COUNT(*) n FROM payments WHERE contract_id=?',c.id).n,1);assert.equal(one(f.db,'SELECT state FROM ai_import_batches WHERE id=?',draft.batch.id).state,'draft');
});
