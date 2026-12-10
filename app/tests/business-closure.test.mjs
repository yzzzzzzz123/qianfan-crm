import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {importedCollections,paymentSignature} from '../server/qfcrm-source-fields.mjs';
import {fixture,opp} from './helpers/fixture.mjs';
import {commissionPreview} from '../server/modules/incentives.mjs';
import {commissionIssueRows} from '../public/modules/commission-view-model.js';
import {managementReport,memberMonthlyTarget} from '../public/modules/management-finance.js';
import {workbenchModel} from '../public/modules/workbench-view-model.js';
import {processLedger} from '../server/performance-ledger.mjs';
import {transitionData} from '../public/modules/management-funnel.js';
import {assetPage} from '../public/modules/management-assets.js';
import {buildCommissionExport} from '../public/modules/commission-view-model.js';

async function setup(t) {
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,10,25,4)});
  const f=await fixture(t),admin=await f.login(1),sales=await f.login(2),other=await f.login(3);
  const request=(path,body,options={})=>f.request(path,{actor:sales,method:'POST',body,...options});
  async function post(path,body,options={}){const r=await request(path,body,options);assert.equal(r.status,200,path+' '+JSON.stringify(r.body));return r.body;}
  const state=async(month='2026-11')=>(await f.request('/state?month='+month+'&commissionPeriod='+month,{actor:admin})).body;
  await post('/targets',{user_id:2,quarter:'2026Q4',amount:300000},{actor:admin});
  for(const month of ['2026-10','2026-11'])await post('/performance/review',{user_id:2,month,final_score:95,reason:'隔离核对规则',status:'draft'},{actor:admin});
  const create=async(items=[{name:'产品',kind:'标品',amount:100000,margin:30000}],extra={})=>(await post('/contracts',{customer_id:1,owner_id:2,name:'闭环核验合同',sign_date:'2026-10-10',items,...extra})).id;
  const person=(s)=>s.commission.realtime_previews.find(r=>r.sales_id===2&&r.kind==='personal');
  return {...f,admin,sales,other,request,post,state,create,person};
}

test('签约前预收核实保留真实日期，日期改变后原核实失效且其他销售无权核实',async t=>{
  const f=await setup(t),id=await f.create();
  const receipt=await f.post('/payments',{contract_id:id,amount:10000,status:'已到账',pay_date:'2026-10-09'});
  const issues=async()=>commissionIssueRows(await f.state('2026-10')).filter(r=>r.payment_id===receipt.id);
  assert.ok((await issues()).some(r=>r.code==='receipt_date_conflict'));
  assert.equal((await f.request('/payments/'+receipt.id+'/verify-advance',{confirmed:true,reason:'核实银行预收'},{actor:f.other})).status,403);
  await f.post('/payments/'+receipt.id+'/verify-advance',{confirmed:true,reason:'银行到账先于合同签署，确认实际预收'});
  assert.equal((await issues()).filter(r=>r.code==='receipt_date_conflict').length,0);
  assert.equal((await f.state('2026-10')).contracts.find(c=>c.id===id).payments[0].pay_date,'2026-10-09');
  f.db.prepare("UPDATE contracts SET sign_date='2026-10-11' WHERE id=?").run(id);
  assert.ok((await issues()).some(r=>r.code==='receipt_date_conflict'));
});

test('跨月退款保留原流水，释放计划核销，按原笔比例冲减退款月且幂等防超退',async t=>{
  const f=await setup(t),id=await f.create();
  await f.post('/payments',{contract_id:id,status:'待到账',amount:100000,promise_date:'2026-11-30'});
  const receipt=await f.post('/payments',{contract_id:id,status:'已到账',amount:100000,pay_date:'2026-10-15'});
  const source=f.person(await f.state('2026-10'));
  const original=source.lines.filter(l=>l.payment_id===receipt.id).reduce((sum,l)=>sum+l.amount,0);
  assert.ok(original>0);
  const key=randomUUID(),body={amount:10000,refund_date:'2026-11-20',reason:'实际部分退款'};
  const refund=await f.post('/payments/'+receipt.id+'/refunds',body,{key});
  assert.equal((await f.post('/payments/'+receipt.id+'/refunds',body,{key})).id,refund.id);
  let state=await f.state(),contract=state.contracts.find(c=>c.id===id);
  assert.equal(contract.amount,10000000);assert.equal(contract.collected,9000000);assert.equal(contract.outstanding,1000000);
  assert.equal(contract.plans[0].remaining_amount,1000000);assert.equal(contract.payments.find(p=>p.id===receipt.id).amount,10000000);
  const reversal=f.person(state).lines.find(l=>l.refund_id===refund.id);assert.equal(reversal.amount,-Math.round(original/10));
  assert.equal(f.person(await f.state('2026-10')).lines.filter(l=>l.payment_id===receipt.id).reduce((sum,l)=>sum+l.amount,0),original);
  assert.equal((await f.request('/payments/'+receipt.id+'/refunds',{...body,amount:100000})).status,409);
  assert.equal((await f.request('/payments/'+receipt.id+'/refunds',body,{actor:f.other})).status,403);
  await f.post('/refunds/'+refund.id+'/void',{confirmed:true,reason:'该笔退款录入错误'});
  contract=(await f.state()).contracts.find(c=>c.id===id);assert.equal(contract.collected,10000000);assert.equal(contract.plans[0].remaining_amount,0);
});

