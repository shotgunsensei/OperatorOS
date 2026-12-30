import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const {build}=req('esbuild') as typeof import('esbuild');
test('Offline trial tally stores fixed encrypted choices only, scoped and expiring',async({page})=>{
 const result=await build({stdin:{resolveDir:web,loader:'ts',contents:`import * as vault from './src/components/industry/pet-trial-restart-store';Object.assign(window,{trialVault:vault});`},bundle:true,write:false,format:'iife',platform:'browser'});
 await page.route('**/*',r=>r.request().url()==='http://localhost:53177/'?r.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>Isolated offline trial store</title>'}):r.abort());
 await page.goto('http://localhost:53177/');await page.addScriptTag({content:result.outputFiles[0].text});
 const resultData=await page.evaluate(async()=>{
  const v=(window as unknown as {trialVault:typeof import('../src/components/industry/pet-trial-restart-store')}).trialVault;
  const a='a'.repeat(64),b='b'.repeat(64),fixed=['training_trial_met','training_trial_not_met','training_trial_met'] as const;
  const id=await v.sealPetTrialRestart(a,[...fixed]),wrong=await v.openPetTrialRestart(b),exact=await v.openPetTrialRestart(a);
  let rejected=false;try{await v.sealPetTrialRestart(a,['training_trial_met']);}catch{rejected=true;}
  const expiry=Date.now()+1000;await v.sealPetTrialRestart(a,[...fixed],expiry);
  const clock=Date.now;let expired;try{Date.now=()=>expiry+1;expired=await v.openPetTrialRestart(a);}finally{Date.now=clock;}
  const absent=await v.openPetTrialRestart(a);return {id,wrong,exact:exact?.choices,rejected,expired,absent};
 });
 expect(resultData.id).toMatch(/^[a-f0-9-]+$/i);expect(resultData.wrong).toBeNull();expect(resultData.exact).toEqual(['training_trial_met','training_trial_not_met','training_trial_met']);expect(resultData.rejected).toBe(true);expect(resultData.expired).toBeNull();expect(resultData.absent).toBeNull();
});
