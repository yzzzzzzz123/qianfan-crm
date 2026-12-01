import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers/fixture.mjs';
import {all,one,run} from '../server/database.mjs';
import {contractSplit} from '../server/sales-policy.mjs';
import {commissionPreview} from '../server/modules/incentives.mjs';
import {receiptMarginLedger} from '../server/modules/receipt-margins.mjs';
import {itemSignature,paymentSignature} from '../server/qfcrm-source-fields.mjs';
import {commissions} from '../public/modules/incentives.js';

const kinds=['实施','交付','定开','运维'];
async function setup(t){
 t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,11,15,3)});
 const f=await fixture(t),admin=await f.login(1),actor=one(f.db,'SELECT * FROM users WHERE id=1');
 async function post(path,body){const r=await f.request(path,{actor:admin,method:'POST',body});assert.equal(r.status,200,path+' '+JSON.stringify(r.body));return r.body;}
 const create=async(items,owner_id=1)=>(await post('/contracts',{customer_id:1,owner_id,name:'服务分类回归合同',sign_date:'2026-10-01',items})).id;
 const pay=async(contract_id,amount,product_amount)=>(await post('/payments',{contract_id,amount,product_amount,status:'已到账',pay_date:'2026-11-10'})).id;
 const model=(month='2026-11')=>commissionPreview(f.db,JSON.parse(one(f.db,"SELECT value FROM settings WHERE key='rules'").value),actor,month);
 const row=(kind='personal',id=1,month='2026-11')=>model(month).realtime_previews.find(p=>p.kind===kind&&p.sales_id===id);
 const state=async()=>(await f.request('/state?month=2026-11&commissionPeriod=2026-11',{actor:admin})).body;
 return {...f,admin,post,create,pay,model,row,state};
}
const item=(kind,amount=30000,extra={})=>({name:kind+'服务',kind,amount,...extra});

for(const kind of kinds)test(`${kind}归入服务：真实到账进入个人提成，未到账计划不计提`,async t=>{
 const f=await setup(t),id=await f.create([item(kind)]);
 await f.post('/payments',{contract_id:id,amount:30000,status:'待到账',promise_date:'2026-12-20'});
 assert.equal(f.row().total,0);
 await f.pay(id,30000);
 const p=f.row(),r=receiptMarginLedger(f.db,'2026-11').rows.find(r=>r.contract_id===id);
 assert.equal(r.service_classification_confirmed,true);
 assert.equal(r.service_received,3000000);
 assert.equal(p.components[1].base,3000000);assert.equal(p.components[1].rate,.1);
 assert.equal(p.total,300000);assert.equal(p.amount_pending,false);
 assert.equal(p.contract_issues.some(i=>i.code==='contract_items_incomplete'),false);
 assert.deepEqual(p.lines.map(l=>[l.kind,l.component]),[[kind,'service']]);
});

test('四种服务跨合同合并当月选档，标品独立按回款毛利计提',async t=>{
 const f=await setup(t);
 for(const kind of kinds){const id=await f.create([item(kind,7500)]);await f.pay(id,7500);}
 let p=f.row();assert.equal(p.components[1].base,3000000);assert.equal(p.components[1].rate,.1);assert.equal(p.total,300000);
 assert.deepEqual(new Set(p.lines.map(l=>l.kind)),new Set(kinds));
 const id=await f.create([{name:'产品授权',kind:'标品',amount:100000,margin:25000}]);await f.pay(id,100000);
 p=f.row();assert.equal(p.components[0].base,2500000);assert.equal(p.components[0].total,300000);assert.equal(p.components[1].total,300000);assert.equal(p.total,600000);
});

test('混合合同正确分配标品和四种服务回款，个人与团队使用各自基数',async t=>{
 const f=await setup(t),id=await f.create([{name:'产品授权',kind:'标品',amount:100000,margin:25000},...kinds.map(k=>item(k,7500,{margin:3750,business_expense:1250}))],2);
 await f.post('/performance/review',{user_id:2,month:'2026-11',final_score:95,reason:'核对服务分类',status:'draft'});
 await f.pay(id,130000,100000);
 const personal=f.row('personal',2),team=f.row('management');
 assert.equal(personal.components[0].base,2500000);assert.equal(personal.components[1].base,3000000);assert.equal(personal.total,600000);
 assert.deepEqual(team.components.map(c=>c.base),[2500000,1000000]);assert.equal(team.total,105000);assert.equal(team.partial,false);
 assert.deepEqual(new Set(team.lines.filter(l=>l.component==='service').map(l=>l.kind)),new Set(kinds));
 const html=commissions(await f.state());assert.match(html,/开发运维包含实施、交付、定开、运维/);assert.doesNotMatch(html,/服务分类待核对|仅定开、运维/);
 const own=await f.create([item('实施',100000,{margin:100000})]);await f.pay(own,100000);
 assert.equal(f.row('management').total,team.total);assert.ok(f.row('management').lines.every(l=>l.contract_id!==own));
});

