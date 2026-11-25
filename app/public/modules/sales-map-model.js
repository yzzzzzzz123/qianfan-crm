const radians=x=>x*Math.PI/180;
export function distanceMeters(a,b){if(!a||!b||![a.longitude,a.latitude,b.longitude,b.latitude].every(Number.isFinite))return null;const dLat=radians(b.latitude-a.latitude),dLng=radians(b.longitude-a.longitude),v=Math.sin(dLat/2)**2+Math.cos(radians(a.latitude))*Math.cos(radians(b.latitude))*Math.sin(dLng/2)**2;return 6371008.8*2*Math.atan2(Math.sqrt(Math.min(1,v)),Math.sqrt(Math.max(0,1-v)));}
export const located=c=>c.location?.state==='confirmed'&&Number.isFinite(c.location.longitude)&&Number.isFinite(c.location.latitude);
export const distanceLabel=n=>n==null?'距离待定位':n<1000?Math.round(n)+' 米':(n/1000).toFixed(1)+' 公里';
export function selectMapCustomers(customers,P,today){
 const query=String(P.mapQ||'').trim().toLocaleLowerCase(),center=P.mapCenter,bounds=P.mapArea;
 return customers.filter(c=>{
  if(P.mapClusterIds&&!P.mapClusterIds.includes(c.id))return false;
  if(query&&![c.name,c.short_name,c.detailed_address,c.region,c.contact?.name].some(x=>String(x||'').toLocaleLowerCase().includes(query)))return false;
  if(P.mapLevel&&c.manual_level!==P.mapLevel||P.mapRelationship&&c.relationship_status!==P.mapRelationship)return false;
  if(P.mapFollow==='due'&&(!c.follow_date||c.follow_date>today)||P.mapFollow==='opportunity'&&!c.opportunities?.length)return false;
  if(P.mapMode==='pending'&&located(c))return false;
  if(P.mapMode==='nearby'){if(!center||!located(c))return false;const d=distanceMeters(center,c.location);if(d===null||d>Number(P.mapRadius||5)*1000)return false;}
  if(bounds&&(!located(c)||c.location.longitude<bounds.west||c.location.longitude>bounds.east||c.location.latitude<bounds.south||c.location.latitude>bounds.north))return false;
  return true;
 }).map(c=>({...c,distance:located(c)&&center?distanceMeters(center,c.location):null})).sort((a,b)=>P.mapMode==='nearby'?(a.distance??Infinity)-(b.distance??Infinity):((a.follow_date&&a.follow_date<=today)?0:1)-((b.follow_date&&b.follow_date<=today)?0:1)||a.name.localeCompare(b.name,'zh-CN'));
}
export function navigationUrl(c,origin,native=true){if(!located(c))return '';const url=new URL('https://uri.amap.com/navigation');url.searchParams.set('to',`${c.location.longitude},${c.location.latitude},${c.name}`);if(origin?.source==='gps')url.searchParams.set('from',`${origin.longitude},${origin.latitude},我的位置`);url.searchParams.set('mode','car');url.searchParams.set('callnative',native?'1':'0');url.searchParams.set('src','qianfan-crm');return url.href;}
export const mapDemoCustomers=(actor,today)=>[
 ['星海科技',114.0584,22.5438,'深圳市福田区深南大道 星海科技中心','A','已合作',today,'续费范围与采购负责人复核'],
 ['云桥智造',114.072,22.535,'深圳市福田区金田路 云桥商务中心','A','未合作',today,'确认本次实施范围'],
 ['远航供应链',114.035,22.553,'深圳市福田区香梅路 远航大厦','B','已合作','', '回访近期使用情况'],
 ['明川教育',114.091,22.552,'深圳市福田区红荔路 明川教育园区','B','未合作',today,'约见业务负责人'],
 ['青禾设计',114.022,22.523,'深圳市福田区滨河大道 青禾创意园','C','未合作','','确认下一轮演示时间'],
 ['待补地址示例',0,0,'','C','未合作','','补充实际办公地址'],
].map(([name,lng,lat,address,level,relationship,follow_date,next_action],i)=>({id:-(i+1),name:'示例 · '+name,short_name:name,owner_id:actor.id,owner_name:actor.name,manual_level:level,region:'深圳',industry:'示例行业',relationship_status:relationship,management_status:'正常',detailed_address:address,address_note:i===0?'A座12楼，来访前先联系采购负责人':'',contact:{name:['陈经理','李总','周经理','林老师','刘经理','待补充'][i],title:'业务负责人',phone:''},location:address?{state:'confirmed',longitude:lng,latitude:lat,source:'manual',precision:'演示点位'}:{state:'missing'},opportunities:i<4?[{id:-(i+1),name:'示例业务商机',stage:['商务','方案','需求','商务'][i],next_action,follow_date}]:[],last_interaction:today,follow_date,next_action}));