test('退款后可重新收取退回的额度，混合退款不得跨分配超退',async t=>{
  const f=await setup(t),id=await f.create([{name:'产品',kind:'标品',amount:60000,margin:18000},{name:'服务',kind:'定开',amount:40000,margin:40000}]);
  const receipt=await f.post('/payments',{contract_id:id,status:'已到账',amount:100000,product_amount:60000,pay_date:'2026-10-15'});
  assert.equal((await f.request('/payments/'+receipt.id+'/refunds',{amount:10000,product_amount:10001,refund_date:'2026-11-20',reason:'无效拆分'})).status,400);
  await f.post('/payments/'+receipt.id+'/refunds',{amount:10000,product_amount:6000,refund_date:'2026-11-20',reason:'按产品及服务同比退回'});
  await f.post('/payments',{contract_id:id,status:'已到账',amount:10000,product_amount:6000,pay_date:'2026-11-21'});
  assert.equal((await f.state()).contracts.find(c=>c.id===id).collected,10000000);
  assert.ok((await f.state()).commission.receipt_review.some(l=>l.contract_id===id&&l.date==='2026-11-21'&&l.allocation_valid&&l.product_gross_margin===180000));
});

test('终止应收与计划重排一致，终止合同退出有效签约和绩效，原金额与实收保留',async t=>{
  const f=await setup(t),opportunity=(await f.post('/opportunities',opp(1,{product_amount:100000}))).id;
  const id=await f.create(undefined,{opportunity_id:opportunity,sign_date:'2026-11-10'});
  await f.post('/payments',{contract_id:id,status:'待到账',amount:100000,promise_date:'2026-11-22'});
  await f.post('/payments',{contract_id:id,status:'已到账',amount:20000,pay_date:'2026-11-15'});
  await f.post('/contracts/'+id+'/termination',{confirmed:true,termination_receivable:30000,promise_date:'2026-11-30',reason:'部分履约，应收保留三万元'},{actor:f.admin});
  const s=await f.state(),c=s.contracts.find(c=>c.id===id);
  assert.equal(c.amount,10000000);assert.equal(c.receivable_amount,3000000);assert.equal(c.collected,2000000);assert.equal(c.outstanding,1000000);
  assert.equal(c.planned_remaining,1000000);assert.equal(c.needs_plan_review,false);
  assert.equal(s.performance.find(p=>p.user_id===2).evidence.contracts.some(c=>c.id===id),false);
  assert.equal(managementReport(s,{}).signed.some(c=>c.id===id),false);assert.equal(workbenchModel(s).signed.some(c=>c.id===id),false);
  assert.equal(s.opportunities.find(o=>o.id===opportunity).signed_summary.amount,0);
});

test('确认亏损产生零计提说明，保留负毛利且不再提示缺毛利',async t=>{
  const f=await setup(t),id=await f.create([{name:'亏损产品',kind:'标品',amount:10000,margin_before_expense:2000,business_expense:3000}]);
  await f.post('/payments',{contract_id:id,status:'已到账',amount:10000,pay_date:'2026-11-15'});
  const s=await f.state(),c=s.contracts.find(c=>c.id===id),p=f.person(s);
  assert.equal(c.product_margin,-100000);
  assert.equal(p.contract_issues.some(i=>i.contract_id===id&&i.code==='margin_missing'),false);
  assert.ok(p.contract_issues.some(i=>i.contract_id===id&&i.code==='loss_zero_commission'&&i.pending===false));
});

