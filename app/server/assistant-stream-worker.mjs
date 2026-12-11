// SDK output is deliberately isolated from application logs: upstream connection
// errors can contain access tickets. Only business frames and safe states use IPC.
import {DWClient,TOPIC_ROBOT,TOPIC_CARD} from 'dingtalk-stream';
const client=new DWClient({clientId:process.env.DINGTALK_CLIENT_ID,clientSecret:process.env.DINGTALK_CLIENT_SECRET,debug:false,keepAlive:true,subscriptions:[]});
const pending=new Map();
for(const topic of [TOPIC_ROBOT,TOPIC_CARD])client.registerCallbackListener(topic,message=>{
 if(pending.size>=20)return;
 const id=message.headers.messageId;
 if(pending.has(id))return;
 const timeout=setTimeout(()=>pending.delete(id),55000);timeout.unref();pending.set(id,{timeout,topic});
 process.send?.({type:'frame',id,topic,data:message.data});
});
process.on('message',message=>{
 if(message?.type==='ack'&&pending.has(message.id)){
  const job=pending.get(message.id);clearTimeout(job.timeout);pending.delete(message.id);
  client.socketCallBackResponse(message.id,message.response||{});
 }
 if(message?.type==='stop'){client.disconnect();process.exit(0);}
});
client.on('error',()=>process.send?.({type:'state',state:'disconnected'}));
let lastState='',offlineSince=Date.now();
const report=()=>{if(client.connected)offlineSince=0;else if(!offlineSince)offlineSince=Date.now();const state=client.connected?'connected':Date.now()-offlineSince>45000?'connection_failed':'connecting';if(state!==lastState){lastState=state;process.send?.({type:'state',state});}};
const monitor=setInterval(report,3000);monitor.unref();
try{await client.connect();report();}
catch{process.send?.({type:'state',state:'connection_failed'});process.exitCode=1;}
process.on('SIGTERM',()=>{client.disconnect();process.exit(0);});
