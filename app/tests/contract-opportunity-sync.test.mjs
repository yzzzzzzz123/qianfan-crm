import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture,opp,contract} from './helpers/fixture.mjs';
import {all,one,run} from '../server/database.mjs';
import {formContent} from '../public/views.js';
import {contractOpportunityOptions,contractCreatePayload} from '../public/modules/contract-opportunities.js';

const current=(f,id)=>one(f.db,'SELECT * FROM opportunities WHERE id=?',id);
const wins=(f,id)=>one(f.db,"SELECT COUNT(*) n FROM stage_history WHERE opportunity_id=? AND to_stage='赢单'",id).n;
const reports=(f,id)=>one(f.db,'SELECT COUNT(*) n FROM win_report_events WHERE opportunity_id=?',id).n;
async function setup(t,options={}){
  const f=await fixture(t,options),actor=await f.login(2);
  const created=await f.request('/opportunities',{actor,method:'POST',body:opp(1,{name:'合同入口关联商机'})});
  assert.equal(created.status,200,JSON.stringify(created.body));
  const opportunityId=created.body.id;
  const unlinked=async()=>{
    const result=await f.request('/contracts',{actor,method:'POST',body:contract(null,{customer_id:1})});
    assert.equal(result.status,200,JSON.stringify(result.body));return result.body.id;
  };
  return {...f,actor,opportunityId,unlinked};
}

test('合同订单新增表单可明确选择对应商机，直接保存后状态与有效签约一致',async t=>{
  const f=await setup(t),S=(await f.request('/state',{actor:f.actor})).body;
  assert.match(formContent(S,'contract',''),/name="opportunity_id"/);
  const result=await f.request('/contracts',{actor:f.actor,method:'POST',body:contract(f.opportunityId,{customer_id:1})});
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(current(f,f.opportunityId).stage,'赢单');
  const state=(await f.request('/state',{actor:f.actor})).body,o=state.opportunities.find(o=>o.id===f.opportunityId);
  assert.equal(o.signed_summary.count,1);assert.equal(o.signed_summary.amount,o.amount);
  assert.equal(wins(f,o.id),1);assert.equal(reports(f,o.id),1);
});

for(const unified of [false,true])test(`${unified?'统一维护':'基本资料'}补上已签合同的商机关联后自动赢单且重复保存不重复记里程碑`,async t=>{
  const f=await setup(t),id=await f.unlinked(),before=current(f,f.opportunityId);
  assert.equal(before.stage,'线索');assert.equal(wins(f,before.id),0);
  const fields={opportunity_id:before.id},reason='补齐已签合同与原商机的明确关联';
  const path=`/contracts/${id}${unified?'/maintenance':''}`,body=unified?{fields,reason}:{...fields,reason},key=randomUUID();
  const result=await f.request(path,{actor:f.actor,method:'PATCH',body,key});
  assert.equal(result.status,200,JSON.stringify(result.body));
  let saved=current(f,before.id);assert.equal(saved.stage,'赢单');assert.equal(saved.amount,10000000);
  assert.equal(saved.initial_amount,before.initial_amount);assert.equal(saved.follow_date,null);
  assert.equal(wins(f,before.id),1);assert.equal(reports(f,before.id),1);
  const milestones=all(f.db,"SELECT * FROM activities WHERE opportunity_id=? AND source='系统里程碑'",before.id);
  assert.equal(milestones.length,1);
  for(const retryKey of [key,randomUUID()])assert.equal((await f.request(path,{actor:f.actor,method:'PATCH',body,key:retryKey})).status,200);
  assert.equal(wins(f,before.id),1);assert.equal(reports(f,before.id),1);
  assert.deepEqual(all(f.db,"SELECT * FROM activities WHERE opportunity_id=? AND source='系统里程碑'",before.id),milestones);
  assert.equal(current(f,before.id).stage_at,saved.stage_at);
});

test('追加已有合同的关联同步多合同累计，首次赢单快照与阶段时间保持',async t=>{
  const f=await setup(t);
  const first=await f.request('/contracts',{actor:f.actor,method:'POST',body:contract(f.opportunityId)});
  assert.equal(first.status,200,JSON.stringify(first.body));
  const second=await f.unlinked();
  const before=current(f,f.opportunityId),snapshot=one(f.db,'SELECT snapshot FROM win_report_events WHERE opportunity_id=?',before.id).snapshot;
  const result=await f.request(`/contracts/${second}`,{actor:f.actor,method:'PATCH',body:{reason:'补齐另一份已签合同的明确关联',opportunity_id:before.id}});
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(current(f,before.id).amount,20000000);assert.equal(current(f,before.id).stage_at,before.stage_at);
  assert.equal(wins(f,before.id),1);assert.equal(reports(f,before.id),1);
  assert.equal(one(f.db,'SELECT snapshot FROM win_report_events WHERE opportunity_id=?',before.id).snapshot,snapshot);
});

test('新增及补录商机选项限定当前客户与维护权限，追加合同保留明确关联',()=>{
  const S={actor:{id:2,role:'sales'},contracts:[{opportunity_id:1}],opportunities:[
    {id:1,customer_id:10,owner_id:2,name:'当前客户商机',reference:'SJ001',stage:'商务'},
    {id:2,customer_id:11,owner_id:2,name:'其他客户商机',stage:'商务'},
    {id:3,customer_id:10,owner_id:3,name:'其他销售商机',stage:'商务'},
    {id:4,customer_id:10,owner_id:2,name:'输单商机',stage:'输单'},
    {id:5,customer_id:10,owner_id:2,name:'退出商机',stage:'商务',archived_at:'2026-10-01'},
  ]};
  assert.deepEqual(contractOpportunityOptions(S,10).map(([id])=>id),[1]);
  assert.deepEqual(contractOpportunityOptions(S,11).map(([id])=>id),[2]);
  assert.deepEqual(contractOpportunityOptions({...S,actor:{role:'admin'}},10).map(([id])=>id),[1,3]);
  assert.deepEqual(contractOpportunityOptions(S,10,4).map(([id])=>id),[1,4],'保留已有历史关联以便维护其他字段');
  assert.deepEqual(contractCreatePayload(S,{customer_id:'10',opportunity_id:'1'}),{customer_id:'10',opportunity_id:'1',additional:true});
  assert.deepEqual(contractCreatePayload(S,{customer_id:'10',opportunity_id:''}),{customer_id:'10'});
});