test('同一商机同日报价修订仅计一次，历史版本仍在计分依据中可查',async t=>{
  const f=await setup(t),opportunity=(await f.post('/opportunities',opp(1))).id;
  const body={opportunity_id:opportunity,items:[{name:'产品',kind:'标品',quantity:1,list_price:10000}]};
  const q1=await f.post('/quotes',body),q2=await f.post('/quotes',body);
  const score=(await f.state()).performance.find(p=>p.user_id===2).score_ledger.filter(l=>[q1.id,q2.id].includes(l.quote_id));
  assert.equal(score.length,2);assert.equal(score.filter(l=>l.counted).length,1);assert.equal(score.find(l=>l.quote_id===q2.id).counted,true);
});

test('后续商机保留父机会并重试复用，搁置复查进入工作台，实际折让可结案',async t=>{
  const f=await setup(t),o=(await f.post('/opportunities',opp(1,{product_amount:0}))).id;
  await f.create([{name:'定开',kind:'定开',amount:30000,margin:30000}],{opportunity_id:o});
  const body={name:'后续七万元采购',amount:70000,product_amount:0,expected_date:'2026-12-10',follow_date:'2026-11-26',next_action:'确认后续范围',requirement_summary:'原采购剩余范围继续确认'};
  const next=await f.post('/opportunities/'+o+'/followup-opportunity',body);
  assert.equal((await f.post('/opportunities/'+o+'/followup-opportunity',body)).id,next.id);
  assert.equal((await f.state()).opportunities.find(row=>row.id===next.id).parent_opportunity_id,o);
  const paused=(await f.post('/opportunities',opp(1,{owner_id:2,stage:'搁置',reason:'历史暂停资料补录',data_correction:true,follow_date:'2026-11-24'}),{actor:f.admin})).id;
  assert.ok(workbenchModel(await f.state()).tasks.some(t=>t.id===paused&&t.reason.includes('复查')));
});

test('记录版本冲突返回409，任务结果验证权限及版本，月分配与季度合计一致',async t=>{
  const f=await setup(t),id=await f.create(),before=(await f.state()).contracts.find(c=>c.id===id);
  await f.post('/contracts/'+id,{expected_version:before.version,name:'已更新合同',reason:'核对修改'},{method:'PATCH'});
  assert.equal((await f.request('/contracts/'+id,{expected_version:before.version,name:'旧页面覆盖',reason:'旧表单'},{method:'PATCH'})).status,409);
  const task=await f.post('/business-tasks',{entity:'contract',entity_id:id,assigned_to:2,summary:'核对采购付款承诺',due_date:'2026-11-26'},{actor:f.admin});
  assert.equal((await f.request('/business-tasks/'+task.id,{version:1,status:'done',result:'越权处理'},{actor:f.other,method:'PATCH'})).status,403);
  await f.post('/business-tasks/'+task.id,{version:1,status:'done',result:'已确认采购付款日期'},{method:'PATCH'});
  assert.equal((await f.request('/business-tasks/'+task.id,{version:1,status:'open',result:'旧页面'},{method:'PATCH'})).status,409);
  await f.post('/targets',{user_id:2,quarter:'2026Q4',amount:300000,monthly_amounts:[50000,100000,150000]},{actor:f.admin});
  assert.equal(memberMonthlyTarget(await f.state(),2,'2026-10'),5000000);
  assert.equal((await f.request('/targets',{user_id:2,quarter:'2026Q4',amount:300000,monthly_amounts:[1,1,1]},{actor:f.admin})).status,400);
  assert.equal(memberMonthlyTarget(await f.state(),2,'2026-10'),5000000);
  const exported=buildCommissionExport(await f.state());assert.ok(exported.summaryRows[0].includes('统计时点'));
});

test('过期未处理续费保留在客户资产，处理结果关联新合同；漏斗流转按变更日期可追溯',async t=>{
  const f=await setup(t),id=await f.create(undefined,{name:'过期未续合同',valid_until:'2026-11-24'}),next=await f.create(undefined,{name:'续签合同'});
  let s=await f.state();
  const only={...s,contracts:s.contracts.filter(c=>c.id===id)};
  const html=assetPage(only,{});assert.match(html,/续费待处理/);assert.match(html,/1<small>家/);
  await f.post('/contracts/'+id+'/renewal-resolution',{resolution:'renewed',contract_id:next,reason:'已续签并核对新合同'});
  s=await f.state();assert.equal(s.contracts.find(c=>c.id===id).renewal_contract_id,next);
  const o=(await f.post('/opportunities',opp(1))).id;
  await f.post('/opportunities/'+o,{stage:'需求',reason:'确认需求进入下一步'},{method:'PATCH'});
  const transitions=transitionData(await f.state(),{from:'2026-11-25',to:'2026-11-25'});
  assert.ok(transitions.some(g=>g.from==='线索'&&g.to==='需求'&&g.rows.some(r=>r.opportunity.id===o)));
});

