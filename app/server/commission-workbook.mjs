import {zip} from './word-document.mjs';
import {all} from './database.mjs';
import {code} from './domain.mjs';
import {monthlyCommissionDetails} from './modules/commission-margin-reviews.mjs';
import {commissionBasisLabel,isCommissionPending} from '../public/modules/commission-view-model.js';
const xml=v=>String(v??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const money=n=>Number.isSafeInteger(n)?{v:n/100,s:2}:'';
const percent=n=>Number.isFinite(n)?{v:n,s:3}:'';
const total=r=>r?.estimated_total??r?.total??null;
const column=n=>{let s='';for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};
function worksheet(rows){
 const count=rows[0]?.length||1;
 return `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${column(count-1)}${Math.max(1,rows.length)}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${Array.from({length:count},(_,i)=>`<col min="${i+1}" max="${i+1}" width="${i<2?18:22}" customWidth="1"/>`).join('')}</cols><sheetData>${rows.map((row,r)=>`<row r="${r+1}">${row.map((cell,c)=>{const value=cell&&typeof cell==='object'?cell.v:cell,style=r===0?1:cell&&typeof cell==='object'?cell.s||0:0,ref=column(c)+(r+1);return typeof value==='number'&&Number.isFinite(value)?`<c r="${ref}" s="${style}"><v>${value}</v></c>`:`<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;}).join('')}</row>`).join('')}</sheetData><autoFilter ref="A1:${column(count-1)}${Math.max(1,rows.length)}"/></worksheet>`;
}
export function createWorkbook(sheets){
 const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
 const styles=`<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="等线"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="等线"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF16365D"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
 return zip([
  ['[Content_Types].xml',`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
  ['_rels/.rels',`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
  ['xl/workbook.xml',`<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rel}"><bookViews><workbookView/></bookViews><sheets>${sheets.map((s,i)=>`<sheet name="${xml(s.name)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets></workbook>`],
  ['xl/_rels/workbook.xml.rels',`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_,i)=>`<Relationship Id="rId${i+1}" Type="${rel}/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length+1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
  ['xl/styles.xml',styles],...sheets.map((s,i)=>['xl/worksheets/sheet'+(i+1)+'.xml',worksheet(s.rows)])
 ]);
}
export function buildMonthlyCommissionWorkbook(db,rules,actor,month){
 const detail=monthlyCommissionDetails(db,rules,actor,month),model=detail.commission,rows=model.realtime_previews;
 const accounts=new Map(model.month_accounts.map(a=>[a.sales_id,a]));
 const contracts=new Map(all(db,'SELECT c.id,c.name,c.contract_no,c.created_at,c.customer_id,cu.name customer_name FROM contracts c JOIN customers cu ON cu.id=c.customer_id').map(c=>[c.id,{...c,contract_no:c.contract_no||code('HT',c.id,c.created_at)}]));
 const payments=new Map(all(db,'SELECT id,pay_date,amount FROM payments').map(p=>[p.id,p]));
 const refunds=new Map(all(db,'SELECT id,refund_date,amount,reason FROM payment_refunds').map(r=>[r.id,r]));
 const users=new Map(all(db,'SELECT id,name FROM users').map(u=>[u.id,u.name]));
 const common=['统计月份','统计时间','范围','规则版本','封账版本'];
 const tail=(row)=>[month,detail.generated_at,detail.scope,row?.policy_version||row?.policy?.version||row?.scheme||'',row?.month_closure?.version||'未封账'];
 const summary=[['提成人','个人产品提成(元)','开发运维提成(元)','固定比例产品提成(元)','个人退款冲减(元)','个人金额调整(元)','个人合计(元)','团队管理提成合计(元)','个人与团队总计(元)','金额状态','最近封账调整原因',...common]];
 for(const id of new Set(rows.map(r=>r.sales_id))){
  const person=rows.find(r=>r.sales_id===id&&r.kind==='personal'),team=rows.find(r=>r.sales_id===id&&r.kind==='management'),part=type=>{const c=person?.components?.find(c=>c.type===type);return c?c.total:0;};
  const fixed=(person?.components||[]).filter(c=>c.type.startsWith('fixed:')),fixedTotal=fixed.some(c=>c.total==null)?null:fixed.reduce((s,c)=>s+c.total,0),p=person?total(person):0,t=team?total(team):0;
  summary.push([person?.name||team?.name||users.get(id),money(part('product')),money(part('service')),money(fixedTotal),money(part('refund')),money(part('adjustment')),money(p),money(t),money(p==null||t==null?null:p+t),[person,team].filter(Boolean).some(isCommissionPending)?'暂算／待核对':accounts.get(id)?.closure?'已封账':'已计算',accounts.get(id)?.closure?.reason||'',...tail(person||team)]);
 }
 const header=['提成人','来源销售','客户','合同编号','合同名称','产品／内容','业务线','到账编号','到账日期','退款编号','退款日期','本笔分项回款(元)','系统回款毛利(元)','管理员核定毛利(元)','计提口径','计提基数(元)','比例','提成金额(元)','金额状态','核定／调整依据',...common];
 const personal=[header],management=[header],issues=[['提成人','提成类型','合同编号','合同名称','问题','影响','建议操作',...common]];
 for(const row of rows){
  for(const line of row.lines||[]){
   const contract=contracts.get(line.contract_id),payment=payments.get(line.payment_id),refund=refunds.get(line.refund_id),liveMargin=detail.margin_rows.find(m=>m.payment_id===line.payment_id&&m.item_id===line.item_id);
   const proof=row.month_closure?row.evidence?.find(e=>e.payment_id===line.payment_id):null;
   const frozen=(proof?.review_lines||proof?.catalog_lines)?.find(i=>i.item_id===line.item_id);
   const margin=row.month_closure?(frozen?{received:frozen.received,system_margin:Object.hasOwn(frozen,'system_gross_margin')?frozen.system_gross_margin:frozen.gross_margin,actual_margin:Object.hasOwn(frozen,'actual_gross_margin')?frozen.actual_gross_margin:frozen.gross_margin,business_line:frozen.business_line,review:frozen.margin_review}:null):liveMargin;
   const value=Object.hasOwn(line,'entitlement')?line.entitlement:line.amount;
   (row.kind==='management'?management:personal).push([row.name,users.get(line.owner_id)||liveMargin?.sales_name||row.kind==='personal'&&row.name||'',contract?.customer_name||'',contract?.contract_no||line.contract_no||'',line.contract_name||contract?.name||'',line.product||'',margin?.business_line||line.business_line||'',line.payment_id||'',proof?.date||payment?.pay_date||'',line.refund_id||'',refund?.refund_date||'',money(refund?-refund.amount:margin?.received),money(margin?.system_margin),money(margin?.actual_margin),commissionBasisLabel(row,line),money(line.base),percent(line.rate),money(value),value==null?'待核对':line.provisional?'暂算':row.month_closure?'已封账':'已计算',[margin?.review?.reason,line.reason,row.month_closure?.live_changed?'来源已变化；本行采用当前有效封账版本的计算依据':null,!line.payment_id&&line.contract_id?'历史封账未保存逐笔到账关联，保留原明细':null].filter(Boolean).join('；'),...tail(row)]);
  }
  for(const issue of [...(row.contract_issues||[]),...(row.notices||[])].filter(i=>i.pending)){
   const c=contracts.get(issue.contract_id);issues.push([row.name,row.kind==='management'?'团队管理提成':'个人提成',c?.contract_no||'',issue.contract_name||c?.name||'',issue.message||'', '暂算或尚未计入完整金额',issue.action||'核对计算依据',...tail(row)]);
  }
 }
 const history=[['记录类型','人员','所属月份','合同编号','合同名称','产品','到账编号','修改前毛利(元)','修改后毛利(元)','修改前提成合计(元)','修改后提成合计(元)','版本','原因','修改人','修改时间','关联编号','导出时间']];
 const reviews=new Map(detail.history.map(r=>[r.id,r]));
 for(const r of detail.history){const prior=reviews.get(r.previous_id),before=prior?.action==='set'&&prior.source_fingerprint===r.source_fingerprint?prior.margin:r.system_margin;history.push([r.action==='restore'?'恢复系统计算':'核定毛利',r.sales_name,r.period,r.contract_no||'',r.contract_name,r.product,r.payment_id,money(before),money(r.action==='restore'?r.system_margin:r.margin),'','',r.version,r.reason,r.reviewer_name,r.created_at,'毛利核定 #'+r.id,detail.generated_at]);}
 const priorByMember=new Map();
 for(const r of all(db,'SELECT * FROM commission_month_closures WHERE period=? ORDER BY sales_id,version',month).filter(r=>actor.role==='admin'||r.sales_id===actor.id)){
  const before=priorByMember.get(r.sales_id);priorByMember.set(r.sales_id,r.total);
  history.push([r.action==='confirm'?'确认封账':r.action==='adjust'?'管理员金额调整':'重新核算封账',users.get(r.sales_id)||'',r.period,'','','','','','',money(before),money(r.total),r.version,r.reason,users.get(r.created_by)||'',r.created_at,'月度封账 #'+r.id,detail.generated_at]);
 }
 // Team rows describe the same cash as the source salesperson. They are separate
 // sheets so cash/gross margin cannot be mistaken for additional company income.
 const sheets=[{name:'人员汇总',rows:summary},{name:'个人提成明细',rows:personal},{name:'团队提成明细',rows:management},{name:'调整记录',rows:history},{name:'待核对事项',rows:issues}];
 return {filename:'千帆CRM-'+month+'-'+(actor.role==='admin'?'全部':'个人')+'提成明细.xlsx',mime:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',content:createWorkbook(sheets).toString('base64'),period:month,generated_at:detail.generated_at,scope:detail.scope,sheet_counts:sheets.map(s=>({name:s.name,rows:s.rows.length-1}))};
}
