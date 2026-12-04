import {all,one,run} from '../database.mjs';
import {assert,text,period,now,code} from '../domain.mjs';
import {marginDigest} from '../commission-margin-ledger.mjs';
import {receiptMarginLedger} from './receipt-margins.mjs';
import {commissionPreview} from './incentives.mjs';
import {captureMonthSnapshot,preserveMonthManualAdjustments,monthFingerprint} from './commission-month-closures.mjs';

export function reviewMonth(month){assert(typeof month==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(month)&&month<=period(),'请选择本月或历史月份');return month;}
const allowed=actor=>assert(['admin','sales'].includes(actor.role),'当前角色无权查看提成明细',403);
const total=row=>row?.estimated_total??row?.total??null;
export function marginDetailRows(db,actor,month){
 allowed(actor);reviewMonth(month);
 const names=new Map(all(db,'SELECT id,name FROM users').map(u=>[u.id,u.name]));
 const contractData=new Map(all(db,'SELECT c.id,c.name,c.contract_no,c.created_at,c.owner_id,cu.name customer_name FROM contracts c JOIN customers cu ON cu.id=c.customer_id').map(c=>[c.id,{...c,contract_no:c.contract_no||code('HT',c.id,c.created_at)}]));
 const activeIds=new Set(all(db,'SELECT id FROM contract_items WHERE retired_at IS NULL').map(i=>i.id));
 return receiptMarginLedger(db,month).rows.filter(r=>actor.role==='admin'||r.sales_id===actor.id).flatMap(r=>(r.review_lines||[]).map(i=>{
  const c=contractData.get(r.contract_id),review=i.margin_review;
  return {period:month,sales_id:r.sales_id,sales_name:names.get(r.sales_id)||'归属待核对',contract_id:r.contract_id,contract_no:c?.contract_no||r.contract_no||'',contract_name:c?.name||r.contract_name,customer_name:c?.customer_name||'',payment_id:r.payment_id,pay_date:r.date,item_id:i.item_id,product:i.name,kind:i.kind,business_line:i.business_line||'dingtalk',product_id:i.product_id,commission_mode:i.commission_mode,fixed_commission_rate:i.fixed_commission_rate??null,
   received:i.received,system_margin:i.system_gross_margin,actual_margin:i.actual_gross_margin,commission_margin:i.gross_margin,allocation_source:i.allocation_source,review:review||null,source_fingerprint:i.source_fingerprint,source_value:i.source_value,
   editable:actor.role==='admin'&&activeIds.has(i.item_id)&&r.allocation_valid&&Number.isSafeInteger(i.received)&&i.received>0&&!!r.date,
   issues:r.issues};
 }));
}
export function monthlyCommissionDetails(db,rules,actor,month){
 allowed(actor);reviewMonth(month);
 const data=commissionPreview(db,rules,actor,month);
 const margins=marginDetailRows(db,actor,month);
 const history=all(db,'SELECT r.*,u.name reviewer_name,s.name sales_name,c.name contract_name,c.contract_no,i.name product FROM commission_margin_reviews r JOIN users u ON u.id=r.created_by JOIN users s ON s.id=r.sales_id JOIN contracts c ON c.id=r.contract_id JOIN contract_items i ON i.id=r.item_id WHERE r.period=? ORDER BY r.id DESC',month).filter(r=>actor.role==='admin'||r.sales_id===actor.id).map(({source_value,...r})=>r);
 return {period:month,generated_at:now(),scope:actor.role==='admin'?'全部授权人员':'仅本人',margin_rows:margins.map(({source_value,...r})=>r),commission:data,history};
}
function input(ctx){
 const b=ctx.b;ctx.admin(ctx.actor);
 assert(Object.keys(b).every(k=>['period','payment_id','item_id','action','margin','reason','token'].includes(k)),'毛利核定包含未知字段');
 const month=reviewMonth(b.period),payment=Number(b.payment_id),item=Number(b.item_id),action=b.action||'set';
 assert(Number.isSafeInteger(payment)&&payment>0&&Number.isSafeInteger(item)&&item>0,'请选择实际到账及合同明细');
 assert(['set','restore'].includes(action),'请选择核定或恢复系统计算');
 const reason=text(b.reason,'毛利核定原因',1000),row=marginDetailRows(ctx.db,ctx.actor,month).find(r=>r.payment_id===payment&&r.item_id===item);
 assert(row,'本月实际到账或合同明细已变化，请重新打开核对',409);
 assert(row.editable||action==='restore'&&row.review,'请先补齐实际到账日期、明细分配与合同归属',409);
 let margin=null;
 if(action==='set'){
  const raw=String(b.margin??'').trim();assert(/^-?\d+(?:\.\d{1,2})?$/.test(raw),'请填写实际核定毛利，最多两位小数');
  margin=Math.round(Number(raw)*100);assert(Number.isSafeInteger(margin)&&Math.abs(margin)<=1e12,'核定毛利超出允许范围');
  assert(margin<=row.received,'本笔扣费后毛利不能超过该项实际回款');
 }else assert(row.review?.action==='set','当前没有需要恢复的毛利核定');
 const prior=one(ctx.db,'SELECT * FROM commission_margin_reviews WHERE period=? AND payment_id=? AND item_id=? ORDER BY id DESC LIMIT 1',month,payment,item);
 const revision=one(ctx.db,'SELECT revision FROM workspace_revision WHERE id=1').revision;
 const canonical={period:month,payment_id:payment,item_id:item,action,margin,reason,source:row.source_fingerprint,prior_id:prior?.id||0,revision};
 return {row,month,payment,item,action,margin,reason,prior,token:marginDigest(canonical)};
}
function affectedMonths(db,month){
 return [...new Set([month,...all(db,"SELECT r.refund_date FROM payment_refunds r JOIN payments p ON p.id=r.receipt_id WHERE substr(p.pay_date,1,7)=? AND r.voided_at IS NULL AND substr(r.refund_date,1,7)<=?",month,period()).map(r=>r.refund_date.slice(0,7))])].sort();
}
function applyReview(ctx,value){
 const {db,actor}=ctx,{row,month,payment,item,action,margin,reason,prior}=value,months=affectedMonths(db,month);
 const before=new Map(months.map(m=>[m,commissionPreview(db,ctx.getRules(),actor,m)]));
 const rawBefore=new Map(months.map(m=>[m,commissionPreview(db,ctx.getRules(),actor,m,{excludeMonthClosures:true})]));
 const id=ctx.insert('commission_margin_reviews',{period:month,sales_id:row.sales_id,contract_id:row.contract_id,payment_id:payment,item_id:item,version:(prior?.version||0)+1,action,system_margin:row.system_margin,margin,source_fingerprint:row.source_fingerprint,source_value:JSON.stringify(row.source_value),previous_id:prior?.id||null,reason,created_by:actor.id,created_at:now()});
 const effects=[],pending=[];
 for(const m of months){
  const raw=commissionPreview(db,ctx.getRules(),actor,m,{excludeMonthClosures:true});
  const ids=new Set([...raw.realtime_previews.map(r=>r.sales_id),...rawBefore.get(m).realtime_previews.map(r=>r.sales_id)]);
  for(const sales of ids){
   const oldRows=rawBefore.get(m).realtime_previews.filter(r=>r.sales_id===sales),rows=raw.realtime_previews.filter(r=>r.sales_id===sales);
   if(monthFingerprint(oldRows)===monthFingerprint(rows))continue;
   const closure=one(db,'SELECT * FROM commission_month_closures WHERE period=? AND sales_id=? ORDER BY version DESC LIMIT 1',m,sales);
   const account=before.get(m).month_accounts.find(a=>a.sales_id===sales);
   let version=closure?.version||null,status=closure?'已封账，已追加管理员核定版':'未封账，实时更新';
   if(closure){
    const rawAccount=commissionPreview(db,ctx.getRules(),actor,m).month_accounts.find(a=>a.sales_id===sales);
    if(rawAccount?.ready){
     const saved=preserveMonthManualAdjustments(captureMonthSnapshot(db,raw,sales,actor),closure.snapshot,actor),sum=saved.rows.reduce((s,r)=>s+total(r),0);
     version++;
     ctx.insert('commission_month_closures',{sales_id:sales,period:m,version,action:'recalculate',snapshot:JSON.stringify(saved),total:sum,source_fingerprint:monthFingerprint([...rows].sort((a,b)=>a.kind.localeCompare(b.kind))),created_by:actor.id,created_at:now(),reason:'毛利核定 #'+id+'：'+reason});
    }else{status='毛利已保存，提成待完善；保留当前封账金额';pending.push({period:m,sales_id:sales,reason:rawAccount?.blocked_reason||'当月依据待完善'});}
   }
   const after=commissionPreview(db,ctx.getRules(),actor,m),a=after.month_accounts.find(a=>a.sales_id===sales);
   const effective=after.realtime_previews.filter(r=>r.sales_id===sales),oldEffective=before.get(m).realtime_previews.filter(r=>r.sales_id===sales);
   const sum=r=>r.every(x=>Number.isSafeInteger(total(x)))?r.reduce((s,x)=>s+total(x),0):null;
   const original=sum(oldEffective),current=sum(effective);
   effects.push({period:m,sales_id:sales,name:a?.name||account?.name||rows[0]?.name,original,current,delta:original==null||current==null?null:current-original,closed:!!closure,version,status,parts:['personal','management'].filter(kind=>rows.some(r=>r.kind===kind)||oldRows.some(r=>r.kind===kind)).map(kind=>({kind,before:total(oldEffective.find(r=>r.kind===kind)),after:total(effective.find(r=>r.kind===kind))}))});
  }
 }
 ctx.audit(actor,action==='set'?'核定月度实际回款毛利':'恢复月度系统回款毛利','commission_margin',id,{period:month,sales_id:row.sales_id,contract_id:row.contract_id,payment_id:payment,item_id:item,system_margin:row.system_margin,before:row.actual_margin,after:action==='restore'?row.system_margin:margin,reason,effects,pending,contract_financials_unchanged:true});
 return {id,period:month,row:{...row,source_value:undefined,actual_margin:action==='restore'?row.system_margin:margin},effects,pending,message:pending.length?'毛利已保存；部分月份提成待完善，原封账金额保留':'毛利核定已保存，个人与团队提成已更新，原封账及金额调整保留'};
}
export function handleCommissionMarginReviews(ctx){
 if(!['/api/commissions/margin-preview','/api/commissions/margin-review'].includes(ctx.path))return;
 assert(ctx.method==='POST','请使用POST提交毛利核定',405);
 const value=input(ctx);
 if(ctx.path.endsWith('/margin-preview')){
  ctx.db.exec('SAVEPOINT commission_margin_preview');
  try{return {...applyReview(ctx,value),token:value.token,preview:true};}
  finally{ctx.db.exec('ROLLBACK TO commission_margin_preview; RELEASE commission_margin_preview');}
 }
 assert(typeof ctx.b.token==='string'&&ctx.b.token===value.token,'核定依据或提成已变化，请重新预览后保存',409);
 return applyReview(ctx,value);
}
