import {hasCatalog,catalogRefundSnapshot,refundAllocations} from '../product-receipts.mjs';
import {hasMonthMarginReview} from '../commission-margin-ledger.mjs';
import {all,one,run} from '../database.mjs';
import {assert,cents,text,validDate,today,now} from '../domain.mjs';
import {assertContractDataAccess} from '../contract-access.mjs';
import {commissionPreview} from './incentives.mjs';
import {pendingPlans,reconcileReceipt} from '../collection-ledger.mjs';

const roundedShare=(value,part,total)=>Number((BigInt(value)*BigInt(part)*2n+BigInt(total))/(BigInt(total)*2n));
export function refundSnapshot(db,receipt,amount,productAmount,preview,beforeId=null,itemAllocations=null) {
  if(hasCatalog(db,receipt.contract_id))return catalogRefundSnapshot(db,receipt,amount,itemAllocations,preview,beforeId);
  const previous=one(db,'SELECT COALESCE(SUM(amount),0) amount,COALESCE(SUM(product_amount),0) product FROM payment_refunds WHERE receipt_id=? AND voided_at IS NULL AND (? IS NULL OR id<?)',receipt.id,beforeId,beforeId);
  return preview.realtime_previews.filter(row=>row.kind==='management'||row.sales_id===receipt.owner_id).map(row=>{
    const evidence=row.evidence?.find(p=>p.payment_id===receipt.id);
    const parts=['product','service'].map(component=>{
      const original=(row.kind==='management'&&row.partial||row.kind==='personal'&&row.components?.find(c=>c.type===component)?.amount_pending)?null:row.kind==='management'?evidence?.[component+'_commission']:
        row.lines.filter(l=>l.payment_id===receipt.id&&l.component===component).reduce((s,l)=>s===null||l.amount===null?null:s+l.amount,0);
      const total=component==='product'?receipt.product_amount:receipt.amount-receipt.product_amount;
      const before=component==='product'?previous.product:previous.amount-previous.product;
      const refund=component==='product'?productAmount:amount-productAmount;
      if(!refund)return 0;
      if(original==null||!total)return null;
      return roundedShare(Math.max(0,original),before+refund,total)-roundedShare(Math.max(0,original),before,total);
    });
    return {sales_id:row.sales_id,name:row.name,kind:row.kind,source_period:receipt.pay_date.slice(0,7),source_fingerprint:row.fingerprint,
      amount:parts.some(p=>p===null)?null:-parts.reduce((s,v)=>s+v,0)};
  });
}

export function applyRefundCommissions(db,rows,month,actor,recalculate) {
  const refunds=all(db,`SELECT r.*,p.contract_id,c.name contract_name,c.owner_id FROM payment_refunds r JOIN payments p ON p.id=r.receipt_id JOIN contracts c ON c.id=p.contract_id
    WHERE r.voided_at IS NULL AND r.refund_date LIKE ? AND c.retired_at IS NULL ORDER BY r.id`,month+'-%');
  for(const refund of refunds){
    let snapshot=JSON.parse(refund.commission_snapshot);
    const sourceMonth=one(db,'SELECT pay_date FROM payments WHERE id=?',refund.receipt_id)?.pay_date?.slice(0,7);
    if(snapshot.some(s=>s.amount===null)||hasCatalog(db,refund.contract_id)||sourceMonth&&hasMonthMarginReview(db,sourceMonth))snapshot=recalculate(refund);
    for(const adjustment of snapshot){
      if(actor.role!=='admin'&&!(actor.role==='sales'&&actor.id===adjustment.sales_id&&adjustment.kind==='personal'))continue;
      let row=rows.find(p=>p.sales_id===adjustment.sales_id&&p.kind===adjustment.kind);
      if(!row){row={sales_id:adjustment.sales_id,name:adjustment.name,kind:adjustment.kind,period:month,realtime:true,scheme:'sales-receipt-margin-v2',refund_only:true,calculation_scope:adjustment.kind==='management'?'monthly-team-receipt-margin':'monthly-policy-only',total:0,estimated_total:0,calculated_total:0,lines:[],components:[],contract_issues:[],notices:[],issues:[]};rows.push(row);}
      const value=adjustment.amount;
      row.lines.push({contract_id:refund.contract_id,contract_name:refund.contract_name,owner_id:refund.owner_id,payment_id:refund.receipt_id,refund_id:refund.id,
        component:'refund',product:'退款冲减',base:-refund.amount,rate:value==null?null:Math.abs(value)/refund.amount,amount:value,entitlement:value,known:value!==null,amount_pending:value===null,source_period:adjustment.source_period});
      if(value===null){
        row.partial=true;row.amount_pending=true;
        row.contract_issues.push({contract_id:refund.contract_id,contract_name:refund.contract_name,code:'refund_basis_pending',message:'原到账的提成依据尚未齐全，退款冲减金额待核对',pending:true,action:'contract',responsibility:'sales',sales_id:row.sales_id});
      }else for(const key of ['total','estimated_total','calculated_total'])if(row[key]!=null)row[key]+=value;
      row.refund_adjustment=(row.refund_adjustment||0)+(value||0);
      if(row.kind==='management')row.received_amount=(row.received_amount||0)-refund.amount;
      const component=row.components.find(c=>c.type==='refund');
      if(component){component.total=value===null||component.total===null?null:component.total+value;component.estimated_total=component.total;component.calculated_total=component.total;component.base-=refund.amount;}
      else row.components.push({type:'refund',label:'退款冲减',basis:'按原到账对应提成比例在退款月冲回',base:-refund.amount,rate:null,total:value,estimated_total:value,calculated_total:value,amount_pending:value===null});
    }
  }
  return rows;
}

