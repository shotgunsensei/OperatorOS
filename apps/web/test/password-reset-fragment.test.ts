import assert from 'node:assert/strict';
import test from 'node:test';
import { takePasswordResetFragment } from '../src/lib/password-reset-fragment';

const TOKEN='a'.repeat(64);
function fixture(url:string){
  const location=new URL(url);
  const replaced:string[]=[];
  const history={state:{},replaceState(_state:unknown,_unused:string,value?:string|URL|null){replaced.push(String(value));}};
  return {location,history,replaced};
}

test('canonical reset fragment is kept in memory and immediately removed from the request/history URL',()=>{
  const f=fixture('https://auth.operatoros.net/login?mode=reset-password#token='+TOKEN);
  assert.equal(takePasswordResetFragment(f.location,f.history),TOKEN);
  assert.deepEqual(f.replaced,['/login?mode=reset-password']);
  assert.ok(!f.replaced[0]!.includes(TOKEN));
});
test('malformed and ambiguous reset fragments are erased without selecting a token; other pages are untouched',()=>{
  for(const hash of ['#token=bad','#token='+TOKEN+'&token='+'b'.repeat(64)]){
    const f=fixture('https://auth.operatoros.net/login?mode=reset-password'+hash);
    assert.equal(takePasswordResetFragment(f.location,f.history),null);
    assert.deepEqual(f.replaced,['/login?mode=reset-password']);
  }
  for(const url of ['https://operatoros.net/login?mode=reset-password#token='+TOKEN,'http://auth.operatoros.net/login?mode=reset-password#token='+TOKEN,'https://auth.operatoros.net/app?mode=reset-password#token='+TOKEN,'https://auth.operatoros.net/login?mode=login#token='+TOKEN,'https://auth.operatoros.net/login?mode=reset-password']){
    const f=fixture(url);
    assert.equal(takePasswordResetFragment(f.location,f.history),null);
    assert.deepEqual(f.replaced,[]);
  }
});
test('loopback development can consume its own reset fragment without preserving the secret in history',()=>{
  const f=fixture('http://localhost:5000/login?mode=reset-password#token='+TOKEN);
  assert.equal(takePasswordResetFragment(f.location,f.history),TOKEN);
  assert.deepEqual(f.replaced,['/login?mode=reset-password']);
});
