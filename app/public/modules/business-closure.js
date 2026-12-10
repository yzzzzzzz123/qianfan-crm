import {procurementEstimate} from './opportunity-readiness.js';
import {esc,plainMoney,dateLabel,actionButton as button,input,select,textarea,formShell,empty} from '../ui.js';
import {canManageContract} from './contract-access.js';

export const closureFormTypes=new Set(['payment-advance','payment-refund','refund-void','contract-renewal','followup-opportunity','business-task-new','business-task-result']);
const receiptFor=(S,id)=>S.contracts.flatMap(c=>(c.payments||[]).map(p=>({c,p}))).find(({p})=>p.id===Number(id));
export function closureForm(S,type,id,entity='opportunity') {
  if(type==='business-task-result'){
    const task=S.business_tasks?.find(t=>t.id===Number(id));if(!task)return empty('任务不存在');
    return formShell('登记处理结果',task.summary,input('version','',task.version,'hidden')+select('status','处理状态',[['done','已完成'],['open','继续处理']],task.status==='done'?'open':'done')+textarea('result','处理结果与依据',task.result,true),type,id,'保存处理结果');
  }
  if(type==='business-task-new'){
    const record=(entity==='contract'?S.contracts:S.opportunities).find(r=>r.id===Number(id));if(!record)return empty('业务记录不存在');
    const permitted=S.users.filter(u=>u.active&&(u.role==='admin'||[record.owner_id,record.collaborator_pm].includes(u.id)));
    return formShell('安排处理动作',record.name,input('entity','',entity,'hidden')+input('entity_id','',record.id,'hidden')+textarea('summary','需要完成的动作','',true)+select('assigned_to','负责人',permitted.map(u=>[u.id,u.name]),record.owner_id,'required')+input('due_date','完成期限',S.today,'date'),type,id,'安排到工作台');
  }
  if(type==='followup-opportunity'){
    const o=S.opportunities.find(o=>o.id===Number(id));if(!o)return empty('商机不存在');
    const remaining=Math.max(0,(procurementEstimate(o)||0)-(o.signed_summary?.amount||0));
    return formShell('建立后续采购商机','同一采购延续不重复计新增漏斗绩效；折让或取消范围可登记无需后续采购。',select('decision','核对结果',[['create','有后续采购，建立关联商机'],['no-followup','实际折让或无需后续采购']],'create')+textarea('reason','核对说明','',true)+textarea('requirement_summary','后续采购范围',o.requirement_summary||'',true)+input('name','后续商机名称',o.name+' 后续采购')+input('amount','后续预计金额（元）',remaining?remaining/100:'','number',true,'min="0.01" step="0.01"')+input('product_amount','其中产品金额（元）',Math.max(0,(o.forecast_product_amount||0)-(o.signed_summary?.product_amount||0))/100,'number',true,'min="0" step="0.01"')+input('expected_date','预计签约日',o.expected_date||S.today,'date')+input('follow_date','下次跟进日',S.today,'date')+textarea('next_action','下一步动作','确认后续采购范围与签约时间',true),type,id,'建立后续商机');
  }
  if(type==='contract-renewal'){
    const c=S.contracts.find(c=>c.id===Number(id));if(!canManageContract(S,c))return empty('无权处理此合同');
    return formShell('登记续费处理结果',c.name,select('resolution','处理结果',[['renewed','已续签'],['declined','明确放弃续费'],['','恢复为待处理']],c.renewal_resolution||'')+select('contract_id','关联续费合同',[['','请选择续费合同'],...S.contracts.filter(x=>x.customer_id===c.customer_id&&x.id!==c.id&&!x.terminated_at).map(x=>[x.id,x.name])],c.renewal_contract_id||'')+textarea('reason','处理依据',c.renewal_note||'',true),type,id,'保存续费结果');
  }
  if(type==='refund-void'){
    const refund=S.contracts.flatMap(c=>(c.payments||[]).flatMap(p=>(p.refunds||[]).map(r=>({...r,contract:c})))).find(r=>r.id===Number(id));
    if(!refund||!canManageContract(S,refund.contract))return empty('无权处理此退款');
    return formShell('作废误录退款',refund.contract.name,textarea('reason','纠错依据','',true)+'<label class="wide workflow-check"><input name="confirmed" type="checkbox" required>确认本笔退款为录入错误，保留纠错记录</label>',type,id,'作废误录退款');
  }
  const found=receiptFor(S,id);if(!found||!canManageContract(S,found.c))return empty('无权维护本笔到账');
  const {c,p}=found;
  if(type==='payment-advance')return formShell('核实签约前预收',c.name,`<p class="wide workflow-notice">实际到账 ${dateLabel(p.pay_date)} · 合同签约 ${dateLabel(c.sign_date)}。核实后按实际到账月份计提。</p>`+textarea('reason','预收核实依据',p.advance_reason||'',true)+'<label class="wide workflow-check"><input name="confirmed" type="checkbox" required>已核对银行到账与签约依据，确认是本合同的真实预收</label>',type,id,'保存预收核实');
  const available=p.net_amount??p.amount,pure=c.service_amount===0||c.product_amount===0;
  return formShell('登记实际退款',c.name,`<p class="wide workflow-notice">原到账 ${plainMoney(p.amount)} · 可退 ${plainMoney(available)}。退款在实际退款月份按原笔提成比例冲回。</p>`+input('amount','退款金额（元）','','number',true,`min="0.01" max="${available/100}" step="0.01"`)+input('refund_date','实际退款日期',S.today,'date')+input('product_amount','退款中的产品款（元）',pure?'':'','number',false,'min="0" step="0.01"')+'<p class="wide field-help">纯产品或纯服务自动分配，混合退款请填写其中的产品款。</p>'+input('reference_no','退款流水号（选填）','','text',false)+textarea('reason','退款原因与依据','',true),type,id,'登记退款');
}

