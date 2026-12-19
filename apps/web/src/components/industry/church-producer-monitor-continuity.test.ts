import assert from 'node:assert/strict';
import test from 'node:test';
import { continuous, rememberMonitorBasis, type MonitorBasis } from './church-producer-monitor-continuity';

const held={
  serviceRevision:5, controlRevision:9, verifiedAt:1000,
  current:{id:'cue-a',revision:7}, next:null, held:true,
  hold:{reason:'safety-check',recordedAt:500},
} satisfies MonitorBasis & {hold:{reason:string;recordedAt:number}};
test('the same control revision cannot replace the pause reason or recorded time',()=>{
  for(const hold of [{reason:'crew-not-ready',recordedAt:500},{reason:'safety-check',recordedAt:501}]){
    const next={...held,verifiedAt:2000,hold};
    assert.equal(continuous(held,next),false);
  }
});
test('unchanged or missing receipt does not falsely contradict a still-held cue',()=>{
  assert.equal(continuous(held,{...held,verifiedAt:2000}),true);
  const legacy={...held,hold:undefined,verifiedAt:2000};
  assert.equal(continuous(held,legacy),true);
  const retained=rememberMonitorBasis(held,legacy);
  assert.equal(continuous(retained,{...held,verifiedAt:3000,hold:{...held.hold,recordedAt:999}}),false);
});
test('independently advanced control may report a new exact hold',()=>{
  const next={...held,controlRevision:11,verifiedAt:2000,hold:{reason:'technical-check',recordedAt:1500}};
  assert.equal(continuous(held,next),true);
});
