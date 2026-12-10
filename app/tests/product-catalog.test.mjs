import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,opp} from './helpers/fixture.mjs';
import {all,one,run} from '../server/database.mjs';
import {commissionPreview} from '../server/modules/incentives.mjs';
import {productBusinessSummary,productMatches} from '../server/modules/product-catalog.mjs';
async function setup(t){
 t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,11,15,3)});
 const f=await fixture(t),admin=await f.login(1),sales=await f.login(2),other=await f.login(3),actor=one(f.db,'SELECT * FROM users WHERE id=1');
 const req=(path,body,who=admin,method='POST')=>f.request(path,{actor:who,method,body});
 async function post(path,body,who=admin,method='POST'){const r=await req(path,body,who,method);assert.equal(r.status,200,path+' '+JSON.stringify(r.body));return r.body;}
 const products=all(f.db,'SELECT * FROM product_catalog');const id=code=>products.find(p=>p.code===code).id;
 const state=async(who=admin)=>(await f.request('/state?month=2026-11&commissionPeriod=2026-11',{actor:who})).body;
 const model=(month='2026-11')=>commissionPreview(f.db,JSON.parse(one(f.db,"SELECT value FROM settings WHERE key='rules'").value),actor,month);
 const row=(kind='personal',user=2,month='2026-11')=>model(month).realtime_previews.find(p=>p.kind===kind&&p.sales_id===user);
 const create=async(items,owner_id=2)=>(await post('/contracts',{customer_id:1,owner_id,name:'目录隔离合同',sign_date:'2026-10-01',items})).id;
 const items=c=>all(f.db,'SELECT * FROM contract_items WHERE contract_id=? AND retired_at IS NULL ORDER BY id',c);
 const pay=async(c,amount,shares,date='2026-11-10')=>post('/payments',{contract_id:c,amount,status:'已到账',pay_date:date,item_allocations:items(c).map((i,n)=>({item_id:i.id,amount:shares[n]}))});
 return {...f,admin,sales,other,actor,req,post,state,model,row,id,create,items,pay};
}
const credits=(f,amount,expense=0)=>({product_id:f.id('sparnow-credits'),name:'客户自定义积分包说明',kind:'标品',amount,business_expense:expense});
const delivery=(f,amount,expense=0)=>({product_id:f.id('sparnow-delivery'),name:'生图实施服务',kind:'实施',amount,business_expense:expense});

