import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommissionLedgerLoader,installCommissionLedger} from '../public/modules/commission-ledger.js';

const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const state=(period='2026-11',id=1,role='admin')=>({actor:{id,role},commission:{period}});
const detail=(period='2026-11')=>({period,margin_rows:[],commission:{period,month_accounts:[],realtime_previews:[]},history:[]});
const page=()=>({view:'commissions',commissionView:'details'});
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('慢请求跨同身份同月状态刷新只读取一次，并将结果交给最新页面状态',async()=>{
 let S=state(),P=page(),calls=0,renders=0;const old=S,request=deferred();
 const loader=createCommissionLedgerLoader(()=>S,()=>P,()=>{calls++;return request.promise;},()=>renders++);
 const first=loader.load();S=state();const second=loader.load();
 assert.equal(first,second);assert.equal(calls,1);
 request.resolve(detail());assert.equal(await first,true);
 assert.equal(S.commission_detail.period,'2026-11');assert.equal(old.commission_detail,undefined);assert.equal(renders,1);
 await loader.load();assert.equal(calls,1);assert.equal(loader.isLoading(),false);
});

test('月份切换的乱序响应不覆盖最新明细，离开页面或更换身份不泄露旧结果',async()=>{
 let S=state(),P=page(),renders=0;const requests=[];
 const loader=createCommissionLedgerLoader(()=>S,()=>P,()=>{const r=deferred();requests.push(r);return r.promise;},()=>renders++);
 const november=loader.load();S=state('2026-12');const december=loader.load();
 requests[1].resolve(detail('2026-12'));await december;requests[0].resolve(detail());await november;
 assert.equal(S.commission_detail.period,'2026-12');assert.equal(renders,1);
 S=state();const oldIdentity=loader.load();S=state('2026-11',2,'sales');requests[2].resolve(detail());
 assert.equal(await oldIdentity,false);assert.equal(S.commission_detail,undefined);
 const leaving=loader.load();P.view='workbench';requests[3].resolve(detail());
 assert.equal(await leaving,false);assert.equal(S.commission_detail,undefined);assert.equal(renders,1);
});

test('错误结构和月份只显示一次错误，不因重复挂载自动请求；手动重试可恢复',async()=>{
 let S=state(),P=page(),calls=0,renders=0;
 const loader=createCommissionLedgerLoader(()=>S,()=>P,async()=>{calls++;return calls===1?detail('2026-12'):detail();},()=>renders++);
 assert.equal(await loader.load(),false);assert.match(S.commission_detail_error,/月份或数据结构/);assert.equal(S.commission_detail,null);
 for(let i=0;i<5;i++)await loader.load();assert.equal(calls,1);assert.equal(renders,1);
 assert.equal(await loader.load(true),true);assert.equal(calls,2);assert.equal(S.commission_detail_error,'');
 assert.equal(S.commission_detail.period,'2026-11');
});

test('读取失败保留可重试状态，接口没有明细结构时不反复刷新',async()=>{
 const S=state(),P=page();let calls=0;
 const loader=createCommissionLedgerLoader(()=>S,()=>P,async()=>{calls++;if(calls===1)throw Error('网络暂时中断');return {period:'2026-11'};},()=>{});
 await loader.load();assert.equal(S.commission_detail_error,'网络暂时中断');await loader.load();assert.equal(calls,1);
 await loader.load(true);assert.match(S.commission_detail_error,/数据结构/);await loader.load();assert.equal(calls,2);
});

function formHarness(t,handler,{restore=false,reload=async()=>{}}={}){
 const oldDocument=globalThis.document,oldFormData=globalThis.FormData;
 const document=new EventTarget();document.querySelector=()=>null;globalThis.document=document;
 globalThis.FormData=class {constructor(form){this.form=form;}[Symbol.iterator](){return Object.entries(this.form.data)[Symbol.iterator]();}};
 t.after(()=>{if(oldDocument===undefined)delete globalThis.document;else globalThis.document=oldDocument;globalThis.FormData=oldFormData;});
 const submit={disabled:false,textContent:''},error={textContent:'',hidden:false},effects={hidden:true,innerHTML:''},hint={textContent:''},attributes={};
 const form={dataset:{form:'commission-margin-review',key:'one-financial-write'},isConnected:true,
  data:{period:'2026-11',payment_id:'1',item_id:'2',action:restore?'restore':'set',...(!restore?{margin:'40000'}:{}),reason:'已核对真实采购成本'},
  reportValidity:()=>true,setAttribute:(k,v)=>attributes[k]=v,
  querySelector:selector=>({'[type="submit"]':submit,'.form-error':error,'[data-margin-effects]':effects,'[data-margin-step-status]':hint}[selector])};
 form.elements={action:{get value(){return form.data.action;}}};
 const calls=[],panels=[],toasts=[];
 installCommissionLedger(()=>state(),{getP:()=>page(),content(){},reload,api:async(path,options)=>{calls.push({path,...options});return handler(path,options);},openHtml:html=>panels.push(html),toast:(text,warning)=>toasts.push({text,warning})});
 const dispatch=(type,target=form)=>{const e=new Event(type,{cancelable:true});Object.defineProperty(e,'target',{value:target});document.dispatchEvent(e);};
 return {form,submit,error,effects,hint,attributes,calls,panels,toasts,send:()=>dispatch('submit'),change:()=>dispatch('input',{closest:()=>form,matches:()=>false})};
}
const previewResult=token=>({token,preview:true,effects:[],pending:[]});
const saveResult={message:'毛利核定已保存',effects:[],pending:[]};

