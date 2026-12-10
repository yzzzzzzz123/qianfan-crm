import {
  assert,
  text,
  choice,
  cents,
  validDate,
  STAGES,
  SALE_TYPES,
  ORDER_TYPES,
  now,
  today,
} from "../domain.mjs";
import { all, one } from "../database.mjs";
import {assertOwnershipUnlocked} from './incentives.mjs';
import {opportunityReadiness} from '../../public/modules/opportunity-readiness.js';

function validateReadiness(context,row,body,{creating=false,previous,planOnly=false}={}){
  if(context.legacyOpportunityInput)return;
  const correction=body.data_correction===true;
  if(correction){assert(context.actor.role==='admin','仅管理员可保留待补资料',403);text(body.reason,'资料修正原因',1000);return;}
  const products=body.product_ids??JSON.parse(row.catalog_product_ids||'[]');
  const contact=row.primary_contact_id&&one(context.db,'SELECT id FROM contacts WHERE id=? AND customer_id=? AND archived_at IS NULL',row.primary_contact_id,row.customer_id);
  const missing=opportunityReadiness(planOnly?{...row,stage:row.stage==='搁置'?'搁置':'线索'}:row,{products,contactValid:!!contact,hasQuote:!!one(context.db,'SELECT id FROM quotes WHERE opportunity_id=?',row.id||0)});
  assert(!missing.length,'请补齐'+missing.map(x=>x.label).join('、'));
  if((creating||body.follow_date!==undefined&&body.follow_date!==previous?.follow_date)&&row.follow_date)
    assert(row.follow_date>=today(),'新的跟进／复查日期不能早于今天');
  if((creating||body.expected_date!==undefined&&body.expected_date!==previous?.expected_date)&&row.expected_date&&row.stage==='商务')
    assert(row.expected_date>=today(),'商务商机的预计签约日已过期，请核对新的预计日期');
}
function inlineContact(context,body,customerId){
 if(!String(body.primary_contact_name||'').trim())return null;
 const existing=one(context.db,'SELECT id FROM contacts WHERE customer_id=? AND name=? AND phone=? AND wechat=? AND dingtalk=? AND archived_at IS NULL',customerId,String(body.primary_contact_name).trim(),String(body.primary_contact_phone||'').trim(),String(body.primary_contact_wechat||'').trim(),String(body.primary_contact_dingtalk||'').trim());
 return existing?.id||context.mutate('/api/contacts','POST',{customer_id:customerId,name:body.primary_contact_name,phone:body.primary_contact_phone||'',wechat:body.primary_contact_wechat||'',dingtalk:body.primary_contact_dingtalk||'',role:'使用人',attitude:'中立'},context.actor).id;
}