export function handleBusinessClosure(ctx) {
  const {path,method,b,actor,db,scoped,insert,update,audit,getRules}=ctx;
  let match;
  if((match=path.match(/^\/api\/payments\/(\d+)\/(verify-advance|refunds)$/))&&method==='POST'){
    assertContractDataAccess(actor);
    const receipt=one(db,"SELECT p.*,c.owner_id FROM payments p JOIN contracts c ON c.id=p.contract_id WHERE p.id=? AND p.status='已到账'",Number(match[1]));
    assert(receipt,'到账流水不存在',404);
    const contract=scoped('contracts',receipt.contract_id,actor),reason=text(b.reason,'核对依据',1000);
    if(match[2]==='verify-advance'){
      assert(receipt.pay_date&&receipt.pay_date<contract.sign_date&&contract.sign_date<=today(),'请核对实际到账日与已签合同日期');
      assert(b.confirmed===true,'请确认该笔为签约前的真实预收');
      run(db,'INSERT INTO receipt_verifications VALUES(?,?,?,?,?,?) ON CONFLICT(receipt_id) DO UPDATE SET pay_date=excluded.pay_date,sign_date=excluded.sign_date,reason=excluded.reason,verified_by=excluded.verified_by,verified_at=excluded.verified_at',receipt.id,receipt.pay_date,contract.sign_date,reason,actor.id,now());
      audit(actor,'核实合同预收','contract',contract.id,{payment_id:receipt.id,reason,pay_date:receipt.pay_date,sign_date:contract.sign_date});
      return {id:receipt.id,message:'预收已核实，按实际到账月份计算提成'};
    }
    assert(receipt.pay_date,'请先补齐原到账日期');
    const net=one(db,'SELECT * FROM net_receipts WHERE id=?',receipt.id),amount=cents(b.amount,'退款金额');
    assert(amount<=net.amount,'退款超过本笔可退余额',409);
    const refund_date=validDate(b.refund_date,'实际退款日期');assert(refund_date>=receipt.pay_date&&refund_date<=today(),'退款日期须在原到账日至今天之间');
    const product=receipt.product_amount;
    assert(product!=null,'请先核对原到账的产品与服务分配');
    const catalogRows=hasCatalog(db,receipt.contract_id)?refundAllocations(db,receipt,amount,b.item_allocations):null;
    if(catalogRows)b.product_amount=catalogRows.filter(i=>i.kind==='标品').reduce((s,i)=>s+i.allocated,0)/100;
    const product_amount=b.product_amount==null||b.product_amount===''?product===0?0:product===receipt.amount?amount:null:cents(b.product_amount,'退款中的产品款',true);
    assert(product_amount!==null&&product_amount<=amount&&product_amount<=net.product_amount&&amount-product_amount<=net.amount-net.product_amount,'请填写有效的退款产品与服务分配');
    const reference_no=text(b.reference_no||'','退款流水号',160,false);
    assert(!reference_no||!one(db,'SELECT id FROM payment_refunds WHERE reference_no=? AND voided_at IS NULL',reference_no),'退款流水号已存在',409);
    const preview=commissionPreview(db,getRules(),{...actor,role:'admin'},receipt.pay_date.slice(0,7),{excludeRefunds:true});
    const snapshot=refundSnapshot(db,receipt,amount,product_amount,preview,null,b.item_allocations);
    // Refunds release receipt allocations. The original plan and bank receipt remain traceable.
    let release=Math.max(0,one(db,'SELECT COALESCE(SUM(amount),0) n FROM payment_plan_links WHERE receipt_id=?',receipt.id).n-(net.amount-amount));
    for(const link of all(db,'SELECT * FROM payment_plan_links WHERE receipt_id=? ORDER BY id DESC',receipt.id)){
      if(!release)break;const subtract=Math.min(release,link.amount);
      if(subtract===link.amount)run(db,'DELETE FROM payment_plan_links WHERE id=?',link.id);
      else run(db,'UPDATE payment_plan_links SET amount=amount-? WHERE id=?',subtract,link.id);
      release-=subtract;
    }
    const id=insert('payment_refunds',{receipt_id:receipt.id,amount,product_amount,refund_date,reference_no,reason,commission_snapshot:JSON.stringify(snapshot),recorded_after_payment_id:one(db,'SELECT MAX(id) n FROM payments').n,created_by:actor.id,created_at:now()});
    if(catalogRows)for(const i of catalogRows)run(db,'INSERT INTO refund_item_allocations VALUES(?,?,?)',id,i.item_id,i.allocated);
    audit(actor,'登记退款','contract',contract.id,{refund_id:id,payment_id:receipt.id,amount,product_amount,refund_date,reason});
    return {id,contract_id:contract.id,message:'退款已登记，净回款、计划余款和退款月提成已更新'};
  }
  if((match=path.match(/^\/api\/refunds\/(\d+)\/void$/))&&method==='POST'){
    assertContractDataAccess(actor);
    const refund=one(db,'SELECT r.*,p.contract_id FROM payment_refunds r JOIN payments p ON p.id=r.receipt_id WHERE r.id=?',Number(match[1]));
    assert(refund&&!refund.voided_at,'退款记录不存在或已作废',404);
    const c=scoped('contracts',refund.contract_id,actor),reason=text(b.reason,'退款纠错原因',1000);
    assert(b.confirmed===true,'请确认作废误录的退款');
    const collected=one(db,'SELECT COALESCE(SUM(amount),0) n FROM net_receipts WHERE contract_id=?',c.id).n;
    assert(collected+refund.amount<=c.amount,'作废退款后净回款超过合同金额，请先核对后续到账',409);
    update('payment_refunds',refund.id,{voided_at:now(),void_reason:reason});
    reconcileReceipt(ctx,c.id,refund.receipt_id);
    audit(actor,'作废误录退款','contract',c.id,{refund_id:refund.id,reason});
    return {id:refund.id,message:'误录退款已作废，原记录与纠错依据已保留'};
  }
  if((match=path.match(/^\/api\/contracts\/(\d+)\/renewal-resolution$/))&&method==='POST'){
    assertContractDataAccess(actor);const c=scoped('contracts',match[1],actor);
    assert(['renewed','declined',''].includes(b.resolution),'续费处理结果无效');
    const note=text(b.reason,'续费处理依据',1000),linked=b.contract_id?scoped('contracts',b.contract_id,actor):null;
    assert(b.resolution!=='renewed'||linked&&linked.customer_id===c.customer_id&&linked.id!==c.id&&!linked.terminated_at,'请选择同客户的有效续费合同');
    update('contracts',c.id,{renewal_resolution:b.resolution,renewal_contract_id:linked?.id||null,renewal_note:note});
    audit(actor,'登记续费处理结果','contract',c.id,{resolution:b.resolution,contract_id:linked?.id,reason:note});
    return {id:c.id,message:'续费处理结果已保存'};
  }
  if((match=path.match(/^\/api\/opportunities\/(\d+)\/followup-opportunity$/))&&method==='POST'){
    const o=scoped('opportunities',match[1],actor);
    assert(o.stage==='赢单','请先登记本次已签署合同');
    const existing=one(db,'SELECT id FROM opportunities WHERE parent_opportunity_id=?',o.id);
    if(existing){scoped('opportunities',existing.id,actor);assert(b.decision!=='no-followup','已有关联后续商机，请先在后续商机中核对采购结果',409);return {id:existing.id,message:'已建立后续商机'};}
    if(b.decision==='no-followup'){
      const reason=text(b.reason,'剩余预估核对说明',1000);
      update('opportunities',o.id,{remainder_resolved_at:now(),remainder_resolution:reason});
      audit(actor,'核对剩余预估无需后续采购','opportunity',o.id,{reason});
      return {id:o.id,message:'已记录实际折让或无需后续采购的依据'};
    }
    const signed=one(db,"SELECT COALESCE(SUM(amount),0) n FROM contracts WHERE opportunity_id=? AND terminated_at IS NULL AND retired_at IS NULL AND lifecycle!='草稿'",o.id).n;
    const amount=cents(b.amount,'后续预计金额');assert(amount>0,'请填写后续采购金额');
    const created=ctx.mutate('/api/opportunities','POST',{customer_id:o.customer_id,owner_id:o.owner_id,name:text(b.name||o.name+' 后续采购','后续商机名称',160),amount:amount/100,product_amount:b.product_amount||0,sale_type:o.sale_type,order_type:o.order_type,stage:'需求',requirement_summary:b.requirement_summary||o.requirement_summary||text(b.reason,'后续采购范围说明',3000),primary_contact_id:o.primary_contact_id,product_ids:JSON.parse(o.catalog_product_ids||'[]'),expected_date:validDate(b.expected_date,'预计签约日'),next_action:text(b.next_action,'下一步动作',500),follow_date:validDate(b.follow_date,'下次跟进日')},actor);
    update('opportunities',created.id,{parent_opportunity_id:o.id,procurement_relation:'continuation'});
    audit(actor,'拆分后续采购商机','opportunity',o.id,{followup_id:created.id,original_estimate:o.initial_amount,signed,remaining:amount});
    return created;
  }
  if(path==='/api/business-tasks'&&method==='POST'){
    assert(['contract','opportunity'].includes(b.entity),'请选择合同或商机');
    const record=scoped(b.entity==='contract'?'contracts':'opportunities',b.entity_id,actor,'follow');
    const assigned=one(db,'SELECT * FROM users WHERE id=? AND active=1 AND business_member=1 AND developer_admin=0',Number(b.assigned_to));
    assert(assigned&&(assigned.role==='admin'||assigned.id===record.owner_id||assigned.id===record.collaborator_pm),'请选择可维护本业务的负责人');
    const at=now(),id=insert('business_tasks',{entity:b.entity,entity_id:record.id,summary:text(b.summary,'处理动作',1000),assigned_to:assigned.id,due_date:validDate(b.due_date,'完成期限'),created_by:actor.id,created_at:at,updated_at:at});
    audit(actor,'安排业务处理动作',b.entity,record.id,{task_id:id,assigned_to:assigned.id,due_date:b.due_date,summary:b.summary});
    return {id,message:'处理动作已安排到负责人工作台'};
  }
  if((match=path.match(/^\/api\/business-tasks\/(\d+)$/))&&method==='PATCH'){
    const task=one(db,'SELECT * FROM business_tasks WHERE id=?',Number(match[1]));assert(task,'任务不存在',404);
    assert(actor.role==='admin'||actor.id===task.assigned_to||actor.id===task.created_by,'无权更新该任务',403);
    scoped(task.entity==='contract'?'contracts':'opportunities',task.entity_id,actor,'follow');
    assert(Number(b.version)===task.version,'任务已变化，请重新打开核对',409);
    assert(['open','done'].includes(b.status),'任务状态无效');
    const result=text(b.result,'处理结果',2000);
    update('business_tasks',task.id,{status:b.status,result,updated_at:now(),version:task.version+1});
    audit(actor,'更新业务处理结果',task.entity,task.entity_id,{task_id:task.id,status:b.status,result});
    return {id:task.id,message:'处理结果已保存'};
  }
}