test('目录升级不猜改历史归属；关键词推荐允许歧义、不能匹配泛称积分',async t=>{
 const f=await setup(t);assert.equal(one(f.db,'SELECT MAX(version) v FROM schema_version').v,43);
 assert.equal(one(f.db,'SELECT COUNT(*) n FROM contract_items WHERE product_id IS NOT NULL').n,0);
 const catalog=(await f.request('/products',{actor:f.sales})).body.products;
 assert.equal(productMatches(catalog,'积分包').length,0);assert.equal(productMatches(catalog,'SPARNOW 积分包 100万积分')[0].code,'sparnow-credits');
 assert.equal(productMatches(catalog,'sparnow 积分包＋sparnow 实施').length,2);
 assert.equal((await f.req('/products',{name:'越权产品'},f.sales)).status,403);
});
test('sparnow 按逐项实收固定10%和15%，不受绩效或费用影响；团队按扣费后毛利',async t=>{
 const f=await setup(t),c=await f.create([credits(f,100000,10000),delivery(f,20000,2000)]);
 assert.equal(f.row().total,0);await f.pay(c,35000,[30000,5000]);
 const p=f.row(),team=f.row('management',1);assert.equal(p.total,375000);assert.equal(p.partial,false);assert.deepEqual(p.components.filter(c=>c.type.startsWith('fixed:')).map(c=>[c.base,c.rate,c.total]),[[3000000,.1,300000],[500000,.15,75000]]);
 assert.equal(team.base,3150000);assert.equal(team.total,94500);assert.equal(team.partial,false);
 assert.deepEqual(f.items(c).map(i=>i.margin),[9000000,1800000]);
 const before=p.total;await f.post('/performance/review',{user_id:2,month:'2026-11',final_score:95,reason:'固定提成不受等级影响',status:'draft'});assert.equal(f.row().total,before);
 const own=await f.create([credits(f,100000)],1);await f.pay(own,100000,[100000]);assert.equal(f.row('management',1).total,94500);
 const s=await f.state();assert.equal(s.product_business_summary.rows.find(r=>r.business_line==='sparnow').received,13500000);assert.ok(s.commission.realtime_previews.find(p=>p.sales_id===2).components.some(c=>c.type.startsWith('fixed:')));
});
test('同合同混卖不串规则，钉钉基数不包含sparnow；逐项分配防错项、超额和空分配',async t=>{
 const f=await setup(t),c=await f.create([{product_id:f.id('ding-product'),name:'钉钉授权',kind:'标品',amount:100000,margin:25000},credits(f,30000),delivery(f,20000)]);
 assert.equal((await f.req('/payments',{contract_id:c,amount:150000,status:'已到账',pay_date:'2026-11-10'})).status,400);
 await f.post('/performance/review',{user_id:2,month:'2026-11',final_score:95,reason:'核对混卖',status:'draft'});
 const result=await f.pay(c,150000,[100000,30000,20000]);const p=f.row();assert.equal(p.components[0].base,2500000);assert.equal(p.total,900000);
 const sales=(await f.state(f.sales));assert.ok(sales.commission.realtime_previews.every(p=>p.sales_id===2));
 const bad=await f.req('/payments',{contract_id:c,amount:1,status:'已到账',pay_date:'2026-11-11',item_allocations:f.items(c).map((i,n)=>({item_id:i.id,amount:n===0?1:0}))});assert.equal(bad.status,409);
 const other=await f.create([credits(f,1000)],3);assert.equal((await f.req('/payments',{contract_id:other,amount:1,status:'已到账',pay_date:'2026-11-10',item_allocations:[{item_id:f.items(other)[0].id,amount:1}]},f.sales)).status,403);
 assert.ok(result.id);
});
test('产品、报价和合同传递稳定归属；改名不改规则，目录改价不追改已有合同',async t=>{
 const f=await setup(t),o=await f.post('/opportunities',opp(1,{product_ids:[f.id('sparnow-credits'),f.id('sparnow-delivery')]}));
 const q=await f.post('/quotes',{opportunity_id:o.id,items:[{product_id:f.id('sparnow-credits'),name:'积分包',kind:'标品',quantity:1,list_price:30000}]});
 assert.equal(JSON.parse(one(f.db,'SELECT items FROM quotes WHERE id=?',q.id).items)[0].product_id,f.id('sparnow-credits'));
 assert.deepEqual(JSON.parse(one(f.db,'SELECT catalog_product_ids FROM opportunities WHERE id=?',o.id).catalog_product_ids),[f.id('sparnow-credits'),f.id('sparnow-delivery')]);
 const c=await f.create([credits(f,30000)]);await f.pay(c,30000,[30000]);
 const product=all(f.db,'SELECT * FROM product_catalog').find(p=>p.id===f.id('sparnow-credits'));
 await f.post('/products/'+product.id,{...product,commission_rate:.2,keywords:'sparnow积分包'},f.admin,'PATCH');assert.equal(f.row().total,300000);
 await f.post('/items/'+f.items(c)[0].id,{name:'改展示名称',reason:'仅改名称'},f.admin,'PATCH');assert.equal(f.row().total,300000);
 assert.equal((await f.req('/items/'+f.items(c)[0].id+'/product',{product_id:product.id,commission_override:.3,reason:'销售不得改比例'},f.sales,'PATCH')).status,403);
 await f.post('/items/'+f.items(c)[0].id+'/product',{product_id:product.id,commission_override:.12,reason:'管理员特批'},f.admin,'PATCH');assert.equal(f.row().total,360000);assert.ok(one(f.db,'SELECT COUNT(*) n FROM product_rule_changes').n>=2);
});
test('逐项退款沿原笔个人和团队比例冲回，分项超退拒绝',async t=>{
 const f=await setup(t),c=await f.create([credits(f,30000,3000),delivery(f,20000,2000)]);const receipt=await f.pay(c,50000,[30000,20000]);const items=f.items(c);
 const shares=[{item_id:items[0].id,amount:10000},{item_id:items[1].id,amount:5000}];
 const r=await f.post('/payments/'+receipt.id+'/refunds',{amount:15000,refund_date:'2026-12-10',reason:'实际分项退款',item_allocations:shares});
 assert.equal(f.row('personal',2,'2026-12').lines.find(l=>l.refund_id===r.id).amount,-175000);
 assert.equal(f.row('management',1,'2026-12').lines.find(l=>l.refund_id===r.id).amount,-40500);
 assert.equal((await f.req('/payments/'+receipt.id+'/refunds',{amount:25000,refund_date:'2026-12-11',reason:'超退积分项',item_allocations:[{item_id:items[0].id,amount:25000},{item_id:items[1].id,amount:0}]})).status,409);
 assert.equal(all(f.db,'SELECT * FROM refund_item_allocations WHERE refund_id=?',r.id).length,2);
});
test('历史全期间归类补算保留封账原版并给出差额，遗漏分配整个事务回滚',async t=>{
 const f=await setup(t),c=await f.create([{name:'历史sparnow积分',kind:'标品',amount:100000,margin:100000}]);
 const receipt=await f.post('/payments',{contract_id:c,amount:100000,status:'已到账',pay_date:'2026-11-10'});
 let s=await f.state(),a=s.commission.month_accounts.find(a=>a.sales_id===2);await f.post('/commissions/month-close',{sales_id:2,period:'2026-11',fingerprint:a.fingerprint,acknowledged:true,reason:'保存旧月结果'});
 const before=all(f.db,'SELECT * FROM commission_month_closures');const item=f.items(c)[0],body={version:one(f.db,'SELECT version FROM contracts WHERE id=?',c).version,confirmed:true,reason:'人工核对生产合同',items:[{id:item.id,product_id:f.id('sparnow-credits')}],receipts:[]};
 assert.equal((await f.req('/products/history/'+c,body)).status,400);assert.equal(f.items(c)[0].product_id,null);
 body.receipts=[{id:receipt.id,item_allocations:[{item_id:item.id,amount:100000}],refunds:[]}];const result=await f.post('/products/history/'+c,body);assert.deepEqual(all(f.db,'SELECT * FROM commission_month_closures'),before);
 assert.ok(result.comparisons[0].accounts.find(a=>a.sales_id===2).closed);s=await f.state();a=s.commission.month_accounts.find(a=>a.sales_id===2);assert.equal(a.live_total,1000000);assert.equal(a.closure.live_changed,true);
 assert.equal((await f.req('/items/'+item.id+'/product',{product_id:f.id('ding-product'),reason:'销售试图改封账归属'},f.sales,'PATCH')).status,409);
});

