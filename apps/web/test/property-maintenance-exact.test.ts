import assert from 'node:assert/strict';
import test from 'node:test';
import {currentMaintenanceOrder,confirmsMaintenanceChange,confirmsNewMaintenanceOrder} from '../src/components/industry/property-maintenance-exact.ts';
const order={tenantId:'tenant',id:'order',kind:'maintenance',title:'Repair',status:'awaiting_acceptance',version:4,
 data:{unitId:'unit',dueDate:'2027-06-06',scheduledDate:'2027-06-05',assignee:'Vendor',priority:'urgent',category:'plumbing',description:'Leak',resolution:'Fixed',reviewNote:null}};
test('manager review uses exact current order, unit, version and vendor resolution',()=>{
 assert.equal(currentMaintenanceOrder(order,order,'tenant'),true);
 assert.equal(currentMaintenanceOrder(order,{...order,version:5},'tenant'),false);
 assert.equal(currentMaintenanceOrder(order,{...order,data:{...order.data,unitId:'other'}},'tenant'),false);
 assert.equal(currentMaintenanceOrder(order,{...order,data:{...order.data,resolution:'Other'}},'tenant'),false);
 const patch={reviewNote:'Verified pressure test'},saved={...order,version:5,status:'accepted',data:{...order.data,...patch}};
 assert.equal(confirmsMaintenanceChange(order,'accepted',patch,saved),true);
 for(const wrong of [{...saved,id:'other'},{...saved,tenantId:'other'},{...saved,status:'scheduled'},{...saved,data:{...saved.data,dueDate:'2027-06-07'}},{...saved,data:{...saved.data,reviewNote:'Other'}}])
  assert.equal(confirmsMaintenanceChange(order,'accepted',patch,wrong),false);
 assert.equal(confirmsMaintenanceChange(order,'scheduled',{reviewNote:'Check again',resolution:null},
  {...order,version:5,status:'scheduled',data:{...order.data,reviewNote:'Check again',resolution:null}}),true);
});
test('issue report accepts only a new exact reported order tied to the selected unit',()=>{
 const data={...order.data,assignee:null,scheduledDate:null,resolution:null,reviewNote:null};
 const saved={...order,version:1,status:'reported',data};
 assert.equal(confirmsNewMaintenanceOrder('tenant',order.title,data,[],saved),true);
 assert.equal(confirmsNewMaintenanceOrder('tenant',order.title,data,['order'],saved),false);
 assert.equal(confirmsNewMaintenanceOrder('tenant',order.title,data,[],{...saved,data:{...saved.data,unitId:'other'}}),false);
});
