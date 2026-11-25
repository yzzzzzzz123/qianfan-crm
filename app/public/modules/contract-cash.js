export const effectiveContract = c => !c.retired_at && !c.terminated_at && c.lifecycle !== '草稿';
export const receivableAmount = c => c.termination_receivable ?? c.amount;
export function cashMovementSummary(payments) {
  const refunds=payments.filter(p=>p.record_type==='refund').length,receipts=payments.length-refunds;
  return {label:refunds?'净回款':'实际到账',countText:refunds?`${receipts} 笔到账 · ${refunds} 笔退款`:`${receipts} 笔到账`,dateBasis:refunds?'到账及退款日':'实际到账日'};
}
export function cashMovementReference(payment) {
  if(!payment?.id)return '';
  return payment.record_type==='refund'?`退款 #${payment.id} · 原到账 #${payment.receipt_id}`:`到账 #${payment.id}`;
}
export function cashMovements(contract) {
  return (contract.payments || []).filter(p => p.status === '已到账' && !p.voided_at && p.record_type !== 'plan').flatMap(p => [
    p,
    ...(p.refunds || []).filter(r => !r.voided_at).map(r => ({...r,pay_date:r.refund_date,amount:-r.amount,product_amount:-r.product_amount,status:'已到账',record_type:'refund',receipt_id:p.id})),
  ]);
}