test('历史合同先确认产品但尚未补齐退款分配时，只提示待核对，不使整个状态接口报错',async t=>{
 const f=await setup(t),c=await f.create([{name:'历史积分',kind:'标品',amount:50000,margin:50000}]);
 const receipt=await f.post('/payments',{contract_id:c,amount:50000,status:'已到账',pay_date:'2026-11-10'});
 await f.post('/payments/'+receipt.id+'/refunds',{amount:10000,refund_date:'2026-12-10',reason:'原始历史退款'});
 await f.post('/items/'+f.items(c)[0].id+'/product',{product_id:f.id('sparnow-credits'),reason:'先确认归属'},f.admin,'PATCH');
 const r=await f.request('/state?commissionPeriod=2026-12',{actor:f.admin});assert.equal(r.status,200,JSON.stringify(r.body));
 assert.ok(r.body.commission.realtime_previews.find(p=>p.sales_id===2).contract_issues.some(i=>i.code==='refund_basis_pending'));
});

test('历史全期间补算覆盖旧季度结算合同，旧结算证据保留并给出提示',async t=>{
 const f=await setup(t),c=await f.create([{name:'历史sparnow积分',kind:'标品',amount:100000,margin:100000}]);
 const receipt=await f.post('/payments',{contract_id:c,amount:100000,status:'已到账',pay_date:'2026-11-10'}),item=f.items(c)[0];
 const snapshot=JSON.stringify({scheme:'legacy',note:'原始季度记录'});
 const batch=Number(run(f.db,"INSERT INTO commission_batches(sales_id,kind,period,base,rate,amount,status,snapshot,created_at,confirmed_by) VALUES(2,'personal','2026Q4',10000000,.03,300000,'paid',?,'2026-11-20',1)",snapshot).lastInsertRowid);
 run(f.db,"INSERT INTO commission_lines(batch_id,contract_id,item_id,base,rebate_rate,rate,amount,component) VALUES(?,?,?,10000000,NULL,.03,300000,'legacy')",batch,c,item.id);
 const original=one(f.db,'SELECT * FROM commission_batches WHERE id=?',batch);
 const result=await f.post('/products/history/'+c,{version:one(f.db,'SELECT version FROM contracts WHERE id=?',c).version,confirmed:true,reason:'按真实历史产品切换计提依据',items:[{id:item.id,product_id:f.id('sparnow-credits')}],receipts:[{id:receipt.id,item_allocations:[{item_id:item.id,amount:100000}],refunds:[]}]});
 assert.equal(f.row().total,1000000);assert.ok(f.row().contract_issues.some(i=>i.code==='catalog_legacy_reviewed'&&!i.pending));
 assert.deepEqual(one(f.db,'SELECT * FROM commission_batches WHERE id=?',batch),original);assert.equal(result.comparisons.length,1);
});

