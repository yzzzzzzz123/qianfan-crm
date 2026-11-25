let pendingPoints=null;
let map=null,points=[],markers=[],selected=null,options=null,pick=false,range=null,pickMarker=null,plugin=null,busy=false;
const status=document.querySelector('#status'),send=(type,details={})=>parent.postMessage({type,...details},location.origin);
function render(){if(!map)return;map.remove(markers);markers=[];const groups=new Map(),zoom=map.getZoom();for(const p of points){const xy=map.lngLatToContainer([p.longitude,p.latitude]),key=zoom>=17?p.longitude.toFixed(5)+':'+p.latitude.toFixed(5):Math.floor(xy.x/52)+':'+Math.floor(xy.y/52);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(p);}for(const group of groups.values()){const center=[group.reduce((s,p)=>s+p.longitude,0)/group.length,group.reduce((s,p)=>s+p.latitude,0)/group.length],el=document.createElement('div');el.className='qf-pin'+(group.length>1?' cluster':group[0].due?' due':'')+(group.some(p=>p.id===selected)?' selected':'');el.textContent=group.length>1?String(group.length):group[0].label;el.title=group.length>1?group.length+' 位客户':group[0].name;const marker=new AMap.Marker({position:center,content:el,anchor:'center'});marker.on('click',()=>{if(group.length>1){if(zoom>=18)send('qf-map:cluster',{ids:group.map(p=>p.id)});else map.setZoomAndCenter(Math.min(18,zoom+2),center);}else send('qf-map:select',{id:group[0].id});});markers.push(marker);}map.add(markers);}
function circle(center,radius){if(range)map.remove(range);range=null;if(center&&radius){range=new AMap.Circle({center:[center.longitude,center.latitude],radius,strokeColor:'#528ce0',strokeOpacity:.6,strokeWeight:1,fillColor:'#87b6fa',fillOpacity:.1});map.add(range);}}
async function init(config){if(busy)return;options=config;pick=!!config.pick;busy=true;try{window._AMapSecurityConfig={serviceHost:config.serviceHost};if(!window.AMap)await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='https://webapi.amap.com/maps?v=2.0&key='+encodeURIComponent(config.key);s.onload=()=>window.AMap?resolve():reject(Error());s.onerror=reject;document.head.append(s);setTimeout(()=>reject(Error()),15000);});map=new AMap.Map('map',{zoom:config.center?13:5,center:config.center?[config.center.longitude,config.center.latitude]:[105.8,35.8],viewMode:'2D',resizeEnable:true});map.on('complete',()=>{status.hidden=true;send('qf-map:loaded');render();});map.on('moveend',()=>{render();const b=map.getBounds(),sw=b.getSouthWest(),ne=b.getNorthEast();send('qf-map:bounds',{bounds:{west:sw.lng,south:sw.lat,east:ne.lng,north:ne.lat},view:{longitude:map.getCenter().lng,latitude:map.getCenter().lat,zoom:map.getZoom()}});});map.on('zoomend',render);map.on('click',e=>{if(!pick)return;if(pickMarker)map.remove(pickMarker);pickMarker=new AMap.Marker({position:e.lnglat});map.add(pickMarker);send('qf-map:pick',{longitude:e.lnglat.lng,latitude:e.lnglat.lat});});points=pendingPoints?.points||config.points||[];selected=pendingPoints?.selected??null;if(points.length&&!config.center)map.setFitView(points.map(p=>new AMap.Marker({position:[p.longitude,p.latitude]})),false,[60,60,60,60],15);if(config.view)map.setZoomAndCenter(config.view.zoom,[config.view.longitude,config.view.latitude]);map.setDefaultCursor(pick?'crosshair':'grab');setTimeout(()=>{if(!status.hidden){status.textContent='地图尚未加载完成，请检查网络或地图凭据后重试。';send('qf-map:error',{message:status.textContent});}},18000);}catch{status.textContent='暂未连接到高德地图，请核对配置、授权和网络后重试。';send('qf-map:error',{message:status.textContent});}finally{busy=false;}}
window.addEventListener('message',e=>{
 if(e.origin!==location.origin||e.source!==parent)return;
 const d=e.data;if(!d||!String(d.type).startsWith('qf-map:'))return;
 if(d.type==='qf-map:init'&&!map)void init(d);
 if(d.type==='qf-map:points'){pendingPoints=d;points=d.points||[];selected=d.selected;if(map)render();return;}
 if(!map)return;
 if(d.type==='qf-map:range')circle(d.center,d.radius);
 if(d.type==='qf-map:fit'&&points.length)map.setFitView(markers,false,[45,45,80,45],16);
 if(d.type==='qf-map:center'){map.setZoomAndCenter(d.zoom||14,[d.center.longitude,d.center.latitude]);circle(d.center,d.radius);}
 if(d.type==='qf-map:pick-mode'){pick=!!d.enabled;map.setDefaultCursor(pick?'crosshair':'grab');}
 if(d.type==='qf-map:locate'){
  AMap.plugin('AMap.Geolocation',()=>{
   plugin||=new AMap.Geolocation({enableHighAccuracy:true,timeout:10000,convert:true,showMarker:true,showCircle:true,zoomToAccuracy:true});
   map.addControl(plugin);
   plugin.getCurrentPosition((s,r)=>{
    if(s==='complete')send('qf-map:location',{longitude:r.position.lng,latitude:r.position.lat,accuracy:r.accuracy??null,location_type:r.location_type||''});
    else send('qf-map:error',{message:'定位未成功，可检查浏览器权限，或搜索地点作为查找中心。'});
   });
  });
 }
});
send('qf-map:ready');
