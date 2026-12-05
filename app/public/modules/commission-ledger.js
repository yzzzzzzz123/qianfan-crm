import {esc,plainMoney,select,input,textarea,formShell,actionButton as button} from '../ui.js';
import {bindCommittedSearch} from './search-input.js';
const cash=n=>Number.isSafeInteger(n)?plainMoney(n):'待核对';
const key=r=>r.payment_id+':'+r.item_id;
const rowSearch=r=>[r.sales_name,r.customer_name,r.contract_no,r.contract_name,r.product].join(' ').toLowerCase();
function ledgerAdjustments(S,d){
 const rows=d.commission.realtime_previews.flatMap(p=>(p.lines||[]).filter(l=>['refund','adjustment'].includes(l.component)).map(l=>({p,l})));
 if(!rows.length)return '';
 return `<section class="panel commission-ledger"><div class="section-head"><div><h2>本月退款与金额调整</h2><p>以下金额已计入人员汇总，与上方回款计提明细合并核对。</p></div></div><div class="table-scroll"><table class="data-table"><thead><tr><th>提成人／类型</th><th>合同／事项</th><th>原到账月份</th><th>提成增减</th><th>依据与操作</th></tr></thead><tbody>${rows.map(({p,l})=>`<tr><td>${esc(p.name)}<small class="record-meta">${p.kind==='management'?'团队管理提成':'个人提成'}</small></td><td>${esc(l.contract_name||l.product||'月度金额调整')}<small class="record-meta">${l.component==='refund'?'退款 #'+l.refund_id+' · 原到账 #'+l.payment_id:'管理员金额调整'}</small></td><td>${esc(l.source_period||'—')}</td><td>${cash(Object.hasOwn(l,'entitlement')?l.entitlement:l.amount)}</td><td>${esc(l.reason|| (l.component==='refund'?'按原到账对应比例冲回':''))}${l.source_period?button('查看原到账月份','commission-ledger-source-period',l.source_period,'ghost'):''}</td></tr>`).join('')}</tbody></table></div></section>`;
}
export function commissionViewSwitch(P){return `<div class="commission-view-switch" role="group" aria-label="提成查看方式">${button('人员汇总','commission-ledger-summary','',P.commissionView==='details'?'secondary':'primary')}${button('提成明细','commission-ledger-details','',P.commissionView==='details'?'primary':'secondary')}</div>`;}
export function commissionLedgerView(S,P={}){
 const d=S.commission_detail;
 if(!d||d.period!==S.commission.period)return `<section class="panel commission-ledger"><p role="status">${esc(S.commission_detail_error||'正在读取整月提成明细…')}</p>${S.commission_detail_error?button('重新读取','commission-ledger-retry','','secondary'):''}</section>`;
 const accounts=new Map(d.commission.month_accounts.map(a=>[a.sales_id,a]));
 const matches=r=>(!P.commissionDetailOwner||String(r.sales_id)===String(P.commissionDetailOwner))&&rowSearch(r).includes((P.commissionDetailQ||'').trim().toLowerCase());
 const lineValue=(r,kind)=>{const person=d.commission.realtime_previews.find(p=>p.kind===kind&&(kind==='management'||p.sales_id===r.sales_id));if(!person)return '—';if(kind==='management'&&person.sales_id===r.sales_id)return '本人销售不计管理提成';if(r.received===0)return cash(0);const lines=person.lines.filter(l=>l.payment_id===r.payment_id&&l.item_id===r.item_id);return lines.length?cash(lines.some(l=>(l.entitlement??l.amount)==null)?null:lines.reduce((s,l)=>s+(l.entitlement??l.amount),0)):person.month_closure?'见原封账明细':'—';};
 return `<section class="panel commission-ledger"><div class="section-head"><div><h2>当月回款与计提毛利明细</h2><p>${esc(d.period)} · ${esc(d.scope)} · ${d.margin_rows.length} 项。核定为该月本笔回款扣费后毛利，合同原始毛利保留。</p></div>${button('刷新明细','commission-ledger-retry','','secondary','refresh')}</div><div class="commission-ledger-filters"><label class="field commission-ledger-search">搜索销售、客户、合同或产品<input type="search" data-commission-ledger-search value="${esc(P.commissionDetailQ||'')}" placeholder="输入关键词筛选明细" aria-label="搜索提成明细"></label>${S.actor.role==='admin'?select('commission_detail_owner','筛选销售',[['','全部销售'],...[...new Map(d.margin_rows.map(r=>[r.sales_id,r.sales_name]))].map(([id,name])=>[id,name])],P.commissionDetailOwner||''):''}</div><p class="muted" data-ledger-filter-status>导出本月全部明细不受此处筛选影响。</p><div class="table-scroll" role="region" aria-label="月度提成明细"><table class="data-table"><thead><tr><th>销售／客户／合同</th><th>产品／到账</th><th>本项实收</th><th>系统回款毛利</th><th>核定回款毛利</th><th>个人提成</th><th>团队提成</th><th>状态／依据</th>${S.actor.role==='admin'?'<th>操作</th>':''}</tr></thead><tbody>${d.margin_rows.map(r=>`<tr data-commission-ledger-row data-sales-id="${r.sales_id}" ${!matches(r)?'hidden':''} data-search="${esc(rowSearch(r))}"><td><b>${esc(r.sales_name)}</b><small class="record-meta">${esc(r.customer_name)}</small>${button(r.contract_no||r.contract_name,'contract',r.contract_id,'ghost')}<small class="record-meta">${esc(r.contract_name)}</small></td><td>${esc(r.product)}<small class="record-meta">到账 #${r.payment_id} · ${esc(r.pay_date||'缺少日期')}</small>${r.commission_mode==='fixed'?`<small class="record-meta">个人按实收 ${((r.fixed_commission_rate||0)*100).toLocaleString()}%</small>`:''}</td><td>${cash(r.received)}</td><td>${cash(r.system_margin)}</td><td><b>${cash(r.actual_margin)}</b>${r.actual_margin<0?'<small class="record-meta">亏损部分按0计提</small>':''}</td><td>${lineValue(r,'personal')}</td><td>${lineValue(r,'management')}</td><td>${r.review?.stale?'<span class="badge warning">来源变化，请重新核定</span>':r.review?.action==='set'?'<span class="badge blue">管理员已核定</span>':'系统计算'}<small class="record-meta">${accounts.get(r.sales_id)?.closure?'已封账 · 第'+accounts.get(r.sales_id).closure.version+'版':'未封账'}</small>${r.review?`<small class="record-meta">${esc(r.review.reviewer_name)} · ${esc(r.review.reason)}</small>`:''}${r.issues.length?`<small class="record-meta text-warning">${esc(r.issues.join('；'))}</small>`:''}</td>${S.actor.role==='admin'?`<td>${r.editable?button('核定毛利','commission-ledger-edit',key(r),'secondary'):'<span class="muted">先核对回款资料</span>'}${r.review?.action==='set'?button('恢复系统计算','commission-ledger-restore',key(r),'ghost'):''}</td>`:''}</tr>`).join('')||'<tr><td colspan="9">本月暂无实际到账明细；退款、人工金额调整及历史封账明细可在完整导出中查看。</td></tr>'}</tbody></table></div><p class="muted">金额单位：元。个人与团队引用同一笔回款，不重复计入公司收入。历史封账未保存逐笔关联时，提成金额请查看原封账明细。完整Excel同时包含退款、金额调整、核定记录及待核对事项。</p></section>${ledgerAdjustments(S,d)}`;
}
function reviewForm(r,restore){return formShell(restore?'恢复系统回款毛利':'管理员核定本笔回款毛利',`${r.sales_name} · ${r.period} · ${r.contract_no||r.contract_name}`,`<input type="hidden" name="period" value="${esc(r.period)}"><input type="hidden" name="payment_id" value="${r.payment_id}"><input type="hidden" name="item_id" value="${r.item_id}"><input type="hidden" name="action" value="${restore?'restore':'set'}"><div class="wide form-context">${esc(r.product)} · 到账 #${r.payment_id} · ${esc(r.pay_date)}<br>本项实际回款 ${cash(r.received)} · 系统毛利 ${cash(r.system_margin)} · 当前核定毛利 ${cash(r.actual_margin)}</div>${restore?'<p class="wide">恢复后沿用当前系统计算，之前的核定与原因保留。</p>':input('margin','本月本笔扣费后核定毛利（元）',r.actual_margin==null?'':r.actual_margin/100,'number',true,`step="0.01" max="${r.received/100}"`)}<p class="wide field-help">${r.commission_mode==='fixed'?'该产品个人按实际到账固定比例计提，毛利核定影响团队提成。':r.kind==='标品'?'将重算本人当月产品档位和团队管理提成。':'个人服务提成沿用实际回款口径，毛利核定影响团队提成。'}已封账月份追加管理员版本，原确认及人工金额调整保留。</p>${textarea('reason','核定／恢复原因与依据','',true)}<p class="wide commission-margin-step" data-margin-step-status role="status">先预览个人与团队的提成变化，核对后再确认保存。</p><div class="wide commission-margin-effects" data-margin-effects hidden></div>`,'commission-margin-review',key(r),restore?'预览恢复影响':'预览提成变化',{className:'commission-margin-form'});}
const effectStatus=(e,result)=>result.preview?e.status.replace('已追加','保存后追加').replace('毛利已保存','保存后写入毛利'):e.status;
const effectsHtml=result=>`<h3>${result.preview?'核定影响预览':'已保存的提成变化'}</h3><div class="table-scroll"><table class="data-table"><thead><tr><th>月份／人员</th><th>原有效合计</th><th>调整后合计</th><th>差额</th><th>处理状态</th></tr></thead><tbody>${result.effects.map(e=>`<tr><td>${esc(e.period)} · ${esc(e.name)}</td><td>${cash(e.original)}</td><td>${cash(e.current)}</td><td>${cash(e.delta)}</td><td>${esc(effectStatus(e,result))}</td></tr>`).join('')||'<tr><td colspan="5">本次毛利变化不改变当前提成金额，核定依据仍会保存。</td></tr>'}</tbody></table></div><p>表内为人员整月个人与团队合计，可能因档位变化影响同月其他明细；已发生退款的相关月份一并核对。</p>${result.pending.length?'<p class="text-warning">部分月份仍有待核对资料，毛利可以保存；这些月份保留原封账金额，补齐后再由管理员重算。</p>':''}`;
const detailContext=(getS,getP)=>{
 const S=getS(),P=getP();
 if(!S||P.view!=='commissions'||P.commissionView!=='details'||!/^\d{4}-\d{2}$/.test(S.commission?.period))return null;
 return {state:S,period:S.commission.period,key:[S.actor.id,S.actor.role,S.commission.period].join(':')};
};
export function createCommissionLedgerLoader(getS,getP,api,content){
 let pending=null;
 const context=()=>detailContext(getS,getP);
 function load(force=false){
  const current=context();if(!current)return Promise.resolve(false);
  if(pending?.key===current.key)return pending.promise;
  if(!force&&(current.state.commission_detail?.period===current.period||current.state.commission_detail_error))return Promise.resolve(false);
  const request={key:current.key,period:current.period,promise:null};pending=request;
  current.state.commission_detail_error='';
  const active=()=>pending===request&&context()?.key===request.key;
  request.promise=(async()=>{
   try{
    const data=await api('/commissions/month-details?'+new URLSearchParams({month:request.period}));
    if(!active())return false;
    if(data?.period!==request.period||data.commission?.period!==request.period||!Array.isArray(data.margin_rows)||!Array.isArray(data.commission?.month_accounts)||!Array.isArray(data.commission?.realtime_previews))throw Error('提成明细返回的月份或数据结构不正确，请重新读取明细。');
    const S=getS();S.commission_detail=data;S.commission_detail_error='';content();return true;
   }catch(error){
    if(active()){const S=getS();S.commission_detail=null;S.commission_detail_error=error.message||'提成明细读取失败，请重试。';content();}
    return false;
   }finally{if(pending===request)pending=null;}
  })();
  return request.promise;
 }
 return {load,isLoading:()=>!!pending&&pending.key===context()?.key};
}
export function installCommissionLedger(getS,{api,getP,content,reload,openHtml,toast}){
 const loader=createCommissionLedgerLoader(getS,getP,api,content);
 const load=loader.load;
 const filter=()=>{const el=document.querySelector('[data-commission-ledger-search]'),q=(el?.value||'').trim().toLowerCase(),owner=document.querySelector('select[name="commission_detail_owner"]')?.value||'';getP().commissionDetailQ=el?.value||'';getP().commissionDetailOwner=owner;const rows=[...document.querySelectorAll('[data-commission-ledger-row]')];rows.forEach(r=>r.hidden=!r.dataset.search.includes(q)||!!owner&&r.dataset.salesId!==owner);const message=`当前显示 ${rows.filter(r=>!r.hidden).length} / ${rows.length} 项；导出本月全部明细不受此处筛选影响。`,status=document.querySelector('[data-ledger-filter-status]');if(status&&status.textContent!==message)status.textContent=message;};
 bindCommittedSearch(document,'[data-commission-ledger-search]',filter);
 document.addEventListener('change',e=>{if(e.target.matches('select[name="commission_detail_owner"]'))filter();});
 const values=form=>Object.fromEntries(new FormData(form));
 const hasPreview=form=>!!form.__marginPreview&&JSON.stringify(values(form))===JSON.stringify(form.__marginPreview.body);
 function paintReview(form,message=''){
  const submit=form.querySelector('[type="submit"]'),hint=form.querySelector('[data-margin-step-status]'),restore=form.elements.action.value==='restore';
  submit.disabled=!!form.__marginBusy;
  submit.textContent=form.__marginBusy==='saving'?'正在保存核定…':form.__marginBusy?'正在计算影响…':hasPreview(form)?(restore?'确认恢复系统计算':'确认并保存核定'):(restore?'预览恢复影响':'预览提成变化');
  form.setAttribute('aria-busy',String(!!form.__marginBusy));
  if(hint)hint.textContent=message||(form.__marginBusy==='saving'?'正在保存，请稍候。':form.__marginBusy?'正在计算个人、团队及相关月份的影响。':hasPreview(form)?'预览已完成，请核对下方变化后确认保存。':'先预览个人与团队的提成变化，核对后再确认保存。');
 }
 async function preview(form){
  if(form.__marginBusy||!form.reportValidity())return;
  const body=values(form),host=form.querySelector('[data-margin-effects]'),error=form.querySelector('.form-error');
  form.__marginPreview=null;form.__marginBusy='preview';error.textContent='';host.hidden=true;paintReview(form);
  try{
   const result=await api('/commissions/margin-preview',{method:'POST',body});
   if(form.isConnected===false)return;
   if(JSON.stringify(values(form))!==JSON.stringify(body))throw Error('填写内容已变化，请重新预览');
   form.__marginPreview={body,token:result.token};host.innerHTML=effectsHtml(result);host.hidden=false;
  }finally{form.__marginBusy=null;paintReview(form);}
 }
 document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-action^="commission-ledger-"]');if(!b)return;e.preventDefault();e.stopImmediatePropagation();const action=b.dataset.action,S=getS();
  try{
   if(action==='commission-ledger-summary'){getP().commissionView='summary';content();}
   if(action==='commission-ledger-details'){getP().commissionView='details';content();}
   if(action==='commission-ledger-person'){getP().commissionView='details';getP().commissionDetailOwner=b.dataset.id;getP().commissionDetailQ='';content();}
   if(action==='commission-ledger-source-period'){const month=document.querySelector('#commission-period');if(month){getP().commissionDetailOwner='';getP().commissionDetailQ='';month.value=b.dataset.id;month.dispatchEvent(new Event('change',{bubbles:true}));}}
   if(action==='commission-ledger-retry'){S.commission_detail=null;S.commission_detail_error='';content();}
   if(['commission-ledger-edit','commission-ledger-restore'].includes(action)){
    const r=S.commission_detail.margin_rows.find(r=>key(r)===b.dataset.id);if(!r)throw Error('明细已变化，请刷新后重试');
    openHtml(reviewForm(r,action==='commission-ledger-restore'));paintReview(document.querySelector('form[data-form="commission-margin-review"]'));
   }
   if(action==='commission-ledger-preview')await preview(b.closest('form'));
   if(action==='commission-ledger-export'){
    b.disabled=true;
    try{const file=await api('/commissions/month-export?'+new URLSearchParams({month:S.commission.period})),bytes=Uint8Array.from(atob(file.content),c=>c.charCodeAt(0)),url=URL.createObjectURL(new Blob([bytes],{type:file.mime})),a=document.createElement('a');a.href=url;a.download=file.filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);toast('已导出 '+file.period+' '+file.scope+'提成明细（5个工作表）');}finally{b.disabled=false;}
   }
  }catch(err){const form=b.closest('form'),error=form?.querySelector('.form-error');if(error){error.hidden=false;error.textContent=err.message;}else toast(err.message,true);}
 },true);
 document.addEventListener('input',e=>{const f=e.target.closest('form[data-form="commission-margin-review"]');if(f){f.__marginPreview=null;f.querySelector('[data-margin-effects]').hidden=true;paintReview(f,'填写内容已变更，请重新预览提成变化。');}});
 document.addEventListener('submit',async e=>{
  const f=e.target;if(f.dataset.form!=='commission-margin-review')return;e.preventDefault();e.stopImmediatePropagation();
  if(f.__marginBusy||!f.reportValidity())return;
  const err=f.querySelector('.form-error');err.textContent='';
  try{
   if(!hasPreview(f)){await preview(f);return;}
   const saved=f.__marginPreview,b=values(f);f.__marginBusy='saving';paintReview(f);
   const result=await api('/commissions/margin-review',{method:'POST',body:{...b,token:saved.token},key:f.dataset.key});
   f.__marginPreview=null;f.__marginBusy='saved';
   let refreshError='';try{await reload();}catch{refreshError='毛利已保存，但页面刷新未完成。请稍后刷新明细核对，勿重复提交。';}
   if(f.isConnected!==false)openHtml(`<header class="dialog-head"><h2>毛利核定结果</h2>${button('关闭','close','','ghost')}</header><div class="drawer-body"><p>${esc(result.message)}</p>${refreshError?`<p class="text-warning">${esc(refreshError)}</p>`:''}<div class="commission-margin-effects">${effectsHtml(result)}</div></div>`);
   toast(refreshError||result.message,!!refreshError);
  }catch(error){
   err.textContent=error.message;err.hidden=false;
   if(error.status===409){f.__marginPreview=null;f.querySelector('[data-margin-effects]').hidden=true;}
  }finally{
   if(f.__marginBusy==='saved'){f.querySelector('[type="submit"]').disabled=true;f.querySelector('[type="submit"]').textContent='核定已保存';f.setAttribute('aria-busy','false');}
   else {f.__marginBusy=null;paintReview(f);}
  }
 },true);
 return {mount(){if(!detailContext(getS,getP))return;if(document.querySelector('[data-commission-ledger-search]'))filter();void load();},isLoading:loader.isLoading};
}