/** opportunities: unmatched routes return undefined; transaction and idempotency are owned by service.mjs. */
export function handleOpportunities(context) {
  const { path, method, b, actor, db, insert, update, scoped, owner, audit } =
    context;
  let m;
  if((path==='/api/opportunities'&&method==='POST'||/^\/api\/opportunities\/\d+$/.test(path)&&method==='PATCH'))
    assert(Object.keys(b).every(k=>['customer_id','name','owner_id','stage','amount','product_amount','sale_type','order_type','collaborator_pm','next_action','follow_date','expected_date','lost_reason','reason','requirement_summary','primary_contact_id','commercial_basis','data_correction','primary_contact_name','primary_contact_phone','primary_contact_wechat','primary_contact_dingtalk'].includes(k)),'商机资料包含已停用或不支持的字段');
  if (path === "/api/opportunities" && method === "POST") {
    assert(actor.role !== 'pm','协作PM只能维护关联跟进',403);
    const c = scoped("customers", b.customer_id, actor);
    const stage = choice(
      b.stage || "线索",
      STAGES.filter((s) => !["赢单", "输单"].includes(s)),
      "阶段",
    );
    assert(actor.role!=='admin'||b.owner_id||c.owner_id,'请选择商机负责人');
    const owner_id = owner(b.owner_id || c.owner_id, actor);
    const prefix = 'SJ' + today().slice(0,7).replace('-','');
    const existingRefs=all(db,"SELECT reference FROM opportunities WHERE reference LIKE ?",prefix+'%');
    const seq=Math.max(0,...existingRefs.map(o=>Number(o.reference.slice(prefix.length))||0))+1;
    assert(seq<=999,'本月商机编号已达到三位流水上限');
    const amount=cents(b.amount,'预计商机金额',true);
    const productAmount=cents(b.product_amount,'预计产品金额',true);
    assert(productAmount<=amount,'预计产品金额不能超过预计商机金额');
    const pm=b.collaborator_pm?Number(b.collaborator_pm):null;
    assert(!pm||one(db,"SELECT id FROM users WHERE id=? AND role='pm' AND active=1 AND business_member=1 AND developer_admin=0",pm),'协作PM无效');
    const row = {
      name: text(b.name, "商机名称", 160),
      customer_id: c.id,
      owner_id,
      stage,
      amount,
      product_amount: productAmount,
      sale_type: choice(b.sale_type,SALE_TYPES,'销售分类'),
      order_type: b.order_type?choice(b.order_type,ORDER_TYPES,'订单类型'):null,
      initial_amount: amount,
      reference: prefix + String(seq).padStart(3,'0'),
      collaborator_pm: pm,
      next_action: text(b.next_action||'', "下一步动作", 500,false),
      follow_date: validDate(b.follow_date, "下次跟进日期",true),
      expected_date: validDate(b.expected_date, "预计到单日期", true),
      requirement_summary:text(b.requirement_summary||'','需求摘要',3000,false),
      primary_contact_id:inlineContact(context,b,c.id)||(b.primary_contact_id?Number(b.primary_contact_id):null),
      commercial_basis:text(b.commercial_basis||'','价格沟通依据',2000,false),
      workflow_revision:context.legacyOpportunityInput?0:1,
      stage_at: now(),
      created_at: now(),
      updated_at: now(),
    };
    if(row.primary_contact_id)assert(one(db,'SELECT id FROM contacts WHERE id=? AND customer_id=? AND archived_at IS NULL',row.primary_contact_id,c.id),'请选择该客户在用的联系人');
    if(stage==='搁置')text(b.reason,'搁置原因',1000);
    validateReadiness(context,row,{...b,product_ids:context.opportunityProductIds},{creating:true});
    const id=insert('opportunities',row);
    insert('stage_history',{opportunity_id:id,from_stage:null,to_stage:stage,at:now()});
    audit(actor, "创建商机", "opportunity", id, { name: b.name,owner_id });
    return { id, message: "商机已创建" };
  }
  if ((m = path.match(/^\/api\/opportunities\/(\d+)$/)) && method === "PATCH") {
    const o = scoped("opportunities", m[1], actor);
    const row = { updated_at: now() };
    for(const key of ['requirement_summary','commercial_basis'])if(b[key]!==undefined)row[key]=text(b[key]||'',key==='requirement_summary'?'需求摘要':'价格沟通依据',key==='requirement_summary'?3000:2000,false);
    if(b.primary_contact_id!==undefined)row.primary_contact_id=b.primary_contact_id?Number(b.primary_contact_id):null;
    if(b.customer_id!==undefined&&Number(b.customer_id)!==o.customer_id){
      assert(!one(db,'SELECT id FROM contracts WHERE retired_at IS NULL AND opportunity_id=?',o.id),'已有关联合同，不能改换商机客户',409);
      row.customer_id=scoped('customers',b.customer_id,actor).id;
      row.primary_contact_id=null;
    }
    if (b.stage !== undefined) {
      const stage = choice(b.stage, STAGES, "阶段");
      assert(
        stage !== "赢单" || o.stage === "赢单",
        "请先登记已签署合同，保存后自动赢单；签章附件可后补",
      );
      if (stage !== o.stage) {
        assert(
          !["赢单", "输单"].includes(o.stage),
          "已结束商机不能直接重新推进",
        );
        const flow=['线索','需求','方案','商务'],from=flow.indexOf(o.stage),to=flow.indexOf(stage);
        if(!context.legacyOpportunityInput&&stage!=='输单')
          text(b.reason,'本次进展／调整依据',1000);
        else if(stage==='搁置'||from>=0&&to>=0&&to!==from+1)
          text(b.reason,'跨级、回退或搁置原因',1000);
        row.stage = stage;
        row.stage_at = now();
        insert('stage_history',{opportunity_id:o.id,from_stage:o.stage,to_stage:stage,at:now()});
        insert("activities", {
          opportunity_id: o.id,
          user_id: actor.id,
          source: "系统里程碑",
          activity_type: "系统",
          summary: `阶段由「${o.stage}」调整为「${stage}」`,
          action: "",
          activity_date: today(),
          created_at: now(),
        });
      }
    }
    if (row.stage === "输单" || b.lost_reason !== undefined) {
      assert((row.stage || o.stage) === "输单", "仅输单商机可填写流失原因，请先确认商机阶段");
      row.lost_reason = text(b.lost_reason, "流失原因", 1000);
    }
    if (b.owner_id !== undefined && Number(b.owner_id)!==o.owner_id) {
      assert(actor.role==='admin','商机归属仅管理者可调整',403);
      text(b.reason,'归属调整原因',500);row.owner_id=owner(b.owner_id,actor);
      for(const contract of all(db,'SELECT id,owner_id FROM contracts WHERE retired_at IS NULL AND opportunity_id=?',o.id)){
        assertOwnershipUnlocked(db,contract.id);
        update('contracts',contract.id,{owner_id:row.owner_id});
        audit(actor,'随商机移交合同归属','contract',contract.id,{opportunity_id:o.id,before:contract.owner_id,after:row.owner_id,reason:b.reason});
      }
    }
    if(b.collaborator_pm!==undefined) {assert(actor.role==='admin','协作人仅管理者可调整',403);const pm=Number(b.collaborator_pm)||null;assert(!pm||one(db,"SELECT id FROM users WHERE id=? AND role='pm' AND active=1 AND business_member=1 AND developer_admin=0",pm),'协作PM无效');row.collaborator_pm=pm;}
    if (b.amount !== undefined) {
      assert(o.stage !== "赢单", "已赢单金额请在合同台账处理");
      row.amount = cents(b.amount, "预计商机金额", true);
    }
    if(b.product_amount!==undefined)row.product_amount=cents(b.product_amount,'预计产品金额',true);
    const productAmount=row.product_amount===undefined?o.product_amount:row.product_amount;
    assert(productAmount===null||productAmount<=(row.amount??o.amount),'预计产品金额不能超过预计商机金额');
    if(b.sale_type!==undefined){row.sale_type=choice(b.sale_type,SALE_TYPES,'销售分类');if(row.sale_type!==o.sale_type&&!context.legacyOpportunityInput)text(b.reason,'销售类型修正原因',1000);}
    if(b.order_type!==undefined)row.order_type=choice(b.order_type,ORDER_TYPES,'订单类型');
    for (const k of ["name", "next_action"])
      if (b[k] !== undefined)
        row[k] = text(b[k], k === "name" ? "商机名称" : "下一步动作", 500,k==='name');
    for (const k of ["follow_date", "expected_date"])
      if (b[k] !== undefined) row[k] = validDate(b[k], "日期", true);
    if(row.expected_date!==undefined&&row.expected_date!==o.expected_date&&!context.legacyOpportunityInput)text(b.reason,'预计签约日期调整依据',1000);
    const merged={...o,...row};
    const newContact=inlineContact(context,b,merged.customer_id);if(newContact)row.primary_contact_id=merged.primary_contact_id=newContact;
    if(merged.primary_contact_id&&(b.primary_contact_id!==undefined||row.customer_id))assert(one(db,'SELECT id FROM contacts WHERE id=? AND customer_id=? AND archived_at IS NULL',merged.primary_contact_id,merged.customer_id),'请选择该客户在用的联系人');
    const staged=row.stage!==undefined&&row.stage!==o.stage;
    const planChanged=['next_action','follow_date'].some(k=>Object.hasOwn(row,k)&&row[k]!==o[k]);
    if(staged||planChanged||o.workflow_revision===1&&(context.opportunityProductIds!==undefined||['amount','expected_date','order_type','primary_contact_id','requirement_summary','commercial_basis'].some(k=>Object.hasOwn(b,k))))
      validateReadiness(context,merged,{...b,product_ids:context.opportunityProductIds},{previous:o,planOnly:!staged&&o.workflow_revision===0});
    update("opportunities", o.id, row);
    audit(actor, "更新商机", "opportunity", o.id, {
      fields: Object.keys(row),
      reason: b.reason || "",
      before:Object.fromEntries(Object.keys(row).map(key=>[key,o[key]])),
      after:row,
      ...(row.lost_reason !== undefined ? { lost_reason: { before: o.lost_reason || "", after: row.lost_reason } } : {}),
    });
    return { id: o.id, message: "商机已更新" };
  }
}
