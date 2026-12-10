export const progressingStages=['线索','需求','方案','商务'];
const filled=value=>typeof value==='string'&&value.trim().length>0;
export function opportunityReadiness(o,{products=o.product_ids||[],hasQuote=false,contactValid=!!o.primary_contact_id}={}){
 const missing=[],add=(field,label)=>missing.push({field,label}),rank=progressingStages.indexOf(o.stage);
 if(o.stage==='赢单'||o.stage==='输单')return missing;
 if(!filled(o.next_action))add('next_action',o.stage==='搁置'?'恢复条件':'下一步动作');
 if(!o.follow_date)add('follow_date',o.stage==='搁置'?'复查日期':'下次跟进日期');
 if(rank>=1&&!filled(o.requirement_summary))add('requirement_summary','需求摘要');
 if(rank>=2){
  if(!products.length)add('product_ids','销售产品归属');
  if(!(Number.isSafeInteger(o.amount)&&o.amount>0))add('amount','大于零的预计商机金额');
 }
 if(rank>=3){
  if(!o.expected_date)add('expected_date','预计签约日');
  if(!o.order_type)add('order_type','订单类型');
  if(!contactValid)add('primary_contact_id','项目主要对接人');
  if(!hasQuote&&!filled(o.commercial_basis))add('commercial_basis','报价或价格沟通依据');
 }
 return missing;
}
export const procurementEstimate=o=>o.signing_estimate_amount??o.initial_amount;
