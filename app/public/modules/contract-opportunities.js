import {esc,select} from '../ui.js';

export function contractOpportunityOptions(S,customerId,currentId=null){
  return (S.opportunities||[]).filter(o=>o.customer_id===Number(customerId)&&
    (o.id===Number(currentId)||!o.archived_at&&o.stage!=='输单'&&(S.actor.role==='admin'||o.owner_id===S.actor.id)))
    .map(o=>[o.id,`${o.code||o.reference||'#'+o.id} · ${o.name} · ${o.stage}`]);
}

export function contractOpportunityField(S,customerId='',currentId=null){
  const options=contractOpportunityOptions(S,customerId,currentId);
  if(currentId&&!options.some(([id])=>id===Number(currentId)))options.push([currentId,'当前关联商机 #'+currentId]);
  return select('opportunity_id','关联商机（选填）',[['','不关联商机'],...options],currentId||'')+
    '<p class="wide field-help" data-contract-opportunity-hint>选择对应商机，保存已签署合同后自动更新为赢单。</p>';
}

export function mountContractOpportunities(form,S){
  const customer=form?.elements.customer_id,opportunity=form?.elements.opportunity_id;
  if(!customer||!opportunity)return;
  const contract=S.contracts?.find(c=>c.id===Number(form.dataset.id));
  const sync=()=>{
    const selected=opportunity.value,currentId=Number(customer.value)===contract?.customer_id?contract.opportunity_id:null;
    const options=contractOpportunityOptions(S,customer.value,currentId);
    if(currentId&&!options.some(([id])=>id===currentId))options.push([currentId,'当前关联商机 #'+currentId]);
    opportunity.innerHTML='<option value="">不关联商机</option>'+options.map(([id,label])=>`<option value="${id}">${esc(label)}</option>`).join('');
    opportunity.value=options.some(([id])=>String(id)===selected)?selected:'';
    opportunity.disabled=!customer.value;
    const hint=form.querySelector('[data-contract-opportunity-hint]');
    if(hint)hint.textContent=contract?.terminated_at?'保留合同与商机的历史关联。':
      contract?.lifecycle==='草稿'?'确认合同已签署后，关联商机自动更新为赢单。':
      opportunity.value?'保存后，该商机自动更新为赢单并汇总已签署合同金额。':
      !customer.value?'先选择客户，再选择本次签约对应的商机。':
      options.length?`该客户有 ${options.length} 条可关联商机，请选择本次签约对应的商机。`:'该客户暂无可关联商机，可直接保存合同。';
  };
  customer.addEventListener('change',sync);
  opportunity.addEventListener('change',sync);
  sync();
}

export function contractCreatePayload(S,values){
  const body={...values};
  if(!body.opportunity_id)delete body.opportunity_id;
  else if(S.contracts.some(c=>!c.retired_at&&c.opportunity_id===Number(body.opportunity_id)))body.additional=true;
  return body;
}