test('sparnow 毛利固定费用前100%，维护费用不改个人比例；销售重选同产品不刷新旧规则版本',async t=>{
 const f=await setup(t),c=await f.create([credits(f,30000,1000)]);await f.pay(c,30000,[30000]);const item=f.items(c)[0];
 await f.post('/items/'+item.id,{margin_before_expense:1000,business_expense:2000,reason:'调整实际费用'},f.admin,'PATCH');
 assert.equal(f.items(c)[0].margin,2800000);assert.equal(f.row().total,300000);assert.equal(f.row('management',1).total,84000);
 const p=all(f.db,'SELECT * FROM product_catalog').find(p=>p.id===item.product_id);
 await f.post('/products/'+p.id,{...p,commission_rate:.2,keywords:'sparnow积分'},f.admin,'PATCH');
 await f.post('/items/'+item.id+'/product',{product_id:p.id,reason:'仅核对原产品'},f.sales,'PATCH');assert.equal(f.row().total,300000);
 assert.equal((await f.req('/products',{name:'缺少比例',business_line:'sparnow',kind:'标品',commission_mode:'fixed',commission_rate:null})).status,400);
});

test('产品目录迁移失败完整回滚，重复执行不覆盖数据和规则',async()=>{
 const {DatabaseSync}=await import('node:sqlite');const {migrateProductCatalog}=await import('../server/product-catalog-schema.mjs');
 const db=new DatabaseSync(':memory:');try{
  db.exec(`PRAGMA foreign_keys=ON;CREATE TABLE schema_version(version INTEGER PRIMARY KEY);INSERT INTO schema_version VALUES(40);CREATE TABLE workspace_revision(id INTEGER PRIMARY KEY,revision INTEGER);INSERT INTO workspace_revision VALUES(1,5);CREATE TABLE users(id INTEGER PRIMARY KEY);CREATE TABLE opportunities(id INTEGER PRIMARY KEY);CREATE TABLE contract_items(id INTEGER PRIMARY KEY);CREATE TABLE payments(id INTEGER PRIMARY KEY);CREATE TABLE payment_refunds(id INTEGER PRIMARY KEY);CREATE TRIGGER fail_product_upgrade BEFORE INSERT ON schema_version WHEN NEW.version=41 BEGIN SELECT RAISE(ABORT,'isolated migration failure');END;`);
  assert.throws(()=>migrateProductCatalog(db),/isolated migration failure/);assert.equal(one(db,"SELECT name FROM sqlite_master WHERE name='product_catalog'"),undefined);assert.equal(all(db,'PRAGMA table_info(contract_items)').length,1);assert.equal(one(db,'SELECT revision FROM workspace_revision').revision,5);
  db.exec('DROP TRIGGER fail_product_upgrade');migrateProductCatalog(db);const before=all(db,'SELECT * FROM product_catalog');migrateProductCatalog(db);assert.deepEqual(all(db,'SELECT * FROM product_catalog'),before);assert.equal(before.length,7);assert.deepEqual(all(db,'PRAGMA foreign_key_check'),[]);
 }finally{db.close();}
});


test('统一维护追加手填明细和标准产品时，规则只绑定正确的新行',async t=>{
 const f=await setup(t),c=await f.create([{name:'原手填授权',kind:'标品',amount:10000,margin:10000}]),old=f.items(c)[0];
 await f.post('/contracts/'+c,{reason:'追加混合产品明细',items:[{id:old.id,name:old.name,kind:old.kind,amount:10000,margin:10000},{name:'新增手填服务',kind:'运维',amount:5000,margin:5000},credits(f,30000)]},f.admin,'PATCH');
 const rows=f.items(c);assert.equal(rows[1].product_id,null);assert.equal(rows[1].business_line,'dingtalk');assert.equal(rows[2].product_id,f.id('sparnow-credits'));assert.equal(rows[2].fixed_commission_rate,.1);
 await f.pay(c,45000,[10000,5000,30000]);assert.equal(f.row().components.find(x=>x.type==='fixed:'+f.id('sparnow-credits')).total,300000);
});


