import {all,one,run} from '../database.mjs';
import {assert,text,choice,now,today,validDate} from '../domain.mjs';
import {hasCatalog,parseItemAllocations,checkReceiptCapacity,saveReceiptAllocations,refundAllocations} from '../product-receipts.mjs';
import {commissionPreview} from './incentives.mjs';
export const catalogProducts=db=>all(db,'SELECT * FROM product_catalog ORDER BY business_line,id').map(p=>({...p,keywords:JSON.parse(p.keywords)}));
const fold=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s\-_／/]+/g,'');
export function productMatches(products,name){const s=fold(name);return products.filter(p=>p.active&&[p.name,...p.keywords].some(k=>fold(k).length>=3&&s.includes(fold(k))));}
export function productMetadata(db,id,actor,override,reason){
 const p=one(db,'SELECT * FROM product_catalog WHERE id=?',Number(id));assert(p,'产品目录项不存在');
 let rate=p.commission_rate;
 if(override!==undefined&&override!==''&&override!==null){assert(actor.role==='admin','销售不能修改提成比例',403);assert(p.commission_mode==='fixed','传统提成按原规则维护');rate=Number(override);assert(Number.isFinite(rate)&&rate>=0&&rate<=1,'提成比例须为0至100%');text(reason,'特殊比例调整依据',1000);}
 return {product_id:p.id,business_line:p.business_line,commission_mode:p.commission_mode,fixed_commission_rate:rate,product_rule_version:p.version};
}
function bindItem(ctx,item,meta,reason='确认产品归属'){
 const before=one(ctx.db,'SELECT * FROM contract_items WHERE id=?',item.id);
 const after={...meta,...(meta.business_line==='sparnow'?{margin_before_expense:before.amount,margin:before.amount-(before.business_expense||0)}:{})};
 ctx.update('contract_items',item.id,after);
 run(ctx.db,'UPDATE contracts SET version=version+1 WHERE id=?',before.contract_id);
 ctx.insert('product_rule_changes',{item_id:item.id,before_value:JSON.stringify(before),after_value:JSON.stringify(after),reason,actor_id:ctx.actor.id,created_at:now()});
 ctx.audit(ctx.actor,'确认合同产品及计提规则','contract',before.contract_id,{item_id:item.id,...after,reason});
}
// The business API accepts catalog metadata without changing AI intake contracts.
export function prepareCatalogMutation(ctx){
 const {path,method,db,actor}=ctx;let b={...ctx.b},after=()=>{};
 if((path==='/api/opportunities'&&method==='POST'||/^\/api\/opportunities\/\d+$/.test(path)&&method==='PATCH')&&b.product_ids!==undefined){
  assert(Array.isArray(b.product_ids)&&b.product_ids.length<=30,'产品选择数量无效');const ids=[...new Set(b.product_ids.map(Number))];
  const original=method==='PATCH'?JSON.parse(one(db,'SELECT catalog_product_ids FROM opportunities WHERE id=?',Number(path.split('/').pop()))?.catalog_product_ids||'[]'):[];
  assert(ids.every(id=>one(db,'SELECT id FROM product_catalog WHERE id=? AND active=1',id)||original.includes(id)),'请选择有效产品');delete b.product_ids;
  ctx.opportunityProductIds=ids;
  after=result=>ctx.update('opportunities',result.id||Number(path.split('/').pop()),{catalog_product_ids:JSON.stringify(ids)});
 }
 const contractWrite=path==='/api/contracts'&&method==='POST'||/^\/api\/contracts\/\d+$/.test(path)&&method==='PATCH';
 if((contractWrite||path==='/api/quotes'&&method==='POST')&&Array.isArray(b.items)){
  const supplied=b.items.map(i=>({...i})),metas=[];
  b.items=supplied.map((i,index)=>{
   const previous=i.id?one(db,'SELECT * FROM contract_items WHERE id=?',Number(i.id)):null;
   assert(i.commission_override===undefined||actor.role==='admin','销售不能修改提成比例',403);
   if(i.product_id!==undefined&&i.product_id!==''){
    const p=one(db,'SELECT * FROM product_catalog WHERE id=?',Number(i.product_id));assert(p&&(p.active||previous?.product_id===p.id),'产品已停用，请重新选择');
    const meta=productMetadata(db,i.product_id,actor,i.commission_override,b.reason||i.override_reason);
    metas[index]=previous?.product_id===meta.product_id&&i.commission_override===undefined?{product_id:previous.product_id,business_line:previous.business_line,commission_mode:previous.commission_mode,fixed_commission_rate:previous.fixed_commission_rate,product_rule_version:previous.product_rule_version}:meta;
    if(contractWrite&&meta.business_line==='sparnow'){delete i.margin;delete i.margin_rate;i.margin_before_expense=i.amount;}
   }else if(i.product_id===''){assert(!previous?.product_id,'已归类产品不能清空归属，请选择自定义产品');}
   if(contractWrite&&previous?.business_line==='sparnow'&&i.product_id===undefined){delete i.margin;delete i.margin_rate;i.margin_before_expense=i.amount;}

   delete i.product_id;delete i.commission_override;delete i.override_reason;return i;
  });
  after=result=>{
   if(path==='/api/quotes'){
    const q=one(db,'SELECT * FROM quotes WHERE id=?',result.id);const rows=JSON.parse(q.items).map((r,i)=>({...r,...(metas[i]||{})}));ctx.update('quotes',q.id,{items:JSON.stringify(rows)});
   }else{
    const id=result.id||Number(path.split('/').pop());const items=all(db,'SELECT * FROM contract_items WHERE contract_id=? AND retired_at IS NULL ORDER BY id',id);
    const oldIds=new Set(supplied.map(i=>Number(i.id)).filter(Boolean)),fresh=items.filter(i=>!oldIds.has(i.id));let cursor=0;
    supplied.forEach((i,n)=>{const row=i.id?items.find(x=>x.id===Number(i.id)):path==='/api/contracts'?items[n]:fresh[cursor++];if(!metas[n])return;assert(row,'产品行关联失败');if(!i.id||JSON.stringify([row.product_id,row.fixed_commission_rate,row.product_rule_version])!==JSON.stringify([metas[n].product_id,metas[n].fixed_commission_rate,metas[n].product_rule_version]))bindItem(ctx,row,metas[n],ctx.b.reason||'确认产品归属');});
   }
  };
 }
 const itemEdit=path.match(/^\/api\/items\/(\d+)$/);
 if(itemEdit&&method==='PATCH'){
  const i=one(db,'SELECT * FROM contract_items WHERE id=?',Number(itemEdit[1]));
  if(i?.business_line==='sparnow'){delete b.margin;delete b.margin_rate;b.margin_before_expense=i.amount/100;}
 }
 const receive=path==='/api/payments'&&method==='POST'&&b.status==='已到账'||/^\/api\/payments\/\d+\/(receive|details|allocation)$/.test(path)&&['POST','PATCH'].includes(method);
 if(receive){
  const existing=/^\/api\/payments\/\d+/.test(path)?one(db,'SELECT * FROM payments WHERE id=?',Number(path.split('/')[3])):null;
  const id=Number(b.contract_id||existing?.contract_id);
  if(hasCatalog(db,id)){
   ctx.scoped('contracts',id,actor);
   const amount=b.amount===undefined?existing?.amount:Math.round(Number(b.amount)*100);
   const oldAlloc=existing&&all(db,'SELECT item_id,amount FROM payment_item_allocations WHERE receipt_id=?',existing.id);
   const rows=b.item_allocations===undefined&&existing?.status==='已到账'&&amount===existing.amount?oldAlloc.map(r=>({item_id:r.item_id,amount:r.amount/100})):b.item_allocations;
   const parsed=parseItemAllocations(db,id,amount,rows);checkReceiptCapacity(db,id,parsed,existing?.status==='已到账'?existing.id:0);
   b.product_amount=parsed.filter(r=>r.kind==='标品').reduce((s,r)=>s+r.allocated,0)/100;delete b.item_allocations;
   after=result=>{saveReceiptAllocations(db,result.id,parsed);ctx.audit(actor,'逐项分配实际到账','contract',id,{payment_id:result.id,items:parsed.map(r=>({item_id:r.item_id,amount:r.allocated}))});};
  }else delete b.item_allocations;
 }
 ctx.b=b;return after;
}
const historyPayments=(db,id)=>all(db,"SELECT * FROM payments WHERE contract_id=? AND status='已到账' AND voided_at IS NULL ORDER BY pay_date,id",id);
const historyRefunds=(db,id)=>all(db,'SELECT * FROM payment_refunds WHERE receipt_id=? AND voided_at IS NULL ORDER BY refund_date,id',id);