test('首次提交只预览，按钮明确转为确认保存；第二次提交携带预览令牌且只写一次',async t=>{
 const h=formHarness(t,path=>path.endsWith('margin-preview')?previewResult('current-token'):saveResult);
 h.send();await flush();assert.equal(h.calls.length,1);assert.match(h.calls[0].path,/margin-preview$/);
 assert.equal(h.submit.disabled,false);assert.equal(h.submit.textContent,'确认并保存核定');assert.match(h.hint.textContent,/核对/);assert.equal(h.effects.hidden,false);
 h.send();await flush();assert.equal(h.calls.length,2);assert.match(h.calls[1].path,/margin-review$/);assert.equal(h.calls[1].body.token,'current-token');
 assert.equal(h.calls[1].key,'one-financial-write');assert.match(h.panels[0],/毛利核定结果/);assert.match(h.panels[0],/已保存的提成变化/);assert.equal(h.submit.textContent,'核定已保存');
 h.send();await flush();assert.equal(h.calls.length,2,'已成功写入后不能再次提交同一表单');
});

test('计算期间阻止双击，输入变更后重新预览，不用旧令牌直接保存',async t=>{
 const pending=deferred();let previews=0;
 const h=formHarness(t,()=>++previews===1?pending.promise:previewResult('new-token'));
 h.send();h.send();assert.equal(h.calls.length,1);assert.equal(h.submit.disabled,true);assert.equal(h.submit.textContent,'正在计算影响…');
 h.form.data.margin='45000';h.change();pending.resolve(previewResult('old-token'));await flush();
 assert.match(h.error.textContent,/填写内容已变化/);assert.equal(h.submit.disabled,false);assert.equal(h.submit.textContent,'预览提成变化');
 h.send();await flush();assert.equal(h.calls.length,2);assert.ok(h.calls.every(c=>c.path.endsWith('margin-preview')));assert.equal(h.form.__marginPreview.token,'new-token');
 h.form.data.reason='更新核对依据';h.change();assert.equal(h.effects.hidden,true);assert.equal(h.submit.textContent,'预览提成变化');
});

test('预览失败后输入和原因保留，按钮可重试且不保持等待状态',async t=>{
 let attempt=0;const h=formHarness(t,()=>{if(!attempt++)throw Object.assign(Error('核定毛利不能超过实收'),{status:400});return previewResult('retry-token');});
 h.send();await flush();assert.match(h.error.textContent,/不能超过实收/);assert.equal(h.submit.disabled,false);assert.equal(h.attributes['aria-busy'],'false');assert.equal(h.submit.textContent,'预览提成变化');
 assert.equal(h.form.data.reason,'已核对真实采购成本');h.send();await flush();assert.equal(h.submit.textContent,'确认并保存核定');assert.equal(h.error.textContent,'');
});

test('保存冲突要求重新预览，不能继续使用过期令牌；恢复系统计算也先预览',async t=>{
 const h=formHarness(t,path=>{if(path.endsWith('margin-preview'))return previewResult('token');throw Object.assign(Error('核定依据已变化，请重新预览'),{status:409});},{restore:true});
 h.send();await flush();assert.equal(h.submit.textContent,'确认恢复系统计算');h.send();await flush();
 assert.match(h.error.textContent,/重新预览/);assert.equal(h.form.__marginPreview,null);assert.equal(h.submit.textContent,'预览恢复影响');assert.equal(h.submit.disabled,false);
 h.send();await flush();assert.match(h.calls[2].path,/margin-preview$/);
});

test('已保存但刷新失败仍展示保存成功，阻止误报失败后重复写入',async t=>{
 const h=formHarness(t,path=>path.endsWith('margin-preview')?previewResult('token'):saveResult,{reload:async()=>{throw Error('刷新请求断网');}});
 h.send();await flush();h.send();await flush();
 assert.equal(h.calls.filter(c=>c.path.endsWith('margin-review')).length,1);
 assert.match(h.panels[0],/毛利已保存，但页面刷新未完成/);assert.match(h.toasts[0].text,/勿重复提交/);assert.equal(h.error.textContent,'');
 h.send();await flush();assert.equal(h.calls.length,2);
});
