import {minutesSummarySources,minutesActivityStatus} from './minutes/followup.mjs';
import {all,one,run} from '../database.mjs';import {assert,text,now} from '../domain.mjs';import {createMapProvider} from '../sales-map-provider.mjs';
const access=actor=>assert(['admin','sales'].includes(actor.role),'当前角色无权查看销售地图',403);
export function createSalesMap({db,scoped,audit,...options}){
 const provider=createMapProvider(options);
 const locationFor=(c,rows)=>{const p=rows.find(p=>p.customer_id===c.id);if(!c.detailed_address)return {state:'missing'};if(!p||p.state!=='confirmed'||p.matched_address!==c.detailed_address)return {state:'needs_review'};return {state:'confirmed',longitude:p.longitude,latitude:p.latitude,coordinate_type:p.coordinate_type,source:p.source,poi_name:p.poi_name,precision:p.precision,verified_at:p.verified_at};};
 function decorate(customers){const rows=all(db,'SELECT * FROM customer_locations');return customers.map(c=>c.shared?c:{...c,map_location:locationFor(c,rows)});}
 function list(actor,params){
  access(actor);const scope=params.get('scope')||'mine';assert(['mine','team'].includes(scope),'客户范围无效');assert(actor.role==='admin'||scope==='mine','仅管理员可查看团队客户地图',403);
  const requested=params.get('owner_id'),owner=scope==='mine'?actor.id:requested?Number(requested):null;
  assert(!requested||Number.isSafeInteger(Number(requested))&&Number(requested)>0,'负责人无效');assert(actor.role==='admin'||!requested||Number(requested)===actor.id,'无权查看其他销售的客户位置',403);
  const clients=all(db,`SELECT c.*,u.name owner_name FROM customers c LEFT JOIN users u ON u.id=c.owner_id ${owner?'WHERE c.owner_id=?':''} ORDER BY c.name`,...(owner?[owner]:[])),locations=all(db,'SELECT * FROM customer_locations'),contacts=all(db,'SELECT * FROM contacts WHERE archived_at IS NULL ORDER BY CASE role WHEN \'决策人\' THEN 0 ELSE 1 END,id');
  const opps=all(db,"SELECT id,customer_id,name,stage,owner_id,follow_date,next_action FROM opportunities WHERE archived_at IS NULL").filter(o=>actor.role==='admin'||o.owner_id===actor.id),stored=all(db,"SELECT a.* FROM activities a WHERE a.activity_type NOT IN('系统','系统里程碑') AND (a.event_managed=0 OR EXISTS(SELECT 1 FROM activity_events e WHERE e.activity_id=a.id AND e.voided_at IS NULL)) ORDER BY a.activity_date DESC"),summarySources=minutesSummarySources(db),activities=stored.filter(a=>!a.minutes_record_id||!minutesActivityStatus(a,summarySources.get(a.minutes_record_id)).source_withdrawn);
  const cooperating=new Set(all(db,"SELECT DISTINCT customer_id FROM contracts WHERE retired_at IS NULL AND terminated_at IS NULL AND lifecycle!='草稿'").map(c=>c.customer_id));
  return {service:provider.describe(actor.role==='admin'),scope,customers:clients.map(c=>{const own=opps.filter(o=>o.customer_id===c.id),active=own.filter(o=>!['赢单','输单','搁置'].includes(o.stage)),contact=contacts.find(p=>p.customer_id===c.id),recent=activities.find(a=>own.some(o=>o.id===a.opportunity_id)),next=active.filter(o=>o.follow_date).sort((a,b)=>a.follow_date.localeCompare(b.follow_date))[0]||active[0];return {id:c.id,name:c.name,short_name:c.short_name,region:c.region,industry:c.industry,manual_level:c.manual_level,owner_id:c.owner_id,owner_name:c.owner_name||'未分配',management_status:['流失','冻结'].includes(c.status)?c.status:'正常',relationship_status:cooperating.has(c.id)?'已合作':'未合作',detailed_address:c.detailed_address,address_note:c.address_note,version:c.version,location:locationFor(c,locations),contact:contact?{name:contact.name,title:contact.title,phone:contact.phone}:null,opportunities:active,last_interaction:recent?.activity_date||null,follow_date:next?.follow_date||null,next_action:next?.next_action||''}})};
 }
 function saveLocation(actor,id,value){
  access(actor);const c=scoped('customers',id,actor);assert(c.detailed_address,'请先填写详细地址');let supplied=value;if(typeof value==='string'){try{supplied=JSON.parse(value)}catch{assert(false,'地图位置格式无效')}}
  assert(supplied&&typeof supplied==='object'&&!Array.isArray(supplied),'请选择地图位置');let point,source;
  if(supplied.selection_token){point=provider.verified(supplied.selection_token,actor);assert(point.address===c.detailed_address,'详细地址已变化，请重新搜索并选择地点',409);source='amap';}
  else{assert(supplied.source==='manual','请通过地点搜索或地图点选核对位置');point=supplied;source='manual';assert(supplied.address===c.detailed_address,'详细地址已变化，请重新点选核对位置',409);}
  const lng=point.longitude,lat=point.latitude;assert(typeof lng==='number'&&typeof lat==='number'&&Number.isFinite(lng)&&lng>=-180&&lng<=180&&Number.isFinite(lat)&&lat>=-90&&lat<=90,'地图位置超出有效经纬度范围');
  const before=one(db,'SELECT * FROM customer_locations WHERE customer_id=?',c.id);
  run(db,`INSERT INTO customer_locations(customer_id,matched_address,longitude,latitude,coordinate_type,source,poi_name,poi_id,precision,verified_by,verified_at,state) VALUES(?,?,?,?,'gcj02',?,?,?,?,?,?,'confirmed') ON CONFLICT(customer_id) DO UPDATE SET matched_address=excluded.matched_address,longitude=excluded.longitude,latitude=excluded.latitude,source=excluded.source,poi_name=excluded.poi_name,poi_id=excluded.poi_id,precision=excluded.precision,verified_by=excluded.verified_by,verified_at=excluded.verified_at,state='confirmed'`,c.id,c.detailed_address,lng,lat,source,text(point.poi_name||'','地点名称',200,false),text(point.poi_id||'','地点编号',100,false),source==='manual'?'地图点选':point.precision,actor.id,now());
  audit(actor,'核对客户地图位置','customer',c.id,{before,after:{detailed_address:c.detailed_address,longitude:lng,latitude:lat,source}});
 }
 async function read(path,params,actor){
  if(!path.startsWith('/api/sales-map'))return;access(actor);
  if(path==='/api/sales-map')return {body:list(actor,params)};
  if(path==='/api/sales-map/config'){assert(actor.role==='admin','仅管理员可维护地图服务',403);return {body:provider.describe(true)}};
  if(path==='/api/sales-map/search')return {body:await provider.search(actor,params.get('q'),params.get('city')||'')};
  const suffix=path.split('/_AMapService/')[1];if(suffix)return provider.proxy(actor,suffix,params);
 }
 function mutate(ctx){
  const {path,method,b,actor}=ctx;
  if(path==='/api/sales-map/config'&&method==='POST'){assert(actor.role==='admin','仅管理员可维护地图服务',403);const result=provider.save(b);audit(actor,'维护高德地图服务配置','settings',null,{enabled:result.enabled,configured:result.configured,credentials_updated:['js_key','security_code','web_key'].filter(k=>!!b[k])});run(db,'UPDATE workspace_revision SET revision=revision+1 WHERE id=1');return {message:result.configured?'地图服务配置已保存':'地图配置已暂存，可在凭据齐全后启用'};}
  const m=path.match(/^\/api\/customers\/(\d+)\/map-location$/);if(m&&method==='POST'){access(actor);const customer=scoped('customers',m[1],actor);assert(Number(b.map_version)===customer.version,'客户地址资料已更新，请重新打开核对',409);return ctx.mutate('/api/customers/'+m[1],'PATCH',{detailed_address:b.detailed_address,address_note:b.address_note,map_location:b.map_location,expected_version:b.map_version},actor)};
 }
 return {read,mutate,decorate,saveLocation,describe:provider.describe};
}
