import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers/fixture.mjs';
import {all,one,run} from '../server/database.mjs';
import {commissions} from '../public/modules/incentives.js';
import {monthCloseForm} from '../public/modules/commission-month-closures.js';
import {selectCommissionRows,buildCommissionExport} from '../public/modules/commission-view-model.js';
const month='2026-10';
async function setup(t){
 t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,10,25,4)});
 const f=await fixture(t),sales=await f.login(2),admin=await f.login(1),other=await f.login(3);
 const req=(path,body,actor=sales,method='POST',key)=>f.request(path,{actor,method,body,key});
 async function post(path,body,actor=sales,method='POST',key){const r=await req(path,body,actor,method,key);assert.equal(r.status,200,path+JSON.stringify(r.body));return r.body;}
 await post('/targets',{user_id:2,quarter:'2026Q4',amount:300000},admin);
 await post('/performance/review',{user_id:2,month,final_score:95,reason:'核对月度提成',status:'draft'},admin);
 const contract=(await post('/contracts',{customer_id:1,name:'月度封账验收合同',sign_date:'2026-10-10',items:[{name:'产品授权',kind:'标品',amount:100000,margin:30000}]})).id;
 const receipt=(await post('/payments',{contract_id:contract,amount:100000,status:'已到账',pay_date:'2026-10-15'})).id;
 const state=async(actor=sales,m=month)=>(await f.request('/state?month='+m+'&commissionPeriod='+m,{actor})).body;
 const account=async(actor=sales,id=2)=>(await state(actor)).commission.month_accounts.find(a=>a.sales_id===id);
 async function close(actor=sales,id=2,key){const a=await account(actor,id);return post('/commissions/month-close',{sales_id:id,period:month,fingerprint:a.fingerprint,acknowledged:true,...(actor===admin?{reason:'管理员核对本人或代确认'}:{})},actor,'POST',key);}
 return {...f,sales,admin,other,post,req,state,account,close,contract,receipt};
}
test('销售按月确认封账，重复请求幂等，固定金额与回款依据跨刷新保留',async t=>{
 const f=await setup(t),before=await f.state(),a=await f.account();assert.equal(a.ready,true,JSON.stringify(a));
 const key='42697044-7e0f-4f26-96eb-a5bafbcde56f',closed=await f.close(f.sales,2,key);
 const retry=await f.post('/commissions/month-close',{sales_id:2,period:month,fingerprint:a.fingerprint,acknowledged:true},f.sales,'POST',key);assert.equal(retry.id,closed.id);
 const s=await f.state(),row=s.commission.realtime_previews.find(p=>p.sales_id===2),old=before.commission.realtime_previews.find(p=>p.sales_id===2);
 assert.equal(row.total,old.total);assert.equal(row.month_closure.version,1);assert.equal(row.frozen_receipts.amount,10000000);assert.equal(row.month_closure.live_changed,false);
 assert.equal((await f.req('/commissions/month-close',{sales_id:2,period:month,fingerprint:a.fingerprint,acknowledged:true})).status,409);
 const html=commissions(s);assert.match(html,/已封账提成/);assert.match(html,/查看封账记录/);assert.doesNotMatch(html,/距下一档还差/);assert.doesNotMatch(html,/data-action="commission-month-close"|data-action="commission-month-adjust"/);
 assert.equal(selectCommissionRows(s,{commissionStatus:'closed'}).length,1);assert.equal(selectCommissionRows(s,{commissionStatus:'unclosed'}).length,0);
 const exported=buildCommissionExport(s);assert.ok(exported.summaryRows[0].includes('封账版本'));assert.ok(exported.summaryRows[1].includes('已封账'));
});
test('销售不能替别人确认、调整或绕过勾选，过期计算指纹拒绝封账',async t=>{
 const f=await setup(t),a=await f.account();
 assert.equal((await f.req('/commissions/month-close',{sales_id:2,period:month,fingerprint:a.fingerprint,acknowledged:true},f.other)).status,403);
 assert.equal((await f.req('/commissions/month-close',{sales_id:2,period:month,fingerprint:a.fingerprint,acknowledged:false})).status,400);
 assert.equal((await f.req('/commissions/month-close',{sales_id:2,period:month,fingerprint:'old',acknowledged:true})).status,409);
 assert.equal((await f.req('/commissions/month-close',{sales_id:2,period:'2026-12',fingerprint:a.fingerprint,acknowledged:true})).status,400);
 await f.close();assert.equal((await f.req('/commissions/month-adjust',{sales_id:2,period:month,closure_id:1,mode:'delta',personal_delta:100,reason:'销售越权',acknowledged:true})).status,403);
 const other=await f.state(f.other);assert.ok(other.commission.month_accounts.every(a=>a.sales_id===3));assert.ok(!JSON.stringify(other.commission.month_accounts).includes('月度封账验收合同'));
});
test('封账后销售修改原毛利和补录本月到账会回滚，仍可维护计划及下月到账',async t=>{
 const f=await setup(t);await f.close();const item=one(f.db,'SELECT * FROM contract_items WHERE contract_id=?',f.contract),count=one(f.db,'SELECT COUNT(*) n FROM audit').n;
 const change=await f.req('/items/'+item.id,{margin_before_expense:40000,reason:'封账后改毛利',data_correction:true},f.sales,'PATCH');assert.equal(change.status,409,JSON.stringify(change.body));assert.match(change.body.error,/封账/);
 assert.equal(one(f.db,'SELECT margin FROM contract_items WHERE id=?',item.id).margin,item.margin);assert.equal(one(f.db,'SELECT COUNT(*) n FROM audit').n,count);
 const newC=(await f.post('/contracts',{customer_id:1,name:'允许继续推进的下一期合同',sign_date:'2026-10-20',items:[{name:'产品',kind:'标品',amount:10000,margin:4000}]})).id;
 assert.equal((await f.req('/payments',{contract_id:newC,amount:10000,status:'已到账',pay_date:'2026-10-20'})).status,409);
 await f.post('/payments',{contract_id:newC,amount:10000,status:'待到账',promise_date:'2026-12-05'});
 await f.post('/payments',{contract_id:newC,amount:10000,status:'已到账',pay_date:'2026-11-20'});
 assert.equal((await f.account()).closure.version,1);
});
test('管理员可修改原数据但不静默改写封账，追加增减调整并保留每版和原因',async t=>{
 const f=await setup(t);await f.close();const original=one(f.db,'SELECT * FROM commission_month_closures');
 const item=one(f.db,'SELECT id FROM contract_items WHERE contract_id=?',f.contract);
 await f.post('/items/'+item.id,{margin_before_expense:40000,reason:'管理员核对原件毛利',data_correction:true},f.admin,'PATCH');
 let a=await f.account(f.admin);assert.equal(a.closure.total,original.total);assert.equal(a.closure.live_changed,true);
 const body={sales_id:2,period:month,closure_id:a.closure.id,mode:'delta',personal_delta:'-100.25',acknowledged:true,reason:'核对后扣减误计金额'};
 await f.post('/commissions/month-adjust',body,f.admin);
 a=await f.account();assert.equal(a.closure.version,2);assert.equal(a.closure.total,original.total-10025);assert.equal(a.closure.history.length,2);assert.equal(a.closure.history[0].total,original.total);
 assert.equal((await f.req('/commissions/month-adjust',body,f.admin)).status,409);
 assert.equal(one(f.db,'SELECT snapshot FROM commission_month_closures WHERE id=?',original.id).snapshot,original.snapshot);
 assert.throws(()=>run(f.db,"UPDATE commission_month_closures SET total=0 WHERE id=?",original.id),/不可覆盖/);assert.throws(()=>run(f.db,'DELETE FROM commission_month_closures WHERE id=?',original.id),/不可删除/);
 assert.match(monthCloseForm(await f.state(),'commission-month-history',2),/扣减误计金额/);
});
test('管理员按最新资料重新核算产生新版本，原因必填且不能覆盖并发调整',async t=>{
 const f=await setup(t);await f.close();let a=await f.account(f.admin);
 assert.equal((await f.req('/commissions/month-adjust',{sales_id:2,period:month,closure_id:a.closure.id,mode:'delta',personal_delta:10,acknowledged:true,reason:''},f.admin)).status,400);
 await f.post('/commissions/month-adjust',{sales_id:2,period:month,closure_id:a.closure.id,mode:'delta',personal_delta:50,acknowledged:true,reason:'补记专项激励'},f.admin);
 a=await f.account(f.admin);const real=a.live_total;
 await f.post('/commissions/month-adjust',{sales_id:2,period:month,closure_id:a.closure.id,mode:'recalculate',fingerprint:a.fingerprint,acknowledged:true,reason:'按核对后的真实数据重算'},f.admin);
 a=await f.account();assert.equal(a.closure.version,3);assert.equal(a.closure.total,real);assert.equal(a.closure.live_changed,false);assert.equal(a.closure.history.length,3);
});
test('资料未齐不允许封账，管理员代封账必须注明实际操作者和原因',async t=>{
 const f=await setup(t),item=one(f.db,'SELECT id FROM contract_items WHERE contract_id=?',f.contract);
 run(f.db,'UPDATE contract_items SET margin=NULL,margin_before_expense=NULL WHERE id=?',item.id);
 let a=await f.account();assert.equal(a.ready,false);assert.equal((await f.req('/commissions/month-close',{sales_id:2,period:month,fingerprint:a.fingerprint,acknowledged:true})).status,409);
 run(f.db,'UPDATE contract_items SET margin=3000000,margin_before_expense=3000000 WHERE id=?',item.id);
 a=await f.account(f.admin);assert.equal((await f.req('/commissions/month-close',{sales_id:2,period:month,fingerprint:a.fingerprint,acknowledged:true},f.admin)).status,400);
 await f.close(f.admin);assert.equal((await f.account()).closure.confirmed_by_name,'王宏');
});
test('管理者月度确认同时封存个人与团队管理提成，普通销售看不到团队依据',async t=>{
 const f=await setup(t),a=await f.account(f.admin,1);assert.ok(a.live_amounts.some(r=>r.kind==='management'));assert.equal(a.ready,true,JSON.stringify(a));
 await f.close(f.admin,1);const s=await f.state(f.admin),rows=s.commission.realtime_previews.filter(r=>r.sales_id===1);
 assert.equal(rows.length,2);assert.ok(rows.every(r=>r.month_closure.version===1));
 assert.equal(rows.reduce((s,r)=>s+r.total,0),(await f.account(f.admin,1)).closure.total);
 assert.ok((await f.state()).commission.realtime_previews.every(r=>r.sales_id===2&&r.kind==='personal'));
});

test('跨月退款沿用原封账提成比例，管理员修改原毛利不会追改原月或误用新比例',async t=>{
 const f=await setup(t);await f.close();const original=(await f.account()).closure.total;
 const item=one(f.db,'SELECT id FROM contract_items WHERE contract_id=?',f.contract);
 await f.post('/items/'+item.id,{margin_before_expense:40000,reason:'管理员核对新毛利',data_correction:true},f.admin,'PATCH');
 const refund=await f.post('/payments/'+f.receipt+'/refunds',{amount:10000,refund_date:'2026-11-20',reason:'客户部分实际退款'});
 const next=await f.state(f.sales,'2026-11'),row=next.commission.realtime_previews.find(p=>p.sales_id===2),line=row.lines.find(l=>l.refund_id===refund.id);
 assert.equal(line.amount,-Math.round(original/10));assert.equal((await f.account()).closure.total,original);
});
