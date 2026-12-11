import {assert} from '../domain.mjs';
export function readAssistant(assistant,path,params,actor){
 if(!path.startsWith('/api/assistant'))return;
 if(path==='/api/assistant/group-config')return {body:assistant.groupReports.describe(actor)};
 if(path==='/api/assistant/group-preview')return {body:assistant.groupReports.preview(actor,params.get('kind')||'evening')};
 if(path==='/api/assistant/group-reports')return {body:assistant.groupReports.list(actor)};
 const group=path.match(/^\/api\/assistant\/group-reports\/(\d+)$/);if(group)return {body:assistant.groupReports.detail(actor,group[1])};
 if(path==='/api/assistant/tasks'){
  assert([...params.keys()].every(k=>['scope','status'].includes(k)),'任务筛选参数无效');return {body:assistant.list(actor,Object.fromEntries(params))};
 }
 const match=path.match(/^\/api\/assistant\/tasks\/(\d+)$/);
 if(match)return {body:assistant.detail(actor,match[1])};
 if(path==='/api/assistant/config')return {body:assistant.describe(actor)};
 if(path==='/api/assistant/deliveries')return {body:{deliveries:assistant.deliveryLog(actor)}};
}
export function handleAssistant(ctx,assistant){
 const {path,method,b,actor}=ctx;if(!path.startsWith('/api/assistant/'))return;
 if(path==='/api/assistant/group-config'&&method==='PATCH')return assistant.groupReports.configure(actor,b);
 const group=path.match(/^\/api\/assistant\/group-reports\/(\d+)\/retry$/);if(group&&method==='POST')return assistant.groupReports.retry(actor,group[1],b);
 if(path==='/api/assistant/tasks'&&method==='POST')return assistant.create(actor,b);
 if(path==='/api/assistant/config'&&method==='PATCH')return assistant.configure(actor,b);
 const m=path.match(/^\/api\/assistant\/tasks\/(\d+)\/(reply|confirm|cancel)$/);
 if(!m||method!=='POST')return;
 if(m[2]==='reply')return assistant.reply(actor,m[1],b);
 assert(Object.keys(b).every(k=>['version','acknowledged'].includes(k))&&Number.isSafeInteger(b.version),'任务确认参数无效');
 if(m[2]==='confirm')assert(b.acknowledged===true,'请明确核对当前草稿并确认入库');
 return m[2]==='confirm'?assistant.confirm(actor,m[1],b.version):assistant.cancel(actor,m[1],b.version);
}