export function opportunityClosure(S,o) {
  if(o.stage!=='赢单')return '';
  const child=S.opportunities.find(r=>r.parent_opportunity_id===o.id),remaining=Math.max(0,(procurementEstimate(o)||0)-(o.signed_summary?.amount||0));
  if(child)return `<div class="workflow-notice closure-note">后续采购 ${button(child.name,'opportunity',child.id,'ghost')}</div>`;
  if(o.remainder_resolved_at)return `<p class="workflow-notice">剩余预估已核对：${esc(o.remainder_resolution)}</p>`;
  if(!remaining||!['admin','sales'].includes(S.actor.role)||S.actor.role==='sales'&&o.owner_id!==S.actor.id)return '';
  return `<div class="workflow-notice closure-note">原预计尚有 ${plainMoney(remaining)} 未签署。${button('建立后续商机','followup-opportunity',o.id,'secondary')}</div>`;
}

export function businessTaskPanel(S) {
  const tasks=S.business_tasks||[];
  const outstanding=(S.opportunities||[]).filter(o=>o.stage==='赢单'&&!o.remainder_resolved_at&&(procurementEstimate(o)||0)>(o.signed_summary?.amount||0)&&!S.opportunities.some(child=>child.parent_opportunity_id===o.id));
  const followups=outstanding.length?`<section class="panel business-task-panel"><h2>后续采购待核对 <small>${outstanding.length} 项</small></h2>${outstanding.map(o=>`<article class="business-task-row"><div><strong>${esc(o.name)}</strong><p>原预计与已签差额 ${plainMoney(procurementEstimate(o)-(o.signed_summary?.amount||0))}，请核对后续采购或实际折让。</p></div>${button('查看商机','opportunity',o.id,'secondary')}</article>`).join('')}</section>`:'';
  if(!tasks.length)return followups;
  const render=t=>`<article class="business-task-row"><div><strong>${esc(t.summary)}</strong><p>${esc(t.assigned_name)} · ${esc(dateLabel(t.due_date))}${t.status==='open'&&t.due_date<S.today?' · 已逾期':''}</p>${t.result?`<p>${esc(t.result)}</p>`:''}</div><div>${button('查看原单',t.entity,t.entity_id,'ghost')}${button(t.status==='done'?'重新处理':'登记结果','business-task-result',t.id,'secondary')}</div></article>`;
  const pending=tasks.filter(t=>t.status==='open'),done=tasks.filter(t=>t.status==='done');
  return followups+`<section class="panel business-task-panel"><h2>处理动作 <small>${pending.length} 项待完成</small></h2>${pending.map(render).join('')||'<p class="muted">当前处理动作均已完成。</p>'}${done.length?`<details><summary>已完成 ${done.length} 项</summary>${done.map(render).join('')}</details>`:''}</section>`;
}

export function receiptClosure(S,c,p,readonly=false) {
  const editable=!readonly&&canManageContract(S,c);
  const advance=p.pay_date&&p.pay_date<c.sign_date;
  const refunds=(p.refunds||[]).map(r=>`<div class="refund-record"><span>${r.voided_at?'已作废退款':'退款'} #${r.id} · ${dateLabel(r.refund_date)} · ${plainMoney(r.amount)}<small>${esc(r.reason)}</small></span>${editable&&!r.voided_at?button('纠正误录','refund-void',r.id,'ghost'):''}</div>`).join('');
  return `<div class="receipt-closure">${advance?`<p>${p.advance_verified?'已核实预收 · 按实际到账月计算':editable?button('核实签约前预收','payment-advance',p.id,'secondary'):'预收待核实'}</p>`:''}${p.refunded_amount?`<p>已退款 ${plainMoney(p.refunded_amount)} · 净回款 ${plainMoney(p.net_amount)}</p>`:''}${editable&&(p.net_amount??p.amount)>0?button('登记退款','payment-refund',p.id,'ghost'):''}${refunds}</div>`;
}
