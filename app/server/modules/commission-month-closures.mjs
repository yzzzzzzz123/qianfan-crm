import {createHash} from 'node:crypto';
import {all,one} from '../database.mjs';
import {assert,cents,now,period,text} from '../domain.mjs';
import {isCommissionPending} from '../../public/modules/commission-view-model.js';
import {hasMonthMarginReview} from '../commission-margin-ledger.mjs';

const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const amount=row=>row.estimated_total??row.total;
const visible=(actor,row)=>actor.role==='admin'||actor.role==='sales'&&row.sales_id===actor.id&&row.kind==='personal';
const ownRows=(data,id)=>data.realtime_previews.filter(r=>r.sales_id===Number(id)).sort((a,b)=>a.kind.localeCompare(b.kind));
export const monthFingerprint=rows=>digest(rows.map(r=>[r.kind,r.fingerprint]));
const latest=(db,id,month)=>one(db,'SELECT * FROM commission_month_closures WHERE sales_id=? AND period=? ORDER BY version DESC LIMIT 1',id,month);
const validMonth=month=>assert(/^\d{4}-(0[1-9]|1[0-2])$/.test(month||'')&&month<=period(),'请选择本月或历史月份');
const totalOf=rows=>rows.every(r=>Number.isSafeInteger(amount(r)))?rows.reduce((s,r)=>s+amount(r),0):null;
function readiness(rows,month){
  if(month>period())return '未来月份不能封账';
  if(!rows.length)return '本月没有可确认的提成记录';
  if(rows.some(isCommissionPending)||!Number.isSafeInteger(totalOf(rows)))return '本月仍有待完善或暂算金额，请先核对计算提示';
  return '';
}
function receipts(db,data,id){
  const paid=data.receipt_review.filter(r=>r.sales_id===id),refunds=all(db,`SELECT r.amount,r.product_amount FROM payment_refunds r JOIN payments p ON p.id=r.receipt_id JOIN contracts c ON c.id=p.contract_id WHERE c.owner_id=? AND c.retired_at IS NULL AND r.voided_at IS NULL AND r.refund_date LIKE ?`,id,data.period+'-%');
  return {amount:paid.reduce((s,r)=>s+r.amount,0)-refunds.reduce((s,r)=>s+r.amount,0),product_amount:paid.some(r=>!Number.isSafeInteger(r.product_amount))?null:paid.reduce((s,r)=>s+r.product_amount,0)-refunds.reduce((s,r)=>s+r.product_amount,0)};
}
export function captureMonthSnapshot(db,data,id,actor){
  const rows=structuredClone(ownRows(data,id)),cash=receipts(db,data,id);
  for(const row of rows)row.frozen_receipts=row.kind==='personal'?cash:{amount:row.received_amount,label:'团队本月实际回款总额'};
  const receiptIds=new Set(rows.flatMap(r=>(r.evidence||[]).map(e=>e.payment_id)));
  return {rows,receipt_review:data.receipt_review.filter(r=>r.sales_id===id||receiptIds.has(r.payment_id)),recorded_by:{id:actor.id,name:actor.name,role:actor.role}};
}
export function preserveMonthManualAdjustments(saved,priorSnapshot,actor){
 const prior=JSON.parse(priorSnapshot);
 saved.rows=saved.rows.map(row=>{const old=prior.rows.find(r=>r.kind===row.kind),delta=old?.manual_adjustment||0;
  return delta?adjustRow(row,delta,'保留此前管理员金额调整',actor):row;
 });
 return saved;
}
const historyRecord=row=>{
  const saved=JSON.parse(row.snapshot);
  return {id:row.id,version:row.version,action:row.action,total:row.total,created_by:row.created_by,created_by_name:saved.recorded_by.name,created_at:row.created_at,reason:row.reason,amounts:saved.rows.map(r=>({kind:r.kind,total:amount(r)}))};
};
export function applyMonthClosures(db,data,actor){
  if(!['admin','sales'].includes(actor.role))return {...data,month_accounts:[]};
  const records=all(db,'SELECT * FROM commission_month_closures WHERE period=? ORDER BY sales_id,version',data.period).filter(r=>actor.role==='admin'||r.sales_id===actor.id);
  const byMember=new Map();for(const row of records)byMember.set(row.sales_id,row);
  const accounts=[],effective=data.realtime_previews.slice();
  const members=new Set([...effective.map(r=>r.sales_id),...byMember.keys()]);
  for(const id of members){
    const rows=ownRows(data,id),record=byMember.get(id),blocked=readiness(rows,data.period),fingerprint=monthFingerprint(rows);
    let closure=null;
    if(record){
      const saved=JSON.parse(record.snapshot),history=records.filter(r=>r.sales_id===id).map(historyRecord),first=history[0];
      closure={...historyRecord(record),confirmed_at:first.created_at,confirmed_by_name:first.created_by_name,original_total:first.total,live_changed:record.source_fingerprint!==fingerprint,live_total:totalOf(rows),history};
      const frozen=saved.rows.filter(r=>visible(actor,r)).map(r=>{
        const receiptIds=new Set((r.evidence||[]).map(e=>e.payment_id));
        return {...r,frozen_receipt_review:saved.receipt_review.filter(p=>r.kind==='personal'?p.sales_id===id:receiptIds.has(p.payment_id)),month_closure:closure,fingerprint:digest([record.id,record.version,r.kind])};
      });
      for(let i=effective.length-1;i>=0;i--)if(effective[i].sales_id===id)effective.splice(i,1);
      effective.push(...frozen);
    }
    const member=rows[0]||JSON.parse(record?.snapshot||'{"rows":[]}').rows[0];
    accounts.push({sales_id:id,name:member?.name||'历史成员',period:data.period,ready:!blocked,blocked_reason:blocked,fingerprint,live_total:totalOf(rows),live_amounts:rows.map(r=>({kind:r.kind,total:amount(r)})),closure});
  }
  const closedIds=new Set(byMember.keys()),frozenReceipts=[];
  for(const row of byMember.values())frozenReceipts.push(...JSON.parse(row.snapshot).receipt_review.filter(r=>r.sales_id===row.sales_id&&(actor.role==='admin'||r.sales_id===actor.id)));
  const receiptMap=new Map(data.receipt_review.filter(r=>!closedIds.has(r.sales_id)).map(r=>[r.payment_id,r]));
  for(const row of frozenReceipts)receiptMap.set(row.payment_id,row);
  return {...data,realtime_previews:effective,month_accounts:accounts,receipt_review:[...receiptMap.values()]};
}
function signedCents(value,label){
  const raw=String(value??'0').trim()||'0';assert(/^-?\d+(?:\.\d{1,2})?$/.test(raw),label+'最多保留两位小数');
  return (raw.startsWith('-')?-1:1)*cents(raw.replace(/^-/,'') ,label,true);
}
function adjustRow(row,delta,reason,actor){
  const updated=structuredClone(row);if(!delta)return updated;
  for(const key of ['total','estimated_total','calculated_total'])updated[key]=amount(row)+delta;
  assert(Number.isSafeInteger(updated.total),'调整后金额超过允许范围');
  updated.manual_adjustment=(updated.manual_adjustment||0)+delta;
  const component=updated.components.find(c=>c.type==='adjustment');
  if(component){component.total+=delta;component.estimated_total=component.total;component.calculated_total=component.total;}
  else updated.components.push({type:'adjustment',label:'管理员调整',base:null,rate:null,total:delta,estimated_total:delta,calculated_total:delta});
  updated.lines.push({component:'adjustment',product:'管理员调整',contract_name:'月度封账调整',contract_id:null,base:delta,rate:1,amount:delta,entitlement:delta,known:true,reason,adjusted_by:actor.name,adjusted_at:now()});
  updated.fingerprint=digest([row.fingerprint,delta,reason]);return updated;
}
export function handleCommissionMonths(ctx,preview){
  const {path,method,b,actor,db,insert,audit,getRules}=ctx;
  if(path!=='/api/commissions/month-close'&&path!=='/api/commissions/month-adjust')return;
  assert(method==='POST','不支持的月度封账操作',405);
  assert(['admin','sales'].includes(actor.role),'无权进行提成封账',403);
  const id=Number(b.sales_id),month=b.period;validMonth(month);
  assert(actor.role==='admin'||id===actor.id,'仅可确认本人的月度提成',403);
  const member=one(db,"SELECT * FROM users WHERE id=? AND business_member=1 AND developer_admin=0 AND role IN('admin','sales')",id);assert(member,'请选择参与提成的业务成员');
  const prior=latest(db,id,month),data=preview(db,getRules(),actor,month,{excludeMonthClosures:true}),rows=ownRows(data,id),fingerprint=monthFingerprint(rows);
  assert(b.acknowledged===true,'请确认已核对本月提成与计算依据');
  let saved,action,reason;
  if(path.endsWith('/month-close')){
    assert(!prior,'本月已经封账，请刷新查看；后续仅管理员可调整',409);
    assert(!readiness(rows,month),readiness(rows,month),409);
    assert(b.fingerprint===fingerprint,'计算依据已更新，请刷新后重新核对封账金额',409);
    reason=text(b.reason||'','封账说明',1000,actor.id!==id);
    saved=captureMonthSnapshot(db,data,id,actor);action='confirm';
  }else{
    assert(actor.role==='admin','已封账提成仅管理员可调整',403);assert(prior,'该月份尚未封账',409);
    assert(Number(b.closure_id)===prior.id,'封账记录已被调整，请重新打开核对',409);
    reason=text(b.reason,'管理员调整原因',1000);
    if(b.mode==='recalculate'){
      assert(!readiness(rows,month),readiness(rows,month),409);
      assert(b.fingerprint===fingerprint,'实时计算依据已更新，请刷新后重试',409);
      saved=captureMonthSnapshot(db,data,id,actor);
      if(hasMonthMarginReview(db,month))preserveMonthManualAdjustments(saved,prior.snapshot,actor);
      action='recalculate';
    }else{
      assert(b.mode==='delta','请选择调整方式');
      const deltas={personal:signedCents(b.personal_delta,'个人提成调整额'),management:signedCents(b.management_delta,'团队提成调整额')};
      assert(deltas.personal!==0||deltas.management!==0,'请填写需要增加或扣减的提成金额');
      saved=JSON.parse(prior.snapshot);
      for(const kind of ['personal','management'])assert(!deltas[kind]||saved.rows.some(r=>r.kind===kind),'该成员没有对应类型的封账记录');
      saved.rows=saved.rows.map(r=>adjustRow(r,deltas[r.kind]||0,reason,actor));saved.recorded_by={id:actor.id,name:actor.name,role:actor.role};action='adjust';
    }
  }
  const total=totalOf(saved.rows);assert(Number.isSafeInteger(total),'封账合计金额无效');
  const entry=insert('commission_month_closures',{sales_id:id,period:month,version:(prior?.version||0)+1,action,snapshot:JSON.stringify(saved),total,source_fingerprint:action==='adjust'?prior.source_fingerprint:fingerprint,created_by:actor.id,created_at:now(),reason});
  audit(actor,action==='confirm'?'确认月度提成并封账':'管理员调整月度提成封账','commission_month',entry,{sales_id:id,period:month,version:(prior?.version||0)+1,before:prior?.total??null,after:total,reason,action,previous_id:prior?.id||null});
  return {id:entry,sales_id:id,period:month,message:action==='confirm'?'本月提成已确认封账，后续仅管理员可调整':'封账调整已保存，原确认及调整记录均保留'};
}

export function closedSalesInputs(db,actor,preview,getRules){
  if(actor.role!=='sales')return [];
  return all(db,'SELECT DISTINCT period FROM commission_month_closures WHERE sales_id=?',actor.id).map(({period:month})=>({month,fingerprint:monthFingerprint(ownRows(preview(db,getRules(),actor,month,{excludeMonthClosures:true}),actor.id))}));
}
export function assertClosedSalesInputs(db,actor,before,preview,getRules){
  for(const row of before){const current=monthFingerprint(ownRows(preview(db,getRules(),actor,row.month,{excludeMonthClosures:true}),actor.id));assert(current===row.fingerprint,row.month+' 提成已封账，本次修改会影响已封账依据，请联系管理员调整',409);}
}
