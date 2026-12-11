import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './helpers/fixture.mjs';
import {one,all,run,openDatabase} from '../server/database.mjs';
import {createAssistantDingTalk,assistantTaskText} from '../server/assistant-dingtalk.mjs';
import {migrateSalesAssistant} from '../server/assistant-schema.mjs';
import {serverEnvironment} from '../server/server-config.mjs';

const env={DINGTALK_CLIENT_ID:'test-app',DINGTALK_CLIENT_SECRET:'isolated-test-secret',DINGTALK_CORP_ID:'test-corp',CRM_ASSISTANT_ENABLED:'true'};
const ai={configured:true,model:'isolated',async prepare(){return {summary:'核对客户',questions:[],operations:[{type:'customer',action:'create',ref:'c',data:{name:'钉钉隔离核验企业'}}],model:'isolated',usage:{}};}};
async function setup(t,{transport,provider=ai,deployment='production'}={}){
 const f=await fixture(t,{aiProvider:provider,assistantOptions:{deployment,env,transport:transport||{configured:true,status:()=> 'test',send:async()=>({accepted:true,messageKey:'test-message'})}}});
 run(f.db,"UPDATE users SET ding_user_id='staff-2' WHERE id=2");run(f.db,"UPDATE users SET ding_user_id='staff-3' WHERE id=3");
 return {...f,assistant:f.service.assistant,actor:one(f.db,'SELECT * FROM users WHERE id=2')};
}
const incoming=(text,eventId='event-1',more={})=>({corpId:'test-corp',userId:'staff-2',eventId,text,...more});
const frame=(body,id='stream-1')=>({id,topic:'/v1.0/im/bot/messages/get',data:JSON.stringify({conversationType:'1',senderCorpId:'test-corp',chatbotCorpId:'test-corp',senderStaffId:'staff-2',msgId:id,msgtype:'text',text:{content:'新任务：登记客户'},...body})});

