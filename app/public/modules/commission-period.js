const monthPattern=/^(\d{4})-(0[1-9]|1[0-2])$/;
const quarterPattern=/^(\d{4})Q([1-4])$/;

export function shiftCommissionPeriod(value,step){
  const offset=Number(step),month=String(value).match(monthPattern),quarter=String(value).match(quarterPattern);
  if(!Number.isInteger(offset)||!month&&!quarter&&!/^\d{4}$/.test(value))return value;
  const size=month?12:quarter?4:1;
  const absolute=Number(String(value).slice(0,4))*size+(month?Number(month[2])-1:quarter?Number(quarter[2])-1:0)+offset;
  const year=Math.floor(absolute/size),part=absolute-year*size+1;
  if(year<1900||year>9999)return value;
  return month?`${year}-${String(part).padStart(2,'0')}`:quarter?`${year}Q${part}`:String(year);
}

export function currentCommissionPeriod(value,today){
  return monthPattern.test(value)?today.slice(0,7):quarterPattern.test(value)?`${today.slice(0,4)}Q${Math.ceil(Number(today.slice(5,7))/3)}`:today.slice(0,4);
}

export function validCommissionPeriod(value){
 return typeof value==='string'&&(monthPattern.test(value)||quarterPattern.test(value)||/^\d{4}$/.test(value))&&Number(value.slice(0,4))>=1900;
}
export function commissionPeriodMode(value,mode,legacyMode='quarter'){
 const quarter=String(value).match(quarterPattern),month=String(value).match(monthPattern);
 const firstMonth=month?Number(month[2]):quarter?(Number(quarter[2])-1)*3+1:1,year=String(value).slice(0,4);
 return mode==='month'?`${year}-${String(firstMonth).padStart(2,'0')}`:legacyMode==='year'?year:`${year}Q${Math.ceil(firstMonth/3)}`;
}

// Requested periods advance immediately; only the latest response may publish
// money, export controls or monthly confirmation actions to the page.
export function createCommissionPeriodNavigation({getPeriod,getContext=()=>'',read,validate=()=>{},commit,onPending=()=>{},onError=()=>{},onFailure=()=>{},timeoutMs=30000}){
 let pending=null,sequence=0;
 const selected=()=>pending?.period||getPeriod();
 function select(period){
  if(!validCommissionPeriod(period)){onError(new Error('请选择有效的提成月份或周期'));onFailure(selected());return Promise.resolve(false);}
  if(pending?.period===period)return pending.promise;
  const request={id:++sequence,period,context:getContext(),promise:null};pending=request;onPending(period);
  request.promise=(async()=>{
   let timer;
   try{
    const data=await Promise.race([read(period),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('读取提成超时，请重新选择月份重试')),timeoutMs);})]);
    if(request.id!==sequence||request.context!==getContext())return false;
    validate(data,period);pending=null;commit(data,period);return true;
   }catch(error){
    if(request.id!==sequence||request.context!==getContext())return false;
    pending=null;onFailure(getPeriod());onError(error);return false;
   }finally{clearTimeout(timer);if(pending===request)pending=null;}
  })();
  return request.promise;
 }
 return {select,selected,isLoading:()=>!!pending,step:offset=>select(shiftCommissionPeriod(selected(),offset)),current:today=>select(currentCommissionPeriod(selected(),today)),mode:(mode,legacyMode)=>select(commissionPeriodMode(selected(),mode,legacyMode)),cancel(){sequence++;pending=null;}};
}
