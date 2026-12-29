import type {FoodRegisterOrderInput,FoodRegisterSelection,FoodRegisterStopBinding} from '@/lib/auth';
import {exactHeldQuote,type HeldAttempt} from './food-exact-held-quote';

const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const key=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,48}$/.test(v);
const revision=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=2147483647;
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const money=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=999999999;
const channel=(v:unknown):v is FoodRegisterOrderInput['channel']=>v==='walk-up'||v==='pickup';
function validLines(v:unknown):v is FoodRegisterSelection[]{
 return Array.isArray(v)&&v.length>=1&&v.length<=50&&v.every(l=>l&&key(l.itemId)&&key(l.variantId)&&Number.isSafeInteger(l.quantity)&&l.quantity>=1&&l.quantity<=100&&
   Array.isArray(l.modifierIds)&&l.modifierIds.length<=64&&l.modifierIds.every(key)&&new Set(l.modifierIds).size===l.modifierIds.length);
}
function validStop(v:unknown):v is FoodRegisterStopBinding{
 const s=v as FoodRegisterStopBinding;return !!s&&uuid(s.stopId)&&revision(s.planRevision)&&iso(s.windowStart)&&iso(s.windowEnd)&&Date.parse(s.windowStart)<Date.parse(s.windowEnd);
}
export type LocalCartDraft={menuId:string;channel:FoodRegisterOrderInput['channel'];tipText:string;lines:FoodRegisterSelection[];stopMenu?:FoodRegisterStopBinding};
export function readLocalCartDraft(raw:string|null):LocalCartDraft|null{
 if(raw===null)return null;
 const d=JSON.parse(raw) as LocalCartDraft;
 if(!d||!uuid(d.menuId)||!channel(d.channel)||typeof d.tipText!=='string'||d.tipText.length>20||!validLines(d.lines)||(d.stopMenu!==undefined&&!validStop(d.stopMenu)))throw Error('Saved unsent cart cannot be verified');
 // No notes, identity, payment data or customer contact stored for an unsent draft.
 return {menuId:d.menuId,channel:d.channel,tipText:d.tipText,lines:d.lines.map(l=>({itemId:l.itemId,variantId:l.variantId,quantity:l.quantity,modifierIds:[...l.modifierIds]})),
  ...(d.stopMenu?{stopMenu:{stopId:d.stopMenu.stopId,planRevision:d.stopMenu.planRevision,windowStart:d.stopMenu.windowStart,windowEnd:d.stopMenu.windowEnd}}:{})};
}
export function readHeldAttemptMarker(raw:string|null,station:string,drawer:string):HeldAttempt|null{
 if(raw===null)return null;
 const a=JSON.parse(raw) as HeldAttempt,o=a?.order,q=a?.quote;
 if(!a||!uuid(a.id)||!o||!uuid(o.expectedMenuId)||!channel(o.channel)||typeof o.note!=='string'||o.note.length>300||!money(o.tipCents)||!validLines(o.lines)||
   (o.stopMenu!==undefined&&!validStop(o.stopMenu))||!q||!money(q.subtotalCents)||!money(q.totalCents)||q.discountCents!==0||q.tipCents!==o.tipCents||
   !Array.isArray(q.lines)||q.lines.length!==o.lines.length||q.lines.some((l,i)=>!Array.isArray(l.modifiers)||l.itemId!==o.lines[i].itemId||l.variantId!==o.lines[i].variantId||
    l.quantity!==o.lines[i].quantity||l.modifiers.length!==o.lines[i].modifierIds.length||!l.modifiers.every(m=>o.lines[i].modifierIds.includes(m.id))))throw Error('Saved hold cannot be verified');
 if(a.pickup&&(!uuid(a.pickup.stopId)||!revision(a.pickup.planRevision)||typeof a.pickup.slotStart!=='string'||o.channel!=='pickup'||!o.stopMenu||
   o.stopMenu.stopId!==a.pickup.stopId||o.stopMenu.planRevision!==a.pickup.planRevision))throw Error('Saved reviewed pickup cannot be verified');
 const synthetic={id:a.id,stationId:station,drawerId:drawer,menuId:o.expectedMenuId,channel:o.channel,note:o.note.trim(),version:1,remainingCents:q.totalCents,voidedAt:null,quote:q,...(o.stopMenu?{stopMenu:o.stopMenu}:{})};
 if(!exactHeldQuote(synthetic,a,station,drawer))throw Error('Saved hold quote cannot be verified');
 return a;
}
