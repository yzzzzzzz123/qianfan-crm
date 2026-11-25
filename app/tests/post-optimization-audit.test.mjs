import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers/fixture.mjs';
import {commissions} from '../public/modules/incentives.js';
import {workbenchMetricDetail} from '../public/modules/workbench.js';
import {analyticsDetail} from '../public/modules/management-analytics.js';
import {personalDetail,personalPage} from '../public/modules/management-personal.js';

async function setup(t){
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,10,25,4)});
  const f=await fixture(t),admin=await f.login(1),sales=await f.login(2);
  async function post(path,body,actor=sales,method='POST'){
    const r=await f.request(path,{actor,method,body});
    assert.equal(r.status,200,path+' '+JSON.stringify(r.body));return r.body;
  }
  const state=async(actor=admin)=>(await f.request('/state?month=2026-10&commissionPeriod=2026-10',{actor})).body;
  const create=async(items=[{name:'产品授权',kind:'标品',amount:100000,margin:30000}])=>(await post('/contracts',{customer_id:1,name:'二轮综合核验合同',sign_date:'2026-10-10',items})).id;
  return {...f,admin,sales,post,state,create};
}

test('历史台账列表、详情和当前合同统一使用退款后的净回款',async t=>{
  const f=await setup(t),id=await f.create();
  const r=await f.post('/payments',{contract_id:id,status:'已到账',amount:100000,pay_date:'2026-10-15'});
  await f.post('/payments/'+r.id+'/refunds',{amount:10000,refund_date:'2026-11-20',reason:'客户实际退款'});
  await f.post('/contracts/'+id+'/termination',{confirmed:true,termination_receivable:90000,reason:'履约调整保留九万元应收'},f.admin);
  const list=await f.request('/contracts/history',{actor:f.admin}),detail=await f.request('/contracts/'+id+'/history',{actor:f.admin});
  const current=(await f.state()).contracts.find(c=>c.id===id);
  assert.equal(detail.body.collected,9000000);
  assert.equal(list.body.contracts.find(c=>c.id===id).collected,current.collected);
  assert.equal(detail.body.outstanding,current.outstanding);
});

test('退款后再次收齐的混合合同可纠正原流水说明，不重复使用原产品和服务额度',async t=>{
  const f=await setup(t),id=await f.create([{name:'产品',kind:'标品',amount:60000,margin:18000},{name:'定开',kind:'定开',amount:40000,margin:40000}]);
  const r=await f.post('/payments',{contract_id:id,status:'已到账',amount:100000,product_amount:60000,pay_date:'2026-10-15'});
  await f.post('/payments/'+r.id+'/refunds',{amount:10000,product_amount:6000,refund_date:'2026-11-20',reason:'按原构成退回部分款项'});
  await f.post('/payments',{contract_id:id,status:'已到账',amount:10000,product_amount:6000,pay_date:'2026-11-21'});
  const body={amount:100000,product_amount:60000,status:'已到账',pay_date:'2026-10-15',note:'核对原银行流水备注',reason:'仅完善说明'};
  await f.post('/payments/'+r.id+'/details',body,f.sales,'PATCH');
  const c=(await f.state()).contracts.find(c=>c.id===id);
  assert.equal(c.collected,10000000);assert.equal(c.outstanding,0);
  assert.equal(c.payments.find(p=>p.id===r.id).product_amount,6000000);
  assert.equal(c.payments.find(p=>p.id===r.id).note,body.note);
  assert.equal((await f.request('/payments/'+r.id+'/details',{actor:f.sales,method:'PATCH',body:{...body,product_amount:59000}})).status,409);
});

test('管理者封账后的团队到账依据保持快照，其他成员未封账依据继续实时更新',async t=>{
  const f=await setup(t),id=await f.create();
  const r=await f.post('/payments',{contract_id:id,status:'已到账',amount:100000,pay_date:'2026-10-15'});
  let s=await f.state(),account=s.commission.month_accounts.find(a=>a.sales_id===1);
  assert.equal(account.ready,true);
  await f.post('/commissions/month-close',{sales_id:1,period:'2026-10',fingerprint:account.fingerprint,acknowledged:true},f.admin);
  await f.post('/payments/'+r.id+'/details',{amount:90000,product_amount:90000,status:'已到账',pay_date:'2026-10-15',reason:'管理员核对实际到账金额'},f.admin,'PATCH');
  s=await f.state();
  const team=s.commission.realtime_previews.find(p=>p.sales_id===1&&p.kind==='management');
  assert.equal(team.month_closure.live_changed,true);
  assert.equal(team.frozen_receipt_review.find(p=>p.payment_id===r.id).amount,10000000);
  assert.equal(s.commission.receipt_review.find(p=>p.payment_id===r.id).amount,9000000);
  const html=commissions(s,{owner:'1'});
  const frozen=html.split('data-receipt-basis="closed"').slice(1).join('');
  assert.ok(frozen,'管理者查看的是封账的到账依据');
  assert.match(frozen,/100,000/);assert.doesNotMatch(frozen,/90,000/);
});

test('退款月的看板明确标注净回款和退款来源，不将退款伪装为新增到账',async t=>{
  const f=await setup(t),id=await f.create();
  const r=await f.post('/payments',{contract_id:id,status:'已到账',amount:100000,pay_date:'2026-10-15'});
  const refund=await f.post('/payments/'+r.id+'/refunds',{amount:10000,refund_date:'2026-11-20',reason:'客户实际退款'});
  const s=(await f.request('/state?month=2026-11&commissionPeriod=2026-11',{actor:f.admin})).body;
  for(const html of [workbenchMetricDetail(s,'2','receipts'),analyticsDetail(s,{owner:'2'},'receipts'),personalDetail(s,{owner:'2'},'receipts')]){
    assert.match(html,/净回款/);assert.ok(html.includes('退款 #'+refund.id));assert.ok(html.includes('原到账 #'+r.id));assert.match(html,/-.*10,000/);
  }
});

test('个人看板按已分配的月目标展示来源，零目标不误报未设置',async t=>{
  const f=await setup(t);
  await f.post('/targets',{user_id:2,quarter:'2026Q4',amount:300000,monthly_amounts:[200000,0,100000]},f.admin);
  const s=(await f.request('/state?month=2026-11',{actor:f.sales})).body;
  const html=personalPage(s,{});
  assert.match(html,/月度分配目标/);assert.doesNotMatch(html,/待设置|季度目标折算月度/);
});

test('终止后的历史超收仍可完善原流水说明，但不能追加超额新到账',async t=>{
  const f=await setup(t),id=await f.create();
  const r=await f.post('/payments',{contract_id:id,status:'已到账',amount:100000,pay_date:'2026-10-15'});
  await f.post('/contracts/'+id+'/termination',{confirmed:true,termination_receivable:50000,reason:'终止履约，差额待退客户'},f.admin);
  await f.post('/payments/'+r.id+'/details',{amount:100000,status:'已到账',pay_date:'2026-10-15',note:'保留真实到账，终止后应退款另行登记',reason:'完善终止后退款说明'},f.admin,'PATCH');
  const c=(await f.state()).contracts.find(c=>c.id===id);
  assert.equal(c.collected,10000000);assert.equal(c.refund_due,5000000);
  assert.equal((await f.request('/payments',{actor:f.admin,method:'POST',body:{contract_id:id,status:'已到账',amount:1,pay_date:'2026-11-20'}})).status,400);
});
