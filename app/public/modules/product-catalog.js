import {managementRange} from './management-finance.js';
import {esc,plainMoney,select,input,textarea,formShell,actionButton as button} from '../ui.js';
import {bindCommittedSearch} from './search-input.js';
export const businessNames={dingtalk:'钉钉业务',sparnow:'sparnow',other:'其他产品／服务'};
const products=S=>S.catalog_products||[];
const options=(S,current='')=>[['','请选择标准产品／自定义项目'],...products(S).filter(p=>p.active||String(p.id)===String(current)).map(p=>[p.id,`${businessNames[p.business_line]} · ${p.name}${p.active?'':'（已停用）'}`])];
const percent=v=>v==null?'沿用原规则':(v*100).toLocaleString('zh-CN',{maximumFractionDigits:2})+'%';
const normalize=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s\-_／/]+/g,'');
export function catalogOpportunityFields(S,o){return `<fieldset class="wide catalog-choices"><legend>关联标准产品（可多选）</legend><p class="muted">产品选择会带入报价和合同，商机名称用于描述本次采购事项。</p><input type="search" data-catalog-search placeholder="搜索业务线、产品或别名" aria-label="搜索标准产品"><div class="catalog-choice-list">${products(S).filter(p=>p.active||(o?.product_ids||[]).includes(p.id)).map(p=>`<label data-catalog-choice data-search="${esc(normalize(p.name+' '+businessNames[p.business_line]+' '+p.keywords.join(' ')))}"><input type="checkbox" data-opportunity-product value="${p.id}" ${(o?.product_ids||[]).includes(p.id)?'checked':''}>${esc(p.name)} <small>${esc(businessNames[p.business_line])}</small></label>`).join('')}</div></fieldset>`;}
export function itemAllocationFields(c,allocations=[],prefix=''){
 if(!c?.items?.some(i=>i.product_id))return '';
 return `<section class="wide catalog-allocation" data-item-allocations><h3>逐项${prefix||'到账'}分配</h3><p class="muted">按实际款项归属填写，未分配项目填0；合计须等于本笔金额。</p>${c.items.map(i=>{const a=allocations.find(a=>a.item_id===i.id);return `<label class="field"><span>${esc(i.name)} <small>${esc(i.business_line==='sparnow'?'sparnow':i.kind)} · 合同金额 ${plainMoney(i.amount)}</small></span><input type="number" min="0" step="0.01" inputmode="decimal" data-allocate-item="${i.id}" data-kind="${esc(i.kind)}" value="${a?a.amount/100:''}" required aria-label="${esc(i.name)}分配金额"></label>`;}).join('')}<output data-allocation-total aria-live="polite">填写后核对分配合计</output></section>`;
}
export const collectItemAllocations=form=>[...form.querySelectorAll('[data-item-allocations] [data-allocate-item]')].map(i=>({item_id:Number(i.dataset.allocateItem),amount:i.value}));
export function productPage(S){return `<section class="panel"><div class="section-head"><div><h2>产品目录与提成规则</h2><p>统一产品归属，合同保留确认时的规则版本；展示名称可灵活填写。</p></div><div>${S.actor.role==='admin'?button('历史归类与补算','product-history-list','','secondary')+button('新增产品','product-new','','primary','plus'):''}</div></div><label class="field">筛选产品<input type="search" data-product-table-search placeholder="搜索产品、业务线或关键词"></label><div class="table-scroll"><table class="data-table"><thead><tr><th>标准产品</th><th>业务线／类型</th><th>个人提成</th><th>匹配词</th><th>状态</th><th>维护</th></tr></thead><tbody>${products(S).map(p=>`<tr data-product-record data-search="${esc(normalize(p.name+' '+businessNames[p.business_line]+' '+p.keywords.join(' ')))}"><td><b>${esc(p.name)}</b><small class="record-meta">规则版本 ${p.version}</small></td><td>${esc(businessNames[p.business_line])} · ${esc(p.kind)}</td><td>${p.commission_mode==='fixed'?'逐项实际到账 × '+percent(p.commission_rate):'沿用现有钉钉／服务规则'}</td><td>${esc(p.keywords.join('、')||'手动选择')}</td><td>${p.active?'可选':'已停用，历史保留'}</td><td>${S.actor.role==='admin'?button('编辑','product-edit',p.id,'ghost','edit'):'只读'}</td></tr>`).join('')}</tbody></table></div><p class="muted">关键词仅推荐，需人工确认。管理员修改目录后，已有合同继续采用确认时的比例；特殊比例在合同明细中单独维护。</p></section>`;}
function productForm(S,id){const p=products(S).find(p=>p.id===Number(id))||{};return formShell(p.id?'编辑产品目录':'新增标准产品','已有合同保留规则快照，修改目录仅影响后续确认。',input('name','标准产品名称',p.name||'')+select('business_line','业务线',Object.entries(businessNames),p.business_line||'dingtalk')+select('kind','默认明细类型',['标品','实施','交付','定开','运维'],p.kind||'标品')+select('commission_mode','个人提成规则',[['legacy','沿用现有梯度'],['fixed','固定到账比例']],p.commission_mode||'legacy')+input('commission_percent','固定比例（%）',p.commission_rate==null?'':p.commission_rate*100,'number',false,'min="0" max="100" step="0.01"')+select('active','可用状态',[['true','启用'],['false','停用（历史保留）']],p.active===0?'false':'true')+textarea('keywords','匹配关键词／别名（逗号分隔）',p.keywords?.join('，')||''),'product-editor',p.id||'','保存产品');}
function itemProductForm(S,id){const c=S.contracts.find(c=>c.items.some(i=>i.id===Number(id))),i=c?.items.find(i=>i.id===Number(id));if(!i)return '';return formShell('确认产品与特殊提成',c.name,select('product_id','标准产品',options(S,i.product_id),i.product_id||'','required')+(S.actor.role==='admin'?input('commission_percent','特殊个人比例（%，留空使用目录规则）',i.commission_mode==='fixed'?i.fixed_commission_rate*100:'','number',false,'min="0" max="100" step="0.01"'):'<p class="wide muted">比例由管理员维护，销售只能确认产品归属。</p>')+textarea('reason','确认／调整依据','',true),'product-item',i.id,'保存并保留依据');}
function historyForm(S,c){return formShell('历史合同归类与全期间补算',`${c.contract_no||''} · ${c.name} · ${c.owner_name||''}`,`<input type="hidden" name="version" value="${c.version}"><section class="wide"><h3>逐项确认产品归属</h3>${c.items.map(i=>`<div class="catalog-history-item" data-history-item="${i.id}"><b>${esc(i.name)} · ${plainMoney(i.amount)}</b>${select('historical-product-'+i.id,'标准产品',options(S,i.product_id),i.product_id||(i.matches.length===1?i.matches[0]:''),'required')}<small>原类型 ${esc(i.kind)}；sparnow 费用前毛利按100%，原费用支出 ${plainMoney(i.business_expense||0)} 保留。</small></div>`).join('')}</section>${c.receipts.map(p=>`<section class="wide catalog-history-receipt" data-history-receipt="${p.id}"><h3>到账 #${p.id} · ${esc(p.pay_date||'缺少日期，需先补齐')} · ${plainMoney(p.amount)}</h3>${historyAllocations(c,p.item_allocations)}${p.refunds.map(r=>`<details open data-history-refund="${r.id}"><summary>退款 #${r.id} · ${esc(r.refund_date)} · ${plainMoney(r.amount)}</summary>${historyAllocations(c,r.item_allocations)}</details>`).join('')}</section>`).join('')}${textarea('reason','生产历史核对依据','',true)}<label class="wide"><input type="checkbox" name="confirmed" required>已逐项核对产品和所有到账／退款分配；已封账仅生成差额，原版保留</label>`,'product-history-save',c.id,'保存归类并核对全部月份');}
const historyAllocations=(c,values)=>c.items.map(i=>`<label class="field">${esc(i.name)}<input type="number" data-history-allocate="${i.id}" min="0" step="0.01" required value="${values.find(v=>v.item_id===i.id)?.amount==null?'':values.find(v=>v.item_id===i.id).amount/100}" aria-label="${esc(i.name)}历史分配金额"></label>`).join('');
export function businessLineSummary(S,P={}){
 if(!S.product_business_summary)return '';
 const range=managementRange(S,P),inside=date=>date&&date<=S.today&&(!range.from||date>=range.from)&&(!range.to||date<=range.to),rows=['dingtalk','sparnow','other','unclassified'].map(business_line=>({business_line,signed:0,received:0}));let pending=0;
 const add=(item,key,value)=>{const line=item?.product_id?item.business_line:'unclassified';rows.find(r=>r.business_line===line)[key]+=value;};
 for(const c of S.contracts||[]){
  if(c.retired_at||c.lifecycle==='草稿'||S.actor.role==='sales'&&c.owner_id!==S.actor.id||P.owner&&String(c.owner_id)!==String(P.owner)||P.level&&S.customers.find(x=>x.id===c.customer_id)?.manual_level!==P.level||P.saleType&&(c.sale_type||S.opportunities.find(o=>o.id===c.opportunity_id)?.sale_type)!==P.saleType)continue;
  if(!c.terminated_at&&inside(c.sign_date))for(const i of c.items)add(i,'signed',i.amount);
  for(const p of c.payments||[]){if(p.status!=='已到账'||p.voided_at||p.record_type==='plan')continue;const allocations=p.item_allocations||[];
   if(inside(p.pay_date)){
    if(allocations.length===c.items.length&&allocations.reduce((s,a)=>s+a.amount,0)===p.amount)for(const a of allocations)add(c.items.find(i=>i.id===a.item_id),'received',a.amount);
    else if(!c.items.some(i=>i.product_id))add(null,'received',p.amount);else pending++;
   }
   for(const r of p.refunds||[]){if(r.voided_at||!inside(r.refund_date))continue;const shares=r.item_allocations||[];
    if(shares.length===c.items.length&&shares.reduce((s,a)=>s+a.amount,0)===r.amount)for(const a of shares)add(c.items.find(i=>i.id===a.item_id),'received',-a.amount);
    else if(!c.items.some(i=>i.product_id))add(null,'received',-r.amount);else pending++;
   }
  }
 }
 const data={period:(range.from||'最早记录')+' 至 '+(range.to||'当前'),rows,pending};
return `<section class="panel"><div class="section-head"><div><h3>按业务线查看业绩</h3><p>${esc(data.period)} · 全部纳入整体目标，以下按已确认归属拆分。</p></div></div><div class="table-scroll"><table class="data-table"><thead><tr><th>业务线</th><th>期间签约</th><th>期间净回款</th></tr></thead><tbody>${data.rows.map(r=>`<tr><td>${esc(businessNames[r.business_line]||'待确认产品归属')}</td><td>${plainMoney(r.signed)}</td><td>${plainMoney(r.received)}</td></tr>`).join('')}</tbody></table></div>${data.pending?`<p class="text-warning">${data.pending} 笔混合流水尚未逐项分配，未计入业务线回款拆分；整体实收仍按原流水统计。</p>`:''}</section>`;}
export function installCatalogController(getState,{api,reload,openHtml,toast}){
 let history=[];
 new MutationObserver(()=>{const root=document.getElementById('dialog');if(root?.open)mountCatalogFields(root,getState());}).observe(document.getElementById('dialog'),{childList:true,subtree:true});
 const updateAll=()=>mountCatalogFields(document.getElementById('dialog'),getState());
 document.addEventListener('click',async e=>{
  const el=e.target.closest('[data-action^="product-"]');if(!el)return;const action=el.dataset.action,id=Number(el.dataset.id);e.preventDefault();e.stopImmediatePropagation();const S=getState();
  try{
   if(action==='product-new'||action==='product-edit')openHtml(productForm(S,id));
   if(action==='product-item')openHtml(itemProductForm(S,id));
   if(action==='product-history-list'){
    const result=await api('/products/history');history=result.contracts;
    openHtml(`<header class="dialog-head"><h2>历史产品归类与补算</h2>${button('关闭','close','','ghost')}</header><div class="drawer-body"><p>覆盖全部历史月份。候选仅供推荐；逐项确认后保存，已封账记录仍需管理员调整。</p><label class="field">查找合同<input type="search" data-product-history-search placeholder="输入合同编号、客户项目或产品名称"></label><div class="catalog-history-list">${history.map(c=>`<article data-product-history-record data-search="${esc(normalize(c.contract_no+' '+c.name+' '+c.items.map(i=>i.name).join(' ')))}"><div><b>${esc(c.contract_no||'HT-'+c.id)} · ${esc(c.name)}</b><small>${esc(c.owner_name||'')} · ${c.candidate?'存在关键词候选 · ':''}${c.needs_review?'待核对归属／分配':'已归类，可复核'}</small></div>${button('核对归类','product-history-open',c.id,'secondary')}</article>`).join('')||'<p>当前可见范围暂无历史合同。生产历史请在生产后台使用此入口核对。</p>'}</div></div>`);
   }
   if(action==='product-history-open'){const c=history.find(c=>c.id===id);if(c)openHtml(historyForm(S,c));}
   updateAll();
  }catch(err){toast(err.message,true);}
 },true);
 document.addEventListener('submit',async e=>{
  const form=e.target,type=form.dataset.form;if(!['product-editor','product-item','product-history-save'].includes(type))return;e.preventDefault();e.stopImmediatePropagation();
  const b=Object.fromEntries(new FormData(form)),id=Number(form.dataset.id),submit=form.querySelector('[type="submit"]'),error=form.querySelector('.form-error');submit.disabled=true;
  try{
   let path,method='POST',body;
   if(type==='product-editor'){path='/products'+(id?'/'+id:'');method=id?'PATCH':'POST';body={...b,commission_rate:b.commission_percent===''?null:Number(b.commission_percent)/100};delete body.commission_percent;}
   if(type==='product-item'){path='/items/'+id+'/product';method='PATCH';body={product_id:Number(b.product_id),reason:b.reason,...(b.commission_percent!==undefined&&b.commission_percent!==''?{commission_override:Number(b.commission_percent)/100}:{})};}
   if(type==='product-history-save'){
    path='/products/history/'+id;body={version:Number(b.version),reason:b.reason,confirmed:b.confirmed==='on',items:[...form.querySelectorAll('[data-history-item]')].map(row=>({id:Number(row.dataset.historyItem),product_id:Number(row.querySelector('select').value)})),receipts:[...form.querySelectorAll('[data-history-receipt]')].map(row=>({id:Number(row.dataset.historyReceipt),item_allocations:[...row.querySelectorAll(':scope > .field [data-history-allocate]')].map(i=>({item_id:Number(i.dataset.historyAllocate),amount:i.value})),refunds:[...row.querySelectorAll('[data-history-refund]')].map(r=>({id:Number(r.dataset.historyRefund),item_allocations:[...r.querySelectorAll('[data-history-allocate]')].map(i=>({item_id:Number(i.dataset.historyAllocate),amount:i.value}))}))}))};
   }
   const result=await api(path,{method,body,key:form.dataset.key});await reload();
   if(type==='product-history-save')openHtml(`<header class="dialog-head"><h2>历史补算核对结果</h2>${button('关闭','close','','ghost')}</header><div class="drawer-body"><p>${esc(result.message)}</p><div class="table-scroll"><table class="data-table"><thead><tr><th>月份</th><th>人员</th><th>原封账</th><th>当前核算</th><th>差额</th></tr></thead><tbody>${result.comparisons.flatMap(m=>(m.accounts||[]).map(a=>`<tr><td>${esc(m.month)}</td><td>${esc(getState().users.find(u=>u.id===a.sales_id)?.name||a.sales_id)}</td><td>${a.closed?plainMoney(a.original):'未封账'}</td><td>${a.recalculated==null?'待核对':plainMoney(a.recalculated)}</td><td>${a.closed&&a.delta!=null?plainMoney(a.delta):'实时更新'}</td></tr>`)).join('')}</tbody></table></div><p>已封账月份请按时间顺序进入提成结算，由管理员核对后追加调整版本。</p><a class="btn primary" href="#commissions">前往提成结算</a></div>`);
   else document.getElementById('dialog').close();toast(result.message);
  }catch(err){if(error){error.textContent=err.message;error.hidden=false;error.scrollIntoView({block:'center'});}else toast(err.message,true);}finally{submit.disabled=false;}
 },true);
 document.addEventListener('input',e=>{
  if(e.isComposing)return;
  const selectors=[['[data-product-table-search]','[data-product-record]'],['[data-product-history-search]','[data-product-history-record]'],['[data-catalog-search]','[data-catalog-choice]']];
  for(const [selector,rows] of selectors)if(e.target.matches(selector)){const q=normalize(e.target.value);const root=e.target.closest('fieldset')||document;root.querySelectorAll(rows).forEach(r=>r.hidden=!r.dataset.search.includes(q));}
  const form=e.target.closest('form');if(form&&e.target.matches('[data-allocate-item],input[name="amount"]'))syncAllocations(form);
 },true);
}
export function mountCatalogFields(root,S){
 if(!root||!S||S.actor.role==='pm')return;
 for(const row of root.querySelectorAll('.item-row,.quote-item-row')){
  if(row.querySelector('[data-catalog-picker]'))continue;
  const kind=row.querySelector('[data-field="kind"]'),name=row.querySelector('[data-field="name"]');if(!kind||!name)continue;
  const id=row.dataset.productId||'',container=document.createElement('div');container.className='catalog-product-field';container.innerHTML=`<label class="field">标准产品<select data-field="product_id" data-catalog-picker required>${options(S,id).map(([v,t])=>`<option value="${esc(v)}" ${String(v)===String(id)?'selected':''}>${esc(t)}</option>`).join('')}</select></label><div class="catalog-match-hints" aria-live="polite"></div>`;row.prepend(container);
  const picker=container.querySelector('select'),hints=container.querySelector('.catalog-match-hints');
  const assign=()=>{const p=products(S).find(p=>p.id===Number(picker.value));if(!p){hints.textContent='手填名称可保留；请选择自定义产品确认归属。';return;}row.dataset.catalogFixedMargin=String(p.business_line==='sparnow');kind.value=p.kind;kind.dispatchEvent(new Event('change',{bubbles:true}));if(!name.value||name.dataset.catalogName===name.value)name.value=p.name;name.dataset.catalogName=p.name;hints.textContent=p.commission_mode==='fixed'?`已确认 ${p.name} · 个人按到账 ${percent(p.commission_rate)}；费用前毛利100%`:`已确认 ${p.name} · 沿用原提成规则`;if(p.business_line==='sparnow'){const base=row.querySelector('[data-field="margin_before_expense"]');const amount=row.querySelector('[data-field="amount"]');if(base&&amount){base.value=amount.value;base.dispatchEvent(new Event('input',{bubbles:true}));}}};
  picker.addEventListener('change',assign);
  row.addEventListener('input',e=>{if(e.target.matches('[data-field="amount"]')&&products(S).find(p=>p.id===Number(picker.value))?.business_line==='sparnow'){const base=row.querySelector('[data-field="margin_before_expense"]');if(base&&base.value!==e.target.value){base.value=e.target.value;base.dispatchEvent(new Event('input',{bubbles:true}));}}});
  bindCommittedSearch(row,'[data-field="name"]',()=>{const q=normalize(name.value);const hits=products(S).filter(p=>p.active&&[p.name,...p.keywords].some(k=>normalize(k).length>=3&&q.includes(normalize(k))));hints.replaceChildren();if(hits.length){hints.append(document.createTextNode(hits.length>1?'匹配多个产品，请确认：':'推荐归属，请确认：'));for(const p of hits){const b=document.createElement('button');b.type='button';b.className='btn ghost';b.textContent=p.name;b.addEventListener('click',()=>{picker.value=p.id;picker.dispatchEvent(new Event('change',{bubbles:true}));});hints.append(b);}}});
  if(id)assign();
 }
 const itemForm=root.querySelector('form[data-form="item-margin"]');
 if(itemForm){const item=S.contracts.flatMap(c=>c.items).find(i=>i.id===Number(itemForm.dataset.id));if(item?.business_line==='sparnow'&&itemForm.dataset.catalogFixedMargin!=='true'){itemForm.dataset.catalogFixedMargin='true';itemForm.querySelector('[name="business_expense"]')?.dispatchEvent(new Event('input',{bubbles:true}));}}
 mountReceiptAllocations(root,S);
}
export function mountReceiptAllocations(root,S){
 const form=root.querySelector('form');if(!form||form.__catalogReceiptMounted)return;
 const type=form.dataset.form;if(!['payment','collection-receive','payment-maintain','payment-allocation','payment-refund'].includes(type))return;
 const render=()=>{
  const id=Number(form.elements.contract_id?.value),pid=Number(form.dataset.id),c=id?S.contracts.find(c=>c.id===id):S.contracts.find(c=>c.payments.some(p=>p.id===pid)),p=c?.payments.find(p=>p.id===pid);
  const old=form.querySelector('[data-item-allocations]');if(old&&Number(old.dataset.contractId)===c?.id)return;old?.remove();
  const html=itemAllocationFields(c,type==='payment-refund'?[]:p?.status==='已到账'?p.item_allocations:[],type==='payment-refund'?'退款':'到账');
  if(html){const host=document.createElement('div');host.className='wide';host.innerHTML=html;const section=host.firstElementChild;section.dataset.contractId=c.id;form.querySelector('.form-grid').append(section);if(form.elements.product_amount){form.elements.product_amount.closest('.field').hidden=true;form.elements.product_amount.disabled=true;}const service=form.querySelector('[data-service-amount]');if(service)service.closest('.field').hidden=true;syncAllocations(form);}else{if(form.elements.product_amount){form.elements.product_amount.closest('.field').hidden=false;form.elements.product_amount.disabled=false;}const service=form.querySelector('[data-service-amount]');if(service)service.closest('.field').hidden=false;}
 };
 form.__catalogReceiptMounted=true;render();form.addEventListener('change',e=>{if(e.target.name==='contract_id')render();});
}
function syncAllocations(form){const section=form.querySelector('[data-item-allocations]');if(!section)return;const fields=[...section.querySelectorAll('[data-allocate-item]')],total=fields.reduce((s,i)=>s+Math.round(Number(i.value)*100),0),amount=Math.round(Number(form.elements.amount?.value)*100),complete=fields.every(i=>i.value!=='');const message=`已分配 ${plainMoney(total)} · 本笔 ${plainMoney(amount||0)}${complete&&amount===total?' · 合计一致':' · 请核对差额 '+plainMoney((amount||0)-total)}`;const output=section.querySelector('[data-allocation-total]');if(output.textContent!==message)output.textContent=message;}
