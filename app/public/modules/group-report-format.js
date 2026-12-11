export const groupSalesNames=['韦宇宁','王德丽','刘国庆','祝天'];
// 群报使用确认的对外姓名，CRM 和钉钉继续使用原成员绑定。
export function matchesGroupSalesName(reportName, accountName) {
  return reportName === accountName || (reportName === '王德丽' && accountName === '米粒');
}
export const groupReportName='四两拨万金（千帆）';
export const morningAgenda=[['07:30 · 挑客户','确定今天优先跟进和上门拜访的客户。'],['到公司第一件事 · 找回状态','覆盖昨日未建联的客户、商机，安排今天的补联动作。'],['复盘手上所有在跟商机（漏斗）','梳理项目进展，多思考下一步怎么推进。'],['每天一个客户上门','安排并完成当天的客户上门拜访。'],['其余时间 · 解决客户问题','处理客户问题，制作对客报价、合同，推动成交。']];
export const groupReportMoney=n=>n==null?'待完善':'¥'+(n/100).toLocaleString('zh-CN',{maximumFractionDigits:2});
const pct=(n,d)=>d>0?(n/d*100).toFixed(1).replace(/\.0$/,'')+'%':'未设置目标';
export function groupReportParams(s){
 const mentions=s.sales.map(p=>`<font colorTokenV2=common_blue1_color>@${p.name}</font>`).join('　');
 const title=s.kind==='morning'?'每日工作大纲':'每日销售数据',date_text=`${s.day} · ${s.kind==='morning'?'09:17':'18:12'}（北京时间）`;
 let body;
 if(s.kind==='morning')body='**不在能知，乃在能行。**\n\n'+morningAgenda.map(([a,b],i)=>`${i+1}. **${a}**\n${b}`).join('\n\n');
 else{
  const t=s.totals;body=`**团队今日汇总**\n\n新增客户：**${t.customers} 家**\n\n新增漏斗金额：**${groupReportMoney(t.funnel)}**（排除续费）\n\n实际回款：**${groupReportMoney(t.received)}**`;
  if(t.refunds)body+=`\n\n今日退款：${groupReportMoney(t.refunds)} · 净回款：${groupReportMoney(t.received-t.refunds)}`;
  body+=`\n\n本月签约：${groupReportMoney(t.actual)} / ${t.target_missing?'部分目标未设置':groupReportMoney(t.target)} · 完成 ${pct(t.actual,t.target_missing?0:t.target)}`;
  for(const p of s.sales)body+=`\n\n---\n\n**${p.name}**\n\n今日新增客户：${p.customers} 家\n\n今日新增漏斗：${groupReportMoney(p.funnel)}\n\n今日实际回款：${groupReportMoney(p.received)}\n\n本月签约目标：${p.target>0?groupReportMoney(p.target):'未设置'}\n\n已签约：${groupReportMoney(p.actual)} · 完成 ${pct(p.actual,p.target)}\n\n本月绩效：${p.total==null?'待完善':p.total+' 分'}${p.manual?'（人工核定）':p.locked?'（已锁定）':''} · 今日积分：${p.points>0?'+':''}${p.points} 分`;
  if(s.corrections?.length)body+='\n\n---\n\n**上期补录／更正（含休息日）**\n\n'+s.corrections.map(c=>`${c.name}：新增客户 ${c.customers>0?'+':''}${c.customers} 家；新增漏斗 ${groupReportMoney(c.funnel)}；回款 ${groupReportMoney(c.received)}；退款 ${groupReportMoney(c.refunds)}；过程积分 ${c.points>0?'+':''}${c.points} 分`).join('\n\n');
 }
 return {title,date_text,mentions,body,footer:s.kind==='morning'?'法定工作日提醒 · 含调休上班日':`数据截至 ${s.generated_at||s.day+' 18:12'} · 今日积分为原始过程分，续费不计新增漏斗分；本月绩效与CRM有效评定一致`};
}
export function sampleGroupReport(kind='evening',day='2026-12-11'){
 const rows=[[2,7000000,1200000,12400000,77.4,8],[1,3000000,800000,9000000,62.5,6],[3,12000000,2500000,16000000,94,10],[0,0,0,5000000,35.5,0]];
 const sales=groupSalesNames.map((name,i)=>{const [customers,funnel,received,actual,total,points]=rows[i];return {name,customers,funnel,received,actual,total,points,target:20000000,refunds:0};});
 return {kind,day,source:'example',sales,corrections:[],totals:{customers:6,funnel:22000000,received:4500000,refunds:0,target:80000000,actual:42400000,target_missing:false}};
}
