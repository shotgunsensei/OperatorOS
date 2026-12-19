import test from 'node:test';
import assert from 'node:assert/strict';
import {filterAssignedArcInspections} from '../src/components/industry/property-arc-due-filter';

const rows=[
  {id:'a',title:'Façade paint',unitId:'105-B',window:'overdue',directive:'Private source-only text'},
  {id:'b',title:'Fence paint',unitId:'205-B',window:'today'},
  {id:'c',title:'Porch',unitId:'105-A',window:'upcoming'},
] as const;
const ids=(value:string,window:Parameters<typeof filterAssignedArcInspections>[2]='all')=>
  filterAssignedArcInspections(rows,value,window).map(row=>row.id);

test('combines case and accent tolerant title/unit search with the exact due window',()=>{
  assert.deepEqual(ids('  FACADE 105-B  ','overdue'),['a']);
  assert.deepEqual(ids('PAINT','today'),['b']);
  assert.deepEqual(ids('105','upcoming'),['c']);
  assert.deepEqual(ids('porch','today'),[]);
});
test('does not search hidden notes or IDs, reclassify windows or alter result order',()=>{
  assert.deepEqual(ids('private'),[]);
  assert.deepEqual(ids('id:a'),[]);
  assert.deepEqual(ids('   '),['a','b','c']);
  assert.deepEqual(ids('105'),['a','c']);
});
