import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommissionPeriodNavigation,commissionPeriodMode,validCommissionPeriod} from '../public/modules/commission-period.js';

const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function fixture(extra={}){
 let displayed='2026-12',context='admin:1';const reads=[],commits=[],pending=[],errors=[],failures=[];
 const nav=createCommissionPeriodNavigation({getPeriod:()=>displayed,getContext:()=>context,
  read:period=>{const r={...deferred(),period};reads.push(r);return r.promise;},
  validate:(data,period)=>{if(data.period!==period)throw Error('错误月份');},
  commit:data=>{displayed=data.period;commits.push(data.period);},onPending:p=>pending.push(p),onError:e=>errors.push(e.message),onFailure:p=>failures.push(p),...extra});
 return {nav,reads,commits,pending,errors,failures,get displayed(){return displayed;},setContext:v=>context=v};
}
test('连续两次上一期累进目标月份，乱序返回只发布最后一期金额',async()=>{
 const f=fixture(),a=f.nav.step(-1),b=f.nav.step(-1);
 assert.deepEqual(f.reads.map(r=>r.period),['2026-11','2026-10']);assert.equal(f.nav.selected(),'2026-10');assert.equal(f.nav.isLoading(),true);
 f.reads[1].resolve({period:'2026-10'});assert.equal(await b,true);f.reads[0].resolve({period:'2026-11'});assert.equal(await a,false);
 assert.deepEqual(f.commits,['2026-10']);assert.equal(f.displayed,'2026-10');
});
test('手选月份后立即上一期使用刚选月份，同一目标不重复读取',async()=>{
 const f=fixture(),a=f.nav.select('2026-07'),same=f.nav.select('2026-07'),b=f.nav.step(-1);assert.equal(a,same);
 assert.deepEqual(f.reads.map(r=>r.period),['2026-07','2026-06']);f.reads[1].resolve({period:'2026-06'});await b;f.reads[0].resolve({period:'2026-07'});await a;assert.equal(f.displayed,'2026-06');
});
test('过时请求失败不打断新请求，最新失败恢复原月份并允许重试',async()=>{
 const f=fixture(),a=f.nav.step(-1),b=f.nav.step(-1);f.reads[0].reject(Error('旧请求失败'));await a;assert.deepEqual(f.errors,[]);assert.equal(f.nav.isLoading(),true);
 f.reads[1].reject(Error('临时断网'));await b;assert.equal(f.nav.isLoading(),false);assert.deepEqual(f.failures,['2026-12']);
 const retry=f.nav.select('2026-10');f.reads[2].resolve({period:'2026-10'});assert.equal(await retry,true);
});
test('离开、取消和换账号后旧请求不发布任何提成数据',async()=>{
 const f=fixture(),a=f.nav.select('2026-11');f.setContext('sales:2');f.reads[0].resolve({period:'2026-11'});assert.equal(await a,false);assert.deepEqual(f.commits,[]);
 const b=f.nav.select('2026-10');f.nav.cancel();f.reads[1].resolve({period:'2026-10'});assert.equal(await b,false);assert.equal(f.nav.isLoading(),false);assert.deepEqual(f.commits,[]);
});
test('错误月份和非法输入不替换金额，空月份不会默认为本月',async()=>{
 const f=fixture();assert.equal(await f.nav.select(''),false);assert.equal(f.reads.length,0);
 const r=f.nav.select('2026-11');f.reads[0].resolve({period:'2026-10'});await r;assert.deepEqual(f.commits,[]);assert.equal(f.displayed,'2026-12');assert.ok(f.errors.includes('错误月份'));
 for(const p of ['2026-00','2026-13','1899-12','2026Q5'])assert.equal(validCommissionPeriod(p),false);
});
test('读取超时退出加载态，迟到结果不发布，之后可以重试',async()=>{
 const f=fixture({timeoutMs:5});assert.equal(await f.nav.select('2026-11'),false);assert.equal(f.nav.isLoading(),false);assert.match(f.errors[0],/超时/);
 f.reads[0].resolve({period:'2026-11'});await Promise.resolve();assert.deepEqual(f.commits,[]);
 const retry=f.nav.select('2026-11');f.reads[1].resolve({period:'2026-11'});assert.equal(await retry,true);
});
test('月季年模式保留所选时间含义，跨年和返回本期可以组合',async()=>{
 assert.equal(commissionPeriodMode('2026Q4','month'),'2026-10');assert.equal(commissionPeriodMode('2026-11','history','quarter'),'2026Q4');assert.equal(commissionPeriodMode('2026-11','history','year'),'2026');
 const f=fixture(),r=f.nav.select('2026Q1'),back=f.nav.step(-1);assert.equal(f.reads[1].period,'2025Q4');f.reads[1].resolve({period:'2025Q4'});await back;f.reads[0].resolve({period:'2026Q1'});await r;
 const now=f.nav.current('2026-12-10');assert.equal(f.reads[2].period,'2026Q4');f.reads[2].resolve({period:'2026Q4'});await now;assert.equal(f.displayed,'2026Q4');
});
