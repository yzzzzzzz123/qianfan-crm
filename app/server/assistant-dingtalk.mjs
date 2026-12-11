import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {assert,AppError} from './domain.mjs';
import {intakeTypes,fieldNames,intakeItemLabels} from '../public/modules/intake-schema.js';

const money=n=>'¥'+Number(n).toLocaleString('zh-CN',{maximumFractionDigits:2});
export function assistantTaskText(t,base){
 const lines=[`助手任务 #${t.id} · 第${t.version}版`,({queued:'已接收，正在排队整理',processing:'正在整理资料',needs_input:'需要补充资料',ready:'请核对后确认入库',confirmed:'已入库',cancelled:'已取消',failed:'处理未完成',answered:'查询结果'})[t.status]];
 if(t.error)lines.push(t.error);
 if(t.batch){
  lines.push(t.batch.summary);
  for(const [i,o]of t.batch.operations.entries()){
   lines.push(`${i+1}. ${intakeTypes[o.type]||o.type} · ${o.action==='update'?'修改':'新增／登记'}`);
   for(const [k,v]of Object.entries(o.data||{})){
    if(k==='expected_plan'||k==='plan_confirmed'||v===undefined||v===null)continue;
    if(k==='items')for(const row of v)lines.push('明细：'+Object.entries(row).map(([key,value])=>(intakeItemLabels[key]||fieldNames[key]||key)+'：'+value).join(' · '));
    else if(k==='item_allocations')for(const row of v){const m=String(row.item_id).match(/^\$([^:]+):(\d+)$/),name=m?t.batch.operations.find(o=>o.ref===m[1])?.data.items?.[Number(m[2])-1]?.name:null;lines.push(`到账分配：${name||'明细#'+row.item_id} ${money(row.amount)}`);}
    else lines.push(`${fieldNames[k]||({detailed_address:'详细地址',address_note:'到访备注',product_ids:'标准产品',requirement_summary:'需求摘要',primary_contact_id:'主要对接人',commercial_basis:'价格依据',update_plan:'更新当前计划',plan_confirmed:'已核对计划'})[k]||k}：${typeof v==='object'?JSON.stringify(v):v}`);
   }
   if(o.type==='contract'&&o.action==='create')lines.push('保存后按已签署合同登记；有关联商机时同步赢单，签章件可后补。');
  }
  lines.push(...[...new Set([...t.batch.questions,...t.batch.errors.map(e=>e.message)])]);
 }
 if(t.status==='answered'){lines.push(t.result.summary,...(t.result.records||[]).map(r=>r.label+' · '+r.summary));}
 if(t.status==='confirmed')lines.push(...(t.result.result||[]).map(r=>(intakeTypes[r.type]||r.type)+' #'+r.id+' · '+r.message));
 if(t.status==='ready')lines.push(`确认本版请回复：确认 ${t.id}/${t.version}`);
 if(['needs_input','ready','failed'].includes(t.status))lines.push(`补充请回复：补充 ${t.id}/${t.version} 你的补充内容`);
 lines.push(`打开任务：${base}?assistantTask=${t.id}#intake`);return lines.filter(Boolean).join('\n\n');
}
export function createAssistantDingTalk({env=process.env,deployment='local',publicOrigin='',basePath='/',fetcher=fetch,forker=fork}={}){
 const key=env.DINGTALK_CLIENT_ID,secret=env.DINGTALK_CLIENT_SECRET,corp=env.DINGTALK_CORP_ID;
 const configured=!!(key&&secret&&corp);let assistant,child,connection='unconfigured',cached,pendingStart;
 const base=publicOrigin?new URL(basePath,publicOrigin).href:'';
 function error(message,status=502,ambiguous=false){const e=new AppError(message,status);e.ambiguous=ambiguous;return e;}
 async function api(path,body,{ambiguous=false}={}){
  let response;
  try{response=await fetcher('https://api.dingtalk.com'+path,{method:'POST',headers:{'content-type':'application/json',...(path==='/v1.0/oauth2/accessToken'?{}:{'x-acs-dingtalk-access-token':await token()})},body:JSON.stringify(body),signal:AbortSignal.timeout(20000),redirect:'error'});}catch{throw error(ambiguous?'钉钉投递结果未确认，请先核对后处理':'钉钉连接失败，请检查应用配置',502,ambiguous);}
  let result;try{result=await response.json();}catch{throw error('钉钉返回格式无法确认',502,ambiguous);}
  if(!response.ok||result.code&&result.code!=='OK')throw error('钉钉拒绝请求，请核对应用权限、可用范围及消息模板',response.status===429?429:502,ambiguous&&response.status>=500);
  return result;
 }
 async function token(){assert(configured,'钉钉应用凭据未配置',503);if(cached?.until>Date.now())return cached.value;const r=await api('/v1.0/oauth2/accessToken',{appKey:key,appSecret:secret});assert(typeof r.accessToken==='string','钉钉未返回应用凭据',502);cached={value:r.accessToken,until:Date.now()+Math.max(30,Number(r.expireIn||7200)-120)*1000};return cached.value;}
 async function plain(userId,content,config){
  const r=await api('/v1.0/robot/oToMessages/batchSend',{robotCode:config.robot_code||env.CRM_ASSISTANT_ROBOT_CODE||key,userIds:[userId],msgKey:'sampleMarkdown',msgParam:JSON.stringify({title:'千帆销售助手',text:content})},{ambiguous:true});
  assert(!r.invalidStaffIdList?.length&&!r.flowControlledStaffIdList?.length,'消息未被目标成员接纳，请核对应用范围或限流',502);
  if(typeof r.processQueryKey!=='string'||!r.processQueryKey)throw error('钉钉未返回消息投递标识，请核对投递结果',502,true);
  return {accepted:true,messageKey:r.processQueryKey};
 }
 async function send({actor,task,delivery,config}){
  assert(deployment==='production','本地环境禁止真实外发助手消息',403);assert(configured,'请先配置钉钉应用',503);
  if(delivery.kind==='notification')return plain(actor.ding_user_id,delivery.payload.title+'\n\n'+delivery.payload.body+'\n\n'+base+'#'+delivery.payload.route,config);
  const content=assistantTaskText(task,base),template=config.card_template_id||env.CRM_ASSISTANT_CARD_TEMPLATE_ID;
  if(Buffer.byteLength(content,'utf8')>12000)return plain(actor.ding_user_id,`助手任务 #${task.id} · 第${task.version}版\n\n资料较多，请打开CRM查看完整记录、金额、日期和分配后处理，聊天消息不截取关键明细。\n\n${base}?assistantTask=${task.id}#intake`,config);
  if(task.status==='ready'&&template){
   const track=delivery.payload.track_id;
   const r=await api('/v1.0/card/instances/createAndDeliver',{cardTemplateId:template,outTrackId:track,callbackType:'STREAM',userIdType:1,
    cardData:{cardParamMap:{title:'确认CRM录入',summary:task.batch.summary,details:content,status:'ready',task_id:String(task.id),version:String(task.version)}},
    openSpaceId:`dtv1.card//IM_ROBOT.${actor.ding_user_id}`,imRobotOpenSpaceModel:{supportForward:false},imRobotOpenDeliverModel:{spaceType:'IM_ROBOT',robotCode:config.robot_code||env.CRM_ASSISTANT_ROBOT_CODE||key}}, {ambiguous:true});
   const target=r.result?.deliverResults?.find(x=>x.spaceType==='IM_ROBOT'&&x.spaceId===actor.ding_user_id);
   if(r.success!==true||r.result?.outTrackId!==track||target?.success!==true)throw error('确认卡片投放未被核实，请先核对目标会话',502,true);
   return {accepted:true,messageKey:track};
  }
  return plain(actor.ding_user_id,content,config);
 }
 function downloadURL(raw){const u=new URL(raw);assert(u.protocol==='https:'&&!u.username&&!u.password&&(!u.port||u.port==='443')&&['dingtalk.com','aliyuncs.com','alicdn.com'].some(d=>u.hostname===d||u.hostname.endsWith('.'+d)),'附件下载地址未通过核验',422);return u;}
 async function download(code,name){
  const r=await api('/v1.0/robot/messageFiles/download',{robotCode:assistant.config().robot_code||env.CRM_ASSISTANT_ROBOT_CODE||key,downloadCode:code});assert(typeof r.downloadUrl==='string','钉钉未返回附件地址',422);
  let u=downloadURL(r.downloadUrl);
  for(let i=0;i<4;i++){
   const response=await fetcher(u,{signal:AbortSignal.timeout(20000),redirect:'manual'});
   if(response.status>=300&&response.status<400){u=downloadURL(new URL(response.headers.get('location'),u).href);continue;}
   assert(response.ok,'附件读取失败，请重新发送',422);assert(Number(response.headers.get('content-length')||0)<=10*1024*1024,'单个附件不能超过10MB',422);
   const reader=response.body.getReader(),parts=[];let size=0;
   try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>10*1024*1024){await reader.cancel();throw error('附件超过10MB，请拆分发送',422);}parts.push(Buffer.from(r.value));}}finally{reader.releaseLock();}
   return {name,base64:Buffer.concat(parts).toString('base64')};
  }
  throw error('附件下载重定向次数过多，请重新发送',422);
 }
 async function onFrame(frame){
  assert(deployment==='production'&&assistant?.config().channel_enabled,'助手接收未启用',403);
  const body=JSON.parse(frame.data);let response={};
  if(frame.topic==='/v1.0/card/instances/callback'){
   assert(Number(body.userIdType)===1,'卡片回调须使用企业成员userId身份',403);
   const content=typeof body.content==='string'?JSON.parse(body.content):body.content;
   const actions=content?.cardPrivateData?.actionIds;assert(body.type==='actionCallback'&&Array.isArray(actions)&&actions.length===1,'卡片回调格式无效');
   const result=assistant.cardAction({corpId:body.corpId,userId:body.userId,eventId:'card:'+frame.id,outTrackId:body.outTrackId,action:actions[0]});
   response={cardData:{cardParamMap:{status:result.requires_confirmation?'changed':actions[0]==='cancel'?'cancelled':'confirmed'}},cardUpdateOptions:{updateCardDataByKey:true}};
  }else{
   assert(body.conversationType==='1','请与千帆销售助手单独聊天',422);
   const corpId=body.senderCorpId||body.chatbotCorpId;assert(corpId===corp&&(!body.senderCorpId||body.senderCorpId===corp)&&(!body.chatbotCorpId||body.chatbotCorpId===corp),'消息不属于配置的企业',403);assert(typeof body.senderStaffId==='string'&&body.senderStaffId,'发送者企业身份缺失',403);
   assistant.resolveIdentity(corpId,body.senderStaffId);
   let content=body.text?.content||body.content?.recognition||'',media=[];
   if(body.msgtype==='richText')for(const piece of body.content?.richText||[]){if(piece.text)content+='\n'+piece.text;else if(piece.downloadCode)media.push({code:piece.downloadCode,name:'钉钉图片.png'});}
   if(body.msgtype==='file')media.push({code:body.content?.downloadCode,name:body.content?.fileName});
   if(body.msgtype==='picture')media.push({code:body.content?.downloadCode||body.content?.pictureDownloadCode,name:'钉钉图片.png'});
   assert(media.length<=5&&media.every(x=>typeof x.code==='string'&&typeof x.name==='string'),'附件信息不完整或数量过多',422);
   const files=[];for(const m of media)files.push(await download(m.code,m.name));
   assistant.receive({corpId,userId:body.senderStaffId,eventId:body.msgId||frame.id,text:content.trim(),files});
  }
  void assistant.kick().catch(()=>{});return response;
 }
 async function start(){
  if(child||pendingStart||deployment!=='production'||!configured||!assistant?.config().channel_enabled){connection=deployment!=='production'?'local_disabled':!configured?'unconfigured':child?connection:'disabled';return;}
  connection='connecting';child=forker(fileURLToPath(new URL('./assistant-stream-worker.mjs',import.meta.url)),[],{execPath:process.execPath,env:{...process.env,DINGTALK_CLIENT_ID:key,DINGTALK_CLIENT_SECRET:secret},stdio:['ignore','ignore','ignore','ipc']});
  child.on('message',async message=>{
   if(message?.type==='state')connection=message.state;
   if(message?.type==='frame'){
    try{const response=await onFrame(message);child?.send({type:'ack',id:message.id,response});}
    catch(error){
     connection=error.status===403?'identity_rejected':'message_failed';
     try{const body=JSON.parse(message.data),a=assistant.resolveIdentity(body.senderCorpId||body.chatbotCorpId||body.corpId,body.senderStaffId||body.userId);
      assistant.queueNotification(a.id,{businessKey:'receive-error:'+message.id,title:'本次操作未完成',body:error.status&&error.status<500?error.message:'消息或附件暂时未能处理，请打开CRM助手任务核对后重试。',route:'intake'});void assistant.kick().catch(()=>{});
     }catch{}
     child?.send({type:'ack',id:message.id,response:message.topic==='/v1.0/card/instances/callback'?{cardData:{cardParamMap:{status:'changed'}},cardUpdateOptions:{updateCardDataByKey:true}}:{}});
    }
   }
  });
  child.once('error',()=>{connection='connection_failed';child=null;});child.once('exit',()=>{connection='disconnected';child=null;});
 }
 async function stop(){if(!child)return;const current=child;child=null;current.send?.({type:'stop'});current.kill('SIGTERM');connection='disabled';}
 async function sendGroup({config,report,snapshot,members,params}){
  assert(deployment==='production','本地环境禁止真实群推送',403);assert(configured,'服务器钉钉应用尚未配置',503);
  assert(members.length===4&&new Set(members.map(u=>u.ding_user_id)).size===4,'四位销售@身份须唯一');
  const template=snapshot.kind==='morning'?config.morning_template_id:config.evening_template_id;assert(template&&config.conversation_id&&config.robot_code,'群或已发布模板未配置');
  const result=await api('/v1.0/card/instances/createAndDeliver',{cardTemplateId:template,outTrackId:report.out_track_id,openSpaceId:'dtv1.card//IM_GROUP.'+config.conversation_id,cardData:{cardParamMap:params},imGroupOpenSpaceModel:{supportForward:false},imGroupOpenDeliverModel:{robotCode:config.robot_code,atUserIds:Object.fromEntries(members.map(u=>[u.ding_user_id,u.name]))}},{ambiguous:true});
  const target=result.result?.deliverResults?.find(r=>r.spaceType==='IM_GROUP'&&r.spaceId===config.conversation_id);
  if(result.success!==true||result.result?.outTrackId!==report.out_track_id||target?.success!==true)throw error('群卡片回执未核实，请先核对群内消息',502,true);return {accepted:true,messageKey:report.out_track_id};
 }
 return {configured,bind:value=>{assistant=value;},status:()=>connection,send,sendGroup,start,stop,onFrame};
}
