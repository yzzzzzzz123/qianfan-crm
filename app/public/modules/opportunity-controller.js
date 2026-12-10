import {esc} from '../ui.js';
import {opportunityReadiness,progressingStages} from './opportunity-readiness.js';

function mountEntry(form,S){
 if(!['opportunity','edit-opportunity','opportunity-stage'].includes(form.dataset.form)||!form.querySelector('[data-opportunity-readiness]'))return;
 const original=S.opportunities.find(o=>o.id===Number(form.dataset.id)),creating=form.dataset.form==='opportunity',stageOnly=form.dataset.form==='opportunity-stage';
 const value=name=>form.elements[name]?.value;
 let previousCustomer=Number(value('customer_id')||original?.customer_id);
 const owner=form.elements.owner_id;
 const syncCustomer=()=>{
  const id=Number(value('customer_id')||original?.customer_id),contact=form.elements.primary_contact_id;
  const customerChanged=id!==previousCustomer;previousCustomer=id;
  if(contact&&customerChanged){
   const selected=contact.value;
   contact.innerHTML='<option value="">请选择该客户联系人</option>'+(S.contacts||[]).filter(c=>c.customer_id===id&&!c.archived_at).map(c=>`<option value="${c.id}">${esc(c.name+(c.title?' · '+c.title:''))}</option>`).join('');
   contact.value=[...contact.options].some(o=>o.value===selected)?selected:'';
  }
  if(creating&&S.actor.role==='admin'&&owner&&(customerChanged||!owner.value)){
   const c=S.customers.find(c=>c.id===id);if(c&&[...owner.options].some(o=>o.value===String(c.owner_id))){owner.value=c.owner_id;owner.dispatchEvent(new Event('change',{bubbles:true}));}
  }
  previousCustomer=id;
 };
 const current=()=>({...(original||{}),stage:value('stage')||original?.stage||'线索',customer_id:Number(value('customer_id')||original?.customer_id),amount:value('amount')==null?original?.amount:Math.round(Number(value('amount'))*100),product_amount:value('product_amount')==null?original?.product_amount:Math.round(Number(value('product_amount'))*100),next_action:value('next_action')||'',follow_date:value('follow_date')||null,expected_date:value('expected_date')||null,requirement_summary:value('requirement_summary')||'',commercial_basis:value('commercial_basis')||'',order_type:value('order_type')||null,primary_contact_id:value('primary_contact_id')?Number(value('primary_contact_id')):null});
 const missingFor=row=>opportunityReadiness(row,{products:[...form.querySelectorAll('[data-opportunity-product]:checked')].map(i=>Number(i.value)),hasQuote:(S.quotes||[]).some(q=>q.opportunity_id===original?.id),contactValid:!!String(value('primary_contact_name')||'').trim()||(S.contacts||[]).some(c=>c.id===row.primary_contact_id&&c.customer_id===row.customer_id&&!c.archived_at)});
 const enforce=()=>creating||stageOnly||original?.workflow_revision===1;
 const sync=()=>{
  syncCustomer();const row=current(),rank=progressingStages.indexOf(row.stage),closed=['赢单','输单'].includes(row.stage),correction=form.elements.data_correction?.checked;
  const contactName=form.elements.primary_contact_name;if(contactName){const supplied=!!String(contactName.value||'').trim(),reachable=['primary_contact_phone','primary_contact_wechat','primary_contact_dingtalk'].some(k=>String(value(k)||'').trim());contactName.setCustomValidity(supplied&&!reachable?'请填写电话、微信或钉钉中的至少一种联系方式':'');}
  const commercial=form.querySelector('[data-opportunity-commercial-details]');if(commercial&&rank>=3)commercial.open=true;
  const requirements={next_action:!closed,follow_date:!closed,requirement_summary:rank>=1,amount:creating||rank>=2,product_amount:creating,order_type:rank>=3,expected_date:rank>=3,primary_contact_id:rank>=3&&!String(value('primary_contact_name')||'').trim(),commercial_basis:rank>=3&&!(S.quotes||[]).some(q=>q.opportunity_id===original?.id)};
  for(const [name,required] of Object.entries(requirements))if(form.elements[name])form.elements[name].required=!!required&&enforce()&&!correction;
  const lost=row.stage==='输单',lostGroup=form.querySelector('[data-stage-lost]');if(lostGroup)lostGroup.hidden=!lost;
  if(form.elements.lost_reason){form.elements.lost_reason.disabled=!lost;form.elements.lost_reason.required=lost;}
  const saleChanged=!!original&&value('sale_type')!==undefined&&value('sale_type')!==original.sale_type;
  const dateChanged=!!original&&value('expected_date')!==(original.expected_date||'');
  const reason=form.elements.reason;if(reason)reason.required=stageOnly&&row.stage!==original.stage&&row.stage!=='输单'||!!correction||saleChanged||dateChanged||creating&&row.stage==='搁置';
  if(reason?.closest('label'))reason.closest('label').hidden=!reason.required&&!stageOnly;
  for(const control of form.querySelectorAll('[name]')){
   const label=control.closest('label.field');if(!label)continue;
   let mark=label.querySelector(':scope>.required');
   if(!mark&&control.required){mark=document.createElement('span');mark.className='required';mark.textContent='*';mark.setAttribute('aria-hidden','true');label.insertBefore(mark,label.firstElementChild);}
   if(mark)mark.hidden=!control.required;
  }
  const legend=form.querySelector('.catalog-choices>legend');
  if(legend){let mark=legend.querySelector('.required');if(!mark){mark=document.createElement('span');mark.className='required';mark.textContent='*';mark.setAttribute('aria-hidden','true');legend.append(mark);}mark.hidden=rank<2||!!correction||!enforce();}
  const hint=form.querySelector('[data-opportunity-change-hint]');if(hint){hint.hidden=!saleChanged&&!dateChanged;hint.textContent=saleChanged?'销售类型会影响未锁定的新增漏斗绩效；本次只修正商机分类，关联合同的分类请另行核对。':'请说明预计签约日期的调整依据，原日期会保留在变更记录中。';}
  const output=form.querySelector('[data-opportunity-service]');if(output)output.textContent=value('amount')!==''&&value('product_amount')!==''&&row.amount>=row.product_amount?((row.amount-row.product_amount)/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2}):'填写预估后自动计算';
  const missing=missingFor(row),panel=form.querySelector('[data-opportunity-readiness]');if(panel){panel.hidden=!missing.length;panel.textContent=(correction?'资料修正后保留待补项：':enforce()?'本阶段待补齐：':'历史资料待补充：')+missing.map(i=>i.label).join('、');}
 };
 form.addEventListener('invalid',e=>{let parent=e.target.closest('details');while(parent){parent.open=true;parent=parent.parentElement?.closest('details');}},true);
 form.addEventListener('input',sync);form.addEventListener('change',sync);
 form.addEventListener('submit',e=>{
  sync();if(form.elements.data_correction?.checked)return;
  const missing=missingFor(current());if(enforce()&&missing.length){e.preventDefault();e.stopImmediatePropagation();const error=form.querySelector('.form-error');error.textContent='请补齐'+missing.map(x=>x.label).join('、');error.hidden=false;error.focus();}
 });sync();
}

