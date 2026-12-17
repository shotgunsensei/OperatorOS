/** Test support only. No process, webhook, database, provider or funds are connected. */
import {createHash} from 'node:crypto';
import {readDiscountableRegisterQuote} from '../../src/lib/industry/food-register-discount-quote.js';

type Scope={tenant:string;truck:string;station:string;receipt:string;order:string;menu:string;orderVersion:number};
const scopeKeys=['tenant','truck','station','receipt','order','menu','orderVersion'] as const;
const fixtureId=(id:unknown)=>typeof id==='string'&&/^fixture-[a-z0-9-]{1,76}$/.test(id);
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const states=['attempted','declined','canceled','paid'] as const;
type State=(typeof states)[number];
type Observation=Scope&{attempt:string;eventId:string;seq:number;kind:State;currency:string;amountCents:number;quoteDigest:string};
export function freezeRehearsalQuote(scope:Scope,raw:unknown){
  const quote=readDiscountableRegisterQuote(raw);
  if(!quote||!scopeKeys.slice(0,-1).every(key=>fixtureId(scope[key]))||!Number.isSafeInteger(scope.orderVersion)||scope.orderVersion<1)
    throw new Error('Verify the synthetic undiscounted quote and exact scope first.');
  const exact=Object.freeze({tenant:scope.tenant,truck:scope.truck,station:scope.station,receipt:scope.receipt,order:scope.order,
    menu:scope.menu,orderVersion:scope.orderVersion,itemsCents:quote.taxableCents,taxCents:quote.taxCents,tipCents:quote.tipCents,totalCents:quote.totalCents});
  const frozenShape={taxBasisPoints:quote.taxBasisPoints,lines:quote.lines.map(line=>({
    name:line.name,quantity:line.quantity,baseCents:line.baseCents,unitCents:line.unitCents,modifiers:line.modifiers,lineCents:line.lineCents,
  }))};
  return Object.freeze({...exact,digest:hash(['operatoros-fixture-food-card-v1',exact,frozenShape])});
}
type Frozen=ReturnType<typeof freezeRehearsalQuote>;
type Attempt={attempt:string;state:State|'waiting_for_attempt'};
export function reconcileRehearsalTicket(quote:Frozen,events:readonly Observation[]){
  const withheld=(reason:string,attempts:Attempt[]=[])=>( {attempts,receipt:null,reason} );
  if(events.length>64)return withheld('fixture_limit');
  const ids=new Map<string,{fingerprint:string;event:Observation}>();
  const perAttempt=new Map<string,Map<number,Observation>>();
  for(const event of events){
    if(!scopeKeys.every(key=>event[key]===quote[key]))continue;
    if(event.quoteDigest!==quote.digest||event.currency!=='USD'||event.amountCents!==quote.totalCents||
      !Number.isSafeInteger(event.amountCents)||!fixtureId(event.eventId)||!fixtureId(event.attempt)||
      !Number.isSafeInteger(event.seq)||event.seq<1||event.seq>64||!states.includes(event.kind))
      return withheld('conflicting_evidence');
    const fingerprint=hash([event.attempt,event.seq,event.kind,event.currency,event.amountCents,event.quoteDigest]);
    const known=ids.get(event.eventId);
    if(known){
      if(known.fingerprint!==fingerprint)return withheld('conflicting_evidence');
      continue;
    }
    ids.set(event.eventId,{fingerprint,event});
    const ordered=perAttempt.get(event.attempt)??new Map<number,Observation>();
    if(ordered.has(event.seq))return withheld('conflicting_evidence');
    ordered.set(event.seq,event);perAttempt.set(event.attempt,ordered);
  }
  const attempts:Attempt[]=[];
  for(const [attempt,milestones] of [...perAttempt].sort(([a],[b])=>a.localeCompare(b))){
    const ordered=[...milestones.values()].sort((a,b)=>a.seq-b.seq);
    const first=ordered[0],last=ordered.at(-1)!;
    if(first.kind!=='attempted'){
      if(ordered.length!==1||first.seq===1)return withheld('conflicting_evidence');
      attempts.push({attempt,state:'waiting_for_attempt'});continue;
    }
    // This is a normalized synthetic protocol, not a provider timestamp contract:
    // one first attempted event, at most one terminal event, and no hidden gaps.
    if(first.seq!==1||ordered.length>2||ordered.length===2&&(last.seq!==2||last.kind==='attempted'))
      return withheld('conflicting_evidence');
    attempts.push({attempt,state:last.kind});
  }
  const paid=attempts.filter(a=>a.state==='paid');
  if(paid.length>1)return withheld('multiple_paid_observations',attempts);
  if(paid.length!==1||attempts.some(a=>a.state==='waiting_for_attempt'||a.state==='attempted'))return withheld('no_final_reconciled_payment',attempts);
  const {receipt,order,station,truck,tenant,itemsCents,taxCents,tipCents,totalCents,digest}=quote;
  return {attempts,receipt:{receipt,order,station,truck,tenant,attempt:paid[0].attempt,itemsCents,taxCents,tipCents,totalCents,quoteDigest:digest},reason:null};
}
