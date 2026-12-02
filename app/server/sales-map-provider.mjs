import fs from 'node:fs';import path from 'node:path';import {randomBytes,createHmac,timingSafeEqual} from 'node:crypto';
import {assert,AppError,text} from './domain.mjs';
const fields=['js_key','security_code','web_key'];
const roadTileOrigin='https://webrd02.is.autonavi.com/appmaptile';
const tileFields=['x','y','z'];
const pngSignature=Buffer.from([137,80,78,71,13,10,26,10]);
export function createMapProvider({env=process.env,configFile,fetch:fetcher=globalThis.fetch}={}){
 let stored={},storageError=false;
 try{if(configFile&&fs.existsSync(configFile))stored=JSON.parse(fs.readFileSync(configFile,'utf8'));}catch{storageError=true;}
 const secret=randomBytes(32),buckets=new Map();
 const config=()=>({enabled:stored.enabled===true||stored.enabled===undefined&&!!env.AMAP_JS_KEY,js_key:env.AMAP_JS_KEY||stored.js_key||'',security_code:env.AMAP_SECURITY_JS_CODE||stored.security_code||'',web_key:env.AMAP_WEB_SERVICE_KEY||stored.web_key||''});
 function describe(admin=false){const c=config(),ready=c.enabled&&!!c.js_key&&!!c.security_code;
  return {configured:ready,search_configured:ready&&!!c.web_key,enabled:c.enabled,js_key:ready?c.js_key:'',provider:'amap',storage_error:storageError,...(admin?{saved_js_key:c.js_key,has_security_code:!!c.security_code,has_web_key:!!c.web_key,environment_managed:fields.some(k=>!!env[{js_key:'AMAP_JS_KEY',security_code:'AMAP_SECURITY_JS_CODE',web_key:'AMAP_WEB_SERVICE_KEY'}[k]])}:{})};
 }
 function save(body){
  assert(Object.keys(body).every(k=>['enabled',...fields].includes(k)),'地图设置包含未知字段');assert(typeof body.enabled==='boolean','地图启用状态无效');
  const next={...stored,enabled:body.enabled};
  for(const key of fields){const value=text(body[key]||'',key,256,false);if(value){assert(/^[a-zA-Z0-9_-]{8,256}$/.test(value),'请填写有效的高德接入凭据');next[key]=value;}}
  const effective={...next,...Object.fromEntries(fields.filter(k=>env[{js_key:'AMAP_JS_KEY',security_code:'AMAP_SECURITY_JS_CODE',web_key:'AMAP_WEB_SERVICE_KEY'}[k]]).map(k=>[k,env[{js_key:'AMAP_JS_KEY',security_code:'AMAP_SECURITY_JS_CODE',web_key:'AMAP_WEB_SERVICE_KEY'}[k]]]))};
  assert(!next.enabled||fields.every(k=>effective[k]),'启用地图前请填写JS API Key、安全密钥和Web服务Key');
  if(configFile){fs.mkdirSync(path.dirname(configFile),{recursive:true,mode:0o700});const temporary=configFile+'.'+randomBytes(6).toString('hex');try{fs.writeFileSync(temporary,JSON.stringify(next),{mode:0o600,flag:'wx'});fs.renameSync(temporary,configFile);fs.chmodSync(configFile,0o600);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}}
  stored=next;storageError=false;return describe(true);
 }
 function limit(actor,kind,max){const key=actor.id+':'+kind,at=Date.now(),entry=buckets.get(key);if(!entry||at-entry.since>60000){buckets.set(key,{since:at,count:1});return;}assert(entry.count++<max,'地点查询较频繁，请稍后重试',429);if(buckets.size>2000)for(const [key,v]of buckets)if(at-v.since>60000)buckets.delete(key);}
 async function vendorResponse(url,headers){
  try{
   const result=await fetcher(url,{headers,signal:AbortSignal.timeout(10000),redirect:'error'});
   assert(result.ok,'高德服务暂时不可用，请稍后重试',502);
   return result;
  }catch(e){if(e instanceof AppError)throw e;throw new AppError('高德服务暂时无法连接，请稍后重试',502);}
 }
 async function response(url,headers){
  try{
   const raw=await (await vendorResponse(url,headers)).text();
   assert(Buffer.byteLength(raw)<2*1024*1024,'高德返回内容过大',502);
   return raw;
  }catch(e){if(e instanceof AppError)throw e;throw new AppError('高德服务暂时无法连接，请稍后重试',502);}
 }
 async function request(endpoint,params){const c=config();assert(describe().search_configured,'高德地点搜索尚未配置，请联系管理员填写地图服务配置',503);const url=new URL('https://restapi.amap.com/'+endpoint);for(const [k,v]of Object.entries(params))if(v)url.searchParams.set(k,String(v));url.searchParams.set('key',c.web_key);let data;try{data=JSON.parse(await response(url));}catch(e){if(e instanceof AppError)throw e;throw new AppError('高德地点服务返回格式异常',502);}assert(data.status==='1','高德地点服务未通过授权或额度不足，请管理员核对Key和配额',502);return data;}
 const sign=payload=>{const encoded=Buffer.from(JSON.stringify(payload)).toString('base64url');return encoded+'.'+createHmac('sha256',secret).update(encoded).digest('base64url');};
 function verified(token,actor){assert(typeof token==='string'&&token.length<6000,'所选地点无效，请重新搜索');const [encoded,signature]=token.split('.');const expected=createHmac('sha256',secret).update(encoded||'').digest();let actual;try{actual=Buffer.from(signature||'','base64url');}catch{}assert(actual&&actual.length===expected.length&&timingSafeEqual(actual,expected),'地点选择已失效，请重新搜索',409);let payload;try{payload=JSON.parse(Buffer.from(encoded,'base64url').toString())}catch{}assert(payload&&payload.actor_id===actor.id&&payload.expires>Date.now(),'地点选择已过期，请重新搜索',409);return payload;}
 async function search(actor,q,city=''){
  limit(actor,'search',40);q=text(q,'地点或地址',500);city=text(city,'城市',60,false);assert(q.length>=2,'请至少输入两个字');
  const tips=await request('v3/assistant/inputtips',{keywords:q,city,datatype:'poi',citylimit:'false'});
  const clean=v=>typeof v==='string'?v:'';
  let candidates=(Array.isArray(tips.tips)?tips.tips:[]).flatMap(t=>{const [lng,lat]=clean(t.location).split(',').map(Number);if(!Number.isFinite(lng)||!Number.isFinite(lat)||lng< -180||lng>180||lat< -90||lat>90||clean(t.location).split(',').length!==2||!clean(t.location).split(',').every(v=>v.trim())||!t.name)return [];const address=[clean(t.district),clean(t.address),clean(t.name)].filter(Boolean).join(' ');return [{longitude:lng,latitude:lat,address,poi_name:clean(t.name),poi_id:clean(t.id),precision:'兴趣点'}]});
  if(!candidates.length){const geo=await request('v3/geocode/geo',{address:q,city});candidates=(geo.geocodes||[]).filter(g=>['门牌号','兴趣点'].includes(g.level)).map(g=>{const [longitude,latitude]=g.location.split(',').map(Number);return {longitude,latitude,address:g.formatted_address,poi_name:q,poi_id:'',precision:g.level}});}
  return {candidates:candidates.slice(0,10).filter(c=>Number.isFinite(c.longitude)&&Number.isFinite(c.latitude)).map(c=>({...c,selection_token:sign({...c,actor_id:actor.id,expires:Date.now()+15*60000})})),message:candidates.length?'请选择客户实际所在地点':'没有找到可准确标注的地点，请补充省市、街道和门牌，或在地图上点选核对'};
 }
 async function roadTile(actor,params){
  limit(actor,'road-tiles',480);
  assert([...params.keys()].length===tileFields.length&&tileFields.every(name=>params.getAll(name).length===1&&/^\d{1,7}$/.test(params.get(name))),'地图图块参数无效');
  const [x,y,z]=tileFields.map(name=>Number(params.get(name)));
  assert(z>=3&&z<=20&&x<2**z&&y<2**z,'地图图块超出范围');
  const target=new URL(roadTileOrigin);
  target.search=new URLSearchParams({lang:'zh_cn',size:'1',scale:'1',style:'8',x:String(x),y:String(y),z:String(z)});
  const result=await vendorResponse(target);
  assert(result.headers.get('content-type')?.split(';')[0]==='image/png'&&result.body,'高德图块格式无效',502);
  const reader=result.body.getReader();
  const chunks=[];
  let size=0;
  try{
   while(true){
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.byteLength;
    assert(size<=512*1024,'高德图块超过大小限制',502);
    chunks.push(value);
   }
  }catch(e){if(e instanceof AppError)throw e;throw new AppError('高德图块暂时无法读取',502);}
  finally{await reader.cancel().catch(()=>{});}
  const raw=Buffer.concat(chunks);
  assert(raw.subarray(0,pngSignature.length).equals(pngSignature),'高德图块格式无效',502);
  return {raw,mime:'image/png'};
 }
 async function proxy(actor,suffix,params){
  const c=config();assert(describe().configured,'高德地图尚未配置',503);
  if(suffix==='tiles/road')return roadTile(actor,params);
  limit(actor,'sdk',160);
  if(suffix==='web/init'){
   assert(!params.toString(),'地图初始化不接受额外参数');
   const target=new URL('https://jsapi.amap.com/web/init');
   target.searchParams.set('key',c.js_key);
   const base=(env.PUBLIC_BASE_PATH||'/').split('/').filter(Boolean).join('/');
   const headers=env.PUBLIC_ORIGIN?{Referer:new URL((base?'/'+base:'')+'/sales-map-frame.html',env.PUBLIC_ORIGIN).href}:undefined;
   const value=await response(target,headers);
   let boot;
   try{boot=JSON.parse(value);}catch{throw new AppError('高德初始化响应格式异常',502);}
   assert(boot&&typeof boot==='object'&&!Array.isArray(boot),'高德初始化响应格式异常',502);
   let raw=JSON.stringify(boot);
   for(const value of [c.security_code,c.web_key])if(value)raw=raw.replaceAll(value,'[redacted]');
   return {raw,mime:'application/json; charset=utf-8'};
  }
  assert(/^v[345]\/[a-zA-Z0-9_/-]+$/.test(suffix)&&!suffix.includes('..'),'地图请求路径无效',400);
  const callback=params.get('callback');assert(!callback||/^[a-zA-Z_$][a-zA-Z0-9_$.[\]]{0,150}$/.test(callback),'地图回调无效');
  const target=new URL('https://'+(suffix.startsWith('v4/map/styles')?'webapi.amap.com/':'restapi.amap.com/')+suffix);for(const [key,value]of params)if(!['key','jscode','callback'].includes(key))target.searchParams.append(key,value);if(callback)target.searchParams.set('callback',callback);target.searchParams.set('key',c.js_key);target.searchParams.set('jscode',c.security_code);
  let raw=await response(target);for(const value of [c.security_code,c.web_key])if(value)raw=raw.replaceAll(value,'[redacted]');return {raw,mime:callback?'application/javascript; charset=utf-8':'application/json; charset=utf-8'};
 }
 return {describe,save,search,verified,proxy};
}
