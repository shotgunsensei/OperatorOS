import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { stopChild } from './lib/process.mjs';
import { signalRuntimeChildren } from '../start-unified-runtime.mjs';

test('already signal-terminated child neither receives another signal nor creates a grace timer', async () => {
  const child = Object.assign(new EventEmitter(), {exitCode:null,signalCode:'SIGTERM'});
  child.kill = () => assert.fail('an already exited process cannot be stopped again');
  await stopChild(child,{graceMs:25});
  assert.equal(child.listenerCount('exit'),0);
});

test('a synchronous child exit during signal delivery does not race its shutdown listener', async () => {
  const child = Object.assign(new EventEmitter(), {exitCode:null,signalCode:null});
  const delivered=[];
  child.kill = signal => {
    delivered.push(signal);
    child.signalCode=signal;
    child.emit('exit',null,signal);
    return true;
  };
  await stopChild(child,{graceMs:25});
  assert.deepEqual(delivered,['SIGTERM']);
  assert.equal(child.listenerCount('exit'),0);
});

test('Linux stubborn child is reaped before the helper returns', {skip:process.platform==='win32'}, async () => {
  const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{}); process.stdout.write('ready'); setInterval(()=>{},1000);"],{
    stdio:['ignore','pipe','ignore'],
  });
  try{
    await once(child.stdout,'data');
    await stopChild(child,{graceMs:75});
    assert.equal(child.signalCode,'SIGKILL');
  }finally{
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  }
});

test('unified runtime sends its forced signal when SIGTERM did not actually exit the owned child', () => {
  const delivered=[];
  const child={
    exitCode:null, signalCode:null, killed:false,
    kill(signal){
      delivered.push(signal);
      this.killed=true; // Node marks signal delivery, not an exit.
      return true;
    },
  };
  const exited={exitCode:null,signalCode:'SIGTERM',killed:true,kill:()=>assert.fail('already exited')};
  signalRuntimeChildren(new Set([child,exited]),'SIGTERM');
  signalRuntimeChildren(new Set([child,exited]),'SIGKILL');
  assert.deepEqual(delivered,['SIGTERM','SIGKILL']);
});