test('钉钉重复消息、自然补充、旧版确认与卡片身份均受约束',async t=>{
 const f=await setup(t),a=f.assistant,first=a.receive(incoming('新增一个客户'));
 assert.equal(a.receive(incoming('新增一个客户')).id,first.id);await a.kick();
 assert.equal(one(f.db,'SELECT COUNT(*) n FROM assistant_tasks').n,1);
 const old=a.detail(f.actor,first.id);assert.equal(old.status,'ready');
 assert.equal(a.receive(incoming('好的','ambiguous')).confirmation_required,true);
 const reply=a.receive(incoming('地址是深圳测试路2号','supplement'));assert.equal(reply.id,first.id);
 a.receive(incoming('地址是深圳测试路2号','supplement'));assert.equal(one(f.db,"SELECT COUNT(*) n FROM assistant_messages WHERE task_id=? AND role='user'",first.id).n,2);
 assert.throws(()=>a.receive(incoming(`确认 ${first.id}/${old.version}`,'stale')),/变化|补齐/);await a.kick();
 const fresh=a.detail(f.actor,first.id),d=all(f.db,"SELECT * FROM assistant_deliveries WHERE task_id=? AND status='succeeded' ORDER BY id DESC",first.id)[0],track=JSON.parse(d.payload).track_id;
 assert.throws(()=>a.cardAction({corpId:'test-corp',userId:'staff-3',eventId:'wrong-user',outTrackId:track,action:'confirm'}),/无权|不存在/);
 assert.throws(()=>a.receive(incoming('新增客户','wrong-corp',{corpId:'other'})),/身份无效/);
 a.cardAction({corpId:'test-corp',userId:'staff-2',eventId:'click-confirm',outTrackId:track,action:'confirm'});
 assert.equal(a.detail(f.actor,fresh.id).status,'confirmed');assert.equal(one(f.db,'SELECT COUNT(*) n FROM customers WHERE name=?','钉钉隔离核验企业').n,1);
 a.cardAction({corpId:'test-corp',userId:'staff-2',eventId:'click-confirm',outTrackId:track,action:'confirm'});assert.equal(one(f.db,'SELECT COUNT(*) n FROM customers WHERE name=?','钉钉隔离核验企业').n,1);
});
test('多个未完成任务要求明确选择；本地绝不接收或外发',async t=>{
 const f=await setup(t);f.assistant.receive(incoming('新任务：客户甲'));f.assistant.receive(incoming('新任务：客户乙','e2'));
 assert.equal(f.assistant.receive(incoming('补充信息','e3')).selection_required,true);assert.equal(one(f.db,'SELECT COUNT(*) n FROM assistant_tasks').n,2);
 let calls=0;const local=await setup(t,{deployment:'local',transport:{configured:true,send:async()=>calls++}});
 assert.throws(()=>local.assistant.receive(incoming('测试')),/未启用/);local.assistant.queueNotification(2,{businessKey:'daily-test',title:'待定义',body:'隔离验证',route:'intake'});await local.assistant.kick();assert.equal(calls,0);
});
test('过期通知取消、超时不盲目重发，中断投递转为需核对',async t=>{
 let calls=0;const transport={configured:true,send:async()=>{calls++;throw Object.assign(Error('结果未知'),{status:502,ambiguous:true});}},f=await setup(t,{transport});
 const r=f.assistant.receive(incoming('新任务：登记客户'));await f.assistant.kick();
 assert.equal(calls,1);const rows=all(f.db,'SELECT * FROM assistant_deliveries WHERE task_id=? ORDER BY id',r.id);assert.equal(rows[0].status,'cancelled');assert.equal(rows.at(-1).status,'unknown');
 await f.assistant.kick();assert.equal(calls,1);
 f.assistant.queueNotification(2,{businessKey:'restart',title:'测试',body:'原投递需要核对',route:'intake'});
 run(f.db,"UPDATE assistant_deliveries SET status='sending',updated_at='2020-01-01T00:00:00.000Z' WHERE business_key LIKE '%restart'");await f.assistant.kick();assert.equal(one(f.db,"SELECT status FROM assistant_deliveries WHERE business_key LIKE '%restart'").status,'unknown');assert.equal(calls,1);
});
test('投递API只向映射的企业成员发送，卡片使用单聊场域与Stream回调',async()=>{
 const requests=[],fetcher=async(url,opts)=>{const b=JSON.parse(opts.body);requests.push({url,b});if(url.endsWith('/accessToken'))return Response.json({accessToken:'isolated-token',expireIn:7200});if(url.includes('createAndDeliver'))return Response.json({success:true,result:{outTrackId:b.outTrackId,deliverResults:[{spaceType:'IM_ROBOT',spaceId:'staff-2',success:true}]}});return Response.json({processQueryKey:'accepted-key'});};
 const transport=createAssistantDingTalk({env,deployment:'production',publicOrigin:'https://crm.example',basePath:'/qf-crm/',fetcher});
 const task={id:12,version:3,status:'ready',batch:{summary:'客户核对',operations:[],questions:[],errors:[]}},delivery={kind:'task',payload:{track_id:'track-12'}};
 const result=await transport.send({actor:{ding_user_id:'staff-2'},task,delivery,config:{card_template_id:'published-template'}});assert.equal(result.accepted,true);const body=requests.at(-1).b;assert.equal(body.openSpaceId,'dtv1.card//IM_ROBOT.staff-2');assert.equal(body.imRobotOpenDeliverModel.spaceType,'IM_ROBOT');assert.equal(body.callbackType,'STREAM');assert.equal(body.userIdType,1);assert.match(body.cardData.cardParamMap.details,/确认 12\/3/);
 assert.match(assistantTaskText(task,'https://crm.example/qf-crm/'),/https:\/\/crm.example\/qf-crm\/\?assistantTask=12#intake/);
 await transport.send({actor:{ding_user_id:'staff-2'},delivery:{kind:'notification',payload:{title:'测试',body:'明确业务通知',route:'commissions'}},config:{}});assert.deepEqual(requests.at(-1).b.userIds,['staff-2']);assert.equal(requests.filter(r=>r.url.endsWith('/accessToken')).length,1);
 await transport.send({actor:{ding_user_id:'staff-2'},task:{...task,batch:{...task.batch,summary:'完整核对'.repeat(5000)}},delivery,config:{card_template_id:'published-template'}});const longMessage=JSON.parse(requests.at(-1).b.msgParam).text;assert.match(longMessage,/查看完整记录/);assert.doesNotMatch(longMessage,/确认 12\/3/);
 const local=createAssistantDingTalk({env,deployment:'local',fetcher});await assert.rejects(local.send({}),/本地环境禁止/);
});
test('附件先验证企业成员，再下载受信域名；返回重定向也再次验证',async t=>{
 const requests=[],fetcher=async(url,opts)=>{const raw=String(url);requests.push(raw);if(raw.endsWith('/accessToken'))return Response.json({accessToken:'x'});if(raw.includes('messageFiles/download'))return Response.json({downloadUrl:'https://media.dingtalk.com/isolated.txt'});if(raw==='https://media.dingtalk.com/isolated.txt')return new Response('核验附件原文');throw Error('unexpected fetch');};
 const transport=createAssistantDingTalk({env,deployment:'production',fetcher}),f=await setup(t,{transport});transport.bind(f.assistant);
 await assert.rejects(transport.onFrame({id:'bad-card',topic:'/v1.0/card/instances/callback',data:JSON.stringify({userIdType:2})}),/企业成员userId/);assert.equal(requests.length,0);
 await assert.rejects(transport.onFrame(frame({senderStaffId:'unbound',msgtype:'file',content:{downloadCode:'x',fileName:'核验.txt'}})),/尚未唯一绑定/);assert.equal(requests.length,0);
 await transport.onFrame(frame({msgtype:'file',text:undefined,content:{downloadCode:'x',fileName:'核验.txt'}}));await f.assistant.kick();
 const files=JSON.parse(one(f.db,"SELECT files FROM assistant_messages WHERE role='user'").files);assert.equal(files[0].name,'核验.txt');assert.equal(Buffer.from(files[0].base64,'base64').toString(),'核验附件原文');
 const evil=createAssistantDingTalk({env,deployment:'production',fetcher:async(url)=>String(url).endsWith('/accessToken')?Response.json({accessToken:'x'}):String(url).includes('messageFiles/download')?Response.json({downloadUrl:'https://media.dingtalk.com/a'}):new Response(null,{status:302,headers:{location:'http://127.0.0.1/private'}})});evil.bind(f.assistant);
 await assert.rejects(evil.onFrame(frame({msgtype:'picture',content:{downloadCode:'x'}},'evil-redirect')),/下载地址未通过/);
});
test('模型处理期间成员停用不生成业务草稿，角色身份重新核验',async t=>{
 let finish;const provider={configured:true,prepare:()=>new Promise(r=>finish=r)},f=await setup(t,{provider});const r=f.assistant.create(f.actor,{text:'新客户'});const pending=f.assistant.kick();run(f.db,'UPDATE users SET active=0 WHERE id=2');finish(await ai.prepare());await pending;
 assert.equal(one(f.db,'SELECT status FROM assistant_tasks WHERE id=?',r.id).status,'failed');assert.equal(one(f.db,'SELECT COUNT(*) n FROM ai_import_batches WHERE assistant_task_id=?',r.id).n,0);
});
test('schema44失败整体回滚，重试幂等，历史业务与旧草稿协议不被改写',()=>{
 const db=openDatabase(':memory:');try{
  const before=all(db,'SELECT * FROM users');db.exec('DROP TABLE assistant_group_reports;DELETE FROM schema_version WHERE version=45;ALTER TABLE ai_import_batches DROP COLUMN assistant_task_id; ALTER TABLE ai_import_batches DROP COLUMN protocol_version; DROP TABLE assistant_deliveries; DROP TABLE assistant_events; DROP TABLE assistant_jobs; DROP TABLE assistant_messages; DROP TABLE assistant_tasks; DELETE FROM schema_version WHERE version=44;');
  db.exec("CREATE TRIGGER fail_assistant BEFORE INSERT ON schema_version WHEN NEW.version=44 BEGIN SELECT RAISE(ABORT,'forced assistant migration failure'); END");assert.throws(()=>migrateSalesAssistant(db),/forced assistant/);assert.equal(one(db,"SELECT name FROM sqlite_master WHERE name='assistant_tasks'"),undefined);assert.ok(!all(db,'PRAGMA table_info(ai_import_batches)').some(c=>c.name==='protocol_version'));
  db.exec('DROP TRIGGER fail_assistant');migrateSalesAssistant(db);migrateSalesAssistant(db);assert.equal(one(db,'SELECT max(version) n FROM schema_version').n,44);assert.deepEqual(all(db,'SELECT * FROM users'),before);assert.deepEqual(all(db,'PRAGMA foreign_key_check'),[]);
 }finally{db.close();}
});
test('服务器原有配置兼容，助手显式启用和可选模板映射独立',()=>{
 const config={origin:'https://crm.example',dbPath:'/srv/qianfan-crm/data/crm.sqlite',developerSwitch:false,dingtalk:{clientId:'test-app',clientSecret:'test-secret',corpId:'test-corp'}};
 assert.equal(serverEnvironment(config).CRM_ASSISTANT_ENABLED,'false');const value=serverEnvironment({...config,salesAssistant:{enabled:true,robotCode:'robot-1',cardTemplateId:'template-1'}});assert.equal(value.CRM_ASSISTANT_ENABLED,'true');assert.equal(value.CRM_ASSISTANT_ROBOT_CODE,'robot-1');assert.equal(value.CRM_ASSISTANT_CARD_TEMPLATE_ID,'template-1');assert.throws(()=>serverEnvironment({...config,salesAssistant:{enabled:'true'}}),/助手开关/);
});
