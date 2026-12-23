import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { lunchBreakGames,lunchBreakHostPathAllowed } from '../../../packages/modules/lunch-break.js';
import {getAppIdentity} from '../src/lib/app-logos.js';
const game=()=>lunchBreakGames().find(entry=>entry.id==='shadow-ducks');
test('published Shadow Ducks uses the exact plural HTTPS host and normal Lunch Break readiness controls',()=>{
 assert.equal(game()?.name,'Shotgun Ninjas: Shadow Ducks');
 assert.equal(game()?.url,'https://shadowducks.operatoros.net/');
 assert.equal(game()?.status,'site');
 assert.equal(lunchBreakGames({LUNCH_BREAK_SHADOW_DUCKS_READY:'false'}).find(g=>g.id==='shadow-ducks')?.status,'planned');
 assert.equal(lunchBreakGames({LUNCH_BREAK_SHADOW_DUCKS_URL:'https://games.example.com/'}).find(g=>g.id==='shadow-ducks')?.status,'planned');
 assert.equal(lunchBreakGames({LUNCH_BREAK_SHADOW_DUCKS_URL:'https://games.example.com/?token=opaque',LUNCH_BREAK_SHADOW_DUCKS_READY:'true'}).find(g=>g.id==='shadow-ducks')?.url,null);
});
test('Shadow Ducks assets are local, distinct, and strictly allowed on the isolated Lunch Break host',()=>{
 const id=getAppIdentity('shadow-ducks');
 assert.ok(id);
 const base=new URL('../public/',import.meta.url);
 const mark=readFileSync(new URL(id.src.slice(1),base));
 assert.equal(createHash('sha256').update(mark).digest('hex'),'790fc3eb075bd0f4fb6637541598f94c8f75b659ca372be4847c11ff73d0fa3e');
 const hero=readFileSync(new URL(id.hero.slice(1),base)),thumbnail=readFileSync(new URL(id.thumbnail.slice(1),base));
 for(const [file,limit] of [[hero,180*1024],[thumbnail,44*1024]] as const){
  assert.equal(file.subarray(8,12).toString(),'WEBP');assert.ok(file.length<=limit);
 }
 assert.notEqual(createHash('sha256').update(hero).digest('hex'),createHash('sha256').update(thumbnail).digest('hex'));
 assert.equal(lunchBreakHostPathAllowed('GET',id.src),true);
 assert.equal(lunchBreakHostPathAllowed('HEAD',id.hero),true);
 assert.equal(lunchBreakHostPathAllowed('POST',id.hero),false);
 assert.equal(lunchBreakHostPathAllowed('GET','/app-logos/unrelated.png'),false);
 assert.equal(lunchBreakHostPathAllowed('GET','/app-brand/shadow-ducks-other.webp'),false);
 assert.equal(lunchBreakHostPathAllowed('GET','/api/auth/me'),false);
});