const plans=new WeakMap();
const stages=['线索','需求','方案','商务'];
const show=value=>esc(value||'未安排');
export function mountOpportunityForm(form,S){
  if(!form)return;
  mountEntry(form,S);
  if(form.dataset.form==='opportunity-stage'&&!form.querySelector('[data-opportunity-readiness]')){
    const original=S.opportunities.find(o=>o.id===Number(form.dataset.id));
    const sync=()=>{
      const stage=form.elements.stage.value,lost=stage==='输单',target=stages.indexOf(stage),from=stages.indexOf(original.stage);
      const reasonRequired=stage!==original.stage&&(stage==='搁置'||target>=0&&from>=0&&(target<from||target>from+1));
      if(form.elements.reason)form.elements.reason.required=reasonRequired;
      if(form.elements.lost_reason){form.elements.lost_reason.required=lost;form.elements.lost_reason.disabled=!lost;form.elements.lost_reason.closest('label').hidden=!lost;}
      const lostGroup=form.querySelector('[data-stage-lost]');if(lostGroup)lostGroup.hidden=!lost;
      const hint=form.querySelector('[data-stage-reason-hint]');if(hint)hint.textContent=reasonRequired?'跳级、回退或搁置时，请写明调整依据。':'可补充本次阶段调整依据，便于复盘。';
    };
    form.elements.stage?.addEventListener('change',sync);sync();
  }
  if(form.dataset.form==='activity'){
    const field=form.elements.update_plan;if(!field)return;
    const current=()=>S.opportunities.find(o=>o.id===Number(form.elements.opportunity_id.value));
    const setPlan=o=>plans.set(form,o?{next_action:o.next_action||'',follow_date:o.follow_date??null,updated_at:o.updated_at}:null);
    const sync=(reset=false)=>{
      const o=current(),allowed=!!o&&!['赢单','输单'].includes(o.stage)&&(S.actor.role==='admin'||S.actor.role==='sales'&&o.owner_id===S.actor.id);
      field.disabled=!allowed;if(reset||!allowed)field.checked=allowed&&form.elements.activity_date.value===S.today;
      const target=form.querySelector('[data-activity-plan-preview]'),plan=plans.get(form);
      if(target)target.innerHTML=!allowed?'<p>本次只记录沟通，当前行动计划由商机负责人维护。</p>':field.checked?`<strong>保存时同时更新当前行动计划</strong><dl><div><dt>当前安排</dt><dd>${show(plan?.next_action)} · ${show(plan?.follow_date)}</dd></div><div><dt>本次更新为</dt><dd>${show(form.elements.action.value)} · ${show(form.elements.follow_date.value)}</dd></div></dl>`:'<p>本次仅保存沟通记录，保留商机现行的下一步与跟进日期。</p>';
    };
    setPlan(current());sync(true);
    form.addEventListener('change',e=>{
      if(e.target.name==='opportunity_id'){
        const previous=S.opportunities.find(o=>o.id===Number(form.dataset.contextOpportunity)),o=current();
        if(form.elements.action.value===(previous?.next_action||''))form.elements.action.value=o?.next_action||'';
        if(form.elements.follow_date.value===(previous?.follow_date||S.today))form.elements.follow_date.value=o?.follow_date||S.today;
        form.dataset.contextOpportunity=o?.id||'';setPlan(o);sync(true);
      }else sync(e.target.name==='activity_date');
    });
    form.addEventListener('input',()=>sync());
  }
}

export function activityPlanPayload(form,values){
  const body={...values},enabled=form.elements.update_plan&&!form.elements.update_plan.disabled&&form.elements.update_plan.checked;
  body.update_plan=!!enabled;
  if(enabled){body.plan_confirmed=true;body.expected_plan=plans.get(form);}
  return body;
}

export function opportunityEditPayload(S,type,id,values){
  const original=S.opportunities.find(o=>o.id===id),body={...values};
  delete body.owner_id;delete body.customer_id;
  if(type==='edit-opportunity')delete body.stage;
  if(!original)return body;
  for(const key of Object.keys(body)){
    if(['amount','product_amount'].includes(key)){
      if(original.stage==='赢单'){delete body[key];continue;}
      if(body[key]===''&&original[key]==null||body[key]!==''&&Math.round(Number(body[key])*100)===original[key])delete body[key];
    }else if(String(body[key]??'')===String(original[key]??''))delete body[key];
  }
  if(type==='opportunity-stage'&&(body.stage||original.stage)!=='输单')delete body.lost_reason;
  if(body.data_correction)body.data_correction=true;
  if(body.reason==='')delete body.reason;
  return body;
}
