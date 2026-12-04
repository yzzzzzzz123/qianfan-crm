import {createHash} from 'node:crypto';
import {all,one} from './database.mjs';
import {allocate} from './sales-policy.mjs';
export const marginDigest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const hasMonthMarginReview=(db,month)=>!!one(db,'SELECT 1 FROM commission_margin_reviews WHERE period=? LIMIT 1',month);
// Preserve the old amount-weighted split for uncategorized contracts. It is a
// calculation allocation, not a claim that sales explicitly allocated each item.
function expand(receipt){
 if(receipt.catalog_lines)return receipt.catalog_lines.map(i=>({...i,allocation_source:'explicit'}));
 const result=[];
 for(const [product,cash,gross] of [[true,receipt.product_amount,receipt.product_gross_margin],[false,receipt.service_received,receipt.service_gross_margin]]){
  const items=receipt.items.filter(i=>(i.kind==='标品')===product),money=Number.isSafeInteger(cash)?allocate(cash,items):[],margins=Number.isSafeInteger(gross)?allocate(gross,items):[];
  for(const i of items)result.push({...i,item_id:i.id,payment_id:receipt.payment_id,received:money.find(r=>r.id===i.id)?.base??null,gross_margin:margins.find(r=>r.id===i.id)?.base??null,commission_mode:i.commission_mode||'legacy',allocation_source:'legacy-calculated'});
 }
 return result;
}
export function applyCommissionMarginReviews(db,ledger,month){
 const latest=new Map();for(const r of all(db,'SELECT r.*,u.name reviewer_name FROM commission_margin_reviews r JOIN users u ON u.id=r.created_by WHERE period=? ORDER BY r.id',month))latest.set(r.payment_id+':'+r.item_id,r);
 for(const receipt of ledger.rows){
  const lines=expand(receipt);
  for(const i of lines){
   i.system_gross_margin=i.gross_margin;
   i.actual_gross_margin=i.gross_margin;
   i.source_value={sales_id:receipt.sales_id,contract_id:receipt.contract_id,payment_id:receipt.payment_id,item_id:i.item_id,date:receipt.date,sign_date:receipt.sign_date,amount:receipt.amount,product_amount:receipt.product_amount,item_amount:i.amount,item_margin:i.margin,business_expense:i.business_expense,kind:i.kind,product_id:i.product_id||null,commission_mode:i.commission_mode,fixed_commission_rate:i.fixed_commission_rate??null,received:i.received,system_margin:i.system_gross_margin,allocation_valid:receipt.allocation_valid};
   i.source_fingerprint=marginDigest(i.source_value);
   const review=latest.get(receipt.payment_id+':'+i.item_id);
   if(review){
    const stale=review.source_fingerprint!==i.source_fingerprint||review.sales_id!==receipt.sales_id;
    i.margin_review={...review,source_value:undefined,stale};
    if(review.action==='set'&&!stale){i.actual_gross_margin=review.margin;i.gross_margin=Math.max(0,review.margin);}
    if(stale&&review.action==='set')receipt.diagnostics.push({code:'commission_margin_stale',message:'回款或合同依据已变化，请管理员重新核定本笔毛利',pending:true,affects_personal:i.kind==='标品'&&i.commission_mode!=='fixed'});
   }
  }
  receipt.review_lines=lines;
  if(receipt.catalog_lines)receipt.catalog_lines=lines;
  const sum=product=>{const group=lines.filter(i=>(i.kind==='标品')===product&&i.received!==0);return group.some(i=>i.gross_margin==null)?null:group.reduce((s,i)=>s+i.gross_margin,0);};
  receipt.product_gross_margin=sum(true);receipt.service_gross_margin=sum(false);
  receipt.gross_margin=receipt.product_gross_margin==null||receipt.service_gross_margin==null?null:receipt.product_gross_margin+receipt.service_gross_margin;
  receipt.diagnostics=receipt.diagnostics.filter(d=>!(d.code==='margin_missing'&&receipt.product_gross_margin!=null)&&!(d.code==='team_service_margin_missing'&&receipt.service_gross_margin!=null));
  receipt.issues=receipt.diagnostics.map(d=>d.message);
 }
 return ledger;
}