test('AI新增关联合同复用自动赢单，预览不提前变更，确认后才记录一次',async t=>{
  let operations=[];
  const aiProvider={configured:true,model:'isolated',prepare:async()=>({summary:'补齐明确的商机关联',questions:[],operations,model:'isolated',usage:{},sources:[]})};
  const f=await setup(t,{aiProvider});
  operations=[{type:'contract',action:'create',ref:'contract_link',source_file:'粘贴内容',evidence:'合同与商机的明确编号',data:contract(f.opportunityId,{customer_id:1})}];
  const received=await f.request('/ai/intake',{actor:f.actor,method:'POST',body:{text:'请补齐这份已签合同的对应商机'}});
  assert.equal(received.status,200,JSON.stringify(received.body));assert.equal(received.body.valid,true);
  assert.equal(current(f,f.opportunityId).stage,'线索');assert.equal(wins(f,f.opportunityId),0);assert.equal(reports(f,f.opportunityId),0);
  const batch=(await f.request('/ai/batches/'+received.body.id,{actor:f.actor})).body;
  const confirmed=await f.request(`/ai/batches/${batch.id}/confirm`,{actor:f.actor,method:'POST',body:{version:batch.version,acknowledged:true}});
  assert.equal(confirmed.status,200,JSON.stringify(confirmed.body));assert.equal(current(f,f.opportunityId).stage,'赢单');
  assert.equal(wins(f,f.opportunityId),1);assert.equal(reports(f,f.opportunityId),1);
});

test('补关联拒绝输单、跨客户与其他销售商机，失败不留下部分合同或赢单记录',async t=>{
  const f=await setup(t),id=await f.unlinked();
  const lost=await f.request('/opportunities',{actor:f.actor,method:'POST',body:opp(1,{name:'已输单关联核验'})});
  assert.equal((await f.request(`/opportunities/${lost.body.id}`,{actor:f.actor,method:'PATCH',body:{stage:'输单',lost_reason:'取消采购'}})).status,200);
  const other=one(f.db,"SELECT id FROM opportunities WHERE owner_id!=2 AND archived_at IS NULL LIMIT 1");
  for(const [opportunityId,status] of [[lost.body.id,409],[other.id,403]]){
    const before=current(f,opportunityId);
    const response=await f.request(`/contracts/${id}`,{actor:f.actor,method:'PATCH',body:{opportunity_id:opportunityId,reason:'验证关联约束'}});
    assert.equal(response.status,status,JSON.stringify(response.body));
    assert.equal(one(f.db,'SELECT opportunity_id FROM contracts WHERE id=?',id).opportunity_id,null);
    assert.deepEqual(current(f,opportunityId),before);
  }
  const cross=await f.request(`/contracts/${id}`,{actor:await f.login(1),method:'PATCH',body:{opportunity_id:other.id,reason:'拒绝跨客户关联'}});
  assert.equal(cross.status,400);assert.equal(one(f.db,'SELECT opportunity_id FROM contracts WHERE id=?',id).opportunity_id,null);
});

for(const lifecycle of ['草稿','终止'])test(`${lifecycle}合同补关联只保留关系，不把商机标为赢单`,async t=>{
  const f=await setup(t),id=await f.unlinked();
  if(lifecycle==='草稿')run(f.db,"UPDATE contracts SET lifecycle='草稿' WHERE id=?",id);
  else run(f.db,"UPDATE contracts SET terminated_at='2026-10-01T00:00:00.000Z',termination_reason='测试终止' WHERE id=?",id);
  const before=current(f,f.opportunityId);
  const response=await f.request(`/contracts/${id}`,{actor:f.actor,method:'PATCH',body:{opportunity_id:before.id,reason:'保留明确的原商机关联'}});
  assert.equal(response.status,200,JSON.stringify(response.body));
  assert.equal(one(f.db,'SELECT opportunity_id FROM contracts WHERE id=?',id).opportunity_id,before.id);
  assert.deepEqual(current(f,before.id),before);assert.equal(wins(f,before.id),0);assert.equal(reports(f,before.id),0);
});

test('合同关联赢单事务失败时，关联、阶段、里程碑和战报一起回滚',async t=>{
  const f=await setup(t),id=await f.unlinked(),before=current(f,f.opportunityId);
  f.db.exec("CREATE TRIGGER reject_contract_link_audit BEFORE INSERT ON audit WHEN NEW.action='更新合同' BEGIN SELECT RAISE(ABORT,'isolated rollback'); END");
  const response=await f.request(`/contracts/${id}`,{actor:f.actor,method:'PATCH',body:{opportunity_id:before.id,reason:'验证整个关联事务回滚'}});
  assert.equal(response.status,500);assert.equal(one(f.db,'SELECT opportunity_id FROM contracts WHERE id=?',id).opportunity_id,null);
  assert.deepEqual(current(f,before.id),before);assert.equal(wins(f,before.id),0);assert.equal(reports(f,before.id),0);
  assert.equal(one(f.db,"SELECT COUNT(*) n FROM activities WHERE opportunity_id=? AND source='系统里程碑'",before.id).n,0);
});
