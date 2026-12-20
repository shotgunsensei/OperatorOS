import test from 'node:test';
import assert from 'node:assert/strict';
import {verifiesPetDispatchOpening as verify} from '../src/components/industry/pet-dispatch-opening-receipt.ts';
type Row=Parameters<typeof verify>[0];
const visit={id:'visit-1',tenantId:'workspace-1',version:2,data:{workerQualificationId:'qualification-1',date:'2027-06-10',startTime:'11:00'}};
const saved:Row={id:'incident-1',tenantId:visit.tenantId,kind:'visit_dispatch',title:'Dispatch incident',status:'open',version:1,
  updatedAt:'2027-06-10T10:00:00Z',data:{visitId:visit.id,originalBookingVersion:visit.version,originalQualificationId:'qualification-1',
    visitDate:'2027-06-10',visitTime:'11:00',incident:'missed',incidentNote:'Worker did not arrive.'}};

test('Pet dispatch receipt confirms the exact visit, assignment, incident and note',()=>{
  assert.equal(verify(saved,visit,'missed','Worker did not arrive.'),true);
  for(const data of [{visitId:'another-visit'},{originalBookingVersion:1},{originalQualificationId:'another-assignment'},
    {visitDate:'2027-06-11'},{visitTime:'12:00'},{incident:'late'},{incidentNote:'Different private note'},{incidentNote:null}]){
    assert.equal(verify({...saved,data:{...saved.data,...data}},visit,'missed','Worker did not arrive.'),false);
  }
  for(const meta of [{id:''},{tenantId:'another-workspace'},{kind:'service_booking'},{status:'closed_no_change'},{version:2}]){
    assert.equal(verify({...saved,...meta},visit,'missed','Worker did not arrive.'),false);
  }
});