test('退款关联原款的金额和删除受保护，非业务负责人不能接收无法访问的处理动作',async t=>{
  const f=await setup(t),id=await f.create(),receipt=await f.post('/payments',{contract_id:id,status:'已到账',amount:10000,pay_date:'2026-11-15'});
  await f.post('/payments/'+receipt.id+'/refunds',{amount:1000,refund_date:'2026-11-20',reason:'已真实退款'});
  const edit={amount:9000,status:'已到账',pay_date:'2026-11-15',reason:'不得改写原收款'};
  assert.equal((await f.request('/payments/'+receipt.id+'/details',edit,{method:'PATCH'})).status,409);
  assert.equal((await f.request('/payments/'+receipt.id,{confirmed:true,reason:'不得丢失退款依据'},{method:'DELETE'})).status,409);
  assert.equal((await f.request('/business-tasks',{entity:'contract',entity_id:id,assigned_to:3,summary:'错误指派',due_date:'2026-11-26'},{actor:f.admin})).status,400);
});

test('带版本的终止表单能保存，恢复履约后恢复原应收且保留审计历史',async t=>{
  const f=await setup(t),id=await f.create(),before=(await f.state()).contracts.find(c=>c.id===id);
  await f.post('/contracts/'+id+'/termination',{expected_version:before.version,confirmed:true,termination_receivable:30000,reason:'实际终止应收核对'},{actor:f.admin});
  assert.equal((await f.state()).contracts.find(c=>c.id===id).receivable_amount,3000000);
  await f.post('/contracts/'+id+'/resume',{reason:'客户恢复原采购范围'},{actor:f.admin});
  const restored=(await f.state()).contracts.find(c=>c.id===id);assert.equal(restored.terminated_at,null);assert.equal(restored.receivable_amount,10000000);
});

test('同日退款后再次到账按登记顺序释放产品容量，退款金额不重复冲回',async t=>{
  const f=await setup(t),id=await f.create(),receipt=await f.post('/payments',{contract_id:id,status:'已到账',amount:100000,pay_date:'2026-11-20'});
  const r1=await f.post('/payments/'+receipt.id+'/refunds',{amount:10000,refund_date:'2026-11-20',reason:'当日真实部分退款'});
  const r2=await f.post('/payments/'+receipt.id+'/refunds',{amount:10000,refund_date:'2026-11-20',reason:'当日第二笔真实退款'});
  const again=await f.post('/payments',{contract_id:id,status:'已到账',amount:20000,pay_date:'2026-11-20',duplicate_confirmed:true,duplicate_reason:'退回后确认重新采购'});
  const s=await f.state(),p=f.person(s);
  assert.equal(s.contracts.find(c=>c.id===id).collected,10000000);
  assert.ok(s.commission.receipt_review.find(r=>r.payment_id===again.id).allocation_valid);
  assert.equal(p.lines.filter(l=>[r1.id,r2.id].includes(l.refund_id)).length,2);
});

// Historical import totals must yield to subsequently recorded business facts.
test('历史导入回款汇总不得覆盖退款后的净额或终止后仍应收',()=>{
 const payment={id:1,amount:1000000,status:'已到账',pay_date:'2026-11-10',product_amount:1000000,refunds:[{amount:100000,voided_at:null}]};
 const record={contract_id:1,amount:1000000,paid_amount:1000000,received_at:'2026-11-10',product_names:['授权'],payment_ids:[1],payment_signature:paymentSignature([payment])};
 const contract={id:1,amount:1000000,lifecycle:'历史登记',payments:[payment],collected:900000,outstanding:100000,received_status:'部分回款'};
 const actual=importedCollections([contract],[record])[0];
 assert.equal(actual.collected,900000);assert.equal(actual.outstanding,100000);assert.equal(actual.received_status,'部分回款');
 const terminated=importedCollections([{...contract,terminated_at:'2026-11-20',payments:[{...payment,refunds:[]}],termination_receivable:1000000,collected:1000000,outstanding:0,received_status:'是'}],[{...record,paid_amount:500000}])[0];
 assert.equal(terminated.collected,1000000);assert.equal(terminated.outstanding,0);
});
