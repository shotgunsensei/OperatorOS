import assert from 'node:assert/strict';
import test from 'node:test';
import {petVisitInvoiceEligibility} from '../src/components/industry/pet-invoice-eligibility';

const row=(id:string,kind:string,status:string,data:Record<string,unknown>={},tenantId='local')=>({id,kind,status,data,tenantId});
test('completed visit eligibility distinguishes package visits, draft and approved invoices, and a voided draft',()=>{
 const invoice=(id:string,status:string,visitId:string,tenantId='local')=>row(id,'visit_invoice',status,{visitId},tenantId);
 const history=[
  invoice('first','voided','one'),
  invoice('second','draft','two'),
  invoice('third','approved','three'),
  invoice('neighbor','approved','one','different'),
  invoice('unknown','unexpected','five'),
 ];
 const result=[
  row('one','service_booking','completed'),
  row('two','service_booking','completed'),
  row('three','service_booking','completed'),
  row('four','service_booking','completed',{packageId:'package'}),
  row('five','service_booking','completed'),
  row('six','service_booking','scheduled'),
 ].map(visit=>petVisitInvoiceEligibility(visit,history));
 assert.deepEqual(result,['eligible','draft','approved','package','existing','not-completed']);
});