test('目录停用不阻止保存原商机，其他商机不能新选停用产品',async t=>{
 const f=await setup(t),product=f.id('sparnow-credits'),o=await f.post('/opportunities',opp(1,{product_ids:[product]}));
 const row=all(f.db,'SELECT * FROM product_catalog').find(p=>p.id===product);await f.post('/products/'+product,{...row,active:false,keywords:'sparnow积分'},f.admin,'PATCH');
 await f.post('/opportunities/'+o.id,{name:'保留原归属并改项目名称',product_ids:[product]},f.admin,'PATCH');
 assert.equal((await f.req('/opportunities',opp(1,{product_ids:[product]}))).status,400);
});

test('业务线看板按期间与负责人筛选，排除作废到账和未确认历史归属',async()=>{
 const {businessLineSummary}=await import('../public/modules/product-catalog.js');
 const item={id:1,product_id:6,business_line:'sparnow',amount:1000000};
 const S={today:'2026-12-15',actor:{id:1,role:'admin'},customers:[],opportunities:[],product_business_summary:{},contracts:[{id:1,owner_id:2,sign_date:'2026-11-01',items:[item],payments:[{id:1,status:'已到账',pay_date:'2026-11-10',amount:300000,item_allocations:[{item_id:1,amount:300000}]},{id:2,status:'已到账',pay_date:'2026-11-11',amount:900000,voided_at:'2026-11-12',item_allocations:[{item_id:1,amount:900000}]}]}]};
 const month=businessLineSummary(S,{managementMonth:'2026-11'});assert.match(month,/期间签约/);assert.match(month,/¥10,000/);assert.match(month,/¥3,000/);assert.doesNotMatch(month,/¥12,000/);
 assert.doesNotMatch(businessLineSummary(S,{managementMonth:'2026-12'}),/¥3,000/);
 assert.doesNotMatch(businessLineSummary(S,{managementMonth:'2026-11',owner:'3'}),/¥3,000/);
});

test('历史到账缺实际日期或未来到账时，补算拒绝且不留下规则与分配',async t=>{
 const f=await setup(t),c=await f.create([{name:'待核对历史产品',kind:'标品',amount:1000,margin:500}]);
 const receipt=await f.post('/payments',{contract_id:c,amount:1000,status:'已到账',pay_date:'2026-11-10'});
 const item=f.items(c)[0],version=one(f.db,'SELECT version FROM contracts WHERE id=?',c).version;
 const review={version,reason:'测试现有历史到账',confirmed:true,items:[{id:item.id,product_id:f.id('sparnow-credits')}],
  receipts:[{id:receipt.id,item_allocations:[{item_id:item.id,amount:1000}],refunds:[]}]};
 for(const [date,message] of [['',/实际到账日期/],['2026-12-20',/不能晚于今天/]]){
  run(f.db,'UPDATE payments SET pay_date=? WHERE id=?',date,receipt.id);
  const result=await f.req('/products/history/'+c,review);
  assert.equal(result.status,400);
  assert.match(JSON.stringify(result.body),message);
  assert.equal(f.items(c)[0].product_id,null);
  assert.equal(one(f.db,'SELECT version FROM contracts WHERE id=?',c).version,version);
  assert.equal(one(f.db,'SELECT count(*) n FROM product_rule_changes').n,0);
  assert.equal(one(f.db,'SELECT count(*) n FROM payment_item_allocations').n,0);
 }
});

test('服务端业务线拆分排除未来、作废、计划和草稿流水',t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,11,15,3)});
 const item={id:1,product_id:6,business_line:'sparnow',amount:100000};
 const receipt={amount:20000,status:'已到账',pay_date:'2026-12-10',item_allocations:[{item_id:1,amount:20000}]};
 const rows=productBusinessSummary(null,[{sign_date:'2026-12-16',items:[item],payments:[
  {...receipt,refunds:[{amount:2000,refund_date:'2026-12-17',item_allocations:[{item_id:1,amount:2000}]}]},
  {...receipt,pay_date:'2026-12-18'},{...receipt,voided_at:'2026-12-11'},{...receipt,record_type:'plan'}
 ]},{lifecycle:'草稿',sign_date:'2026-12-10',items:[item],payments:[receipt]}],'2026-12').rows;
 assert.deepEqual(rows.find(row=>row.business_line==='sparnow'),{business_line:'sparnow',signed:0,received:20000});
});
