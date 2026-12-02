import {all,one,run} from './database.mjs';
import {assert,cents} from './domain.mjs';
const ratio=(a,n,d)=>Number((BigInt(a)*BigInt(n)*2n+BigInt(d))/(BigInt(d)*2n));
export const hasCatalog=(db,id)=>!!one(db,'SELECT 1 FROM contract_items WHERE contract_id=? AND retired_at IS NULL AND product_id IS NOT NULL',id);
export function parseItemAllocations(db,contractId,amount,rows){
 const items=all(db,'SELECT * FROM contract_items WHERE contract_id=? AND retired_at IS NULL ORDER BY id',contractId);
 assert(Array.isArray(rows)&&rows.length===items.length,'请逐项填写本笔回款／退款分配，未分配项目明确填0');
 const seen=new Set();const result=rows.map(r=>{
  assert(r&&typeof r==='object'&&Object.keys(r).every(k=>['item_id','amount'].includes(k)),'明细分配格式无效');
  const id=Number(r.item_id),item=items.find(i=>i.id===id);assert(item&&!seen.has(id),'分配明细重复或不属于该合同');seen.add(id);
  return {...item,item_id:id,allocated:cents(r.amount,'明细分配金额',true)};
 });
 assert(result.reduce((s,r)=>s+r.allocated,0)===amount,'各项分配合计必须等于本笔金额');
 return result;
}
export function checkReceiptCapacity(db,contractId,rows,exceptId=0){
 for(const item of rows){
  const prior=one(db,`SELECT COALESCE(SUM(a.amount),0) n FROM payment_item_allocations a JOIN payments p ON p.id=a.receipt_id WHERE p.contract_id=? AND p.status='已到账' AND a.item_id=? AND p.id!=?`,contractId,item.item_id,exceptId).n;
  const refunded=one(db,`SELECT COALESCE(SUM(a.amount),0) n FROM refund_item_allocations a JOIN payment_refunds r ON r.id=a.refund_id JOIN payments p ON p.id=r.receipt_id WHERE p.contract_id=? AND r.voided_at IS NULL AND a.item_id=? AND p.id!=?`,contractId,item.item_id,exceptId).n;
  const ownRefund=one(db,`SELECT COALESCE(SUM(a.amount),0) n FROM refund_item_allocations a JOIN payment_refunds r ON r.id=a.refund_id WHERE r.receipt_id=? AND r.voided_at IS NULL AND a.item_id=?`,exceptId,item.item_id).n;
  assert(item.allocated>=ownRefund,'本项分配不能低于已退款金额');
  assert(prior-refunded+item.allocated-ownRefund<=item.amount,'累计到账超过明细可收金额：'+item.name,409);
 }
}
export function saveReceiptAllocations(db,id,rows){
 run(db,'DELETE FROM payment_item_allocations WHERE receipt_id=?',id);
 for(const r of rows)run(db,'INSERT INTO payment_item_allocations VALUES(?,?,?)',id,r.item_id,r.allocated);
}
export function refundAllocations(db,receipt,amount,rows,beforeId=null){
 const parsed=rows?parseItemAllocations(db,receipt.contract_id,amount,rows):beforeId?all(db,'SELECT i.*,a.item_id,a.amount allocated FROM refund_item_allocations a JOIN contract_items i ON i.id=a.item_id WHERE a.refund_id=?',beforeId):null;
 assert(parsed?.length,'请逐项填写退款归属；历史退款需在产品归类中补齐分配');
 for(const r of parsed){
  const allocated=one(db,'SELECT amount FROM payment_item_allocations WHERE receipt_id=? AND item_id=?',receipt.id,r.item_id)?.amount;
  const refunded=one(db,'SELECT COALESCE(SUM(a.amount),0) n FROM refund_item_allocations a JOIN payment_refunds f ON f.id=a.refund_id WHERE f.receipt_id=? AND f.voided_at IS NULL AND a.item_id=? AND (? IS NULL OR f.id<?)',receipt.id,r.item_id,beforeId,beforeId).n;
  assert(allocated!=null&&r.allocated+refunded<=allocated,'退款超过该明细可退余额：'+r.name,409);
 }
 return parsed;
}
export function catalogRefundSnapshot(db,receipt,amount,rows,preview,beforeId){
 let parsed;
 try{parsed=refundAllocations(db,receipt,amount,rows,beforeId);}catch(e){
  if(rows||!e.status||e.status>=500)throw e;
  return preview.realtime_previews.filter(row=>row.kind==='management'||row.sales_id===receipt.owner_id).map(row=>({sales_id:row.sales_id,name:row.name,kind:row.kind,source_period:receipt.pay_date.slice(0,7),amount:null}));
 }

 return preview.realtime_previews.filter(row=>row.kind==='management'||row.sales_id===receipt.owner_id).map(row=>{
  let sum=0,pending=false;
  for(const item of parsed.filter(i=>i.allocated>0)){
   const lines=row.lines.filter(l=>l.payment_id===receipt.id&&l.item_id===item.item_id&&l.component!=='refund');
   const original=lines.reduce((s,l)=>l.amount==null||s==null?null:s+l.amount,0);
   if(!lines.length||original==null||row.kind==='management'&&row.partial||lines.some(l=>l.provisional||l.amount_pending)){pending=true;continue;}
   const total=one(db,'SELECT amount FROM payment_item_allocations WHERE receipt_id=? AND item_id=?',receipt.id,item.item_id).amount;
   const before=one(db,'SELECT COALESCE(SUM(a.amount),0) n FROM refund_item_allocations a JOIN payment_refunds f ON f.id=a.refund_id WHERE f.receipt_id=? AND a.item_id=? AND f.voided_at IS NULL AND (? IS NULL OR f.id<?)',receipt.id,item.item_id,beforeId,beforeId).n;
   sum+=ratio(Math.max(0,original),before+item.allocated,total)-ratio(Math.max(0,original),before,total);
  }
  return {sales_id:row.sales_id,name:row.name,kind:row.kind,source_period:receipt.pay_date.slice(0,7),source_fingerprint:row.fingerprint,amount:pending?null:-sum};
 });
}
// Existing contracts keep the legacy ledger. Catalog-bound contracts require exact
// line allocations, including when two products share the same financial kind.
export function decorateCatalogReceipts(db,ledger){
 const cache=new Map();
 for(const row of ledger.rows){
  if(!hasCatalog(db,row.contract_id)||!row.date)continue;
  let history=cache.get(row.contract_id);
  if(!history){
   history=new Map();const cumulative=new Map(),gross=new Map();let priorMissing=false;
   const events=[...all(db,"SELECT id,pay_date date,'receipt' type FROM payments WHERE contract_id=? AND status='已到账' AND pay_date IS NOT NULL ORDER BY pay_date,id",row.contract_id),...all(db,"SELECT r.id,r.refund_date date,'refund' type,r.recorded_after_payment_id FROM payment_refunds r JOIN payments p ON p.id=r.receipt_id WHERE p.contract_id=? AND r.voided_at IS NULL",row.contract_id)].sort((a,b)=>a.date.localeCompare(b.date)||(a.type===b.type?a.id-b.id:a.type==='refund'?a.recorded_after_payment_id<b.id?-1:1:b.recorded_after_payment_id<a.id?1:-1));
   for(const e of events){
    if(e.type==='refund'){
     for(const r of all(db,'SELECT a.*,i.amount total,i.margin FROM refund_item_allocations a JOIN contract_items i ON i.id=a.item_id WHERE refund_id=?',e.id)){
      const next=Math.max(0,(cumulative.get(r.item_id)||0)-r.amount);cumulative.set(r.item_id,next);gross.set(r.item_id,r.margin==null?null:ratio(next,Math.max(0,r.margin),r.total));
     }
     continue;
    }
    const p=one(db,'SELECT * FROM payments WHERE id=?',e.id),items=all(db,'SELECT i.*,a.amount received FROM payment_item_allocations a JOIN contract_items i ON i.id=a.item_id WHERE a.receipt_id=? AND i.retired_at IS NULL ORDER BY i.id',e.id);
    const expected=one(db,'SELECT COUNT(*) n FROM contract_items WHERE contract_id=? AND retired_at IS NULL',row.contract_id).n;
    let valid=items.length===expected&&items.reduce((s,i)=>s+i.received,0)===p.amount;
    const lines=items.map(i=>{const next=(cumulative.get(i.id)||0)+i.received;const netRefund=all(db,'SELECT a.amount FROM refund_item_allocations a JOIN payment_refunds r ON r.id=a.refund_id WHERE r.receipt_id=? AND r.voided_at IS NULL AND a.item_id=? AND r.refund_date<=?',p.id,i.id,e.date).reduce((s,r)=>s+r.amount,0);if(next-netRefund>i.amount)valid=false;
     const now=i.margin==null?null:ratio(next,Math.max(0,i.margin),i.amount),base=now==null?null:now-(gross.get(i.id)||0);cumulative.set(i.id,next);gross.set(i.id,now);
     return {...i,item_id:i.id,payment_id:p.id,base:i.received,gross_margin:base};});
    history.set(p.id,{lines,valid:valid&&!priorMissing});if(!valid)priorMissing=true;
   }
   cache.set(row.contract_id,history);
  }
  const data=history.get(row.payment_id);row.catalog_lines=data?.lines||[];
  if(!data?.valid){row.allocation_valid=false;row.diagnostics.push({code:'receipt_item_allocation_missing',message:'请按合同明细核对本笔及前序回款分配，产品目录提成尚未完整计算'});row.issues=row.diagnostics.map(d=>d.message);continue;}
  const total=kind=>{const lines=data.lines.filter(i=>(i.kind==='标品')===(kind==='product'));return lines.some(i=>i.gross_margin==null&&i.received>0)?null:lines.reduce((s,i)=>s+(i.gross_margin||0),0);};
  row.product_gross_margin=total('product');row.service_gross_margin=total('service');row.gross_margin=row.product_gross_margin==null||row.service_gross_margin==null?null:row.product_gross_margin+row.service_gross_margin;
 }
 return ledger;
}