export function productHistory(ctx){
 assert(ctx.actor.role==='admin','仅管理员可核对历史产品',403);
 const products=catalogProducts(ctx.db);
 const contracts=all(ctx.db,"SELECT c.*,u.name owner_name FROM contracts c LEFT JOIN users u ON u.id=c.owner_id WHERE c.retired_at IS NULL AND c.lifecycle!='草稿' ORDER BY c.id DESC").map(c=>{
  const items=all(ctx.db,'SELECT * FROM contract_items WHERE contract_id=? AND retired_at IS NULL ORDER BY id',c.id).map(i=>({...i,matches:productMatches(products,i.name+' '+c.name).map(p=>p.id)}));
  const receipts=historyPayments(ctx.db,c.id).map(p=>({...p,item_allocations:all(ctx.db,'SELECT * FROM payment_item_allocations WHERE receipt_id=?',p.id),refunds:historyRefunds(ctx.db,p.id).map(r=>({...r,item_allocations:all(ctx.db,'SELECT * FROM refund_item_allocations WHERE refund_id=?',r.id)}))}));
  return {...c,items,receipts,needs_review:items.some(i=>!i.product_id)||receipts.some(p=>p.item_allocations.length!==items.length||p.refunds.some(r=>r.item_allocations.length!==items.length)),candidate:items.some(i=>i.matches.length>0)};
 });return {contracts,products};
}
export function handleProducts(ctx){
 const {path,method,b,db,actor}=ctx;let m;
 if(path==='/api/products'&&method==='POST'||(m=path.match(/^\/api\/products\/(\d+)$/))&&method==='PATCH'){
  ctx.admin(actor);const old=m?one(db,'SELECT * FROM product_catalog WHERE id=?',Number(m[1])):null;assert(!m||old,'产品不存在',404);
  const mode=choice(b.commission_mode||old?.commission_mode||'legacy',['legacy','fixed'],'提成方式');
  if(mode==='fixed')assert(b.commission_rate!==null&&b.commission_rate!==undefined&&b.commission_rate!=='','请明确填写固定提成比例，零比例请填0');
  const rate=mode==='fixed'?Number(b.commission_rate):null;assert(rate===null||Number.isFinite(rate)&&rate>=0&&rate<=1,'固定提成比例无效');
  const row={name:text(b.name,'标准产品名称',160),business_line:choice(b.business_line,['dingtalk','sparnow','other'],'业务线'),kind:choice(b.kind,['标品','实施','交付','定开','运维'],'默认类型'),commission_mode:mode,commission_rate:rate,keywords:JSON.stringify([...new Set(String(b.keywords||'').split(/[,，\n]/).map(v=>v.trim()).filter(Boolean))]),active:b.active===false||b.active==='false'?0:1,version:(old?.version||0)+1,updated_at:now()};
  assert(row.business_line!=='sparnow'||mode==='fixed','sparnow 产品须设置固定提成比例');
  const id=old?(ctx.update('product_catalog',old.id,row),old.id):ctx.insert('product_catalog',{...row,code:'product-'+crypto.randomUUID()});
  ctx.audit(actor,'维护产品目录','product',id,{before:old,after:row,existing_contract_rules_unchanged:true});return {id,message:'产品目录已保存；已有合同保留确认时规则'};
 }
 if((m=path.match(/^\/api\/items\/(\d+)\/product$/))&&method==='PATCH'){
  const item=one(db,'SELECT * FROM contract_items WHERE id=? AND retired_at IS NULL',Number(m[1]));assert(item,'合同明细不存在',404);ctx.scoped('contracts',item.contract_id,actor);
  const reason=text(b.reason,'产品／比例调整依据',1000);const meta=actor.role==='sales'&&item.product_id===Number(b.product_id)&&b.commission_override===undefined?{product_id:item.product_id,business_line:item.business_line,commission_mode:item.commission_mode,fixed_commission_rate:item.fixed_commission_rate,product_rule_version:item.product_rule_version}:productMetadata(db,b.product_id,actor,b.commission_override,reason);assert(b.commission_override===undefined||actor.role==='admin','销售不能修改提成比例',403);bindItem(ctx,item,meta,reason);return {id:item.id,message:'产品及规则已确认；请核对逐项到账分配和历史提成差额'};
 }
 if((m=path.match(/^\/api\/products\/history\/(\d+)$/))&&method==='POST'){
  ctx.admin(actor);const c=ctx.scoped('contracts',Number(m[1]),actor);assert(Number(b.version)===c.version,'合同资料已变化，请重新打开核对',409);assert(b.confirmed===true,'请确认历史产品及逐笔金额');const reason=text(b.reason,'历史归类依据',1000);
  const payments=historyPayments(db,c.id);
  assert(Array.isArray(b.receipts)&&b.receipts.length===payments.length,'请核对全部历史到账，不遗漏月份');
  const refundsByPayment=new Map(),periods=new Set(),asOf=today();
  for(const p of payments){
   const day=validDate(p.pay_date,'历史实际到账日期，请先在回款管理补齐');
   assert(day<=asOf,'历史实际到账日期不能晚于今天');
   periods.add(day.slice(0,7));
   const refunds=historyRefunds(db,p.id);
   refundsByPayment.set(p.id,refunds);
   for(const refund of refunds){
    const refundedOn=validDate(refund.refund_date,'历史实际退款日期');
    assert(refundedOn>=day&&refundedOn<=asOf,'历史退款日期须介于原到账日期与今天之间');
    periods.add(refundedOn.slice(0,7));
   }
  }
  const items=all(db,'SELECT * FROM contract_items WHERE contract_id=? AND retired_at IS NULL ORDER BY id',c.id);assert(Array.isArray(b.items)&&b.items.length===items.length,'请逐项核对所有历史明细');const seen=new Set();
  for(const r of b.items){const i=items.find(i=>i.id===Number(r.id));assert(i&&!seen.has(i.id),'历史明细重复或不属于合同');seen.add(i.id);bindItem(ctx,i,productMetadata(db,r.product_id,actor,r.commission_override,reason),reason);}
  const receiptIds=new Set();
  for(const r of b.receipts){const p=payments.find(p=>p.id===Number(r.id));assert(p&&!receiptIds.has(p.id),'历史到账重复或不属于合同');receiptIds.add(p.id);const parsed=parseItemAllocations(db,c.id,p.amount,r.item_allocations);const product=parsed.filter(i=>i.kind==='标品').reduce((s,i)=>s+i.allocated,0);ctx.update('payments',p.id,{product_amount:product});saveReceiptAllocations(db,p.id,parsed);
   const refunds=refundsByPayment.get(p.id);assert((r.refunds||[]).length===refunds.length,'请补齐全部历史退款的逐项分配');const ids=new Set();
   for(const f of r.refunds||[]){const original=refunds.find(x=>x.id===Number(f.id));assert(original&&!ids.has(original.id),'退款重复或不属于原到账');ids.add(original.id);const rows=parseItemAllocations(db,c.id,original.amount,f.item_allocations);assert(rows.filter(i=>i.kind==='标品').reduce((s,i)=>s+i.allocated,0)===original.product_amount,'历史退款产品／服务构成须与原流水一致');run(db,'DELETE FROM refund_item_allocations WHERE refund_id=?',original.id);for(const i of rows)run(db,'INSERT INTO refund_item_allocations VALUES(?,?,?)',original.id,i.item_id,i.allocated);}
  }
  for(const p of payments){const rows=all(db,'SELECT i.*,a.item_id,a.amount allocated FROM payment_item_allocations a JOIN contract_items i ON i.id=a.item_id WHERE receipt_id=?',p.id);checkReceiptCapacity(db,c.id,rows,p.id);for(const f of refundsByPayment.get(p.id))refundAllocations(db,p,f.amount,null,f.id);}
  const months=[...periods].sort();
  ctx.audit(actor,'历史产品归类与全期间补算','contract',c.id,{reason,months,closed_snapshots_preserved:true});
  const comparisons=months.map(month=>{const model=commissionPreview(db,ctx.getRules(),actor,month);return {month,accounts:model.month_accounts?.filter(a=>a.sales_id===c.owner_id||a.live_amounts?.some(x=>x.kind==='management')).map(a=>({sales_id:a.sales_id,closed:!!a.closure,original:a.closure?.total??null,recalculated:a.live_total,delta:a.closure?a.live_total-a.closure.total:null}))};});
return {id:c.id,comparisons,message:'历史产品及分配已保存，未封账金额已重算；已封账差额请按月份顺序由管理员调整'};
 }
}
export function productBusinessSummary(db,contracts,month){
 const rows=['dingtalk','sparnow','other','unclassified'].map(business_line=>({business_line,signed:0,received:0}));let pending=0;
 const asOf=today(),inMonth=day=>day?.startsWith(month)&&day<=asOf;
 const add=(line,key,n)=>{const row=rows.find(r=>r.business_line===line)||rows[0];row[key]+=n;};
 for(const c of contracts){
  if(c.retired_at||c.lifecycle==='草稿')continue;
  const items=c.items||[],byId=new Map(items.map(i=>[i.id,i]));
  if(!c.terminated_at&&inMonth(c.sign_date))for(const i of items)add(i.product_id?i.business_line:'unclassified','signed',i.amount);
  for(const p of c.payments||[]){if(p.status!=='已到账'||p.record_type==='plan'||p.voided_at)continue;
   const allocated=p.item_allocations||[];
   if(inMonth(p.pay_date)){
    if(allocated.length===items.length&&allocated.reduce((s,a)=>s+a.amount,0)===p.amount)for(const a of allocated)add(byId.get(a.item_id)?.product_id?byId.get(a.item_id).business_line:'unclassified','received',a.amount);
    else if(!items.some(i=>i.product_id))add('unclassified','received',p.amount);else pending++;
   }
   for(const r of p.refunds||[]){if(r.voided_at||!inMonth(r.refund_date))continue;const shares=r.item_allocations||[];
    if(shares.length===items.length&&shares.reduce((s,a)=>s+a.amount,0)===r.amount)for(const a of shares)add(byId.get(a.item_id)?.product_id?byId.get(a.item_id).business_line:'unclassified','received',-a.amount);
    else if(!items.some(i=>i.product_id))add('unclassified','received',-r.amount);else pending++;
   }
  }
 }
 return {period:month,rows,pending};
}
