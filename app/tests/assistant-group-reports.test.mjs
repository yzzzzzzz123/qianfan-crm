import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fixture,opp} from './helpers/fixture.mjs';
import {one,all,run,openDatabase} from '../server/database.mjs';
import {isChinaWorkday} from '../server/china-workdays.mjs';
import {migrateGroupReports} from '../server/group-report-schema.mjs';
import {groupSalesNames,groupReportParams} from '../public/modules/group-report-format.js';
import {createAssistantDingTalk} from '../server/assistant-dingtalk.mjs';

async function setup(t,{local=false,sender}={}){
 t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-11T09:16:00+08:00')});const deliveries=[];
 const transport={configured:true,sendGroup:sender|| (async value=>{deliveries.push(structuredClone(value));return {accepted:true,messageKey:value.report.out_track_id};})};
 const f=await fixture(t,{assistantOptions:{transport,groupOptions:{deployment:local?'local':'production'}}}),admin=await f.login(1),sales=await f.login(2),group=f.service.assistant.groupReports;
 const post=async(path,body,actor,method='POST')=>{actor||=await f.login(1);const r=await f.request(path,{actor,method,body});assert.equal(r.status,200,JSON.stringify(r.body));return r.body;};
 run(f.db,"UPDATE users SET name='王德丽' WHERE id=3");const wei=await post('/users',{name:'韦宇宁',username:'report_wei',role:'sales',dingtalk_only:true}),liu=await post('/users',{name:'刘国庆',username:'report_liu',role:'sales',dingtalk_only:true});
 const ids=[wei.id,3,liu.id,2];for(const id of ids)run(f.db,'UPDATE users SET ding_user_id=? WHERE id=?','isolated-staff-'+id,id);
 const config={enabled:!local,conversation_id:'cid-isolated-report',robot_code:'robot-test',morning_template_id:'morning-test',evening_template_id:'evening-test',sales_ids:ids,confirmed:true};
 await post('/assistant/group-config',config,admin,'PATCH');
 return {...f,group,admin,sales,post,ids,config,deliveries,at:date=>t.mock.timers.setTime(Date.parse(date))};
}
test('米粒沿用原企业账号和业绩归属，早晚报均展示王德丽',async t=>{
 const f=await setup(t),id=f.ids[1];
 run(f.db,"UPDATE users SET name='米粒' WHERE id=?",id);
 const actor=one(f.db,'SELECT * FROM users WHERE id=1');
 for(const kind of ['morning','evening']){
  const preview=f.group.preview(actor,kind);
  assert.equal(preview.sample,false);
  assert.equal(preview.snapshot.sales[1].id,id);
  assert.equal(preview.snapshot.sales[1].name,'王德丽');
 }
 f.at('2026-12-11T09:17:00+08:00');await f.group.tick();
 assert.equal(f.deliveries[0].members[1].ding_user_id,'isolated-staff-'+id);
 assert.equal(one(f.db,'SELECT name FROM users WHERE id=?',id).name,'米粒');
});
test('法定日历覆盖节假日与调休上班，未知年份拒绝按普通周一到周五发送',()=>{
 assert.equal(isChinaWorkday('2026-01-01'),false);assert.equal(isChinaWorkday('2026-01-04'),true);assert.equal(isChinaWorkday('2026-09-20'),true);assert.equal(isChinaWorkday('2026-12-12'),false);assert.equal(isChinaWorkday('2027-01-31'),true);assert.equal(isChinaWorkday('2027-02-05'),false);assert.throws(()=>isChinaWorkday('2028-01-03'),/尚未维护/);
});
test('固定四位销售含王德丽，销售不能读群报或配置；本地不能启用真实发送',async t=>{
 const f=await setup(t,{local:true});assert.deepEqual(groupSalesNames,['韦宇宁','王德丽','刘国庆','祝天']);
 assert.equal((await f.request('/assistant/group-config',{actor:f.sales})).status,403);
 assert.equal((await f.request('/assistant/group-reports',{actor:f.sales})).status,403);
 const r=await f.request('/assistant/group-config',{actor:f.admin,method:'PATCH',body:{...f.config,enabled:true}});assert.equal(r.status,409);f.at('2026-12-11T09:17:00+08:00');await f.group.tick();assert.equal(f.deliveries.length,0);
});
test('到点生成一次早报并@全部四位，重复tick不重发，开启前的时点不追发',async t=>{
 const f=await setup(t);f.at('2026-12-11T09:17:00+08:00');await Promise.all([f.group.tick(),f.group.tick()]);await f.group.tick();assert.equal(f.deliveries.length,1);assert.equal(f.deliveries[0].snapshot.kind,'morning');assert.match(f.deliveries[0].params.mentions,/@王德丽/);assert.match(f.deliveries[0].params.body,/不在能知，乃在能行/);assert.equal(one(f.db,'SELECT COUNT(*) n FROM assistant_group_reports').n,1);
});
test('晚报排除续费及计划回款，实际签约目标与绩效均来自CRM',async t=>{
 const f=await setup(t),owner=f.ids[0];const c=await f.post('/customers',{name:'群报核验客户',owner_id:owner});
 await f.post('/opportunities',opp(c.id,{owner_id:owner,name:'独立新增漏斗',amount:70000}));await f.post('/opportunities',opp(c.id,{owner_id:owner,name:'续费排除漏斗',sale_type:'续费',amount:90000}));
 const contract=await f.post('/contracts',{customer_id:c.id,owner_id:owner,name:'群报核验合同',sign_date:'2026-12-11',items:[{name:'产品',kind:'标品',amount:10000,margin:3000}]});
 await f.post('/payments',{contract_id:contract.id,amount:5000,status:'已到账',pay_date:'2026-12-11'});await f.post('/payments',{contract_id:contract.id,amount:5000,status:'待到账',promise_date:'2026-12-12'});await f.post('/targets',{user_id:owner,quarter:'2026Q4',amount:600000});
 const preview=f.group.preview(one(f.db,'SELECT * FROM users WHERE id=1'),'evening'),row=preview.snapshot.sales[0];assert.equal(preview.sample,false);assert.equal(row.customers,1);assert.equal(row.funnel,7000000);assert.equal(row.received,500000);assert.equal(row.target,20000000);assert.equal(row.actual,1000000);assert.equal(row.points,3);assert.equal(one(f.db,'SELECT COUNT(*) n FROM assistant_group_reports').n,0);
});
test('晚间补录与休息日业务在下个工作日报单列，不重复计入当天',async t=>{
 const f=await setup(t),owner=f.ids[0];f.at('2026-12-11T18:12:00+08:00');await f.group.tick();assert.equal(f.deliveries.length,1);
 f.at('2026-12-11T18:30:00+08:00');await f.post('/customers',{name:'晚报之后新增',owner_id:owner});f.at('2026-12-12T10:00:00+08:00');await f.post('/customers',{name:'休息日新增',owner_id:owner});await f.group.tick();assert.equal(f.deliveries.length,1);
 f.at('2026-12-14T18:12:00+08:00');await f.group.tick();const report=f.deliveries.at(-1).snapshot;assert.equal(report.sales[0].customers,0);assert.equal(report.corrections.find(c=>c.id===owner).customers,2);assert.match(f.deliveries.at(-1).params.body,/上期补录／更正/);
});
test('钉钉账号变更后暂停发送，失败与未知回执不假报成功',async t=>{
 const f=await setup(t);run(f.db,"UPDATE users SET ding_user_id='changed-after-verification' WHERE id=?",f.ids[0]);f.at('2026-12-11T09:17:00+08:00');await f.group.tick();assert.equal(f.deliveries.length,0);assert.equal(one(f.db,"SELECT status FROM assistant_group_reports WHERE kind='morning'").status,'blocked');
});
test('不确定的群投递不自动重试，必须核对群内结果',async t=>{
 let calls=0;const f=await setup(t,{sender:async()=>{calls++;throw Object.assign(Error('群结果待核对'),{status:502,ambiguous:true});}});f.at('2026-12-11T09:17:00+08:00');await f.group.tick();await f.group.tick();assert.equal(calls,1);const r=one(f.db,'SELECT * FROM assistant_group_reports');assert.equal(r.status,'unknown');assert.throws(()=>f.group.retry({id:1},r.id,{}),/群内未收到/);
});
test('跨月不会把上月过程积分误报为负向更正，未设本月目标显示待完善',async t=>{
 const f=await setup(t),owner=f.ids[0],c=await f.post('/customers',{name:'跨月客户',owner_id:owner});await f.post('/opportunities',opp(c.id,{owner_id:owner,name:'跨月积分',amount:70000}));const old=f.group.build(f.group.config(),'2026-12-11','evening');
 f.at('2027-01-04T18:12:00+08:00');const current=f.group.build(f.group.config(),'2027-01-04','evening',old);assert.ok(!current.corrections.some(r=>r.points<0));assert.equal(current.sales[0].total,null);assert.match(groupReportParams(current).body,/未设置|待完善/);
});
test('群卡片仅投到已配置群，真实@使用四个企业userId，模板参数完整',async()=>{
 const requests=[],sender=createAssistantDingTalk({deployment:'production',env:{DINGTALK_CLIENT_ID:'app-test',DINGTALK_CLIENT_SECRET:'secret-test',DINGTALK_CORP_ID:'corp-test'},fetcher:async(url,opts)=>{const b=JSON.parse(opts.body);requests.push(b);return String(url).endsWith('accessToken')?Response.json({accessToken:'token-test'}):Response.json({success:true,result:{outTrackId:b.outTrackId,deliverResults:[{spaceType:'IM_GROUP',spaceId:'cid-target',success:true}]}});}});
 await sender.sendGroup({config:{robot_code:'robot',morning_template_id:'t1',evening_template_id:'t2',conversation_id:'cid-target'},report:{out_track_id:'stable-id'},snapshot:{kind:'evening'},members:groupSalesNames.map((name,i)=>({name,ding_user_id:'staff-'+i})),params:{title:'每日销售数据',body:'完整正文',mentions:'四位',date_text:'2026-12-11',footer:'口径'}});const body=requests.at(-1);assert.equal(body.cardTemplateId,'t2');assert.equal(body.openSpaceId,'dtv1.card//IM_GROUP.cid-target');assert.equal(Object.keys(body.imGroupOpenDeliverModel.atUserIds).length,4);assert.equal(body.imGroupOpenDeliverModel.atUserIds['staff-1'],'王德丽');
});
test('schema45升级事务失败不留半表，重试幂等且不修改业务表',()=>{
 const db=openDatabase(':memory:');try{db.exec('DROP TABLE assistant_group_reports;DELETE FROM schema_version WHERE version=45;');const old=all(db,'SELECT * FROM users');db.exec("CREATE TRIGGER fail_group BEFORE INSERT ON schema_version WHEN NEW.version=45 BEGIN SELECT RAISE(ABORT,'forced group migration');END;");assert.throws(()=>migrateGroupReports(db),/forced group/);assert.equal(one(db,"SELECT name FROM sqlite_master WHERE name='assistant_group_reports'"),undefined);db.exec('DROP TRIGGER fail_group');migrateGroupReports(db);migrateGroupReports(db);assert.deepEqual(all(db,'SELECT * FROM users'),old);assert.deepEqual(all(db,'PRAGMA foreign_key_check'),[]);}finally{db.close();}
});
test('两份原生消息模板与完整参数一致，编辑树与编译节点同步，使用王德丽',()=>{
 for(const kind of ['morning','evening']){const t=JSON.parse(fs.readFileSync(new URL('../integrations/dingtalk/group-report-'+kind+'-template.json',import.meta.url))),e=JSON.parse(t.editorData);assert.equal(t.type,'im');assert.equal(t.mode,'card');assert.equal(e.schemaVersion,'3.0.0');assert.deepEqual(e.variableList.map(v=>v.name).sort(),['title','date_text','mentions','body','footer'].sort());assert.equal(typeof t.widgetInfo,'string');assert.match(e.mockData.cardData.mentions,/@王德丽/);assert.doesNotMatch(t.editorData,/王德利/);const visit=node=>{assert.ok(t.widgetInfo.includes(node.id),node.id);for(const c of node.children||[])visit(c);};e.schema.componentsTree.forEach(visit);if(kind==='evening')for(const name of groupSalesNames)assert.ok(e.mockData.cardData.body.includes(name));}
});