test('未分类和金额不完整仍待核对，缺服务毛利仅影响团队毛利计提',async t=>{
 assert.equal(contractSplit({id:1,amount:3000000},[{contract_id:1,kind:'未分类',amount:3000000}]).valid,false);
 const f=await setup(t),id=await f.create([item('定开')],2);await f.pay(id,30000);
 const p=f.row('personal',2),team=f.row('management');assert.equal(p.components[1].base,3000000);assert.equal(p.amount_pending,false);
 assert.ok(team.contract_issues.some(i=>i.code==='margin_missing'&&/服务毛利/.test(i.message)));
 run(f.db,'UPDATE contract_items SET amount=amount+1 WHERE contract_id=?',id);
 assert.equal(f.row('personal',2).amount_pending,true);assert.ok(f.row('personal',2).contract_issues.some(i=>i.code==='contract_items_incomplete'));
});

test('已核验的导入服务可暂算，缺少真实合同明细仍提示且不能封账',async t=>{
 const f=await setup(t),id=await f.create([item('实施')]);await f.pay(id,30000);
 run(f.db,"UPDATE contract_items SET retired_at='2026-12-01' WHERE contract_id=?",id);
 const c=one(f.db,'SELECT * FROM contracts WHERE id=?',id),payments=all(f.db,'SELECT * FROM payments WHERE contract_id=?',id);
 const facts={contract_no:c.contract_no,amount:c.amount,product_amount:0,service_amount:c.amount,product_margin:0,service_margin:c.amount,total_margin:c.amount,product_margin_rate:null,received_at:'2026-11-10',collection_status:'已结清',product_names:['导入服务'],product_types:['交付'],issues:[],sales_names:['王宏'],item_signature:itemSignature([]),payment_signature:paymentSignature(payments)};
 run(f.db,"INSERT INTO source_records(entity,entity_id,source,source_id,source_file,sheet_name,row_number,fingerprint,payload,imported_at,status,reason) VALUES('contract',?,'QFCRM','service-source','isolated','合同',1,'service-source',?,'2026-11-01','imported','')",id,JSON.stringify({format:'qfcrm-three-table-v1',contract:facts}));
 const p=f.row();assert.equal(p.total,300000);assert.equal(p.partial,true);assert.ok(p.contract_issues.some(i=>i.code==='source_split'&&i.pending));
 const account=(await f.state()).commission.month_accounts.find(a=>a.sales_id===1);assert.equal(account.ready,false);
});

test('实施和交付跨月退款沿用原个人及团队提成，已封账版本不被改写',async t=>{
 const f=await setup(t),id=await f.create([item('实施',15000,{business_expense:5000}),item('交付',15000)],2);
 await f.post('/performance/review',{user_id:2,month:'2026-11',final_score:95,reason:'核对退款原月提成',status:'draft'});
 const receipt=await f.pay(id,30000),personal=f.row('personal',2),team=f.row('management');
 assert.equal(personal.total,300000);assert.equal(team.total,75000);
 for(const sales_id of [1,2]){const account=(await f.state()).commission.month_accounts.find(a=>a.sales_id===sales_id);assert.equal(account.ready,true,JSON.stringify(account));await f.post('/commissions/month-close',{sales_id,period:'2026-11',fingerprint:account.fingerprint,acknowledged:true,reason:'核对服务提成并封账'});}
 const closed=all(f.db,'SELECT * FROM commission_month_closures ORDER BY id');
 const refund=await f.post('/payments/'+receipt+'/refunds',{amount:10000,refund_date:'2026-12-10',reason:'按原服务比例实际退款'});
 const p=f.row('personal',2,'2026-12'),m=f.row('management',1,'2026-12');
 assert.equal(p.lines.find(l=>l.refund_id===refund.id).amount,-100000);assert.equal(m.lines.find(l=>l.refund_id===refund.id).amount,-25000);
 assert.equal(p.contract_issues.some(i=>i.code==='refund_basis_pending'),false);assert.equal(m.contract_issues.some(i=>i.code==='refund_basis_pending'),false);
 assert.deepEqual(all(f.db,'SELECT * FROM commission_month_closures ORDER BY id'),closed);
});
