type VisitOrInvoice={id:string;tenantId:string;kind:string;status:string;data:Record<string,unknown>};

export function petVisitInvoiceEligibility(visit:VisitOrInvoice,invoices:readonly VisitOrInvoice[]){
 if(visit.kind!=='service_booking'||visit.status!=='completed')return 'not-completed';
 if(visit.data.packageId)return 'package';
 const active=invoices.filter(invoice=>invoice.kind==='visit_invoice'&&invoice.tenantId===visit.tenantId&&
   invoice.data.visitId===visit.id&&invoice.status!=='voided');
 if(active.some(invoice=>invoice.status==='approved'))return 'approved';
 if(active.some(invoice=>invoice.status==='draft'))return 'draft';
 return active.length?'existing':'eligible';
}
