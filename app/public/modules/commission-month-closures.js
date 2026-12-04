import {esc,plainMoney,badge,actionButton as button,input,select,textarea,formShell,empty} from '../ui.js';
const monthly=S=>/^\d{4}-\d{2}$/.test(S.commission?.period||'');
const account=(S,id)=>(S.commission.month_accounts||[]).find(a=>a.sales_id===Number(id));
const time=value=>new Date(value).toLocaleString('zh-CN',{hour12:false});
const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${esc(value)}">`;
export function monthCloseControl(S,row){
  if(!monthly(S))return '';
  const a=account(S,row.sales_id);if(!a)return '';
  const c=a.closure,admin=S.actor.role==='admin';
  if(row.kind!=='personal')return c?`<div class="commission-month-controls">${badge('已封账','success')}<span>与本人当月个人提成一并封账 · 第 ${c.version} 版</span></div>`:'';
  const status=c?`<div>${badge('已封账','success')}<span>${esc(time(c.confirmed_at))} · ${esc(c.confirmed_by_name)}确认${c.version>1?` · 已调整至第 ${c.version} 版`:''}</span></div>`:`<div>${badge('未封账','neutral')}<span>核对个人与团队管理提成后按月确认</span></div>`;
  const actions=c?button('查看封账记录','commission-month-history',row.sales_id,'ghost')+(admin?button('管理员调整','commission-month-adjust',row.sales_id,'secondary'):''):a.ready&&a.period<=S.today.slice(0,7)?button(admin&&row.sales_id!==S.actor.id?'管理员封账':'确认封账','commission-month-close',row.sales_id,'primary'):`<button type="button" class="btn primary" disabled title="${esc(a.blocked_reason)}">确认封账</button><span class="muted">${esc(a.blocked_reason)}</span>`;
  const changed=c?.live_changed?`<p class="commission-month-change">${admin?'当前业务依据已变化，封账金额保持原版。请核对后使用“管理员调整”。':'当前业务依据已有更新，本月仍按封账金额展示，后续由管理员核对。'}</p>`:'';
  return `<div class="commission-month-controls">${status}<div class="commission-month-actions">${actions}</div>${changed}</div>`;
}
export function monthCloseToolbar(S,P){
  if(!monthly(S))return '';
  const id=S.actor.role==='admin'?Number(P.owner):S.actor.id,a=account(S,id);if(!a)return '';
  if(a.closure)return `<span class="commission-toolbar-closure">${badge('已封账','success')}${button('查看封账记录','commission-month-history',id,'secondary')}</span>`;
  return a.ready?button('确认封账','commission-month-close',id,'primary'):`<button type="button" class="btn primary" disabled title="${esc(a.blocked_reason)}">确认封账</button>`;
}
export function monthCloseForm(S,type,id){
  const a=account(S,id);if(!a||!monthly(S))return empty('没有可处理的月度提成');
  const admin=S.actor.role==='admin',c=a.closure;
  if(type==='commission-month-history'){
    if(!c)return empty('本月尚未封账');
    const list=c.history.slice().reverse().map(v=>`<article class="commission-month-history"><div><b>第 ${v.version} 版 · ${v.action==='confirm'?'确认封账':v.action==='adjust'?'管理员金额调整':'按最新资料重新核算'}</b><strong>${plainMoney(v.total)}</strong></div><p>${esc(v.amounts.map(r=>(r.kind==='personal'?'个人提成':'团队管理提成')+' '+plainMoney(r.total)).join(' · '))}</p><small>${esc(time(v.created_at))} · ${esc(v.created_by_name)}</small>${v.reason?`<p>依据：${esc(v.reason)}</p>`:''}</article>`).join('');
    return `<header class="dialog-head"><div><h2>月度封账记录</h2><p>${esc(a.name)} · ${esc(a.period)} · 原确认及所有调整版本保留</p></div><button class="icon-btn" data-action="close" aria-label="关闭">×</button></header><div class="drawer-body">${list}</div>`;
  }
  if(type==='commission-month-close'){
    if(c||!a.ready)return empty(c?'本月已经封账':a.blocked_reason);
    const own=S.actor.id===a.sales_id;
    return formShell(own?'确认月度提成并封账':'管理员代确认封账',a.name+' · '+a.period,
      hidden('period',a.period)+hidden('fingerprint',a.fingerprint)+`<div class="wide commission-close-amounts">${a.live_amounts.map(r=>`<div><span>${r.kind==='personal'?'个人提成':'团队管理提成'}</span><b>${plainMoney(r.total)}</b></div>`).join('')}<div class="is-total"><span>本月确认合计</span><b>${plainMoney(a.live_total)}</b></div></div>`+
      `<p class="wide workflow-notice">确认后保存本月金额、回款与计算依据，销售不能修改。后续由管理员填写原因调整，原记录保留。${a.period===S.today.slice(0,7)?'本月尚在进行中，请核对月底数据是否已完整。':''}</p>`+
      textarea('reason',own?'确认备注（选填）':'管理员代确认原因','',!own)+
      '<label class="wide workflow-check"><input type="checkbox" name="acknowledged" required>已核对本月提成金额与计算依据，确认封账</label>',type,id,'确认封账');
  }
  if(type==='commission-month-adjust'){
    if(!admin||!c)return empty('已封账提成仅管理员可调整');
    const kinds=c.history.at(-1).amounts.map(r=>r.kind);
    const keepManual=S.commission.margin_review_count>0,manual=keepManual?S.commission.realtime_previews.filter(r=>r.sales_id===a.sales_id).reduce((sum,r)=>sum+(r.manual_adjustment||0),0):0;
    return formShell('管理员调整月度封账',a.name+' · '+a.period+' · 当前第 '+c.version+' 版',
      hidden('period',a.period)+hidden('closure_id',c.id)+hidden('fingerprint',a.fingerprint)+
      `<p class="wide workflow-notice">当前封账合计 ${plainMoney(c.total)}。新调整追加为下一版，原确认和历史调整均保留。</p>`+
      `<div class="wide">${select('mode','调整方式',[['delta','在当前封账金额上增减调整'],...(a.ready?[['recalculate','采用当前最新资料重新核算']]:[])],'delta')}</div>`+
      kinds.map(kind=>input(kind+'_delta',(kind==='personal'?'个人提成':'团队管理提成')+'调整额（元）',0,'number',false,'step="0.01" data-month-delta')).join('')+
      '<p class="wide field-help" data-month-delta-help>正数为增加，负数为扣减；增减调整不改写原合同和到账流水。</p>'+
      `<p class="wide workflow-notice" data-month-recalculate hidden>重新核算将采用当前计算金额 ${a.live_total==null?'待完善':plainMoney(a.live_total+manual)}，替代上一版金额。${keepManual?'本月含毛利核定，原有独立金额调整继续保留。':'之前的人工调整仅保留在历史版本。'}</p>`+
      textarea('reason','本次调整原因与依据','',true)+'<label class="wide workflow-check"><input type="checkbox" name="acknowledged" required>已核对本次调整，保留原封账及调整记录</label>',type,id,'保存管理员调整');
  }
}
export function syncMonthAdjustment(form){
  const recalc=form.elements.mode?.value==='recalculate';
  for(const el of form.querySelectorAll('[data-month-delta]')){el.disabled=recalc;el.closest('label').hidden=recalc;}
  form.querySelector('[data-month-delta-help]').hidden=recalc;
  form.querySelector('[data-month-recalculate]').hidden=!recalc;
}
