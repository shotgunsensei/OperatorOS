import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {preventiveRoute,printPreventiveRoute,samePreventiveRoute} from '../src/components/industry/property-preventive-print-route.ts';
const fixture={units:[{id:'a',name:'Unit <A>'},{id:'b',name:'Unit B'}],plans:[
 {id:'p1',unitId:'a',assetLabel:'Boiler <hot>',checkScope:'Check <pressure>',intervalDays:7,nextDue:'2026-12-21',timing:'overdue'},
 {id:'p2',unitId:'a',assetLabel:'Pump',checkScope:'Check pump',intervalDays:7,nextDue:'2026-12-23',timing:'due'},
 {id:'p3',unitId:'b',assetLabel:'Boiler',checkScope:'Other unit',intervalDays:7,nextDue:'2026-12-22',timing:'due'},
 {id:'p4',unitId:'a',assetLabel:'Boiler later',checkScope:'Future',intervalDays:7,nextDue:'2027-01-01',timing:'upcoming'},
 {id:'p5',unitId:'a',assetLabel:'Boiler blocked',checkScope:'Blocked',intervalDays:7,nextDue:'2026-12-20',timing:'blocked'}]};
test('route only includes selected in-scope due items and escapes printable HTML',()=>{
 const route=preventiveRoute(fixture,'a','boiler');
 assert.deepEqual(route?.map(x=>x.id),['p1']);
 const html=printPreventiveRoute(route!);
 assert.match(html,/Unit &lt;A&gt;/);assert.match(html,/Check &lt;pressure&gt;/);
 assert.doesNotMatch(html,/Other unit|Future|Blocked|Check <pressure>/);
 assert.match(html,/Observation/);
});
test('fresh exact route must match changed source, due date and unit; duplicates fail closed',()=>{
 const route=preventiveRoute(fixture,'a','');
 assert.equal(samePreventiveRoute(route,preventiveRoute({...fixture,plans:[...fixture.plans].reverse()},'a','')),true);
 assert.equal(samePreventiveRoute(route,preventiveRoute({...fixture,plans:fixture.plans.map(p=>p.id==='p1'?{...p,nextDue:'2026-12-22'}:p)},'a','')),false);
 assert.equal(samePreventiveRoute(route,preventiveRoute(fixture,'b','')),false);
 assert.equal(preventiveRoute({...fixture,plans:[...fixture.plans,fixture.plans[0]]},'a',''),null);
 assert.equal(preventiveRoute(fixture,'missing',''),null);
});
