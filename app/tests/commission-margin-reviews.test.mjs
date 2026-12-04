import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers/fixture.mjs';
import {all,one,run} from '../server/database.mjs';
import {commissionPreview} from '../server/modules/incentives.mjs';
import {monthlyCommissionDetails} from '../server/modules/commission-margin-reviews.mjs';
import {buildMonthlyCommissionWorkbook} from '../server/commission-workbook.mjs';
async function setup(t){
 t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,11,15,3)});
 const f=await fixture(t),admin=await f.login(1),sales=await f.login(2),other=await f.login(3);
 run(f.db,"INSERT INTO users(id,name,username,role,created_at) VALUES(99,'隔离PM','margin_review_pm','pm',?)",new Date().toISOString());
 const pm=await f.login(99);
 run(f.db,"UPDATE contracts SET retired_at='2026-12-01' WHERE id IN(1,2)");
 const actor=one(f.db,'SELECT * FROM users WHERE id=1'),rules=()=>JSON.parse(one(f.db,"SELECT value FROM settings WHERE key='rules'").value);
 const req=(path,body,who=admin,method='POST',key)=>f.request(path,{actor:who,method,body,key});
 const post=async(path,body,who=admin,method='POST',key)=>{const r=await req(path,body,who,method,key);assert.equal(r.status,200,path+' '+JSON.stringify(r.body));return r.body;};
 await post('/targets',{user_id:2,quarter:'2026Q4',amount:300000});
 for(const month of ['2026-10','2026-11','2026-12'])await post('/performance/review',{user_id:2,month,final_score:95,reason:'毛利核定隔离测试',status:'draft'});
 const model=(m='2026-11')=>commissionPreview(f.db,rules(),actor,m),row=(id=2,kind='personal',m='2026-11')=>model(m).realtime_previews.find(r=>r.sales_id===id&&r.kind===kind);
 const create=async(items=[{name:'钉钉授权',kind:'标品',amount:100000,margin:30000}],owner_id=2)=>(await post('/contracts',{customer_id:1,owner_id,name:'毛利核定合同',sign_date:'2026-10-01',items})).id;
 const items=c=>all(f.db,'SELECT * FROM contract_items WHERE contract_id=? AND retired_at IS NULL ORDER BY id',c);
 const pay=async(c,amount,date='2026-11-10',shares)=>post('/payments',{contract_id:c,amount,status:'已到账',pay_date:date,...(shares?{item_allocations:items(c).map((i,n)=>({item_id:i.id,amount:shares[n]}))}:{})});
 const body=(payment,item,margin,period='2026-11',reason='核对实际成本后修正本笔毛利')=>({period,payment_id:payment,item_id:item,margin,action:'set',reason});
 const preview=b=>post('/commissions/margin-preview',b);
 const review=async b=>{const p=await preview(b);return post('/commissions/margin-review',{...b,token:p.token});};
 const close=async(id=2,m='2026-11')=>{const a=model(m).month_accounts.find(a=>a.sales_id===id);assert.equal(a.ready,true,JSON.stringify(a));return post('/commissions/month-close',{sales_id:id,period:m,fingerprint:a.fingerprint,acknowledged:true,reason:'管理员核对月度封账'});};
 return {...f,admin,sales,other,pm,actor,rules,req,post,model,row,create,items,pay,body,preview,review,close};
}
test('预览只读、核定按单笔当月作用，个人档位及团队联动，原合同毛利不改',async t=>{
 const f=await setup(t),c=await f.create(),p=await f.pay(c,100000),i=f.items(c)[0],original={...i};
 assert.equal(f.row().total,360000);assert.equal(f.row(1,'management').total,90000);
 const b=f.body(p.id,i.id,40000),a=await f.preview(b);assert.equal(one(f.db,'SELECT count(*) n FROM commission_margin_reviews').n,0);assert.equal(f.row().total,360000);assert.equal(a.effects.find(e=>e.sales_id===2).current,600000);
 await f.post('/commissions/margin-review',{...b,token:a.token});assert.equal(f.row().total,600000);assert.equal(f.row(1,'management').total,120000);assert.deepEqual({...f.items(c)[0]},original);
 const d=monthlyCommissionDetails(f.db,f.rules(),f.actor,'2026-11');assert.equal(d.margin_rows[0].system_margin,3000000);assert.equal(d.margin_rows[0].actual_margin,4000000);assert.equal(d.history[0].reason,b.reason);
});
test('封账后直接追加个人和团队版本，人工金额调整保留，原版不可覆盖',async t=>{
 const f=await setup(t),c=await f.create(),p=await f.pay(c,100000),i=f.items(c)[0];await f.close();await f.close(1);
 let a=f.model().month_accounts.find(a=>a.sales_id===2);await f.post('/commissions/month-adjust',{sales_id:2,period:'2026-11',closure_id:a.closure.id,mode:'delta',personal_delta:100,reason:'已有专项奖励',acknowledged:true});
 const old=all(f.db,'SELECT * FROM commission_month_closures');
 await f.review(f.body(p.id,i.id,40000));assert.equal(f.row().total,610000);assert.equal(f.row(1,'management').total,120000);
 const latest=f.model().month_accounts.find(a=>a.sales_id===2);assert.equal(latest.closure.version,3);assert.equal(latest.closure.live_changed,false);assert.equal(f.row().manual_adjustment,10000);
 for(const r of old)assert.deepEqual({...one(f.db,'SELECT * FROM commission_month_closures WHERE id=?',r.id)},{...r});
 assert.throws(()=>run(f.db,'UPDATE commission_margin_reviews SET margin=0'),/不可覆盖/);assert.throws(()=>run(f.db,'DELETE FROM commission_margin_reviews'),/不可删除/);
});
test('跨月分期只核定指定到账，关联退款月份联动且其他到账月份不变',async t=>{
 const f=await setup(t),c=await f.create([{name:'授权',kind:'标品',amount:200000,margin:120000}]),i=f.items(c)[0],p=await f.pay(c,100000,'2026-10-10');await f.pay(c,100000,'2026-11-10');
 const refund=await f.post('/payments/'+p.id+'/refunds',{amount:20000,refund_date:'2026-12-10',reason:'退回部分授权'});
 assert.equal(f.row(2,'personal','2026-12').total,-180000);await f.close(2,'2026-10');await f.close(2,'2026-12');await f.close(1,'2026-10');await f.close(1,'2026-12');
 const nov=f.row().total,r=await f.review(f.body(p.id,i.id,40000,'2026-10'));
 assert.equal(f.row(2,'personal','2026-10').total,600000);assert.equal(f.row().total,nov);assert.equal(f.row(2,'personal','2026-12').total,-120000);assert.equal(f.row(1,'management','2026-12').total,-24000);assert.ok(r.effects.some(e=>e.period==='2026-12'));
 assert.equal(one(f.db,'SELECT amount FROM payment_refunds WHERE id=?',refund.id).amount,2000000);
});
test('sparnow固定个人比例和服务个人回款口径不被毛利核定改变，亏损团队基数归零',async t=>{
 const f=await setup(t),credits=one(f.db,"SELECT id FROM product_catalog WHERE code='sparnow-credits'").id,delivery=one(f.db,"SELECT id FROM product_catalog WHERE code='sparnow-delivery'").id;
 const c=await f.create([{name:'积分',product_id:credits,kind:'标品',amount:30000},{name:'实施',product_id:delivery,kind:'交付',amount:20000}]),p=await f.pay(c,50000,'2026-11-10',[30000,20000]),items=f.items(c);
 assert.equal(f.row().total,600000);await f.review(f.body(p.id,items[0].id,10000));assert.equal(f.row().total,600000);assert.equal(f.row(1,'management').base,3000000);
 await f.review(f.body(p.id,items[1].id,-1000));assert.equal(f.row().total,600000);assert.equal(f.row(1,'management').base,1000000);
 const old=await f.create([{name:'运维',kind:'运维',amount:10000,margin:10000}]),q=await f.pay(old,10000);const before=f.row().total;await f.review(f.body(q.id,f.items(old)[0].id,1000));assert.equal(f.row().total,before);
});
test('权限、必填、金额精度、过期预览及幂等均保留，恢复系统计算追加版本',async t=>{
 const f=await setup(t),c=await f.create(),p=await f.pay(c,100000),i=f.items(c)[0],b=f.body(p.id,i.id,40000);
 assert.equal((await f.req('/commissions/margin-preview',b,f.sales)).status,403);assert.equal((await f.req('/commissions/margin-preview',{...b,reason:''})).status,400);assert.equal((await f.req('/commissions/margin-preview',{...b,margin:100001})).status,400);assert.equal((await f.req('/commissions/margin-preview',{...b,margin:'1.234'})).status,400);
 const stale=await f.preview(b);await f.post('/items/'+i.id,{name:'名称已更新',reason:'更正名称'},f.admin,'PATCH');assert.equal((await f.req('/commissions/margin-review',{...b,token:stale.token})).status,409);
 const v=await f.preview(b),key='6b7ab19b-c962-4d0c-8605-f8391db5aa7e',saved=await f.post('/commissions/margin-review',{...b,token:v.token},f.admin,'POST',key),retry=await f.post('/commissions/margin-review',{...b,token:v.token},f.admin,'POST',key);assert.equal(retry.id,saved.id);assert.equal(one(f.db,'SELECT count(*) n FROM commission_margin_reviews').n,1);
 await f.review({...b,action:'restore',margin:null,reason:'恢复原系统计算'});assert.equal(f.row().total,360000);assert.equal(one(f.db,'SELECT count(*) n FROM commission_margin_reviews').n,2);
 assert.equal((await f.request('/commissions/month-details?month=2026-11',{actor:f.pm})).status,403);
 const own=(await f.request('/commissions/month-details?month=2026-11',{actor:f.other})).body;assert.equal(own.margin_rows.length,0);assert.equal(own.history.length,0);
});
test('其他资料待完善不阻止核定，未完成的封账重算明确提示并保留原金额',async t=>{
 const f=await setup(t),c=await f.create(),p=await f.pay(c,100000),i=f.items(c)[0];await f.close();
 const a=f.model().month_accounts.find(a=>a.sales_id===2);await f.post('/commissions/month-adjust',{sales_id:2,period:'2026-11',closure_id:a.closure.id,mode:'delta',personal_delta:100,reason:'保留待完善前的奖励',acknowledged:true});
 const pending=await f.create([{name:'毛利待补授权',kind:'标品',amount:20000}]);await f.pay(pending,20000);
 const before=f.row().total,result=await f.review(f.body(p.id,i.id,40000));assert.equal(f.row().total,before);assert.ok(result.pending.some(p=>p.sales_id===2));assert.equal(one(f.db,'SELECT margin FROM commission_margin_reviews').margin,4000000);
 run(f.db,'UPDATE contract_items SET margin=2000000,margin_before_expense=2000000 WHERE contract_id=?',pending);
 const ready=f.model().month_accounts.find(a=>a.sales_id===2);assert.equal(ready.ready,true);
 await f.post('/commissions/month-adjust',{sales_id:2,period:'2026-11',closure_id:ready.closure.id,mode:'recalculate',fingerprint:ready.fingerprint,reason:'补齐资料后按核定毛利重算',acknowledged:true});assert.equal(f.row().total,910000);assert.equal(f.row().manual_adjustment,10000);
});
test('团队档位变化联动其他销售同源月退款，固定比例个人提成不随管理档位改变',async t=>{
 const f=await setup(t),c=await f.create(),p=await f.pay(c,100000),credit=one(f.db,"SELECT id FROM product_catalog WHERE code='sparnow-credits'").id;
 const other=await f.create([{name:'生图积分',kind:'标品',amount:150000,product_id:credit}],3),q=await f.pay(other,150000,'2026-11-11',[150000]);
 await f.post('/payments/'+q.id+'/refunds',{amount:30000,refund_date:'2026-12-10',reason:'其他销售退款',item_allocations:[{item_id:f.items(other)[0].id,amount:30000}]});
 assert.equal(f.row(1,'management').total,540000);assert.equal(f.row(1,'management','2026-12').total,-90000);const personal=f.row(3,'personal','2026-12').total;
 await f.review(f.body(p.id,f.items(c)[0].id,60000));assert.equal(f.row(1,'management').total,1050000);assert.equal(f.row(1,'management','2026-12').total,-150000);assert.equal(f.row(3,'personal','2026-12').total,personal);
});
test('合同来源变化使旧核定待复核，重新核定或恢复系统计算才能解除',async t=>{
 const f=await setup(t),c=await f.create(),p=await f.pay(c,100000),i=f.items(c)[0];await f.review(f.body(p.id,i.id,40000));
 run(f.db,'UPDATE contract_items SET margin=5000000,margin_before_expense=5000000 WHERE id=?',i.id);
 const d=monthlyCommissionDetails(f.db,f.rules(),f.actor,'2026-11');assert.equal(d.margin_rows[0].review.stale,true);assert.equal(d.margin_rows[0].actual_margin,5000000);assert.equal(f.row().partial,true);
 assert.ok(f.row().contract_issues.some(i=>i.code==='commission_margin_stale'));
 await f.review({...f.body(p.id,i.id,null),action:'restore'});assert.equal(f.row().partial,false);assert.equal(f.row().total,750000);
});
test('封账联动写入失败时整笔回滚，不能留下半份个人或团队调整',async t=>{
 const f=await setup(t),c=await f.create(),p=await f.pay(c,100000),b=f.body(p.id,f.items(c)[0].id,40000);await f.close();await f.close(1);
 const preview=await f.preview(b),before=all(f.db,'SELECT * FROM commission_month_closures');
 f.db.exec("CREATE TRIGGER stop_margin_rebase BEFORE INSERT ON commission_month_closures WHEN NEW.sales_id=1 AND NEW.version=2 BEGIN SELECT RAISE(ABORT,'isolated closure failure'); END;");
 const r=await f.req('/commissions/margin-review',{...b,token:preview.token});assert.equal(r.status,500);assert.deepEqual(all(f.db,'SELECT * FROM commission_month_closures'),before);assert.equal(one(f.db,'SELECT count(*) n FROM commission_margin_reviews').n,0);
});
test('毛利核定迁移原子回滚并可重试，重复启动不改历史',async()=>{
 const {DatabaseSync}=await import('node:sqlite'),{migrateCommissionMarginReviews}=await import('../server/commission-margin-schema.mjs');const db=new DatabaseSync(':memory:');
 try{db.exec("PRAGMA foreign_keys=ON;CREATE TABLE schema_version(version INTEGER PRIMARY KEY);INSERT INTO schema_version VALUES(41);CREATE TABLE workspace_revision(id INTEGER PRIMARY KEY,revision INTEGER);INSERT INTO workspace_revision VALUES(1,9);CREATE TABLE users(id INTEGER PRIMARY KEY);CREATE TABLE contracts(id INTEGER PRIMARY KEY);CREATE TABLE contract_items(id INTEGER PRIMARY KEY);CREATE TABLE payments(id INTEGER PRIMARY KEY);CREATE TRIGGER fail_margin_migration BEFORE INSERT ON schema_version WHEN NEW.version=42 BEGIN SELECT RAISE(ABORT,'isolated upgrade failure'); END;");
  assert.throws(()=>migrateCommissionMarginReviews(db),/isolated upgrade failure/);assert.equal(one(db,"SELECT name FROM sqlite_master WHERE name='commission_margin_reviews'"),undefined);assert.equal(one(db,'SELECT revision FROM workspace_revision').revision,9);
  db.exec('DROP TRIGGER fail_margin_migration');migrateCommissionMarginReviews(db);const before=all(db,'SELECT * FROM sqlite_master ORDER BY name');migrateCommissionMarginReviews(db);assert.deepEqual(all(db,'SELECT * FROM sqlite_master ORDER BY name'),before);assert.deepEqual(all(db,'PRAGMA foreign_key_check'),[]);
 }finally{db.close();}
});
function unzip(bytes){const entries=new Map();let offset=0;while(bytes.readUInt32LE(offset)===0x04034b50){const size=bytes.readUInt32LE(offset+18),len=bytes.readUInt16LE(offset+26),extra=bytes.readUInt16LE(offset+28),name=bytes.subarray(offset+30,offset+30+len).toString(),start=offset+30+len+extra;entries.set(name,bytes.subarray(start,start+size).toString());offset=start+size;}return entries;}
test('整月Excel含5张表、数字金额、退款及调整，拒绝筛选漏人和越权，不生成公式',async t=>{
 const f=await setup(t),c=await f.create([{name:'=SUM(1,2)',kind:'标品',amount:100000,margin:30000}]),p=await f.pay(c,100000),i=f.items(c)[0];await f.review(f.body(p.id,i.id,40000));
 const result=await f.request('/commissions/month-export?month=2026-11',{actor:f.admin});assert.equal(result.status,200);assert.equal(result.body.sheet_counts.length,5);
 const entries=unzip(Buffer.from(result.body.content,'base64'));assert.equal(entries.size,10);assert.match(entries.get('xl/workbook.xml'),/人员汇总.*个人提成明细.*团队提成明细.*调整记录.*待核对事项/);
 const sheet=entries.get('xl/worksheets/sheet2.xml');assert.match(sheet,/=SUM\(1,2\)/);assert.doesNotMatch(sheet,/<f[ >]/);assert.match(sheet,/<v>40000<\/v>/);assert.match(sheet,/<v>6000<\/v>/);
 assert.equal((await f.request('/commissions/month-export?month=2026-11&owner=2',{actor:f.admin})).status,400);assert.equal((await f.request('/commissions/month-export?month=2026-11',{actor:f.pm})).status,403);
 const other=buildMonthlyCommissionWorkbook(f.db,f.rules(),one(f.db,'SELECT * FROM users WHERE id=3'),'2026-11');assert.equal(other.sheet_counts.find(s=>s.name==='个人提成明细').rows,0);assert.equal(other.sheet_counts.find(s=>s.name==='团队提成明细').rows,0);assert.equal(other.sheet_counts.find(s=>s.name==='调整记录').rows,0);
});
test('封账导出采用该版毛利依据，来源后续变化不把新毛利与旧提成混在一行',async t=>{
 const f=await setup(t),c=await f.create(),p=await f.pay(c,100000),i=f.items(c)[0];await f.review(f.body(p.id,i.id,40000));await f.close();
 run(f.db,'UPDATE contract_items SET margin=5000000,margin_before_expense=5000000 WHERE id=?',i.id);
 const result=buildMonthlyCommissionWorkbook(f.db,f.rules(),f.actor,'2026-11'),entries=unzip(Buffer.from(result.content,'base64')),sheet=entries.get('xl/worksheets/sheet2.xml');
 assert.match(sheet,/<v>30000<\/v>/);assert.match(sheet,/<v>40000<\/v>/);assert.match(sheet,/<v>6000<\/v>/);assert.doesNotMatch(sheet,/<v>50000<\/v>/);assert.match(sheet,/来源已变化/);
});
test('原系统毛利未知时核定后可计提，导出仍保留原系统毛利为空',async t=>{
 const f=await setup(t),c=await f.create([{name:'毛利原来未知',kind:'标品',amount:100000}]),p=await f.pay(c,100000);await f.review(f.body(p.id,f.items(c)[0].id,40000));await f.close();
 const result=buildMonthlyCommissionWorkbook(f.db,f.rules(),f.actor,'2026-11'),sheet=unzip(Buffer.from(result.content,'base64')).get('xl/worksheets/sheet2.xml');
 assert.match(sheet,/<c r="M2"[^>]*t="inlineStr"/);assert.match(sheet,/<c r="N2"[^>]*><v>40000<\/v>/);assert.equal(f.row().total,600000);
});
test('明细视图包含退款、人工金额调整及恢复后的筛选，销售没有毛利编辑入口',async t=>{
 const f=await setup(t),c=await f.create(),p=await f.pay(c,100000);await f.close();let a=f.model().month_accounts.find(a=>a.sales_id===2);
 await f.post('/commissions/month-adjust',{sales_id:2,period:'2026-11',closure_id:a.closure.id,mode:'delta',personal_delta:100,reason:'导出和界面核对奖励',acknowledged:true});
 const {commissionLedgerView}=await import('../public/modules/commission-ledger.js'),S=(await f.request('/state?commissionPeriod=2026-11',{actor:f.admin})).body;S.commission_detail=monthlyCommissionDetails(f.db,f.rules(),f.actor,'2026-11');
 const html=commissionLedgerView(S,{commissionDetailQ:'没有匹配结果'});assert.match(html,/data-commission-ledger-row[^>]+hidden/);assert.match(html,/本月退款与金额调整/);assert.match(html,/100/);
 const sales=(await f.request('/state?commissionPeriod=2026-11',{actor:f.sales})).body;sales.commission_detail=monthlyCommissionDetails(f.db,f.rules(),one(f.db,'SELECT * FROM users WHERE id=2'),'2026-11');assert.doesNotMatch(commissionLedgerView(sales),/data-action="commission-ledger-edit"|data-action="commission-ledger-restore"/);
 await f.post('/payments/'+p.id+'/refunds',{amount:10000,refund_date:'2026-12-10',reason:'界面退款核对'});const december=(await f.request('/state?commissionPeriod=2026-12',{actor:f.admin})).body;december.commission_detail=monthlyCommissionDetails(f.db,f.rules(),f.actor,'2026-12');assert.match(commissionLedgerView(december),/查看原到账月份/);
});
