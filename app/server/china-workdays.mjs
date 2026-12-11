import {assert} from './domain.mjs';
// Official annual notices. Unknown years stop scheduling rather than assuming weekdays.
export const workdayCalendars={
 '2026':{source:'https://www.beijing.gov.cn/zhengce/zhengcefagui/202511/t20251104_4258873.html',holidays:[['01-01','01-03'],['02-15','02-23'],['04-04','04-06'],['05-01','05-05'],['06-19','06-21'],['09-25','09-27'],['10-01','10-07']],workdays:['01-04','02-14','02-28','05-09','09-20','10-10']},
 '2027':{source:'https://chinajob.mohrss.gov.cn/h5/c/2026-11-09/635850.shtml',holidays:[['01-01','01-03'],['02-05','02-13'],['04-03','04-05'],['05-01','05-05'],['06-09','06-09'],['09-15','09-15'],['10-01','10-07']],workdays:['01-31','02-14','05-08','09-26','10-09']},
};
export function isChinaWorkday(day){
 assert(/^\d{4}-\d{2}-\d{2}$/.test(day)&&new Date(day+'T12:00:00Z').toISOString().slice(0,10)===day,'工作日日期无效');
 const c=workdayCalendars[day.slice(0,4)];assert(c,day.slice(0,4)+'年法定工作日日历尚未维护，已暂停定时推送',409);const d=day.slice(5);
 if(c.workdays.includes(d))return true;if(c.holidays.some(([a,b])=>d>=a&&d<=b))return false;return ![0,6].includes(new Date(day+'T12:00:00Z').getUTCDay());
}
