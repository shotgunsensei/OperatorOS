import {test,expect, type Page} from '@playwright/test';
import {createRequire} from 'node:module';
import {dirname,resolve} from 'node:path';

const web=resolve(import.meta.dirname,'..'),req=createRequire(resolve(web,'package.json'));
const {build}=req('esbuild') as typeof import('esbuild');
let bundle:string;
test.beforeAll(async()=>{
 const result=await build({stdin:{resolveDir:web,loader:'tsx',contents:`
 import React from 'react';import {createRoot} from 'react-dom/client';
 import Food from './src/components/industry/FoodTruckOperations';import Pet from './src/components/industry/PetServiceOperations';
 const App=location.pathname==='/food'?Food:Pet;localStorage.setItem('activeTenantId','tenant-sample');
 createRoot(document.getElementById('root')).render(<App tenantId="tenant-sample" canWrite={true}/>);
 `},nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],bundle:true,write:false,outfile:'food-pet-browser-fixture.js',
 format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
 alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}});
 bundle=result.outputFiles.find(f=>f.path.endsWith('.js'))!.text;
});
type Row={id:string;tenantId:string;kind:string;title:string;status:string;version:number;updatedAt:string;data:Record<string,string|number|boolean|null>};
const row=(id:string,kind:string,title:string,status:string,data:Row['data']):Row=>({id,kind,title,status,data,version:1,updatedAt:'2026-12-06T09:30:00Z',tenantId:'tenant-sample'});
async function openFixture(page:Page,app:'food'|'pet',rows:Row[]){
 await page.route('**/*',async r=>{
   const u=new URL(r.request().url());if(u.hostname!=='daily.invalid')return r.abort();
   if(u.pathname==='/'+app)return r.fulfill({contentType:'text/html',body:'<html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body style="margin:12px;background:#161a24;color:#fff;font:16px system-ui"><div id="root"></div></body></html>'});
   if(!u.pathname.includes('/industry-operations'))return r.fallback();
   expect(r.request().headers()['x-tenant-id']).toBe('tenant-sample');
   if(r.request().method()==='GET')return r.fulfill({json:{records:rows,nextCursor:null,capabilities:{manager:true}}});
   const body=r.request().postDataJSON();
   if(r.request().method()==='POST'){
     const status:Record<string,string>={crew_brief:'published',crew_ack:'acknowledged',visit_package:'issued',service_booking:'booked',event_actuals:'recorded'};
     const saved=row('new-'+rows.length,body.kind,body.title,status[body.kind],{...body.data,...(body.kind==='crew_ack'?{acknowledgedByMe:true}:{})});rows.push(saved);
     return r.fulfill({status:201,json:saved});
   }
   if(r.request().method()==='PATCH'){
      const at=rows.findIndex(x=>u.pathname.endsWith('/'+x.id));if(at<0)return r.abort();
      const old=rows[at];expect(body.expectedVersion).toBe(old.version);
      const saved={...old,data:{...old.data,...body.data},status:body.status??old.status,version:old.version+1};rows[at]=saved;
      return r.fulfill({json:saved});
   }
   return r.abort();
 });
 await page.goto('https://daily.invalid/'+app);await page.addScriptTag({content:bundle});
}
test('food shift instructions are issued, acknowledged, and superseded without copying prior receipts',async({page},info)=>{
 await page.setViewportSize({width:390,height:844});
 await openFixture(page,'food',[row('stop','service_event','River market','planned',{date:'2026-12-06',startTime:'10:00',location:'North lot',lead:'Jules',brief:'Open the side hatch.',ordersServed:null,closeout:''})]);
 await page.getByRole('button',{name:'Write first crew brief'}).click();
 await page.getByLabel('Instructions for this edition').fill('Load through the east ramp.');
 await page.getByRole('button',{name:'Publish crew brief'}).click();
 await page.getByRole('button',{name:'Acknowledge as me'}).click();
 await expect(page.getByText('You acknowledged this edition.')).toBeVisible();
 await page.getByRole('button',{name:'Write revised brief'}).click();await page.getByLabel('Instructions for this edition').fill('East ramp closed. Meet at bay three.');
 await page.getByRole('button',{name:'Publish crew brief'}).click();
 await expect(page.getByText('0 acknowledgements',{exact:true})).toBeVisible();
 await page.getByText('Earlier editions (1)').click();
 await expect(page.getByText('Load through the east ramp.',{exact:true})).toBeVisible();
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
 await page.getByRole('region',{name:'Crew briefing board'}).screenshot({path:info.outputPath('crew-shift-mobile.png')});
});
test('pet issuer and booking desk reflect one credit across reservation, completed attendance and reload',async({page},info)=>{
 await page.setViewportSize({width:1024,height:768});
 await openFixture(page,'pet',[row('house','household','Willow household','active',{handoff:''}),row('pet','pet_profile','Moss','active',{householdId:'house',species:'Dog',handling:'Use a quiet entrance.'})]);
 await page.getByRole('button',{name:'Issue visit package'}).click();await page.getByLabel('Package name').fill('Studio pass');
 await page.getByLabel('Number of visits').fill('2');await page.getByLabel('If the pet does not show').selectOption('release');
 await page.getByRole('button',{name:'Issue credits to Moss'}).click();await expect(page.getByRole('region',{name:'Pet visit packages'}).getByRole('article').getByText('Studio pass',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Book service'}).click();
 const f=page.getByRole('form',{name:'Book service'});
 await f.getByLabel('Service',{exact:true}).fill('Leash skills');await f.getByLabel('Visit date').fill('2026-12-06');
 await f.getByLabel('Use a visit package').selectOption({label:'Studio pass · 2 available'});
 await f.getByLabel('Local start time').fill('14:00');await f.getByLabel('Assigned staff member').fill('Jules');await f.getByLabel('Service location').fill('Blue studio');
 await f.getByRole('button',{name:'Save appointment'}).click();await expect(page.getByText('Studio pass · Credit reserved')).toBeVisible();
 await page.getByRole('button',{name:'Check in'}).click();await page.getByRole('button',{name:'Record completion'}).click();
 await page.getByLabel('Follow-up for staff').fill('Repeat calm entry next session.');
 await page.getByLabel('At-home practice for the pet owner (optional)').fill('Practice a calm sit twice before opening the door.');
 await page.getByRole('button',{name:'Complete visit'}).click();
 await expect(page.getByText('Studio pass · Credit used')).toBeVisible();
 await page.getByRole('button',{name:'Refresh'}).click();await page.getByText('Booking ledger (1)').click();
 await expect(page.getByText(/Leash skills: Used \(completed\)/)).toBeVisible();
 await page.setViewportSize({width:390,height:844});
 await page.getByText('At-home practice handouts',{exact:true}).click();
 const practice = page.getByRole('article',{name:'Practice note from 2026-12-06'});
 await expect(practice.getByText('Practice a calm sit twice before opening the door.')).toBeVisible();
 const [download] = await Promise.all([page.waitForEvent('download'),practice.getByRole('button',{name:'Download practice note'}).click()]);
 expect(download.suggestedFilename()).toBe('pet-practice-2026-12-06.txt');
 const stream = await download.createReadStream();
 const pieces:Buffer[] = [];
 for await (const piece of stream) pieces.push(Buffer.from(piece));
 expect(Buffer.concat(pieces).toString('utf8')).toBe('At-home practice for Moss\nVisit date: 2026-12-06\n\nPractice a calm sit twice before opening the door.\n');
 await page.getByRole('region',{name:'Pet visit packages'}).screenshot({path:info.outputPath('pet-visit-wallet.png')});
});
test('pet front desk can isolate a staff agenda and jump past days with no active visits', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  const visit = (id:string, title:string, date:string, staff:string, status='booked') => row(id,'service_booking',title,status,{
    petId:'pet',date,startTime:'14:00',duration:45,staff,location:'Studio',instruction:'',followUp:'',
  });
  await openFixture(page,'pet',[
    row('home','household','Willow household','active',{handoff:''}),
    row('pet','pet_profile','Moss','active',{householdId:'home',species:'Dog',handling:''}),
    visit('a','Phone intake','2026-12-06','Jules'), visit('b','Group lesson','2026-12-06','Nina'),
    visit('c','Cancelled private lesson','2026-12-07','Nina','cancelled'),
    visit('d','Other staff arrival','2026-12-08','Jules'), visit('e','Quiet entry session','2026-12-09','  NINA  '),
  ]);
  const agenda=page.getByRole('region',{name:'Visit agenda'});
  await agenda.getByLabel('Agenda date').fill('2026-12-06');
  await expect(agenda.getByRole('article')).toHaveCount(2);
  await agenda.getByLabel('Assigned staff filter').selectOption({label:'Nina (name only)'});
  await expect(agenda.getByRole('article')).toHaveCount(1);
  await expect(agenda.getByRole('article',{name:'Group lesson'})).toBeVisible();
  await agenda.getByRole('button',{name:'Next booked day: 2026-12-09'}).click();
  await expect(agenda.getByLabel('Agenda date')).toHaveValue('2026-12-09');
  await expect(agenda.getByRole('article',{name:'Quiet entry session'})).toBeVisible();
  await agenda.getByRole('button',{name:'Show all dates'}).click();
  await expect(agenda.getByRole('article')).toHaveCount(2);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('phone register holds a real-shaped ticket and recovers a lost final cash response without asking for cash again',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const definition={label:'Lunch menu',favoriteItemIds:['taco'],taxBasisPoints:800,effectiveAt:null,items:[{
   id:'taco',name:'Taco combo',allergyNotes:'Contains wheat',variants:[{id:'regular',name:'Regular at order time',priceCents:500}],
   modifierGroups:[{id:'side',name:'Choose a side',minimum:1,maximum:1,options:[{id:'beans',name:'Beans at order time',cents:25}]}],
 }]};
 const drawer={id:'',stationId:'station-one',cashierId:'synthetic-cashier',floatCents:5000,openedAt:'2026-12-14T00:00:00Z',closedAt:null};
 const quote={subtotalCents:525,discountCents:0,taxableCents:525,taxBasisPoints:800,totalCents:567,taxCents:42,tipCents:0,
   lines:[{itemId:'taco',variantId:'regular',name:'Taco combo',variantName:'Regular at order time',allergyNotes:'Contains wheat',quantity:1,
     baseCents:500,unitCents:525,lineCents:525,modifiers:[{id:'beans',name:'Beans at order time',cents:25}]}]};
 let active=false;
 let ticket:{id:string;stationId:string;drawerId:string;menuId:string;note:string;version:number;remainingCents:number;quote:typeof quote;channel:string;voidedAt:null}|undefined;
 const commands=new Map<string,{version:number;receiptId:string|null;changeCents:number;remainingCents:number;receivedCents:number;
   appliedCents:number;drawerId:string;orderId:string;operationId:string}>();
 let lost=false;
 let resumeReads=0;
 await page.route('**/api/modules/food-truck-ops/register/**',async r=>{
   const path=new URL(r.request().url()).pathname.split('/register/')[1];
   const method=r.request().method();
   expect(r.request().headers()['x-tenant-id']).toBe('tenant-sample');
   if(path==='stations')return r.fulfill({json:{stations:[{id:'station-one',label:'Side window',cashierId:drawer.cashierId,assignedToYou:true,activeDrawer:active?drawer:null}],nextCursor:null}});
   if(path.endsWith('/menus/active'))return r.fulfill({json:{id:'menu-one',definition,availability:[]}});
   if(path.startsWith('stations/station-one/drawers/')){
     expect(r.request().postDataJSON()).toEqual({floatCents:5000});active=true;drawer.id=path.split('/').at(-1)!;
     return r.fulfill({status:201,json:drawer});
   }
   if(path===('drawers/'+drawer.id+'/orders'))return r.fulfill({json:{orders:ticket&&ticket.remainingCents>0?[ticket]:[],nextCursor:null}});
   if(method==='GET'&&ticket&&path==='drawers/'+drawer.id+'/orders/'+ticket.id){
     resumeReads++;
     return r.fulfill({json:{...ticket,stationId:'station-one',drawerId:drawer.id,version:resumeReads===1?0:ticket.version}});
   }
   if(path.includes('/orders/')&&method==='PUT'){
     expect(r.request().postDataJSON()).toMatchObject({expectedMenuId:'menu-one',lines:[{itemId:'taco',variantId:'regular',quantity:1,modifierIds:['beans']}]});
     ticket={id:path.split('/').at(-1)!,stationId:'station-one',drawerId:drawer.id,menuId:'menu-one',note:'',version:1,remainingCents:567,quote,channel:'walk-up',voidedAt:null};
     return r.fulfill({status:201,json:ticket});
   }
   if(path.includes('/cash/')&&r.request().method()==='GET'){
     const operationId=path.split('/').at(-1)!,result=commands.get(operationId);
     return r.fulfill({json:{state:'recorded',stationId:'station-one',drawerId:drawer.id,orderId:ticket!.id,operationId,result}});
   }
   if(path.endsWith('/cash')){
     const {receivedCents,expectedVersion,operationId}=r.request().postDataJSON();
     const prior=commands.get(operationId);
     if(prior)return r.fulfill({json:prior});
     expect(expectedVersion).toBe(ticket!.version);
     const applied=Math.min(receivedCents,ticket!.remainingCents);
     ticket!.remainingCents-=applied;ticket!.version++;
     const result={remainingCents:ticket!.remainingCents,version:ticket!.version,receiptId:ticket!.remainingCents?null:'receipt-one',changeCents:receivedCents-applied,
       drawerId:drawer.id,orderId:ticket!.id,operationId,receivedCents,appliedCents:applied};
     commands.set(operationId,result);
     if(result.receiptId&&!lost){lost=true;return r.abort();}
     return r.fulfill({json:result});
   }
   if(path.startsWith('drawers/'+drawer.id+'/movements/')) {
     expect(r.request().postDataJSON()).toEqual({kind:'drop',amountCents:2000,reason:'Moved to safe'});
     return r.fulfill({status:201,json:{id:path.split('/').at(-1),...r.request().postDataJSON(),movedAt:'2026-12-14T00:00:00Z'}});
   }
   if(path.endsWith('/close')){
     expect(r.request().postDataJSON()).toEqual({countedCents:3550});
     return r.fulfill({status:201,json:{drawerId:drawer.id,closedAt:'2026-12-14T00:00:00Z',openingFloatCents:5000,appliedCashCents:567,refundedCashCents:0,
       countedCents:3550,expectedCents:3567,varianceCents:-17,movementNetCents:-2000}});
   }
   if(path.endsWith('/receipts/receipt-one'))return r.fulfill({json:{id:'receipt-one',orderId:ticket!.id,drawerId:drawer.id,stationId:'station-one',issuedAt:'2026-12-14T00:00:00Z',totalCents:567,quote,tenders:[
     {receivedCents:200,appliedCents:200,changeCents:0},{receivedCents:500,appliedCents:367,changeCents:133},
   ]}});
   return r.abort();
 });
 await openFixture(page,'food',[]);
 await page.getByRole('button',{name:'Open register'}).click();
 await page.getByRole('textbox',{name:'Opening cash',exact:true}).fill('50.00');
 await page.getByRole('button',{name:'Open drawer'}).click();
 await page.getByRole('button',{name:/Taco combo/}).click();
 await page.getByLabel(/Beans/).check();
 await page.getByRole('button',{name:'Add to ticket'}).click();
 await page.getByRole('button',{name:'Hold ticket'}).click();
 await expect(page.getByRole('button',{name:/Resume.*5.67/})).toBeVisible();
 await page.reload();await page.addScriptTag({content:bundle});
 await page.getByRole('button',{name:'Open register'}).click();
 const resume=page.getByRole('button',{name:/Resume.*5.67/});
 await resume.focus();
 await expect(resume).toBeFocused();
 await page.keyboard.press('Enter');
 await expect(page.getByText(/Could not verify this exact held ticket/)).toBeVisible();
 await expect(page.getByLabel('Cash received')).toHaveCount(0);
 expect(commands.size).toBe(0);
 await resume.focus();
 await page.keyboard.press('Enter');
 await expect(page.getByRole('heading',{name:'Balance due $5.67',exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Balance due $5.67',exact:true})).toBeFocused();
 const payment=page.getByRole('region',{name:'Open ticket',exact:true});
 await expect(payment.getByText('1 × Taco combo · Regular at order time · $5.25',{exact:true})).toBeVisible();
 await expect(payment.getByText('Beans at order time $0.25',{exact:true})).toBeVisible();
 expect(commands.size).toBe(0);
 await page.keyboard.press('Tab');
 await expect(page.getByLabel('Cash received')).toBeFocused();
 const tender=payment.getByRole('group',{name:'Quick cash tender'});
 await tender.getByRole('button',{name:'Exact cash $5.67',exact:true}).click();
 await expect(payment.getByLabel('Cash received')).toHaveValue('5.67');
 await expect(payment.getByText('Exact tender — no change. Cash is not recorded yet.')).toBeVisible();
 await tender.getByRole('button',{name:'$10.00',exact:true}).click();
 await expect(payment.getByLabel('Cash received')).toHaveValue('10.00');
 await expect(payment.getByText('Estimated change $4.33. Cash is not recorded yet.')).toBeVisible();
 await payment.getByText('Prepare and count exact change',{exact:true}).click();const prepared=payment.getByRole('region',{name:'Prepare physical cash change'});
 const preparedNotes=prepared.getByRole('group',{name:'Count prepared change denominations'});
 const countPrepared=(name:string)=>preparedNotes.getByRole('button',{name:'Count one '+name+' toward change'});
 for(let i=0;i<4;i++)await countPrepared('$1 bill').click();
 await countPrepared('quarter').click();await countPrepared('dime').click();await expect(prepared.getByRole('status')).toContainText('$0.02 too much counted');
 await prepared.getByRole('button',{name:'Undo last prepared denomination'}).click();await countPrepared('nickel').click();
 for(let i=0;i<3;i++)await countPrepared('penny').click();
 await expect(prepared.getByRole('status')).toContainText('Physically counted: $4.33. Exact amount counted');expect(commands.size).toBe(0);
 await payment.getByLabel('Cash received').fill('2.00');
 await expect(prepared).toHaveCount(0);
 await expect(payment.getByText('Estimated remaining balance $3.67. Cash is not recorded yet.')).toBeVisible();
 expect(commands.size).toBe(0);
 expect(resumeReads).toBe(2);
 await page.getByRole('button',{name:'Record cash'}).click();
 await expect(page.getByText('Balance due $3.67')).toBeVisible();
 await expect(payment.getByLabel('Cash received')).toHaveValue('');
 await expect(tender.getByRole('button',{name:'Exact cash $5.67',exact:true})).toHaveCount(0);
 await tender.getByRole('button',{name:'Exact cash $3.67',exact:true}).click();
 await expect(payment.getByLabel('Cash received')).toHaveValue('3.67');
 await tender.getByRole('button',{name:'$5.00',exact:true}).click();
 await expect(payment.getByText('Estimated change $1.33. Cash is not recorded yet.')).toBeVisible();
 expect(commands.size).toBe(1);
 await page.getByRole('button',{name:'Record cash'}).click();
 await expect(page.getByRole('button',{name:'Check original cash result'})).toBeEnabled();
 await page.reload();await page.addScriptTag({content:bundle});
 await page.getByRole('button',{name:'Open register'}).click();
 await expect(page.getByLabel('Cash received')).toHaveCount(0);
 await page.getByRole('button',{name:'Check original cash result'}).click();
 await expect(page.getByText('Change due $1.33',{exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Original receipt'})).toBeVisible();
 expect(commands.size).toBe(2);
 const [receiptDownload]=await Promise.all([
   page.waitForEvent('download'),page.getByRole('button',{name:'Download original receipt'}).click(),
 ]);
 expect(receiptDownload.suggestedFilename()).toBe('receipt-receipt-one.txt');
 await page.getByText('Cash movements',{exact:true}).click();
 await page.getByLabel('Movement type').selectOption('drop');
 await page.getByLabel('Movement amount').fill('20.00');
 await page.getByLabel('Movement reason').fill('Moved to safe');
 await page.getByRole('button',{name:'Record cash movement'}).click();
 await expect(page.getByText('Cash movement recorded.')).toBeVisible();
 await expect(page.getByText('Expected $35.67',{exact:true})).toHaveCount(0);
 await page.getByLabel('Counted cash').fill('35.50');
 await page.getByRole('button',{name:'Close drawer'}).click();
 await expect(page.getByText('Expected $35.67',{exact:true})).toBeVisible();
 await expect(page.getByText('Short $0.17',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:/Taco combo/})).toHaveCount(0);
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
