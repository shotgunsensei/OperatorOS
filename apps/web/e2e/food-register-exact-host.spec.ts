import { expect, test as base } from '@playwright/test';
import { randomInt, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { assertLocalBrowserTestEnvironment } from '../../../scripts/parity/lib/database.mjs';

const test=base.extend<{foodRegisterCatalog:boolean}>({
  foodRegisterCatalog:async ({},use)=>{
    const {database}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
    const connection=new Client({connectionString:database.url});
    await connection.connect();
    let promoted=false;
    try{
      // Activate just the seeded canonical Food Truck row inside the
      // disposable suite. Do not flip all six offerings for unrelated tests.
      const changed=await connection.query(`UPDATE modules SET status='beta'
        WHERE slug='food-truck-ops' AND base_url='/app/apps/food-truck-ops'
          AND category='industry' AND plan_min='operatoros-v2' AND archived_at IS NULL
          AND entitlement_webhook_url IS NULL AND status='coming_soon'`);
      promoted=changed.rowCount===1;
      await use(promoted);
    }finally{
      try{
        if(promoted)await connection.query(`UPDATE modules SET status='coming_soon'
          WHERE slug='food-truck-ops' AND base_url='/app/apps/food-truck-ops'
            AND category='industry' AND plan_min='operatoros-v2' AND archived_at IS NULL
            AND entitlement_webhook_url IS NULL AND status='beta'`);
      }finally{await connection.end();}
    }
  },
});
test.use({ actionTimeout: 12_000 });

test('Food Truck exact-host two-device paid pickup and anonymous handoff',async({browser,request,foodRegisterCatalog})=>{
  void foodRegisterCatalog;
  const tenant=process.env.OPERATOROS_FOOD_REGISTER_PICKUP_PILOT_TENANT_ID;
  if(!tenant)throw new Error('Run through the disposable exact-host harness to allocate a selected pickup-pilot tenant');
  expect(tenant).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  test.setTimeout(110_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const appOrigin='https://app.operatoros.net',appPath='/app/apps/food-truck-ops';
  const allowed=new Set([rootUrl,appOrigin,'https://auth.operatoros.net']);
  const password='FoodPickup-Disposable-Only-91!';
  const managerEmail='food-expo-'+randomUUID()+'@example.test',cashierEmail='food-counter-'+randomUUID()+'@example.test';
  for(const [email,name] of [[managerEmail,'Synthetic Expo Manager'],[cashierEmail,'Synthetic Pickup Cashier']]){
    const response=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net',
      'x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':'10.78.16.'+randomInt(10,230)},
      data:{email,password,name}});
    expect(response.status(),await response.text()).toBe(202);
  }
  const pg=new Client({connectionString:database.url});
  await pg.connect();
  let cashierId='';
  try{
    const actors=await pg.query<{id:string;email:string}>('SELECT id,email FROM users WHERE email=ANY($1)',[[managerEmail,cashierEmail]]);
    expect(actors.rows).toHaveLength(2);
    const manager=actors.rows.find(u=>u.email===managerEmail)!.id;
    cashierId=actors.rows.find(u=>u.email===cashierEmail)!.id;
    await pg.query('INSERT INTO tenants(id,name,slug,type,owner_user_id) VALUES ($1,$2,$3,$4,$5)',
      [tenant,'Disposable Two-device Pickup','two-device-pickup-'+tenant,'company',manager]);
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'owner'),($1,$3,'member')",[tenant,manager,cashierId]);
    await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=ANY($2)',[tenant,[manager,cashierId]]);
    expect((await pg.query(`INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members)
      SELECT $1,id,'enabled','admin',true FROM modules WHERE slug='food-truck-ops' AND status IN ('beta','live','active')`,[tenant])).rowCount).toBe(1);
    expect((await pg.query(`INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level)
      SELECT $1,$2,id,'user' FROM modules WHERE slug='food-truck-ops' AND status IN ('beta','live','active')`,[tenant,cashierId])).rowCount).toBe(1);
  }finally{await pg.end();}
  const expo=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1366,height:900}});
  const counter=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844},hasTouch:true});
  try{
    type Context=typeof expo;
    const login=async(context:Context,email:string)=>{
      await context.route('**/*',route=>allowed.has(new URL(route.request().url()).origin)?route.continue():route.abort());
      const page=await context.newPage();
      await page.goto(appOrigin+appPath);
      await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
      await page.getByTestId('input-email').fill(email);await page.getByTestId('input-password').fill(password);
      await page.getByTestId('button-login').click();
      await expect(page).toHaveURL(appOrigin+appPath);
      await expect.poll(async()=>(await context.cookies(appOrigin)).some(c=>c.name==='operatoros_session')).toBe(true);
      return page;
    };
    const expoPage=await login(expo,managerEmail),counterPage=await login(counter,cashierEmail);
    const station=randomUUID(),drawer=randomUUID(),menu=randomUUID(),paid=randomUUID(),held=randomUUID();
    const root='/api/modules/food-truck-ops/register',stationRoot=root+'/stations/'+station;
    const pickup=stationRoot+'/pickup-display',orderRoot=root+'/drawers/'+drawer+'/orders/';
    const local=async(page:typeof expoPage,path:string,method:string,data?:object)=>{
      const result=await page.evaluate(async({path,method,data,tenant})=>{
        const response=await fetch(path,{method,credentials:'same-origin',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},
          body:data===undefined?undefined:JSON.stringify(data)});
        return {status:response.status,body:await response.text()};
      },{path,method,data,tenant});
      return {...result,value:()=>JSON.parse(result.body)};
    };
    const send=async(page:typeof expoPage,path:string,method:string,code:number,data?:object)=>{
      const r=await local(page,path,method,data);expect(r.status,r.body).toBe(code);return r.value();
    };
    await send(expoPage,stationRoot,'PUT',201,{label:'Two-device pickup station',cashierId});
    const foods=[{id:'hot-bowl',name:'Synthetic hot bowl',prepLane:'hot'},{id:'cold-salad',name:'Synthetic cold salad',prepLane:'cold'}] as const;
    await send(expoPage,stationRoot+'/menus/'+menu,'PUT',201,{label:'Synthetic dual-lane menu',effectiveAt:null,taxBasisPoints:0,
      favoriteItemIds:foods.map(row=>row.id),items:foods.map(row=>({...row,allergyNotes:'',variants:[{id:'regular',name:'Regular',priceCents:500}],modifierGroups:[]}))});
    await send(counterPage,stationRoot+'/drawers/'+drawer,'PUT',201,{floatCents:1000});
    for(const id of [held,paid]){
      await send(counterPage,orderRoot+id,'PUT',201,{expectedMenuId:menu,channel:'pickup',note:'Synthetic private order note',tipCents:0,
        lines:foods.map(row=>({itemId:row.id,variantId:'regular',quantity:1,modifierIds:[]}))});
    }
    const receipt=(await send(counterPage,orderRoot+paid+'/cash','POST',200,
      {operationId:'synthetic-two-device-pickup',expectedVersion:1,receivedCents:1000})).receiptId;
    expect(receipt).toMatch(/^[a-f0-9-]{36}$/);
    await counterPage.getByRole('button',{name:'Open register',exact:true}).click();
    await counterPage.getByLabel('Register station').selectOption(station);
    const desk=counterPage.getByRole('region',{name:'Pickup display controls'});
    await expect(desk).toHaveCount(1);
    const admit=desk.getByRole('form',{name:'Admit paid pickup'});
    await admit.getByLabel('Original paid receipt ID').fill(held);
    await admit.getByRole('button',{name:'Add paid pickup'}).click();
    await expect(desk.getByRole('alert')).toContainText('not available');
    const originals=counterPage.locator('details').filter({has:counterPage.getByText('Original receipts',{exact:true})});
    await originals.getByText('Original receipts',{exact:true}).click();
    await originals.getByRole('button',{name:'Find recent receipts'}).click();
    await originals.getByRole('button',{name:new RegExp('^Receipt '+receipt.slice(0,8))}).click();
    const paidPickup=counterPage.getByRole('region',{name:'Paid pickup handoff'});
    const exactRequest=new RegExp('/pickup-display/receipts/'+receipt+'[?]current=1$');
    let firstCode:string|undefined;
    await counterPage.route(exactRequest,async route=>{
      try{
        const attempted=route.request(),url=new URL(attempted.url());
        expect(url.origin).toBe(appOrigin);
        expect(url.pathname+url.search).toBe(pickup+'/receipts/'+receipt+'?current=1');
        expect(attempted.method()).toBe('PUT');
        expect(attempted.postDataJSON()).toEqual({});
        // Browser fetch uses the guarded exact-host proxy and existing signed
        // context. Playwright route.fetch would resolve the public DNS in Node.
        // Let the single intercepted intent commit, then lose its UI response.
        firstCode=(await send(counterPage,url.pathname+url.search,'PUT',201,{})).code;
      }finally{await route.abort();}
    },{times:1});
    await paidPickup.getByRole('button',{name:'Add this paid pickup'}).click();
    await expect(paidPickup.getByRole('alert')).toContainText('Could not confirm');
    await expect(paidPickup.getByRole('status')).toHaveCount(0);
    const replay=counterPage.waitForResponse(res=>exactRequest.test(res.url())&&res.request().method()==='PUT');
    await paidPickup.getByRole('button',{name:'Retry this paid pickup'}).click();
    expect((await replay).status()).toBe(200);
    const code=firstCode!;
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);
    await expect(paidPickup.getByRole('status')).toContainText(code);
    const notice=desk.getByRole('status');
    const popupPromise=counter.waitForEvent('page');
    await desk.getByRole('button',{name:'Open staff-operated display'}).click();
    const display=await popupPromise;
    await expect(display.getByRole('heading',{name:'Orders ready for pickup'})).toBeVisible();
    const assertBoard=async(values:string[])=>{
      await expect.poll(()=>send(counterPage,pickup+'/board','GET',200)).toEqual({ready:values});
      await expect(display.getByRole('listitem')).toHaveText(values);
      await expect(display.locator('a,input,form')).toHaveCount(0);
      for(const value of [receipt,paid,held,'Synthetic private order note','Synthetic hot bowl','Synthetic cold salad',cashierEmail,managerEmail])
        await expect(display.locator('body')).not.toContainText(value);
    };
    await assertBoard([]);
    await expoPage.getByRole('button',{name:'Open kitchen',exact:true}).click();
    const lanePicker=expoPage.getByLabel('Prep lane');
    const paidLabel='Ticket '+paid.slice(-6).toUpperCase();
    const focusLane=async(lane:'hot'|'cold')=>{
      await lanePicker.selectOption(station+':'+lane);
      return expoPage.getByRole('region',{name:lane==='hot'?'Hot prep queue':'Cold prep queue'});
    };
    const ready=async(lane:'hot'|'cold')=>{
      const queue=await focusLane(lane);
      await queue.getByRole('button',{name:'Active tickets'}).click();
      await expect(queue.getByRole('article').filter({hasText:'Ticket '+held.slice(-6).toUpperCase()})).toHaveCount(0);
      const find=queue.getByRole('textbox',{name:'Find ticket on this page'});
      await find.fill(paid.slice(-6).toLowerCase());
      await expect(queue.getByText('One exact ticket on this page.')).toBeVisible();
      await expect(queue.getByRole('article')).toHaveCount(1);
      await queue.getByRole('article').filter({hasText:paidLabel}).getByRole('button',{name:'Mark ready'}).click();
      await expect(queue.getByText('Ticket marked ready.')).toBeVisible();
    };
    await ready('hot');await assertBoard([]);
    await ready('cold');await assertBoard([code]);
    const cold=await focusLane('cold');
    await cold.getByRole('button',{name:'Ready tickets'}).click();
    await cold.getByRole('article').filter({hasText:paidLabel}).getByRole('button',{name:'Recall to prep'}).click();
    await expect(cold.getByText('Ticket returned to active prep.')).toBeVisible();
    await assertBoard([]);
    const finish=desk.getByRole('form',{name:'Remove pickup code'});
    await finish.getByLabel('Pickup code').fill(code);
    await finish.getByRole('button',{name:'Record disposition'}).click();
    await expect(desk.getByRole('alert')).toContainText('Pickup is not ready for handoff');
    await ready('cold');await assertBoard([code]);
    // A refused first attempt must not leave an uncertain marker. Next,
    // commit the actual signed terminal pickup action but lose its response.
    const key='operatoros-food-pickup-disposition-v1:'+tenant+':'+station;
    expect(await counterPage.evaluate(k=>sessionStorage.getItem(k),key)).toBeNull();
    const terminalPath=pickup+'/entries/'+code;
    const impersonated=await local(expoPage,terminalPath,'PUT',{action:'collected',commandId:randomUUID(),expectedActorId:cashierId});
    expect(impersonated.status).toBe(404);
    await assertBoard([code]);
    let originalCommand:{action:'collected';commandId:string;expectedActorId:string}|undefined;
    await counterPage.route(appOrigin+terminalPath,async route=>{
      if(route.request().method()!=='PUT')return route.continue();
      try{
        originalCommand=route.request().postDataJSON();
        expect(originalCommand).toEqual({action:'collected',commandId:expect.stringMatching(/^[a-f0-9-]{36}$/),expectedActorId:cashierId});
        const stored=await counterPage.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'null'),key);
        expect(stored).toEqual({tenant,station,actorId:cashierId,code,command:{action:'collected',commandId:originalCommand!.commandId}});
        expect(await send(counterPage,terminalPath,'PUT',201,originalCommand)).toEqual({code,action:'collected'});
      }finally{await route.abort();}
    },{times:1});
    await finish.getByLabel('Pickup code').fill(code);
    await finish.getByRole('button',{name:'Record disposition'}).click();
    await expect(finish.getByRole('button',{name:'Check saved pickup action'})).toBeVisible();
    await expect(desk.getByRole('alert')).toContainText('Could not verify the original pickup action');
    await assertBoard([]);
    const dispositionRead=terminalPath+'/disposition?'+new URLSearchParams(originalCommand!);
    // A different signed actor and a wrong expected command cannot see or
    // claim the original cashier's terminal disposition receipt.
    const wrongActor=await local(expoPage,dispositionRead,'GET');
    expect(wrongActor.status).toBe(404);
    const wrongCommand=await local(counterPage,terminalPath+'/disposition?'+new URLSearchParams({...originalCommand!,commandId:randomUUID()}),'GET');
    expect(wrongCommand.status).toBe(409);
    await desk.getByRole('button',{name:'Close staff-operated display'}).click();
    const lateWrites:string[]=[];
    const watch=(req:import('@playwright/test').Request)=>{
      if(new URL(req.url()).pathname===terminalPath&&req.method()==='PUT')lateWrites.push(req.postData()??'');
    };
    counterPage.on('request',watch);
    await counterPage.reload();
    await counterPage.getByRole('button',{name:'Open register',exact:true}).click();
    await counterPage.getByLabel('Register station').selectOption(station);
    await expect(finish.getByText('Saved action: '+code+' · collected.',{exact:false})).toBeVisible();
    await expect(finish.getByRole('button',{name:'Record disposition'})).toHaveCount(0);
    await expect(admit.getByRole('button',{name:'Add paid pickup'})).toBeDisabled();
    const exactCheck=counterPage.waitForResponse(res=>new URL(res.url()).pathname===terminalPath+'/disposition'&&res.request().method()==='GET');
    await finish.getByRole('button',{name:'Check saved pickup action'}).click();
    const checked=await exactCheck;expect(checked.status()).toBe(200);
    expect(await checked.json()).toEqual({state:'recorded',code,action:'collected',commandId:originalCommand!.commandId,actorId:cashierId});
    await expect(notice).toHaveText('Pickup '+code+' collected.');
    expect(await counterPage.evaluate(k=>sessionStorage.getItem(k),key)).toBeNull();
    expect(lateWrites).toEqual([]);
    counterPage.off('request',watch);
    const custody=new Client({connectionString:database.url});
    await custody.connect();
    try{
      const rows=await custody.query(`SELECT terminal_action AS action,terminal_command::text AS command,terminal_by AS actor FROM food_register_pickup_display
        WHERE tenant_id=$1 AND station_id=$2 AND code=$3`,[tenant,station,code]);
      expect(rows.rows).toEqual([{action:'collected',command:originalCommand!.commandId,actor:cashierId}]);
      expect((await custody.query('SELECT count(*)::int AS n FROM food_register_cash_postings WHERE tenant_id=$1 AND drawer_id=$2 AND order_id=$3',[tenant,drawer,paid])).rows).toEqual([{n:1}]);
    }finally{await custody.end();}
    expect(await send(counterPage,pickup+'/board','GET',200)).toEqual({ready:[]});
    // Reopening the original paid receipt after the exact disposition does not
    // admit or recreate a code for the already handed-off order.
    await originals.getByText('Original receipts',{exact:true}).click();
    await originals.getByRole('button',{name:'Find recent receipts'}).click();
    await originals.getByRole('button',{name:new RegExp('^Receipt '+receipt.slice(0,8))}).click();
    await paidPickup.getByRole('button',{name:/^(Check pickup code again|Add this paid pickup)$/}).click();
    await expect(paidPickup.getByRole('alert')).toContainText('no longer available');
    await expect(paidPickup.getByRole('status')).toHaveCount(0);
    if(process.env.OPERATOROS_FOOD_EXACT_QUICK_PICK_VIEW_PROOF==='1')await test.step(
      'Assigned cashier uses the real published quick picks without any register write',async()=>{
        expect(process.env.OPERATOROS_FOOD_QUICK_PICK_WRITES_TENANT_ID).toBe(tenant);
        const selectedStation=randomUUID(),selectedPath=root+'/stations/'+selectedStation;
        const selectedMenu=randomUUID();
        await send(expoPage,selectedPath,'PUT',201,{label:'Synthetic rush window',cashierId});
        const item=(id:string,name:string)=>({id,name,allergyNotes:'',
          variants:[{id:'regular',name:'Regular',priceCents:500}],modifierGroups:[]});
        await send(expoPage,selectedPath+'/menus/'+selectedMenu,'PUT',201,{
          label:'Synthetic rush menu',effectiveAt:null,taxBasisPoints:0,favoriteItemIds:['wrap'],
          items:[
            {...item('tea','Synthetic iced tea'),quickPickBadge:{kind:'number',value:7}},
            {...item('wrap','Synthetic wheat wrap'),quickPickBadge:{kind:'letter',value:'W'},allergyNotes:'Contains wheat',
              modifierGroups:[{id:'side',name:'Choose a side',minimum:1,maximum:1,
                options:[{id:'beans',name:'Synthetic beans',cents:25}]}]},
            {...item('soup','Synthetic soup'),quickPickBadge:{kind:'icon',value:'meal'}},
            item('cookie','Synthetic cookie'),
          ],
        });
        await send(expoPage,selectedPath+'/availability/soup','PUT',200,
          {expectedMenuId:selectedMenu,soldOut:true,revision:0,commandId:randomUUID()});
        await send(counterPage,selectedPath+'/drawers/'+randomUUID(),'PUT',201,{floatCents:1000});

        const writes:string[]=[];
        counterPage.on('request',req=>{
          const pathname=new URL(req.url()).pathname;
          if(pathname.startsWith(root)&&req.method()!=='GET'&&req.method()!=='HEAD')writes.push(req.method()+' '+pathname);
        });
        await counterPage.reload();
        await counterPage.getByRole('button',{name:'Open register',exact:true}).click();
        await counterPage.getByLabel('Register station').selectOption(selectedStation);
        await expect(counterPage.getByRole('button',{name:'Edit station menu'})).toHaveCount(0);
        const tiles=counterPage.getByRole('group',{name:'Menu tiles'});
        const view=counterPage.getByRole('group',{name:'Register menu view'});
        const all=view.getByRole('button',{name:'All menu items',exact:true});
        const marked=view.getByRole('button',{name:'Quick picks only',exact:true});
        await expect(all).toHaveAttribute('aria-pressed','true');
        await expect(tiles.getByRole('button',{name:/Synthetic cookie/})).toBeVisible();
        await marked.click();
        await expect(marked).toHaveAttribute('aria-pressed','true');
        await expect(tiles.getByRole('button')).toHaveCount(3);
        await expect(tiles.getByRole('button',{name:/Quick pick 7.*Synthetic iced tea.*5[.]00/})).toBeVisible();
        await expect(tiles.getByRole('button',{name:/Quick pick Meal.*Synthetic soup.*Sold out/})).toBeDisabled();
        const summary=counterPage.getByText('Quick-pick pad · 3',{exact:true});
        await summary.tap();
        const pad=counterPage.getByRole('group',{name:'Touch quick picks'});
        const tea=pad.getByRole('button',{name:'Add quick pick 7 · Synthetic iced tea',exact:true});
        const wrap=pad.getByRole('button',{name:'Add quick pick W · Synthetic wheat wrap',exact:true});
        await expect(pad.getByRole('button',{name:'Add quick pick Meal · Synthetic soup · Sold out',exact:true})).toBeDisabled();
        expect((await tea.boundingBox())?.height??0).toBeGreaterThanOrEqual(44);
        await wrap.tap();
        await expect(counterPage.getByRole('heading',{name:'Synthetic wheat wrap',exact:true})).toBeFocused();
        await expect(tea).toBeDisabled();
        await expect(counterPage.getByText('Allergy note: Contains wheat',{exact:true})).toBeVisible();
        const add=counterPage.getByRole('button',{name:'Add to ticket',exact:true});
        await expect(add).toBeDisabled();
        await expect(add).toHaveAccessibleDescription('Choose a side: choose 1 more.');
        await counterPage.getByRole('checkbox',{name:/Synthetic beans/}).check();
        await expect(add).toBeEnabled();
        await expect(add).toHaveAccessibleDescription('');
        await counterPage.getByRole('button',{name:'Cancel',exact:true}).tap();
        await expect(wrap).toBeFocused();
        const menuSearch=counterPage.getByRole('searchbox',{name:'Find a menu item'});
        await menuSearch.fill('synthetic cookie');
        await tea.tap();
        await expect(counterPage.getByRole('region',{name:'Ticket draft'})).toContainText('Synthetic iced tea');
        await expect(menuSearch).toHaveValue('synthetic cookie');
        await counterPage.getByRole('button',{name:'Remove last added line',exact:true}).tap();
        await expect(counterPage.getByRole('region',{name:'Ticket draft'})).toHaveCount(0);
        await menuSearch.fill('');
        await all.click();
        await expect(tiles.getByRole('button',{name:/Synthetic cookie/})).toBeVisible();
        await expect(counterPage.getByRole('region',{name:'Ticket draft'})).toHaveCount(0);
        expect(writes).toEqual([]);
      });
  }finally{await Promise.all([expo.close(),counter.close()]);}
});

test('Food Truck exact-host manager-witnessed quote acceptance',async({browser,request,foodRegisterCatalog})=>{
  void foodRegisterCatalog;
  const enabled=process.env.OPERATOROS_FOOD_CATERING_ACCEPTANCE_ENABLED==='1';
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  test.setTimeout(105_000);
  const appOrigin='https://app.operatoros.net',appPath='/app/apps/food-truck-ops',tenant=randomUUID();
  const allowed=new Set([rootUrl,appOrigin,'https://auth.operatoros.net']);
  const password='Catering-Witness-Disposable-91!';
  const managerEmail='catering-witness-'+randomUUID()+'@example.test',staffEmail='catering-staff-'+randomUUID()+'@example.test',otherEmail='catering-other-'+randomUUID()+'@example.test';
  for(const [email,name] of [[managerEmail,'Synthetic Catering Manager'],[staffEmail,'Synthetic Catering Staff'],[otherEmail,'Synthetic Other Tenant']]){
    const response=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net',
      'x-forwarded-proto':'https','x-forwarded-for':'10.78.16.'+randomInt(10,230)},data:{email,password,name}});
    expect(response.status(),await response.text()).toBe(202);
  }
  const pg=new Client({connectionString:database.url});await pg.connect();
  let managerId='',otherTenant='';
  try{
    const actors=await pg.query<{id:string;email:string;current_tenant_id:string}>('SELECT id,email,current_tenant_id FROM users WHERE email=ANY($1)',[[managerEmail,staffEmail,otherEmail]]);
    const manager=actors.rows.find(u=>u.email===managerEmail)!,staff=actors.rows.find(u=>u.email===staffEmail)!,other=actors.rows.find(u=>u.email===otherEmail)!;
    managerId=manager.id;otherTenant=other.current_tenant_id;
    await pg.query('INSERT INTO tenants(id,name,slug,type,owner_user_id) VALUES ($1,$2,$3,$4,$5)',[tenant,'Disposable Catering Workspace','catering-witness-'+tenant,'company',managerId]);
    await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'owner'),($1,$3,'member')",[tenant,managerId,staff.id]);
    await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=ANY($2)',[tenant,[managerId,staff.id]]);
    for(const scope of [tenant,otherTenant])expect((await pg.query(`INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members)
      SELECT $1,id,'enabled','admin',true FROM modules WHERE slug='food-truck-ops' AND status IN ('beta','live','active')
      ON CONFLICT(tenant_id,module_id) DO UPDATE SET status='enabled',source='admin',allow_all_members=true`,[scope])).rowCount).toBe(1);
    await pg.query(`INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level)
      SELECT $1,$2,id,'user' FROM modules WHERE slug='food-truck-ops'`,[tenant,staff.id]);
  }finally{await pg.end();}
  const phone=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844},hasTouch:true});
  const desktop=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1366,height:900}});
  const staff=await browser.newContext({ignoreHTTPSErrors:true}),other=await browser.newContext({ignoreHTTPSErrors:true});
  try{
    const login=async(context:typeof phone,email:string)=>{
      await context.route('**/*',route=>allowed.has(new URL(route.request().url()).origin)?route.continue():route.abort());
      const page=await context.newPage();await page.goto(appOrigin+appPath);
      await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
      await page.getByTestId('input-email').fill(email);await page.getByTestId('input-password').fill(password);await page.getByTestId('button-login').click();
      await expect(page).toHaveURL(appOrigin+appPath);
      await expect.poll(async()=>(await context.cookies(appOrigin)).some(c=>c.name==='operatoros_session')).toBe(true);
      return page;
    };
    const phonePage=await login(phone,managerEmail),staffPage=await login(staff,staffEmail),otherPage=await login(other,otherEmail);
    const root='/api/modules/food-truck-ops/register/catering';
    const send=async(page:typeof phonePage,scope:string,path:string,method:string,data?:object)=>page.evaluate(async({scope,path,method,data})=>{
      const response=await fetch(path,{method,credentials:'same-origin',headers:{'X-Tenant-Id':scope,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
      return {status:response.status,value:await response.json()};
    },{scope,path,method,data});
    const open=async(page:typeof phonePage)=>{
      await page.getByRole('button',{name:'Open private catering'}).click();
      return page.getByRole('region',{name:'Private catering desk'});
    };
    const desk=await open(phonePage),inquiry=desk.getByRole('form',{name:'Record catering inquiry'});
    await inquiry.getByLabel('Internal reference').fill('SYN-WITNESS-QUOTE');
    await inquiry.getByLabel('Service date and time (UTC)').fill('2090-01-12T15:00');
    await inquiry.getByLabel('Headcount').fill('24');
    await inquiry.getByRole('button',{name:'Save catering inquiry'}).click();
    const form=desk.getByRole('form',{name:'Approve catering quote'});
    await form.getByLabel('Prep deadline (UTC)').fill('2090-01-12T11:00');
    await form.getByLabel('Prep item').fill('Synthetic trays');
    await form.getByLabel('Quantity').fill('3');await form.getByLabel('Price each (cents)').fill('1234');
    await form.getByRole('checkbox').check();await form.getByRole('button',{name:'Approve quote and freeze prep brief'}).click();
    await expect(desk.getByText(/Quote subtotal \$37\.02 before tax or fees/)).toBeVisible();
    if(!enabled){await expect(desk.getByRole('region',{name:'Witnessed customer acceptance'})).toHaveCount(0);return;}
    const query=await send(phonePage,tenant,root,'GET'),id=query.value.entries.find((entry:{reference:string})=>entry.reference==='SYN-WITNESS-QUOTE').id;
    const approved=(await send(phonePage,tenant,root+'/'+id,'GET')).value.quote;
    const path=root+'/'+id+'/quotes/'+approved.requestId+'/witnessed-acceptance';
    const control=desk.getByRole('region',{name:'Witnessed customer acceptance'});
    await control.getByRole('button',{name:'Load acceptance receipt'}).click();
    const fields=control.getByRole('form',{name:'Record witnessed acceptance'});
    const bad={expectedSubtotalCents:3701,expectedApprovedAt:approved.approvedAt,expectedActorId:managerId,reference:'SYN-STALE-REF',method:'in_person',witnessedExactQuote:true};
    expect((await send(phonePage,tenant,path+'/'+randomUUID(),'PUT',bad)).status).toBe(409);
    expect((await send(phonePage,tenant,path+'/'+randomUUID(),'PUT',{...bad,expectedSubtotalCents:3702,expectedActorId:randomUUID()})).status).toBe(404);
    expect((await send(staffPage,tenant,path,'GET')).status).toBe(403);
    expect((await send(otherPage,otherTenant,path,'GET')).status).toBe(404);
    expect((await send(phonePage,tenant,path+'/'+randomUUID(),'PUT',{...bad,expectedSubtotalCents:3702,witnessedExactQuote:false})).status).toBe(400);
    expect((await send(phonePage,tenant,path+'/'+randomUUID(),'PUT',{...bad,expectedSubtotalCents:3702,recordedReceivedCents:3702})).status).toBe(400);
    await fields.getByLabel('External acceptance reference').fill('SYN-WITNESS-REF');
    await fields.getByLabel('How acceptance was witnessed').selectOption('in_person');
    await fields.getByRole('checkbox').check();
    const observed:{original?:{status:number;recorded:Record<string,unknown>;data:Record<string,unknown>;savePath:string};writes:number}={writes:0};
    // Real server commit followed by a lost client response; only the exact read may clear the uncertainty.
    await phonePage.route('**/witnessed-acceptance/*',async route=>{
      if(route.request().method()!=='PUT'){await route.continue();return;}
      observed.writes++;
      // route.fetch uses Node DNS, outside Chromium's guarded host mapping.
      // Repeat the intercepted body once within the signed loopback browser,
      // then lose the original response. No external network request.
      const data=route.request().postDataJSON(),savePath=new URL(route.request().url()).pathname;
      try{
        expect(new URL(route.request().url()).origin).toBe(appOrigin);
        expect(savePath).toMatch(new RegExp('^'+path+'/[a-f0-9-]{36}
    },{times:1});
    await fields.getByRole('button',{name:'Record witnessed acceptance'}).click();
    await expect(control.getByRole('alert')).toBeVisible();
    expect(observed.original?.status,JSON.stringify(observed.original?.recorded)).toBe(201);
    const {recorded,data,savePath}=observed.original!;
    expect(recorded).toMatchObject({reference:'SYN-WITNESS-REF',quoteId:approved.requestId,quoteSubtotalCents:3702,witnessActorId:managerId});
    await control.getByRole('button',{name:'Check saved acceptance receipt'}).click();
    await expect(control.getByText('Manager-witnessed acceptance recorded')).toBeVisible();
    await expect(control.getByText(/Next: verify deposit and invoice terms separately/)).toBeVisible();
    expect(observed.writes).toBe(1);
    const replay=await send(phonePage,tenant,savePath,'PUT',data);expect(replay.status).toBe(200);expect(replay.value).toEqual(recorded);
    expect((await send(phonePage,tenant,savePath,'PUT',{...data,reference:'SYN-DIFFERENT-REF'})).status).toBe(409);
    expect((await send(phonePage,tenant,path+'/'+randomUUID(),'PUT',data)).status).toBe(409);
    expect((await send(staffPage,tenant,savePath,'PUT',data)).status).toBe(403);
    const desktopPage=await login(desktop,managerEmail),desk2=await open(desktopPage);
    await desk2.getByRole('button',{name:'Load inquiries'}).click();
    await desk2.getByRole('button',{name:'SYN-WITNESS-QUOTE · Approved quote'}).click();
    const reopened=desk2.getByRole('region',{name:'Witnessed customer acceptance'});
    await reopened.getByRole('button',{name:'Load acceptance receipt'}).click();
    await expect(reopened.getByText(/SYN-WITNESS-REF/)).toBeVisible();
    await expect(reopened.getByText(/Not a customer signature, deposit receipt, or invoice/)).toBeVisible();
    await expect(reopened.getByRole('form',{name:'Record witnessed acceptance'})).toHaveCount(0);
    expect(await phonePage.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    const read=await send(desktopPage,tenant,path,'GET');expect(read.value.receipt).toEqual(recorded);
    expect(read.value.recordedReceivedCents).toBeNull();expect(read.value.actualOutstandingCents).toBeNull();
    const proof=new Client({connectionString:database.url});await proof.connect();
    try{const rows=await proof.query('SELECT quote_id,command_id,witness_actor_id,reference FROM food_catering_witnessed_acceptances WHERE tenant_id=$1',[tenant]);
      expect(rows.rows).toEqual([{quote_id:approved.requestId,command_id:recorded.commandId,witness_actor_id:managerId,reference:'SYN-WITNESS-REF'}]);}
    finally{await proof.end();}
  }finally{await Promise.all([phone.close(),desktop.close(),staff.close(),other.close()]);}
});

test('Food Truck exact-host register: Workspace to persisted close and receipt', async ({ page, request, context, browser, foodRegisterCatalog }) => {
  void foodRegisterCatalog;
  test.setTimeout(185_000);
  const { database, apiUrl, rootUrl, webUrl } = assertLocalBrowserTestEnvironment(process.env, { requireExactHosts: true });
  const pilotTenant=process.env.OPERATOROS_FOOD_REGISTER_OFFLINE_PILOT_TENANT_ID;
  if(pilotTenant){
    expect(pilotTenant).toMatch(/^[a-f0-9-]{36}$/);
    expect(new URL(database.url).pathname).toMatch(/(?:^|[/_-])(?:test|disposable)(?:[-_]|$)/);
  }
  const email = 'food-register-' + randomUUID() + '@example.test';
  const password = 'FoodRegister-Disposable-Only-91!';
  const registered = await request.post(apiUrl + '/v1/auth/register', {
    headers: { host: 'auth.operatoros.net', 'x-forwarded-host': 'auth.operatoros.net',
      'x-forwarded-proto': 'https', 'x-forwarded-for': '10.78.14.' + randomInt(10, 230) },
    data: { email, password, name: 'Disposable Food Register Operator' },
  });
  expect(registered.status(), await registered.text()).toBe(202);
  const staffEmail='prep-'+randomUUID()+'@example.test', staffName='Disposable Prep Staff';
  const staffRegistration=await request.post(apiUrl+'/v1/auth/register',{
    headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https',
      'x-forwarded-for':'10.78.15.'+randomInt(10,230)},
    data:{email:staffEmail,password,name:staffName},
  });
  expect(staffRegistration.status(),await staffRegistration.text()).toBe(202);

  const pg = new Client({ connectionString: database.url });
  await pg.connect();
  let actor: {id:string;tenant_id:string};
  try {
    const { rows } = await pg.query<{id:string;tenant_id:string}>(
      'select id,current_tenant_id as tenant_id from users where email=$1', [email]);
    expect(rows).toHaveLength(1);
    actor = rows[0];
    if(pilotTenant){
      // Preselect a disposable tenant that the compiled server was allowed
      // to arm at boot. The browser still enters through normal SSO.
      await pg.query('INSERT INTO tenants(id,name,slug,type,owner_user_id) VALUES ($1,$2,$3,$4,$5)',
        [pilotTenant,'Disposable Food Register Pilot','register-pilot-'+pilotTenant,'company',actor.id]);
      await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'owner')",[pilotTenant,actor.id]);
      await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=$2',[pilotTenant,actor.id]);
      actor.tenant_id=pilotTenant;
    }
    const grant = await pg.query(`
      insert into tenant_modules (tenant_id,module_id,status,source,allow_all_members)
      select $1,id,'enabled','admin',true from modules where slug='food-truck-ops' and status in ('beta','live','active')
      on conflict (tenant_id,module_id) do update set status='enabled',source='admin',allow_all_members=true`, [actor.tenant_id]);
    expect(grant.rowCount).toBe(1);
    const member=await pg.query(`INSERT INTO tenant_users (tenant_id,user_id,role)
      SELECT $1,id,'member' FROM users WHERE email=$2`,[actor.tenant_id,staffEmail]);
    expect(member.rowCount).toBe(1);
    await pg.query('UPDATE users SET current_tenant_id=$1 WHERE email=$2',[actor.tenant_id,staffEmail]);

  } finally { await pg.end(); }

  await page.setViewportSize({ width: 390, height: 844 });
  // A compiled app can try public resources; this disposable smoke only permits
  // requests to the three loopback-mapped browser authorities it needs.
  const permitted = new Set([rootUrl, 'https://app.operatoros.net', 'https://auth.operatoros.net']);
  await context.route('**/*', route => permitted.has(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  let logins = 0;
  context.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/auth/login') logins++;
  });
  await page.goto(rootUrl + '/app');
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  const start = new URL(page.url());
  expect(start.searchParams.get('redirect_uri')).toBe('https://app.operatoros.net/sso');
  expect(start.searchParams.get('code_challenge_method')).toBe('S256');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  await page.getByTestId('button-login').click();
  const appOrigin = 'https://app.operatoros.net';
  await expect(page).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
  expect(logins).toBe(1);
  // The callback initially lands at the correct origin before redeeming
  // the code. Wait for the session cookie, not merely the first URL match.
  await expect.poll(async ()=>(await context.cookies(appOrigin)).some(c=>c.name==='operatoros_session')).toBe(true);
  const cookie = (await context.cookies(appOrigin)).find(c => c.name === 'operatoros_session');
  expect(cookie).toMatchObject({ domain: 'app.operatoros.net', secure: true, httpOnly: true, sameSite: 'Lax', path: '/' });
  await expect.poll(()=>new URL(page.url()).searchParams.has('code')).toBe(false);

  const nav = page.getByTestId('nav-my-apps');
  if (!(await nav.isVisible())) await page.getByTestId('button-open-sidebar').click();
  await nav.click();
  const workspace = page.getByTestId('page-my-apps');
  await expect(workspace).toBeVisible();
  const launch = workspace.locator('a[href="/app/apps/food-truck-ops"]').first();
  await expect(launch).toBeVisible();
  await launch.click();
  await expect(page).toHaveURL(appOrigin + '/app/apps/food-truck-ops');
  await page.getByRole('button',{name:'Open private catering'}).click();
  const cater=page.getByRole('region',{name:'Private catering desk'});
  const inquiry=cater.getByRole('form',{name:'Record catering inquiry'});
  await inquiry.getByLabel('Internal reference').fill('SYN-PHONE-CATERING');
  await inquiry.getByLabel('Service date and time (UTC)').fill('2090-01-12T15:00');
  await inquiry.getByLabel('Headcount').fill('48');
  await inquiry.getByRole('button',{name:'Save catering inquiry'}).click();
  await expect(cater.getByRole('region',{name:'Catering prep brief'})).toHaveCount(0);
  const approval=cater.getByRole('form',{name:'Approve catering quote'});
  await approval.getByLabel('Prep deadline (UTC)').fill('2090-01-12T11:00');
  const first=approval.getByRole('group',{name:'Quote line 1'});
  await first.getByLabel('Prep item').fill('Bean trays');
  await first.getByLabel('Quantity').fill('3');
  await first.getByLabel('Price each (cents)').fill('1234');
  await approval.getByRole('button',{name:'Add quote line'}).click();
  const second=approval.getByRole('group',{name:'Quote line 2'});
  await second.getByLabel('Prep item').fill('Iced tea carafes');
  await second.getByLabel('Prep lane').selectOption('cold');
  await second.getByLabel('Quantity').fill('2');
  await second.getByLabel('Price each (cents)').fill('417');
  await approval.getByRole('checkbox').check();
  await approval.getByRole('button',{name:'Approve quote and freeze prep brief'}).click();
  const prepBrief=cater.getByRole('region',{name:'Catering prep brief'});
  await expect(prepBrief.getByText('Hot prep: 3 × Bean trays')).toBeVisible();
  await expect(prepBrief.getByText('Cold prep: 2 × Iced tea carafes')).toBeVisible();
  await expect(prepBrief.getByText(/^2090-01-12 11:00 UTC$/)).toBeVisible();
  await expect(prepBrief.getByText('$45.36')).toHaveCount(0);
  await expect(cater.getByText(/Quote subtotal \$45\.36 before tax or fees/)).toBeVisible();
  await expect(cater.getByRole('form',{name:'Approve catering quote'})).toHaveCount(0);
  if(process.env.OPERATOROS_FOOD_CATERING_DEPOSIT_PLAN_ENABLED==='1'){
    await cater.getByText('Internal deposit target',{exact:true}).click();
    const deposit=cater.getByRole('region',{name:'Internal deposit target'});
    await deposit.getByRole('button',{name:'Load deposit plan'}).click();
    const plan=deposit.getByRole('form',{name:'Review internal deposit target'});
    await plan.getByLabel('Deposit target (dollars)').fill('15.01');
    await plan.getByLabel('Target date/time (UTC, not local)').fill('2090-01-10T18:00');
    await plan.getByLabel('Internal review reference').fill('SYN-PHONE-DEPOSIT');
    await plan.getByRole('checkbox').check();
    await plan.getByRole('button',{name:'Save reviewed deposit target'}).click();
    await expect(deposit.getByText('Subtotal after planned target $30.35 (not an outstanding balance)')).toBeVisible();
    await expect(deposit.getByText(/Nothing is sent or collected/)).toBeVisible();
    await expect(prepBrief.getByText('SYN-PHONE-DEPOSIT')).toHaveCount(0);
    await cater.getByText('Internal deposit target',{exact:true}).click();
  }else await expect(cater.getByText('Internal deposit target',{exact:true})).toHaveCount(0);
  if(process.env.OPERATOROS_FOOD_CATERING_COST_PLAN_ENABLED==='1'){
    await cater.getByText('Internal catering cost worksheet',{exact:true}).click();
    const cost=cater.getByRole('region',{name:'Internal catering cost worksheet'});
    await cost.getByRole('button',{name:'Load cost estimates'}).click();
    const costLine=cost.getByRole('form',{name:'Plan estimated costs for Iced tea carafes'});
    await costLine.getByLabel('Estimated labor (dollars)').fill('2.01');
    await costLine.getByLabel('Internal source reference').fill('SYN-PHONE-COST');
    await costLine.getByLabel('Source date (UTC)').fill('2025-01-01');
    await costLine.getByRole('checkbox').check();
    await costLine.getByRole('button',{name:'Save line estimate'}).click();
    await expect(costLine.getByText(/Estimate revision 1 · SYN-PHONE-COST/)).toBeVisible();
    await expect(cost.getByText('Totals unavailable until labor and materials are known for every line.')).toBeVisible();
    await expect(prepBrief.getByText('SYN-PHONE-COST')).toHaveCount(0);
    await cater.getByText('Internal catering cost worksheet',{exact:true}).click();
  }else await expect(cater.getByText('Internal catering cost worksheet',{exact:true})).toHaveCount(0);
  const prepReadiness=prepBrief.getByRole('region',{name:'Manager prep readiness'});
  await prepReadiness.getByRole('button',{name:'Load prep readiness'}).click();
  const coldReadiness=prepReadiness.getByRole('article',{name:'Iced tea carafes prep readiness'});
  await expect(coldReadiness.getByText('Cold prep · Planned quantity 2',{exact:true})).toBeVisible();
  await coldReadiness.getByText('Record counted portions',{exact:true}).click();
  const counted=coldReadiness.getByRole('form',{name:'Record counted portions for Iced tea carafes'});
  await expect(counted.getByLabel('Counted ready portions')).toHaveValue('');
  await counted.getByLabel('Counted ready portions').fill('1');
  await expect(counted.getByText('1 ready · 1 missing',{exact:true})).toBeVisible();
  const persistedPortions=page.waitForResponse(response=>response.request().method()==='PUT'&&
    /\/prep-readiness\/[^/]+\/[^/]+$/.test(new URL(response.url()).pathname));
  await counted.getByRole('button',{name:'Save counted portions'}).click();
  const confirmedPortions=await persistedPortions;
  expect(confirmedPortions.ok()).toBe(true);
  expect(confirmedPortions.request().postDataJSON()).toEqual({state:'shortage',revision:0,shortfall:1});
  const confirmedPortionsBody=await confirmedPortions.json();
  expect(confirmedPortionsBody).toMatchObject({state:'shortage',revision:1,shortfall:1});
  await expect(coldReadiness.getByText('Shortage: 1 missing · Revision 1',{exact:true})).toBeVisible();
  const shortageShortcut=prepReadiness.getByRole('button',{name:'Review next shortage',exact:true});
  const freshShortage=page.waitForResponse(response=>response.request().method()==='GET'&&
    response.url().endsWith('/prep-readiness')&&response.ok());
  await shortageShortcut.press('Enter');
  await freshShortage;
  await expect(coldReadiness.getByRole('heading',{name:'Iced tea carafes'})).toBeFocused();
  await expect(coldReadiness.getByText('Shortage: 1 missing · Revision 1',{exact:true})).toBeVisible();
  // Simulate loss of the fresh read only; the earlier shortage and its next reread are genuine.
  await page.route('**/prep-readiness',route=>route.abort(),{times:1});
  await shortageShortcut.click();
  await expect(prepReadiness.getByRole('alert')).toBeVisible();
  await expect(coldReadiness).toHaveCount(0);
  await shortageShortcut.click();
  await expect(coldReadiness.getByRole('heading',{name:'Iced tea carafes'})).toBeFocused();
  await coldReadiness.getByRole('button',{name:'Mark ready',exact:true}).click();
  await expect(coldReadiness.getByText('Ready · Revision 2',{exact:true})).toBeVisible();
  await shortageShortcut.click();
  await expect(prepReadiness.getByRole('status')).toHaveText('No recorded shortages on this quote. Lines needing review are not confirmed ready.');
  await expect(coldReadiness.getByRole('heading',{name:'Iced tea carafes'})).not.toBeFocused();
  if(process.env.OPERATOROS_FOOD_CATERING_PREP_HANDOFF_ENABLED==='1'){
    await prepReadiness.getByRole('button',{name:'Load private handoff receipts',exact:true}).click();
    await expect(prepReadiness.getByText(/A different manager must record the receiving station/)).toBeVisible();
    await expect(coldReadiness.getByRole('button',{name:'Record manager handoff'})).toHaveCount(0);
  }else{
    await expect(prepReadiness.getByRole('button',{name:'Load private handoff receipts',exact:true})).toHaveCount(0);
  }
  await expect(prepReadiness.getByText(/\$45\.36/)).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await page.getByRole('button',{name:'Close catering'}).click();
  await page.getByRole('button',{name:'Open private catering'}).click();
  await cater.getByRole('button',{name:'Load inquiries'}).click();
  await cater.getByRole('button',{name:'SYN-PHONE-CATERING · Approved quote'}).click();
  await expect(prepBrief.getByText('Cold prep: 2 × Iced tea carafes')).toBeVisible();
  await prepReadiness.getByRole('button',{name:'Load prep readiness'}).click();
  await expect(coldReadiness.getByText('Ready · Revision 2',{exact:true})).toBeVisible();
  await page.getByRole('button', { name: 'Open register' }).click();

  // Seed the station/menu through the real authenticated same-origin API.
  // No cookie injection, route mocking, component bundle, or test auth route.
  const station = '/api/modules/food-truck-ops/register/stations/' + randomUUID();
  const write = async (path: string, data: object) => {
    const result = await page.evaluate(async ({ path, data, tenant }) => {
      const response = await fetch(path, {
        method:'PUT', headers:{ 'Content-Type':'application/json', 'X-Tenant-Id':tenant },
        credentials:'same-origin', body:JSON.stringify(data),
      });
      return { status:response.status, body:await response.text() };
    }, { path, data, tenant:actor.tenant_id });
    expect(result.status, result.body).toBe(201);
  };
  await write(station, { label: 'Exact-host test window', cashierId: actor.id });
  await page.getByRole('button',{name:'Back to stop schedule'}).click();
  await page.getByRole('button',{name:'Plan a stop',exact:true}).click();
  const planningStop=page.getByRole('form',{name:'Plan a stop'});
  await planningStop.getByLabel('Event name').fill('Exact phone pickup stop');
  await planningStop.getByLabel('Service date').fill('2090-10-19');
  await planningStop.getByLabel('Local start time').fill('17:00');
  await planningStop.getByLabel('Venue or service location').fill('Disposable field');
  await planningStop.getByLabel('Crew lead').fill('Fixture manager');
  await planningStop.getByRole('button',{name:'Save planned stop'}).click();
  const capacitySection=page.getByRole('region',{name:'Selected stop run sheet'});
  await expect(capacitySection.getByRole('heading',{name:'Exact phone pickup stop'})).toBeVisible();
  await capacitySection.getByText('Private pickup slot plan',{exact:true}).click();
  const capacityDesk=capacitySection.getByRole('region',{name:'Private pickup slot plan'});
  await capacityDesk.getByRole('button',{name:'Load pickup stations'}).click();
  await capacityDesk.getByLabel('Pickup planning station').selectOption({label:'Exact-host test window'});
  await capacityDesk.getByRole('button',{name:'View pickup plan',exact:true}).click();
  const capacityForm=capacityDesk.getByRole('form',{name:'Review pickup slot plan'});
  await capacityForm.getByLabel('Station time zone').fill('America/New_York');
  await capacityForm.getByLabel('From (local)').fill('17:15');
  await capacityForm.getByLabel('To (local)').fill('17:45');
  await capacityForm.getByLabel('Planned pickup limit').fill('12');
  await capacityForm.getByLabel(/I reviewed this stop date/).check();
  await capacityForm.getByRole('button',{name:'Save reviewed pickup plan'}).click();
  await expect(capacityDesk.getByText('17:15–17:45 · Planned limit 12',{exact:true})).toBeVisible();
  await expect(capacityDesk.getByText('Revision 1 · America/New_York',{exact:true})).toBeVisible();
  await capacityForm.getByLabel(/Pause preview/).check();
  await capacityForm.getByLabel(/I reviewed this stop date/).check();
  await capacityForm.getByRole('button',{name:'Save reviewed pickup plan'}).click();
  await expect(capacityDesk.getByText('Revision 2 · America/New_York',{exact:true})).toBeVisible();
  await expect(capacityDesk.getByText('17:15–17:45 · Planned limit 12',{exact:true})).toHaveCount(0);
  await expect(capacityDesk.getByText(/Paused\. No pickup windows/)).toBeVisible();
  await capacityForm.getByLabel(/Pause preview/).uncheck();
  await capacityForm.getByLabel(/I reviewed this stop date/).check();
  await capacityForm.getByRole('button',{name:'Save reviewed pickup plan'}).click();
  await expect(capacityDesk.getByText('Revision 3 · America/New_York',{exact:true})).toBeVisible();
  await expect(capacityDesk.getByText('17:15–17:45 · Planned limit 12',{exact:true})).toBeVisible();
  const scheduledPickupMenu={label:'Private pickup candidate',taxBasisPoints:0,effectiveAt:'2090-10-19T20:00:00.000Z',
    favoriteItemIds:['pickup-tea'],items:[{id:'pickup-tea',name:'Future pickup lemonade',allergyNotes:'',
      variants:[{id:'standard',name:'Standard',priceCents:300}],modifierGroups:[]}]};
  await write(station+'/menus/'+randomUUID(),scheduledPickupMenu);
  await page.getByText('Upcoming service menus',{exact:true}).click();
  const menuDesk=page.getByRole('region',{name:'Upcoming service menus'});
  await menuDesk.getByRole('button',{name:'Load stations for menu comparison'}).click();
  await menuDesk.getByLabel('Menu comparison station').selectOption({label:'Exact-host test window'});
  await menuDesk.getByLabel('First station-local service date').fill('2090-10-19');
  await menuDesk.getByLabel('Last station-local service date').fill('2090-10-19');
  await menuDesk.getByRole('button',{name:'Compare station menus'}).click();
  await expect(menuDesk.getByText('One published version fits, but it has not been reviewed.')).toBeVisible();
  await menuDesk.getByRole('button',{name:'Check next menu to review',exact:true}).click();
  const scheduledInline=menuDesk.getByRole('region',{name:'Pickup menu review'});
  await expect(scheduledInline.getByRole('heading',{name:'Pickup menu review',exact:true})).toBeFocused();
  await expect(scheduledInline.getByText('Future pickup lemonade · Standard',{exact:true})).toBeVisible();
  const scheduleConfirm=scheduledInline.getByRole('form',{name:'Confirm pickup menu'});
  await test.step('An invalid menu review timestamp never confirms a save; recheck is read-only',async()=>{
    const stationId=station.split('/').at(-1)!;
    const menuWrites:string[]=[];
    const observe=(req:import('@playwright/test').Request)=>{
      const path=new URL(req.url()).pathname;
      if(req.method()==='PUT'&&path.includes('/stations/'+stationId+'/pickup-plan/menu-review/'))menuWrites.push(path);
    };
    page.on('request',observe);
    try {
      // Preserve Chromium's real signed same-origin read/write path. Corrupt only the
      // first exact readback, after the command has been accepted by the test server.
      await page.evaluate(id=>{
        const native=window.fetch;
        let readPath='';
        window.fetch=async(input,init)=>{
          const target=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.origin);
          const method=init?.method||(input instanceof Request?input.method:'GET');
          const response=await native(input,init);
          if(target.origin!==location.origin||!response.ok)return response;
          const prefix='/stations/'+id+'/pickup-plan/menu-review';
          if(method==='PUT'&&target.pathname.startsWith('/api/modules/food-truck-ops/register/stops/')&&target.pathname.includes(prefix+'/')){
            readPath=target.pathname.slice(0,target.pathname.lastIndexOf('/'));
          }else if(method==='GET'&&readPath&&target.pathname===readPath){
            window.fetch=native;
            const body=await response.json();
            if(body.status!=='reviewed')throw Error('Expected the exact signed menu readback');
            return Response.json({...body,reviewedAt:'1'});
          }
          return response;
        };
      },stationId);
      await scheduleConfirm.getByRole('checkbox').check();
      await scheduleConfirm.getByRole('button',{name:'Confirm scheduled pickup menu',exact:true}).click();
      await expect(scheduledInline.getByRole('alert')).toContainText('not verified for this exact pickup window');
      await expect(menuDesk.getByText('Reviewed menu covers the whole window.')).toHaveCount(0);
      expect(menuWrites).toHaveLength(1);
      await scheduledInline.getByRole('button',{name:'Recheck saved menu review',exact:true}).click();
      await expect(menuDesk.getByText('Reviewed menu covers the whole window.')).toBeVisible();
      expect(menuWrites).toHaveLength(1);
    } finally {
      page.off('request',observe);
    }
  });
  const scheduledReview=capacityDesk.getByRole('region',{name:'Pickup menu review'});
  await scheduledReview.getByRole('button',{name:'Check scheduled pickup menu'}).click();
  await expect(scheduledReview.getByText('Reviewed station menu for this pickup plan.',{exact:true})).toBeVisible();
  await expect(scheduledReview.getByText(/2090-10-19 21:15 UTC to 2090-10-19 21:45 UTC/)).toBeVisible();
  const staffBoard=scheduledReview.getByRole('region',{name:'Current and reviewed service menus'});
  await staffBoard.getByRole('button',{name:'Show staff menu board'}).click();
  await expect(staffBoard.getByRole('heading',{name:'Next reviewed service menu'})).toBeVisible();
  await expect(staffBoard.getByText('Future pickup lemonade · Standard',{exact:true})).toBeVisible();
  await expect(staffBoard.getByText('One published version covers the full reviewed window. Future stock is not inferred.')).toBeVisible();
  const previewMenu=scheduledReview.getByRole('region',{name:'Private pickup menu preview'});
  await previewMenu.getByRole('button',{name:'Preview pickup menu for staff'}).click();
  await expect(previewMenu.getByText('Standard · $3.00',{exact:true})).toBeVisible();
  await expect(previewMenu.getByText('Upcoming menu. Availability is not known in advance.')).toBeVisible();
  await expect(previewMenu.getByText(/future stock|physical count|menu version/i)).toHaveCount(0);
  await expect(previewMenu.getByRole('link')).toHaveCount(0);
  await expect(previewMenu.getByRole('form')).toHaveCount(0);
  // The signed real host must withdraw the displayed price before its next poll.
  try{
    await page.context().setOffline(true);
    await expect(previewMenu.getByRole('status')).toHaveText('Offline. Reconnect to verify the staff menu.',{timeout:1500});
    await expect(previewMenu.getByText('Standard · $3.00',{exact:true})).toHaveCount(0);
  }finally{await page.context().setOffline(false);}
  await expect(previewMenu.getByText('Standard · $3.00',{exact:true})).toBeVisible();
  const overlappingStop=randomUUID(),overlapDb=new Client({connectionString:database.url});
  await overlapDb.connect();
  try{
    await overlapDb.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES ($1,$2,$3,'food-truck-ops','industry_v1:service_event','Overlapping phone stop','planned',$4::jsonb)`,
      [overlappingStop,actor.tenant_id,actor.id,JSON.stringify({date:'2090-10-19',startTime:'17:00',location:'Synthetic overlap',
        lead:'Fixture Manager',brief:'',ordersServed:null,closeout:''})]);
  }finally{await overlapDb.end();}
  const overlapPlan='/api/modules/food-truck-ops/register/stops/'+overlappingStop+'/stations/'+station.split('/').at(-1)+'/pickup-plan';
  await write(overlapPlan+'/'+randomUUID(),{date:'2090-10-19',timezone:'America/New_York',stopVersion:1,baseRevision:0,reviewed:true,
    paused:false,slots:[{start:'17:30',end:'17:50',limit:3}]});
  await menuDesk.getByRole('button',{name:'Compare station menus'}).click();
  await expect(menuDesk.getByText('Another active reviewed stop overlaps at this station. No edition is presented as ready.')).toBeVisible();
  await expect(menuDesk.getByRole('button',{name:'Open menu review for Overlapping phone stop'})).toHaveCount(0);
  await expect(menuDesk.getByText('Reviewed menu covers the whole window.')).toBeVisible();
  await write(station+'/menus/'+randomUUID(),{...scheduledPickupMenu,effectiveAt:'2090-10-19T21:30:00.000Z'});
  await scheduledReview.getByRole('button',{name:'Refresh pickup menu review'}).click();
  await expect(scheduledReview.getByText(/The station menu schedule changed/)).toBeVisible();
  await menuDesk.getByRole('button',{name:'Compare station menus'}).click();
  await expect(menuDesk.getByText('Published edition or window no longer matches the prior review.')).toBeVisible();
  await expect(scheduledReview.getByText('Future pickup lemonade · Standard',{exact:true})).toHaveCount(0);
  await staffBoard.getByRole('button',{name:'Show staff menu board'}).click();
  await expect(staffBoard.getByRole('status')).toContainText('The station menu schedule changed.');
  await expect(previewMenu.getByRole('status')).toContainText('No current preview');
  await expect(previewMenu.getByText('Standard · $3.00',{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await page.getByRole('button',{name:'Open register',exact:true}).click();
  await write(station + '/menus/' + randomUUID() + '?base=none', {
    label: 'Exact-host test menu', taxBasisPoints: 0, effectiveAt: null, favoriteItemIds: ['tea'],
    items: [{ id: 'tea', name: 'Iced tea', allergyNotes: 'Prepared in a shared kitchen',
      variants: [{ id: 'standard', name: 'Standard', priceCents: 250 }], modifierGroups: [] }],
  });
  await page.reload();
  await page.getByRole('button', { name: 'Open register' }).click();
  const configuredPickupTenant=process.env.OPERATOROS_FOOD_REGISTER_PICKUP_PILOT_TENANT_ID;
  await expect(page.getByRole('region',{name:'Pickup display controls'}))
    .toHaveCount(configuredPickupTenant===actor.tenant_id?1:0);
  await page.getByRole('button', { name: 'Edit station menu' }).click();
  const editor = page.getByRole('form', { name: 'Station menu editor' });
  await editor.getByLabel('Kitchen routing').selectOption('cold');
  await editor.getByRole('button',{name:'Add modifier group',exact:true}).click();
  await editor.getByLabel('Group name').fill('Optional garnish');
  await editor.getByLabel('Option name').fill('Lemon');
  await editor.getByLabel('Add-on price').fill('0.25');
  await editor.getByRole('button',{name:'Publish menu',exact:true}).click();
  const modifierReview=editor.getByRole('region',{name:'Review exact modifier changes'});
  await expect(modifierReview.getByText('Iced tea: Optional garnish')).toBeVisible();
  await expect(modifierReview.getByText('Lemon · $0.25')).toBeVisible();
  await expect(modifierReview.getByText(/Existing held and paid tickets keep their original choices/)).toBeVisible();
  await expect(editor.getByText(/Active menu published/)).toHaveCount(0);
  await modifierReview.getByRole('button',{name:'Publish reviewed menu'}).click();
  await expect(editor.getByText(/Active menu published/)).toBeVisible();
  await editor.getByRole('button', { name: 'Reload active menu and discard draft' }).click();
  await expect(editor.getByLabel('Kitchen routing')).toHaveValue('cold');
  await page.getByText('Stock and recipes',{exact:true}).click();
  const stockDesk=page.getByRole('region',{name:'Stock and recipes',exact:true});
  await stockDesk.getByRole('button',{name:'Load ingredients'}).click();
  await test.step('A phone count run records two individual counts and exactly replays one lost response',async()=>{
    const gel=randomUUID(),cups=randomUUID(),reason='Synthetic physical end-of-shift count';
    const stockBase=station+'/stock/ingredients/';
    await write(stockBase+gel,{name:'Fixture measured gel',unit:'mL',lowStockAt:null});
    await write(stockBase+cups,{name:'Fixture measured cups',unit:'each',lowStockAt:null});
    await stockDesk.getByRole('button',{name:'Refresh ingredients',exact:true}).click();
    await stockDesk.getByText('Physical count run',{exact:true}).click();
    const run=stockDesk.getByRole('region',{name:'Physical count run',exact:true});
    await run.getByLabel('Private count reason').fill(reason);
    await run.getByRole('checkbox',{name:'Count Fixture measured gel · mL'}).check();
    await run.getByRole('checkbox',{name:'Count Fixture measured cups · each'}).check();
    await run.getByRole('button',{name:'Start count run'}).click();
    await expect(run.getByRole('heading',{name:'Fixture measured gel'})).toBeFocused();
    const exactGel=(url:URL)=>url.pathname.startsWith(stockBase+gel+'/movements/');
    const writes:{pathname:string;body:unknown}[]=[],statuses:number[]=[];
    page.on('request',req=>{if(req.method()==='PUT'&&exactGel(new URL(req.url())))
      writes.push({pathname:new URL(req.url()).pathname,body:req.postDataJSON()});});
    page.on('response',res=>{if(res.request().method()==='PUT'&&exactGel(new URL(res.url())))statuses.push(res.status());});
    // Let Chromium's guarded exact-host connection perform the first write. Lose only the
    // API result after the signed local server responds, without a second DNS/network path.
    await page.evaluate(path=>{
      const native=window.fetch;
      window.fetch=async(input,init)=>{
        const target=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.origin);
        if(target.origin!==location.origin||!target.pathname.startsWith(path)||init?.method!=='PUT')return native(input,init);
        window.fetch=native;
        const saved=await native(input,init);
        if(saved.status!==201)return saved;
        throw new TypeError('Synthetic count response lost after the local signed server applied it');
      };
    },stockBase+gel+'/movements/');
    await run.getByLabel('Measured quantity (mL)').fill('0');
    await run.getByRole('button',{name:'Record count and next'}).click();
    await expect(stockDesk.getByText('This change is unconfirmed. Retry the original action before submitting another.')).toBeVisible();
    await expect(run.getByRole('heading',{name:'Fixture measured gel'})).toBeVisible();
    await stockDesk.getByRole('button',{name:'Retry original stock action',exact:true}).click();
    await expect(run.getByRole('heading',{name:'Fixture measured cups'})).toBeFocused();
    expect(writes).toHaveLength(2);expect(writes[0]).toEqual(writes[1]);
    expect(statuses).toEqual([201,200]);
    expect(writes[0].body).toEqual({kind:'count',quantity:0,revision:0,reason});
    await run.getByLabel('Measured quantity (each)').fill('8');
    await run.getByRole('button',{name:'Record count and next'}).click();
    await expect(run.getByRole('status')).toHaveText('2 physical counts recorded.');
    const verified=await page.evaluate(async({stockBase,gel,cups,tenant})=>{
      const output=[];
      for(const id of [gel,cups]){
        const response=await fetch(stockBase+id+'/movements',{credentials:'include',cache:'no-store',headers:{'X-Tenant-Id':tenant}});
        if(!response.ok)throw Error('Could not read exact movement history: '+response.status);
        output.push(await response.json());
      }
      return output;
    },{stockBase,gel,cups,tenant:actor.tenant_id});
    for(const [i,qty] of [0,8].entries()){
      expect(verified[i].movements).toHaveLength(1);
      expect(verified[i].movements[0]).toMatchObject({kind:'count',quantity:qty,onHand:qty,revision:1,reason});
    }
  });
  const newIngredient=stockDesk.getByRole('form',{name:'New ingredient'});
  await newIngredient.getByLabel('Ingredient name').fill('Brewed tea');
  await newIngredient.getByLabel('Stock unit').selectOption('mL');
  await newIngredient.getByLabel('Low-stock threshold (optional)').fill('200');
  await newIngredient.getByRole('button',{name:'Add ingredient'}).click();
  const teaStock=stockDesk.getByRole('region',{name:'Ingredient stock'});
  await expect(teaStock.getByText('Not counted yet')).toBeVisible();
  const stockMovement=teaStock.getByRole('form',{name:'Record stock movement'});
  await stockMovement.getByLabel('Counted quantity (mL)').fill('1000');
  await stockMovement.getByLabel('Stock reason').fill('Opening preparation');
  await stockMovement.getByRole('button',{name:'Save stock movement'}).click();
  await expect(teaStock.getByText('1000 mL on hand',{exact:true})).toBeVisible();
  await stockMovement.getByLabel('Stock action').selectOption('waste');
  await stockMovement.getByLabel('Quantity (mL)',{exact:true}).fill('150');
  await stockMovement.getByLabel('Stock reason').fill('Spilled during setup');
  await stockMovement.getByRole('button',{name:'Save stock movement'}).click();
  await expect(teaStock.getByText('850 mL on hand',{exact:true})).toBeVisible();
  const wasteDesk=stockDesk.getByRole('region',{name:'Prep waste review'});
  await wasteDesk.getByRole('button',{name:'Review recent waste'}).click();
  await expect(wasteDesk.getByText('150 mL wasted · 1 entry',{exact:true})).toBeVisible();
  await expect(wasteDesk.getByText('850 mL on hand as of this review',{exact:true})).toBeVisible();
  await expect(wasteDesk.getByText('Spilled during setup')).toHaveCount(0);
  await expect(wasteDesk.getByText('Showing 1 of 1 affected ingredients.',{exact:false})).toBeVisible();
  await teaStock.getByRole('button',{name:'View stock movement history'}).click();
  await expect(teaStock.getByText('Waste recorded · -150 mL · 850 on hand · Spilled during setup')).toBeVisible();
  const reorderIngredient=randomUUID(),reorderIngredientPath=station+'/stock/ingredients/'+reorderIngredient;
  await write(reorderIngredientPath,{name:'Fixture finishing sauce',unit:'mL',lowStockAt:90});
  await write(reorderIngredientPath+'/movements/'+randomUUID(),{kind:'count',quantity:90,revision:0,reason:'Measured fixture stock'});
  await stockDesk.getByRole('button',{name:'Refresh ingredients',exact:true}).click();
  await stockDesk.getByRole('combobox',{name:'Ingredient',exact:true}).selectOption({label:'Fixture finishing sauce · mL'});
  const reorderStock=stockDesk.getByRole('region',{name:'Ingredient stock'});
  await expect(reorderStock.getByText('90 mL on hand · Low stock',{exact:true})).toBeVisible();
  await reorderStock.getByText('Private reorder worksheet',{exact:true}).first().click();
  const reorderUI=reorderStock.getByRole('region',{name:'Private reorder worksheet'});
  await reorderUI.getByRole('button',{name:'Load reorder worksheets'}).click();
  const worksheetForm=reorderUI.getByRole('form',{name:'Build reorder worksheet'});
  await worksheetForm.getByLabel('Target quantity (mL)').fill('500');
  await worksheetForm.getByLabel('Internal source reference').fill('SYN-PHONE-SAUCE');
  await worksheetForm.getByLabel('Private planning note').fill('Verify the measured count before replenishment');
  await expect(worksheetForm.getByText('Planned amount 410 mL',{exact:true})).toBeVisible();
  await worksheetForm.getByRole('button',{name:'Save reorder worksheet'}).click();
  await expect(reorderUI.getByText('410 mL planned · 90 on hand → target 500 · threshold 90',{exact:true})).toBeVisible();
  const markForm=reorderUI.getByRole('form',{name:'Mark reorder worksheet reviewed'});
  await markForm.getByLabel('Review note').fill('Checked measured count and private source');
  await markForm.getByRole('checkbox').check();
  await markForm.getByRole('button',{name:'Mark worksheet reviewed',exact:true}).click();
  await expect(reorderUI.getByText('Marked reviewed. No purchase was placed or sent.',{exact:true})).toBeVisible();
  await expect(reorderUI.getByRole('heading',{name:'Reviewed worksheet',exact:true})).toBeVisible();
  await expect(reorderStock.getByText('90 mL on hand · Low stock',{exact:true})).toBeVisible();
  await expect(reorderUI.getByRole('link')).toHaveCount(0);
  await stockDesk.getByRole('combobox',{name:'Ingredient',exact:true}).selectOption({label:'Brewed tea · mL'});
  const recipeDesk=stockDesk.getByRole('region',{name:'Menu recipes'});
  await recipeDesk.getByRole('button',{name:'Open published menu'}).click();
  await recipeDesk.getByLabel('Menu item and variant').selectOption('tea:standard');
  await recipeDesk.getByRole('button',{name:'Load recipe history'}).click();
  const componentDraft=recipeDesk.getByRole('form',{name:'Recipe draft ingredients'});
  await componentDraft.getByLabel('Recipe ingredient').selectOption({label:'Brewed tea · mL'});
  await recipeDesk.getByLabel('Menu items per batch').fill('4');
  await componentDraft.getByLabel('Batch quantity in the ingredient unit').fill('1001');
  await componentDraft.getByRole('button',{name:'Add or update draft ingredient'}).click();
  await expect(recipeDesk.getByText(/Publish is blocked until every batch quantity divides evenly/)).toBeVisible();
  await expect(recipeDesk.getByRole('button',{name:'Publish recipe revision'})).toBeDisabled();
  await componentDraft.getByLabel('Batch quantity in the ingredient unit').fill('1000');
  await componentDraft.getByRole('button',{name:'Add or update draft ingredient'}).click();
  await recipeDesk.getByRole('button',{name:'Publish recipe revision'}).click();
  await expect(recipeDesk.getByText('Published revision 1',{exact:true})).toBeVisible();
  await expect(recipeDesk.getByText('Batch yield: 4 menu items',{exact:true})).toBeVisible();
  await expect(recipeDesk.getByText('Brewed tea: 250 mL',{exact:true})).toBeVisible();
  await expect(recipeDesk.getByText(/1000 mL per batch/)).toBeVisible();
  await expect(teaStock.getByText('850 mL on hand',{exact:true})).toBeVisible();
  await page.getByLabel('Opening cash').fill('10.00');
  await page.getByRole('button', { name: 'Open drawer' }).click();
  await page.getByRole('button', { name: /Iced tea.*2.50/ }).click();
  await page.getByRole('button', { name: 'Add to ticket' }).click();
  await page.getByRole('button', { name: 'Hold ticket' }).click();
  await expect(page.getByRole('button',{name:/Resume Iced tea.*2.50/})).toBeVisible();
  await page.getByRole('button',{name:/Iced tea.*2.50/}).first().click();
  await page.getByRole('button',{name:'Add to ticket'}).click();
  await page.getByText('Item availability',{exact:true}).click();
  const availability=page.getByRole('region',{name:'Item availability'});
  await availability.getByRole('button',{name:'Mark sold out: Iced tea'}).click();
  const tiles=page.getByRole('group',{name:'Menu tiles'});
  await expect(tiles.getByRole('button',{name:/Iced tea.*Sold out/})).toBeDisabled();
  const draft=page.getByRole('region',{name:'Ticket draft'});
  await expect(draft.getByRole('button',{name:'Hold ticket'})).toBeDisabled();
  await expect(draft.getByText('Remove sold-out items before holding this ticket.')).toBeVisible();
  await expect(draft.getByRole('button',{name:'Remove Iced tea 1'})).toBeEnabled();
  await page.reload();
  await page.getByRole('button',{name:'Open register'}).click();
  await expect(tiles.getByRole('button',{name:/Iced tea.*Sold out/})).toBeDisabled();
  await page.getByText('Manager discounts',{exact:true}).click();
  const discountDesk=page.getByRole('region',{name:'Manager discounts',exact:true});
  await discountDesk.getByRole('button',{name:'Find eligible unpaid tickets'}).click();
  const discountForm=discountDesk.getByRole('form',{name:'Authorize register discount'});
  await expect(discountForm.getByRole('option')).toHaveCount(2);
  await discountForm.getByLabel('Unpaid ticket').selectOption({index:1});
  await discountForm.getByLabel('Discount amount').fill('0.50');
  await discountForm.getByLabel('Approval reason').fill('Synthetic manager accommodation');
  await discountForm.getByRole('button',{name:'Approve discount'}).click();
  await expect(discountDesk.getByRole('status')).toHaveText('Discount approved: $0.50 · New total $2.00');
  await page.getByRole('button', { name: /Resume Iced tea/ }).click();
  await expect(page.getByRole('heading',{name:'Balance due $2.00'})).toBeVisible();
  await page.getByLabel('Cash received').fill('1.00');
  await page.getByRole('button',{name:'Record cash'}).click();
  await expect(page.getByRole('alert').filter({hasText:'A discounted ticket must be paid in one cash tender. No cash was posted.'})).toBeVisible();
  await page.getByLabel('Cash received').fill('3.00');
  await page.getByRole('button', { name: 'Record cash' }).click();
  const receipt = page.getByRole('article', { name: 'Receipt', exact: true });
  await expect(receipt.getByText(/Total \$2\.00/)).toBeVisible();
  await expect(receipt.getByText('Approved discount $0.50',{exact:true})).toBeVisible();
  await expect(receipt.getByText('Synthetic manager accommodation')).toHaveCount(0);
  const printDesk=receipt.getByRole('region',{name:'Print paid receipt'});
  const frame=printDesk.frameLocator('iframe[title="Original paid receipt preview"]');
  await printDesk.getByRole('button',{name:'Preview paid receipt'}).click();
  await expect(frame.getByRole('heading',{name:'Original paid receipt'})).toBeVisible();
  expect(await frame.locator('body').evaluate(el=>parseFloat(getComputedStyle(el).maxWidth))).toBeCloseTo(219.21,0);
  const paidAt=await frame.locator('time').getAttribute('datetime');
  expect(paidAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
  await expect(frame.getByText('−$0.50',{exact:true})).toBeVisible();
  await expect(frame.getByText('Synthetic manager accommodation')).toHaveCount(0);
  await expect(frame.locator('script,form,img,a')).toHaveCount(0);
  await printDesk.getByLabel('Receipt paper').selectOption('80');
  await expect(printDesk.locator('iframe')).toHaveCount(0);
  await printDesk.getByRole('button',{name:'Preview paid receipt'}).click();
  await expect(frame.locator('time')).toHaveAttribute('datetime',paidAt!);
  expect(await frame.locator('body').evaluate(el=>parseFloat(getComputedStyle(el).maxWidth))).toBeCloseTo(302.36,0);
  await printDesk.locator('iframe').evaluate((element)=>{
    const iframe=element as HTMLIFrameElement;
    iframe.contentWindow!.print=()=>{iframe.dataset.printInvoked='true';};
  });
  await printDesk.getByRole('button',{name:'Print paid receipt',exact:true}).click();
  await expect(printDesk.locator('iframe')).toHaveAttribute('data-print-invoked','true');
  await printDesk.getByRole('button',{name:'Close receipt preview'}).click();
  await expect(printDesk.locator('iframe')).toHaveCount(0);
  await page.getByText('Item availability',{exact:true}).click();
  await availability.getByRole('button',{name:'Restock Iced tea'}).click();
  await expect(tiles.getByRole('button',{name:/Iced tea.*2.50/})).toBeEnabled();
  const receiptId = (await receipt.getByText(/^Receipt [a-f0-9-]{36}$/i).innerText()).slice(8);
  await page.getByText('Stock and recipes',{exact:true}).click();
  await stockDesk.getByRole('button',{name:'Load ingredients'}).click();
  await stockDesk.getByRole('combobox',{name:'Ingredient',exact:true}).selectOption({label:'Brewed tea · mL'});
  await expect(teaStock.getByText('600 mL on hand',{exact:true})).toBeVisible();
  await teaStock.getByRole('button',{name:'View stock movement history'}).click();
  await expect(teaStock.getByText('Sale usage · -250 mL · 600 on hand · Paid recipe usage')).toBeVisible();
  const ingredientUsage=stockDesk.getByRole('region',{name:'Cash sale ingredient usage'});
  await ingredientUsage.getByRole('button',{name:'View cash sale usage'}).click();
  await expect(ingredientUsage.getByText('Recipe ingredients deducted',{exact:true})).toBeVisible();
  await expect(ingredientUsage.getByText('Receipt '+receiptId,{exact:false})).toBeVisible();
  const auditDb = new Client({ connectionString:database.url });
  await auditDb.connect();
  try {
    const result = await auditDb.query(
      `SELECT lane,lines FROM food_register_kitchen_tickets WHERE tenant_id=$1 AND station_id=$2`,
      [actor.tenant_id,station.split('/').at(-1)]);
    expect(result.rows).toEqual([{lane:'cold',lines:[{name:'Iced tea',variantName:'Standard',
      quantity:1,allergyNotes:'Prepared in a shared kitchen',modifiers:[]}]}]);
  } finally { await auditDb.end(); }

  await test.step('Recover one actual safe drop after a committed response is lost and the same register tab reloads',async()=>{
    const movement=/\/register\/drawers\/[^/]+\/movements\/[^/]+$/;
    const writes:{path:string;body:unknown}[]=[];
    let firstStatus:number|undefined;
    await page.exposeFunction('observeSafeDropCommitStatus',(status:number)=>{firstStatus=status;});
    const record=(request:import('@playwright/test').Request)=>{
      const path=new URL(request.url()).pathname;
      if(request.method()==='PUT'&&movement.test(path))writes.push({path,body:request.postDataJSON()});
    };
    page.on('request',record);
    await page.evaluate(pattern=>{
      const native=window.fetch;
      window.fetch=async(input,init)=>{
        const target=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.origin);
        if(target.origin!==location.origin||!new RegExp(pattern).test(target.pathname)||init?.method!=='PUT')return native(input,init);
        window.fetch=native;
        const saved=await native(input,init);
        // The browser saw the actual status even if Chromium's page response
        // event is missing for the deliberately discarded fetch response.
        await (window as typeof window&{observeSafeDropCommitStatus:(status:number)=>Promise<void>})
          .observeSafeDropCommitStatus(saved.status);
        if(saved.status!==201)return saved;
        throw new TypeError('Synthetic response lost after the signed local cash movement committed');
      };
    },movement.source);
    try{
      await page.getByText('Cash movements',{exact:true}).click();
      await page.getByLabel('Movement type').selectOption('drop');
      await page.getByLabel('Movement amount').fill('1.00');
      await page.getByLabel('Movement reason').fill('Deposited in shift safe');
      await page.getByRole('button',{name:'Record cash movement'}).click();
      await expect(page.getByText('Last cash movement unconfirmed. Do not move the cash again.')).toBeVisible();
      await expect(page.getByRole('button',{name:'Close drawer',exact:true})).toBeDisabled();
      expect(await page.evaluate(()=>Object.values(sessionStorage).some(value=>value.includes('Deposited in shift safe')))).toBe(false);
      // The safety warning can render as soon as the pending movement is stored,
      // before the signed local server has responded. Do not reload during the PUT.
      await expect.poll(()=>firstStatus,{timeout:10_000,
        message:'The original safe drop must commit before the fixture discards its response'}).toBe(201);
      await expect(page.getByRole('button',{name:'Retry original cash movement'})).toBeEnabled();
      expect(writes).toHaveLength(1);
      await page.reload();
      await page.getByRole('button',{name:'Open register',exact:true}).click();
      await expect(page.getByText('Last cash movement unconfirmed. Do not move the cash again.')).toBeVisible();
      await expect(page.getByRole('button',{name:'Close drawer',exact:true})).toBeDisabled();
      await page.getByLabel('Movement reason').fill('Deposited in shift safe');
      const [replay]=await Promise.all([
        page.waitForResponse(response=>response.request().method()==='PUT'&&movement.test(new URL(response.url()).pathname)),
        page.getByRole('button',{name:'Retry original cash movement'}).click(),
      ]);
      expect(replay.status()).toBe(200);
      await expect(page.getByText('Cash movement recorded.')).toBeVisible();
      expect(writes).toHaveLength(2); expect(writes[1]).toEqual(writes[0]);
      const scope=new Client({connectionString:database.url});await scope.connect();
      try{
        const drawerId=new URL(writes[0].path,'https://app.operatoros.net').pathname.split('/').at(-3);
        expect(drawerId).toMatch(/^[0-9a-f-]{36}$/);
        const result=await scope.query("SELECT kind,amount_cents,reason FROM food_register_movements WHERE tenant_id=$1 AND drawer_id=$2",
          [actor.tenant_id,drawerId]);
        expect(result.rows).toEqual([{kind:'drop',amount_cents:100,reason:'Deposited in shift safe'}]);
      }finally{await scope.end();}
    }finally{page.off('request',record);}
  });
  await page.getByText('Shift history and receipt lookup', { exact: true }).click();
  const managerDesk=page.getByRole('region',{name:'Shift history and receipt lookup'});
  await managerDesk.getByLabel('Receipt or order ID').fill(receiptId);
  await managerDesk.getByRole('button',{name:'Find original receipt'}).click();
  await managerDesk.getByRole('button',{name:'View cash refunds'}).click();
  const refundForm=managerDesk.getByRole('form',{name:'Record cash refund'});
  await refundForm.getByLabel('Cash returned').fill('0.50');
  await refundForm.getByLabel('Refund reason').fill('Synthetic customer accommodation');
  let refundWrites=0;
  const countRefundWrites=(request:import('@playwright/test').Request)=>{
    if(request.method()==='PUT'&&new URL(request.url()).pathname.includes('/cash-refunds/'))refundWrites++;
  };
  page.on('request',countRefundWrites);
  // A recorded refund and an unavailable subsequent read are distinct outcomes.
  await page.evaluate((id)=>{
    const realFetch=window.fetch;
    window.fetch=async (input,init)=>{
      const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,window.location.href);
      const method=init?.method??(input instanceof Request?input.method:'GET');
      if(method==='GET'&&url.origin===window.location.origin&&url.pathname.endsWith('/receipt-lookup')&&url.searchParams.get('receiptId')===id){
        window.fetch=realFetch;
        return new Response(JSON.stringify({error:'Synthetic snapshot refresh unavailable'}),{status:503,headers:{'content-type':'application/json'}});
      }
      return realFetch(input,init);
    };
  },receiptId);
  await refundForm.getByRole('button',{name:'Record cash refund'}).click();
  await expect(managerDesk.getByText('Cash refund recorded: $0.50. This did not send money.')).toBeVisible();
  const freshStatus=managerDesk.getByRole('status',{name:'Cash refund status at lookup'});
  await expect(freshStatus.getByText('Refund status could not be refreshed. The original receipt and any recorded refund are unchanged.')).toBeVisible();
  await expect(freshStatus.getByText('No cash refund recorded at lookup.')).toHaveCount(0);
  await freshStatus.getByRole('button',{name:'Retry refund status',exact:true}).click();
  await expect(freshStatus.getByText('Partial cash refund recorded: $0.50',{exact:true})).toBeVisible();
  expect(refundWrites).toBe(1);
  page.off('request',countRefundWrites);
  await managerDesk.getByRole('button',{name:'View cash refunds'}).click();
  await expect(managerDesk.getByText('Synthetic customer accommodation',{exact:false})).toBeVisible();
  await expect(managerDesk.getByText('Original total $2.00',{exact:true})).toBeVisible();
  const cashSnapshot=managerDesk.getByRole('status',{name:'Cash refund status at lookup'});
  await expect(cashSnapshot.getByText('Partial cash refund recorded: $0.50',{exact:true})).toBeVisible();
  await expect(cashSnapshot.getByText('Recorded cash after refunds: $1.50',{exact:true})).toBeVisible();
  await expect(cashSnapshot).not.toContainText('Synthetic customer accommodation');
  const acknowledge=managerDesk.getByRole('button',{name:'Prepare acknowledgment for $0.50'});
  const preview=managerDesk.getByRole('region',{name:'Cash refund acknowledgment'});
  // The genuine response must travel through Chromium's loopback exact-host mapping.
  // Playwright route.fetch uses Node DNS rather than that mapping.
  const genuineAcknowledgment=page.waitForResponse(response=>new URL(response.url()).origin===appOrigin &&
    new URL(response.url()).pathname.endsWith('/acknowledgment') && response.request().method()==='GET');
  await acknowledge.click();
  const signedAcknowledgment=await genuineAcknowledgment;
  expect(signedAcknowledgment.status(),await signedAcknowledgment.text()).toBe(200);
  const genuineAcknowledgmentBody=await signedAcknowledgment.json();
  expect(genuineAcknowledgmentBody).toMatchObject({receiptId,amountCents:50,currency:'USD'});
  await expect(preview).toContainText('Recorded cash returned: $0.50 USD');
  await page.route(signedAcknowledgment.url(),route=>route.fulfill({
    status:200,json:{...genuineAcknowledgmentBody,receiptId:randomUUID()},
  }));
  await acknowledge.click();
  await expect(managerDesk.getByRole('alert')).toContainText('This exact recorded refund cannot be verified.');
  await expect(preview).toHaveCount(0);
  await page.unroute(signedAcknowledgment.url());
  await acknowledge.click();
  await expect(preview).toContainText('Recorded cash returned: $0.50 USD');
  await expect(preview).toContainText('Original paid receipt reference: '+receiptId);
  await expect(preview).not.toContainText('Synthetic customer accommodation');
  const ackEvent=page.waitForEvent('download');
  await preview.getByRole('button',{name:'Download cash refund acknowledgment'}).click();
  const ackDownload=await ackEvent;
  expect(ackDownload.suggestedFilename()).toMatch(/^cash-refund-[a-f0-9-]+\.txt$/);
  const {readFile}=await import('node:fs/promises');
  const downloaded=await readFile((await ackDownload.path())!,'utf8');
  expect(downloaded).toContain('This did not send money or credit.');
  expect(downloaded).not.toContain('Synthetic customer accommodation');
  if(process.env.OPERATOROS_FOOD_CASH_REFUND_SPLIT_ENABLED==='1'){
    await managerDesk.getByText('Refund category evidence',{exact:true}).click();
    const split=managerDesk.getByRole('region',{name:'Refund category evidence'});
    await split.getByRole('button',{name:'Load category evidence'}).click();
    await expect(split.getByText(/Receipt category totals are unknown/)).toBeVisible();
    const form=split.getByRole('form',{name:'Record documented refund categories'});
    await form.getByLabel('Items refunded (dollars)').fill('0.50');
    await form.getByLabel('Tax refunded (dollars)').fill('0');
    await form.getByLabel('Tip refunded (dollars)').fill('0');
    await form.getByLabel('Internal source reference').fill('SYN-PHONE-RETURN');
    await form.getByLabel('Source date (UTC)').fill(new Date().toISOString().slice(0,10));
    await form.getByRole('checkbox').check();
    await form.getByRole('button',{name:'Save category evidence'}).click();
    await expect(split.getByText(/Documented split: Items \$0\.50 · Tax \$0\.00 · Tip \$0\.00/)).toBeVisible();
    await expect(preview.getByText('SYN-PHONE-RETURN')).toHaveCount(0);
    await managerDesk.getByText('Refund category evidence',{exact:true}).click();
  }else await expect(managerDesk.getByText('Refund category evidence',{exact:true})).toHaveCount(0);
  const costDesk=managerDesk.getByRole('region',{name:'Purchase evidence and recipe estimate'});
  await costDesk.getByRole('button',{name:'Load recipe estimate'}).click();
  await expect(costDesk.getByText(/Estimate withheld until every used ingredient/)).toBeVisible();
  await expect(costDesk.getByText('Used 250 mL',{exact:true})).toBeVisible();
  await costDesk.getByRole('button',{name:'Attach purchase evidence'}).click();
  const source=costDesk.getByRole('form',{name:'Purchase evidence for Brewed tea'});
  await source.getByLabel('Source reference').fill('SYN-TEA-2026');
  await source.getByLabel('Purchase date').fill('2000-01-01');
  await source.getByLabel('Net purchase cents').fill('80');
  await source.getByLabel('Net quantity (mL)').fill('1000');
  await source.getByRole('checkbox').check();
  await source.getByRole('button',{name:'Save purchase evidence'}).click();
  await expect(costDesk.getByText('Estimated ingredient cost $0.20',{exact:true})).toBeVisible();
  await expect(costDesk.getByText('Purchase SYN-TEA-2026 · 2000-01-01 · $0.80 for 1000 mL',{exact:true})).toBeVisible();
  await expect(costDesk.getByRole('button',{name:'Attach purchase evidence'})).toHaveCount(0);
  const discountJournal=managerDesk.getByRole('region',{name:'Manager discount journal'});
  await discountJournal.getByRole('button',{name:'View discount approval'}).click();
  await expect(discountJournal.getByText('Approved discount $0.50 · Original $2.50 · After discount $2.00')).toBeVisible();
  await expect(discountJournal.getByText('Approval reason: Synthetic manager accommodation')).toBeVisible();
  const blind=page.getByRole('form',{name:'Blind cash count'});
  const submittedCounts:unknown[]=[];
  page.on('request',req=>{
    if(req.method()==='PUT'&&/\/drawers\/[^/]+\/close$/.test(new URL(req.url()).pathname))submittedCounts.push(req.postDataJSON());
  });
  await blind.getByText('Count bills and coins',{exact:true}).click();
  await blind.getByLabel('$100 bills',{exact:true}).fill('100000');
  await expect(blind.getByRole('alert')).toHaveText('This count exceeds the maximum for this drawer.');
  await expect(blind.getByRole('button',{name:'Use physically counted total'})).toBeDisabled();
  await blind.getByRole('button',{name:'Clear bill and coin counts'}).click();
  await blind.getByLabel('$10 bills',{exact:true}).fill('1');
  const quarters=blind.getByLabel('25¢ coins',{exact:true});
  await quarters.fill('2');
  await quarters.press('Enter');
  expect(submittedCounts).toEqual([]);
  await blind.getByRole('button',{name:'Use physically counted total'}).click();
  await expect(blind.getByLabel('Counted cash')).toHaveValue('10.50');
  expect(submittedCounts).toEqual([]);
  await expect(page.getByText('Expected $10.50', { exact: true })).toHaveCount(0);
  await blind.getByRole('button', { name: 'Close drawer' }).click();
  await expect(page.getByText('Expected $10.50', { exact: true })).toBeVisible();
  expect(submittedCounts).toEqual([{countedCents:1050}]);

  await page.reload();
  await page.getByRole('button', { name: 'Open register' }).click();
  await page.getByText('Shift history and receipt lookup', { exact: true }).click();
  const history = page.getByRole('region', { name: 'Shift history and receipt lookup' });
  const closedHistoryRead=page.waitForResponse(response=>response.request().method()==='GET'&&
    new URL(response.url()).pathname===station+'/history');
  await history.getByRole('button', { name: 'Load closed shifts' }).click();
  const closedHistoryResponse=await closedHistoryRead;
  expect(closedHistoryResponse.status()).toBe(200);
  const shifts=(await closedHistoryResponse.json()).shifts as {drawerId:string;countedCents:number;expectedCents:number}[];
  const sealedShift=shifts.find(row=>row.countedCents===1050&&row.expectedCents===1050);
  expect(sealedShift?.drawerId).toMatch(/^[a-f0-9-]{36}$/i);
  const sealedDrawer=sealedShift!.drawerId;
  await expect(history.getByText('Counted $10.50 · Expected $10.50 · Balanced')).toBeVisible();
  const [movementRead]=await Promise.all([page.waitForResponse(r=>r.request().method()==='GET'&&
    new URL(r.url()).pathname===station+'/history/'+sealedDrawer+'/movements'),
    history.getByRole('button',{name:'View cash movement audit'}).click()]);
  expect(movementRead.status()).toBe(200);
  const audit=history.getByRole('region',{name:'Cash movement audit'});
  await expect(audit.getByText('Safe drop · $1.00',{exact:true})).toBeVisible();
  await expect(audit.getByText('Deposited in shift safe',{exact:true})).toBeVisible();
  await expect(audit.getByText(/^By Disposable Food Register Operator · /)).toBeVisible();
  await test.step('Open exactly the audited safe drop with one fresh read and no write',async()=>{
    const {movements}=await movementRead.json() as {movements:{id:string;kind:string;amountCents:number;movedAt:string}[]};
    const original=movements.find(move=>move.kind==='drop'&&move.amountCents===100);
    expect(original?.id).toMatch(/^[a-f0-9-]{36}$/i);
    const writes:string[]=[];
    const watch=(r:import('@playwright/test').Request)=>{if(r.method()!=='GET'&&new URL(r.url()).pathname.includes('/safe-drops'))writes.push(r.method());};
    page.on('request',watch);
    try{
      const read=page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname===station+'/history/'+sealedDrawer+'/safe-drops'&&
        new URL(r.url()).searchParams.get('movementId')===original?.id);
      await audit.getByRole('listitem').filter({hasText:'Deposited in shift safe'}).getByRole('button',{name:'Review this exact safe drop'}).click();
      const fresh=await read;
      expect(fresh.status()).toBe(200);
      expect(fresh.headers()['cache-control']).toContain('no-store');
      expect(await fresh.json()).toEqual({drops:[{id:original?.id,amountCents:100,movedAt:original?.movedAt,evidence:null,canAccept:false}],nextCursor:null});
      const targeted=audit.getByRole('region',{name:'Selected safe-drop handoff'});
      await expect(targeted.getByRole('heading',{name:'Selected safe drop'})).toBeFocused();
      await expect(targeted.getByText(/Recorded drop \$1\.00/)).toBeVisible();
      await expect(targeted.getByRole('form')).toHaveCount(0);
      expect(writes).toHaveLength(0);
      await targeted.getByRole('button',{name:'Back to cash movements'}).click();
      await expect(targeted).toHaveCount(0);
    }finally{page.off('request',watch);}
  });

  await history.getByText('Safe-drop handoff',{exact:true}).click();
  const drops=history.getByRole('region',{name:'Safe-drop handoff',exact:true});
  await test.step('Review the complete sealed drawer handoff without moving money',async()=>{
    const [summaryRead]=await Promise.all([
      page.waitForResponse(response=>response.request().method()==='GET'&&
        new URL(response.url()).pathname===station+'/history/'+sealedDrawer+'/safe-drops/handoff-summary'),
      drops.getByRole('button',{name:'Check handoff totals',exact:true}).click(),
    ]);
    expect(summaryRead.status()).toBe(200);
    expect(summaryRead.headers()['cache-control']).toContain('no-store');
    expect(await summaryRead.json()).toMatchObject({drawerId:sealedDrawer,recordedDrops:1,
      receivedDrops:0,waitingDrops:1,recordedCents:100,receivedCents:0,waitingCents:100});
    const overview=drops.getByRole('region',{name:'Drawer handoff totals'});
    await expect(overview.getByLabel('Verified safe-drop amounts')).toContainText('Still awaiting a receipt');
    await expect(overview.getByText('1 · $1.00',{exact:true})).toHaveCount(2);
  });
  await drops.getByRole('button',{name:'Load recorded safe drops',exact:true}).click();
  await expect(drops.getByText(/Recorded drop \$1\.00/)).toBeVisible();
  await expect(drops.getByText('Awaiting independent manager receipt.',{exact:true})).toBeVisible();
  await expect(drops.getByRole('form',{name:/Receive safe drop/})).toHaveCount(0);
  await expect(history.getByText('Counted $10.50 · Expected $10.50 · Balanced')).toBeVisible();
  await test.step('Assigned cashier opens the sealed shift original in two taps, read-only',async()=>{
    const originalInput=history.getByLabel('Receipt or order ID');
    await expect(originalInput).toBeEmpty();
    const writes:string[]=[];
    const watch=(request:import('@playwright/test').Request)=>{
      const url=new URL(request.url());
      if(url.origin===appOrigin&&url.pathname.startsWith('/api/modules/food-truck-ops/register/')&&
        !['GET','HEAD','OPTIONS'].includes(request.method()))writes.push(request.method()+' '+url.pathname);
    };
    page.on('request',watch);
    try{
      const drawerReceipts=page.waitForResponse(response=>response.request().method()==='GET'&&
        new URL(response.url()).pathname==='/api/modules/food-truck-ops/register/drawers/'+sealedDrawer+'/receipts');
      const closedRow=history.getByRole('article').filter({hasText:'Counted $10.50 · Expected $10.50 · Balanced'});
      await closedRow.getByRole('button',{name:'View original receipts',exact:true}).click();
      const listResponse=await drawerReceipts;
      expect(listResponse.status()).toBe(200);
      expect(listResponse.headers()['cache-control']).toContain('no-store');
      const listRows=(await listResponse.json()).receipts as {id:string;drawerId:string;totalCents:number;stationId:string}[];
      expect(listRows.find(row=>row.id===receiptId)).toMatchObject({id:receiptId,drawerId:sealedDrawer,
        stationId:station.split('/').at(-1),totalCents:200});
      const list=closedRow.getByRole('region',{name:'Original receipts for this closed shift'});
      const suffix=receiptId.slice(-6).toLowerCase(),drawerPath='/api/modules/food-truck-ops/register/drawers/'+sealedDrawer+'/receipts/';
      await list.getByLabel('Last six receipt characters').fill(suffix.toUpperCase());
      const suffixRead=page.waitForResponse(response=>new URL(response.url()).pathname===drawerPath+'sealed-'+suffix&&response.request().method()==='GET');
      await list.getByRole('button',{name:'Find one sealed receipt'}).click();
      const suffixResponse=await suffixRead;
      expect(suffixResponse.status()).toBe(200);
      expect(await suffixResponse.json()).toMatchObject({id:receiptId,drawerId:sealedDrawer});
      const wrong=await page.evaluate(async path=>{
        const r=await fetch(path,{headers:{'X-Tenant-Id':localStorage.getItem('activeTenantId')??''},cache:'no-store'});
        return {status:r.status,body:await r.text()};
      },drawerPath.replace(sealedDrawer,randomUUID())+'sealed-'+suffix);
      expect(wrong.status).toBe(404);
      expect(wrong.body).not.toContain(receiptId);
      await expect(history.getByRole('heading',{name:'Original receipt '+receiptId})).toBeFocused();
      await expect(history.getByRole('button',{name:/Record cash refund|Attach purchase evidence/i})).toHaveCount(0);
      const lookup=page.waitForResponse(response=>{
        const url=new URL(response.url());
        return response.request().method()==='GET'&&url.pathname===station+'/receipt-lookup'&&url.searchParams.get('receiptId')===receiptId&&
          url.searchParams.get('cashRefund')==='1';
      });
      await list.getByRole('button',{name:'Receipt '+receiptId.slice(-6).toUpperCase()+' · $2.00',exact:false}).click();
      const selected=await lookup;
      expect(selected.status()).toBe(200);
      const exact=await selected.json();
      expect(exact.receipt).toMatchObject({id:receiptId,drawerId:sealedDrawer,totalCents:200});
      const pane=history.getByRole('article',{name:'Original receipt details'});
      await expect(pane.getByRole('heading',{name:'Original receipt '+receiptId})).toBeFocused();
      await expect(pane.getByText('Read-only original from this closed shift. No cash or receipt records are changed.')).toBeVisible();
      await expect(pane.getByRole('button',{name:'Download original receipt'})).toBeVisible();
      await expect(originalInput).toBeEmpty();
      await pane.getByRole('button',{name:'View cash refunds'}).click();
      await expect(pane.getByText('Synthetic customer accommodation',{exact:false})).toBeVisible();
      await expect(pane.getByRole('form')).toHaveCount(0);
      await expect(pane.getByRole('button',{name:/Record cash refund|Attach purchase evidence/i})).toHaveCount(0);
      await test.step('Closed-shift receipt has a local text fallback when phone printing fails',async()=>{
        const controls=pane.getByRole('region',{name:'Print paid receipt'});
        await expect(controls.getByText(/download the original as a text \(\.txt\) file/i)).toBeVisible();
        await controls.getByRole('button',{name:'Preview paid receipt'}).click();
        const receiptFrame=controls.locator('iframe[title="Original paid receipt preview"]');
        await expect(controls.frameLocator('iframe').getByRole('heading',{name:'Original paid receipt'})).toBeVisible();
        await receiptFrame.evaluate(element=>{
          (element as HTMLIFrameElement).contentWindow!.print=()=>{throw new Error('Fixture blocks printing');};
        });
        await controls.getByRole('button',{name:'Print paid receipt',exact:true}).click();
        await expect(controls.getByRole('alert')).toContainText('Could not open the print dialog. Use Download original receipt');
        await expect(controls.getByText(/cannot confirm paper was printed/i)).toBeVisible();
        const saved=page.waitForEvent('download');
        await controls.getByRole('button',{name:'Download original receipt',exact:true}).click();
        const download=await saved;
        expect(download.suggestedFilename()).toBe('receipt-'+receiptId+'.txt');
        const chunks:Buffer[]=[];
        for await (const chunk of await download.createReadStream())chunks.push(Buffer.from(chunk));
        const value=Buffer.concat(chunks).toString('utf8');
        expect(value).toContain('Original receipt '+receiptId);
        expect(value).toContain('Total $2.00');
        expect(value).not.toContain('Synthetic customer accommodation');
        expect(value).not.toMatch(/cash refund|purchase evidence/i);
        await page.evaluate(()=>{
          type Result={name:string;contents:string;calls:number};
          const fixture=window as Window&{receiptShareResult?:Result;receiptShareMode?:'cancel'|'fail'|'open'};
          fixture.receiptShareMode='cancel';
          Object.defineProperty(navigator,'canShare',{configurable:true,value:({files}:ShareData)=>files?.length===1&&files[0]?.type==='text/plain'});
          Object.defineProperty(navigator,'share',{configurable:true,value:async({files}:ShareData)=>{
            const file=files?.[0];
            if(!file)throw new Error('Exact original file is required');
            const calls=(fixture.receiptShareResult?.calls??0)+1;
            fixture.receiptShareResult={name:file.name,contents:await file.text(),calls};
            if(fixture.receiptShareMode==='cancel')throw new DOMException('Fixture cancelled share','AbortError');
            if(fixture.receiptShareMode==='fail')throw new DOMException('Fixture refuses share','NotAllowedError');
          }});
        });
        const share=controls.getByRole('button',{name:'Share original receipt',exact:true});
        await share.click({timeout:4000});
        await expect(controls.getByRole('status')).toContainText('Share canceled or unavailable. No delivery was confirmed.');
        const shared=()=>page.evaluate(()=>(window as Window&{receiptShareResult?:unknown}).receiptShareResult);
        expect(await shared()).toEqual({name:download.suggestedFilename(),contents:value,calls:1});
        await page.evaluate(()=>{(window as Window&{receiptShareMode:string}).receiptShareMode='fail';});
        await share.click();
        await expect(controls.getByRole('alert')).toContainText('Use Download original receipt');
        await page.evaluate(()=>{(window as Window&{receiptShareMode:string}).receiptShareMode='open';});
        await share.click();
        await expect(controls.getByRole('status')).toContainText('The register cannot confirm delivery.');
        expect(await shared()).toEqual({name:download.suggestedFilename(),contents:value,calls:3});
        await page.evaluate(()=>Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>false}));
        await share.click();
        await expect(controls.getByRole('alert')).toContainText('This browser cannot share the receipt file directly.');
        await expect(controls.getByRole('button',{name:'Download original receipt'})).toBeEnabled();
        expect(await shared()).toEqual({name:download.suggestedFilename(),contents:value,calls:3});
      });
      expect(writes).toEqual([]);
    }finally{page.off('request',watch);}
  });
  await page.getByRole('button',{name:'Open kitchen'}).click();
  const lobby=page.getByRole('region',{name:'Kitchen',exact:true});
  const stationId=station.split('/').at(-1)!;
  await lobby.getByLabel('Prep lane').selectOption(stationId+':cold');
  const kitchen=lobby.getByRole('region',{name:'Cold prep queue'});
  await expect(kitchen.getByText('Iced tea',{exact:false}).first()).toBeVisible();
  await kitchen.getByRole('button',{name:'Manage lane staff'}).click();
  const editorForm=kitchen.getByRole('form',{name:'Lane staff assignment'});
  await editorForm.getByLabel('Assigned prep staff').selectOption({label:staffName});
  await editorForm.getByRole('button',{name:'Save assignment'}).click();
  await expect(editorForm.getByText('Prep staff assigned.')).toBeVisible();

  const staffContext=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844}});
  try{
    await staffContext.route('**/*',route=>permitted.has(new URL(route.request().url()).origin)?route.continue():route.abort());
    const staffPage=await staffContext.newPage();
    await staffPage.goto(appOrigin+'/app/apps/food-truck-ops');
    await expect(staffPage).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
    await staffPage.getByTestId('input-email').fill(staffEmail);
    await staffPage.getByTestId('input-password').fill(password);
    await staffPage.getByTestId('button-login').click();
    await expect(staffPage).toHaveURL(appOrigin+'/app/apps/food-truck-ops');
    await staffPage.getByRole('button',{name:'Open kitchen'}).click();
    await expect(staffPage.getByRole('button',{name:'Open private catering'})).toHaveCount(0);
    const selector=staffPage.getByLabel('Prep lane');
    await selector.selectOption(stationId+':cold');
    await expect(selector.getByRole('option')).toHaveCount(2);
    await expect(staffPage.getByText('Iced tea',{exact:false}).first()).toBeVisible();
    await expect(staffPage.getByRole('button',{name:'Manage lane staff'})).toHaveCount(0);
    const activeQueue=staffPage.getByRole('region',{name:'Cold prep queue'});
    const ticket=activeQueue.getByRole('article').filter({hasText:'Iced tea'});
    const queued=await ticket.locator('time').first().getAttribute('datetime');
    const writes:unknown[]=[];
    const actionPattern=/\/register\/stations\/[^/]+\/kitchen\/cold\/tickets\/[^/]+\/[^/]+\/action$/;
    await staffContext.route(actionPattern,async route=>{
      writes.push(route.request().postDataJSON());
      if(writes.length===1){
        // Playwright replays this request in Node, which does not inherit
        // Chromium's loopback resolver. Pin it to the already-validated local
        // web gateway; keep canonical Host and do not follow redirects.
        const path=new URL(route.request().url()).pathname;
        const posted=await route.fetch({url:webUrl+path,maxRedirects:0,headers:{
          ...await route.request().allHeaders(),host:'app.operatoros.net',
          'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
        }});
        expect(posted.status()).toBe(200);
        return route.abort('failed');
      }
      return route.continue();
    });
    const nextPrep=activeQueue.getByRole('button',{name:'Go to next prep ticket',exact:true});
    const firstRead=staffPage.waitForResponse(res=>{
      const url=new URL(res.url());
      return res.request().method()==='GET'&&url.pathname===station+'/kitchen/cold'&&url.searchParams.get('state')==='active'&&
        !url.searchParams.has('drawerId')&&!url.searchParams.has('orderId');
    });
    await nextPrep.focus();
    await staffPage.keyboard.press('Enter');
    const fresh=await firstRead;
    expect(fresh.status()).toBe(200);
    const first=(await fresh.json()).tickets[0] as {orderId:string;lines:{name:string}[]};
    expect(first.lines.some(row=>row.name==='Iced tea')).toBeTruthy();
    const nextHeading=activeQueue.getByRole('heading',{name:'Ticket '+first.orderId.slice(-6).toUpperCase()});
    await expect(nextHeading).toBeFocused();
    expect(writes).toHaveLength(0);
    await ticket.getByRole('button',{name:'Mark ready'}).click();
    await expect(activeQueue.getByRole('alert').filter({hasText:'Retry the original action'})).toBeVisible();
    await activeQueue.getByRole('button',{name:'Retry ticket action'}).click();
    await expect(activeQueue.getByText('Ticket marked ready.')).toBeVisible();
    expect(writes).toHaveLength(2);
    expect(writes[0]).toEqual(writes[1]);
    await expect(ticket).toHaveCount(0);
    await activeQueue.getByRole('button',{name:'Ready tickets'}).click();
    await expect(nextPrep).toHaveCount(0);
    await expect(ticket).toHaveCount(1);
    await expect(ticket.locator('time').first()).toHaveAttribute('datetime',queued!);
    await ticket.getByRole('button',{name:'Recall to prep'}).click();
    await expect(activeQueue.getByText('Ticket returned to active prep.')).toBeVisible();
    await expect(ticket).toHaveCount(0);
    await activeQueue.getByRole('button',{name:'Active tickets'}).click();
    await expect(ticket).toHaveCount(1);
    await expect(ticket.locator('time').first()).toHaveAttribute('datetime',queued!);
    expect(writes).toHaveLength(3);
    expect(await staffPage.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    await editorForm.getByLabel('Assigned prep staff').selectOption('');
    await editorForm.getByRole('button',{name:'Save assignment'}).click();
    await expect(editorForm.getByText('Prep staff removed.')).toBeVisible();
    await expect(staffPage.getByRole('alert').filter({hasText:'This prep lane is not available.'})).toBeVisible();
    const denied=staffPage.waitForResponse(res=>res.request().method()==='GET'&&new URL(res.url()).pathname===station+'/kitchen/cold');
    await nextPrep.click();
    expect((await denied).status()).toBe(404);
    await expect(activeQueue.getByRole('heading',{name:/^Ticket /})).toHaveCount(0);
    await expect(staffPage.getByText('Iced tea',{exact:false})).toHaveCount(0);
    expect(writes).toHaveLength(3);
  }finally{await staffContext.close();}
  if(pilotTenant) await test.step('signed pilot cash survives a lost response through the compiled same-origin gateway',async()=>{
    const drawer=randomUUID();
    await write(station+'/drawers/'+drawer,{floatCents:1000});
    const pg=new Client({connectionString:database.url});
    await pg.connect();
    const launcherPath='/food-register-offline/index.html';
    const bundle=await build({stdin:{
      resolveDir:resolve(import.meta.dirname,'../src/components/industry'),loader:'ts',
      contents:`import * as cash from './food-offline-session';
        if (location.href==='https://app.operatoros.net/food-register-offline/index.html')
          Object.assign(globalThis,{foodPilot:cash});
        `,
    },bundle:true,write:false,format:'iife',platform:'browser'});
    await context.addInitScript({content:bundle.outputFiles[0].text});
    let launcher=await context.newPage();
    try{
      const menu=(await pg.query<{id:string}>(`SELECT id FROM food_register_menus
        WHERE tenant_id=$1 AND station_id=$2 AND effective_at<=statement_timestamp() ORDER BY effective_at DESC LIMIT 1`,
      [actor.tenant_id,stationId])).rows[0].id;
      const scope={tenant:actor.tenant_id,actor:actor.id,drawer};
      const sale={orderId:randomUUID().toString(),expectedTotalCents:250,receivedCents:300,tipCents:0,
        lines:[{itemId:'tea',variantId:'standard',quantity:1,modifierIds:[]}]};
      type Pilot=typeof import('../src/components/industry/food-offline-session');
      const path='/api/modules/food-truck-ops/register/drawers/'+drawer;
      const put=(path:string,body:unknown)=>page.evaluate(async ({path,body,tenant})=>{
        const res=await fetch(path,{method:'PUT',credentials:'same-origin',
          headers:{'Content-Type':'application/json','X-Tenant-Id':tenant},body:JSON.stringify(body)});
        return {status:res.status,cache:res.headers.get('cache-control'),body:await res.json()};
      },{path,body,tenant:actor.tenant_id});
      await launcher.goto(appOrigin+'/app/apps/food-truck-ops');
      await launcher.getByRole('button',{name:'Open register'}).click();
      await launcher.getByRole('button',{name:'Open offline test drawer'}).click();
      await expect(launcher).toHaveURL(appOrigin+launcherPath);
      await expect(launcher.locator('.status[role="status"]')).toHaveText('Offline screen verified');
      await expect(launcher.evaluate(async ()=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        const original=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(...args:Parameters<IDBObjectStore['put']>){
          const request=original.apply(this,args);
          if(this.name==='current')this.transaction.abort();
          return request;
        };
        try {return await foodPilot.prepareStagedOfflineRegister();}
        finally{IDBObjectStore.prototype.put=original;}
      })).rejects.toThrow('OFFLINE_SELECTION_NOT_SAVED');
      const premature=await pg.query('SELECT 1 FROM food_register_offline_grants WHERE tenant_id=$1 AND drawer_id=$2',
        [scope.tenant,drawer]);
      expect(premature.rowCount).toBe(0);
      const enrollPath=appOrigin+path+'/offline/enrollment';
      const enrollmentAttempts:string[]=[];
      await launcher.route(enrollPath,async route=>{
        enrollmentAttempts.push(route.request().postData()??'');
        const response=await route.fetch({url:webUrl+path+'/offline/enrollment',maxRedirects:0,headers:{
          ...await route.request().allHeaders(),host:'app.operatoros.net',
          'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
        }});
        expect(response.status()).toBe(200);
        await route.abort('failed');
      },{times:1});
      await launcher.getByRole('button',{name:'Prepare test drawer',exact:true}).click();
      await expect(launcher.getByRole('alert')).toContainText('Could not confirm the last action');
      const selected=()=>launcher.evaluate(()=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.inspectOfflineSelection();
      });
      const pendingSelection=await selected();
      expect(pendingSelection).toEqual({...scope,grantId:expect.any(String),menu,station:stationId,state:'linking'});
      const grantId=pendingSelection!.grantId;
      await expect(launcher.evaluate(({scope,sale})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.beginOfflineRegisterHandoff(scope,sale);
      },{scope,sale})).rejects.toThrow('OFFLINE_ENROLLMENT_UNCONFIRMED');
      await launcher.close();
      launcher=await context.newPage();
      await launcher.goto(appOrigin+launcherPath);
      await expect(launcher.locator('.status[role="status"]')).toHaveText('Offline screen verified');
      expect(await selected()).toEqual({...scope,grantId,menu,station:stationId,state:'linking'});
      await launcher.route(enrollPath,route=>{
        enrollmentAttempts.push(route.request().postData()??'');
        return route.continue();
      },{times:1});
      await launcher.getByRole('button',{name:'Retry original drawer setup',exact:true}).click();
      await expect(launcher.getByRole('combobox',{name:'Menu item'})).toBeVisible();
      expect(enrollmentAttempts).toEqual([enrollmentAttempts[0],enrollmentAttempts[0]]);
      expect(await selected()).toEqual({...scope,grantId,menu,station:stationId,state:'linked'});
      await expect(launcher.evaluate(({scope,menu,stationId,grantId})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.prepareOfflineRegister({...scope,drawer:crypto.randomUUID()},menu,stationId,grantId);
      },{scope,menu,stationId,grantId})).rejects.toThrow('OFFLINE_DRAWER_ALREADY_SELECTED');
      const locked=await put(path+'/close',{countedCents:1000});
      expect(locked).toMatchObject({status:409,body:{code:'REGISTER_DRAWER_OFFLINE_PENDING'}});

      await context.setOffline(true);
      expect(await launcher.evaluate(()=>navigator.onLine)).toBe(false);
      await launcher.getByRole('combobox',{name:'Menu item'}).selectOption('tea');
      await launcher.getByRole('button',{name:'Quote test sale'}).click();
      await expect(launcher.getByText('Total $2.50',{exact:true})).toBeVisible();
      await launcher.getByLabel('Test cash tendered (USD)',{exact:true}).fill('3.00');
      await launcher.getByRole('button',{name:'Prepare to collect test cash'}).click();
      await expect(launcher.getByText('Collect test cash $3.00 and give $0.50 change.')).toBeVisible();
      await launcher.getByRole('button',{name:'Confirm test cash received'}).click();
      await expect(launcher.getByText('Saved on this device: 1 · Not sent to kitchen.')).toBeVisible();
      const journal=await launcher.evaluate(({scope})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.inspectOfflineRegister(scope);
      },{scope});
      expect(journal.orderIds).toHaveLength(1);
      const orderId=journal.orderIds[0];
      sale.orderId=orderId;
      const before=await pg.query('SELECT 1 FROM food_register_orders WHERE tenant_id=$1 AND drawer_id=$2 AND id=$3',
        [actor.tenant_id,drawer,orderId]);
      expect(before.rowCount).toBe(0);
      await launcher.close();
      launcher=await context.newPage();
      await launcher.goto(appOrigin+launcherPath);
      await expect(launcher.locator('.status[role="status"]')).toHaveText('Offline screen verified');
      expect(await launcher.evaluate(({scope})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.inspectOfflineRegister(scope);
      },{scope})).toEqual({state:'active',orderIds:[orderId]});
      // A reloaded launcher and its service worker can briefly share the
      // selection lock. Retry only the exact journaled sale when it's busy.
      await expect.poll(async()=>{
        try {
          return await launcher.evaluate(({scope,sale})=>{
            const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
            return foodPilot.beginOfflineRegisterHandoff(scope,sale);
          },{scope,sale});
        } catch (error) {
          if (error instanceof Error && error.message.includes('OFFLINE_SELECTION_BUSY')) return 'busy';
          throw error;
        }
      },{timeout:4_000}).toBe('recorded');
      await context.setOffline(false);

      const requests:string[]=[];
      let committed:{sales:Array<{receiptId:string;changeCents:number}>}|undefined;
      await launcher.route(appOrigin+path+'/offline/cash',async route=>{
        requests.push(route.request().postData()??'');
        if(requests.length>1)return route.continue();
        const response=await route.fetch({url:webUrl+path+'/offline/cash',maxRedirects:0,headers:{
          ...await route.request().allHeaders(),host:'app.operatoros.net',
          'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
        }});
        expect(response.status(),await response.text()).toBe(200);
        committed=await response.json();
        return route.abort('failed');
      });
      const sync=()=>launcher.evaluate(({scope,orderId})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.syncOfflineRegister(scope,[orderId]);
      },{scope,orderId});
      await launcher.getByRole('button',{name:'Sync test cash now'}).click();
      await expect(launcher.getByRole('alert')).toContainText('Could not confirm the last action');
      expect(committed?.sales[0]).toMatchObject({changeCents:50,receiptId:expect.any(String)});
      const release=()=>launcher.evaluate(({scope})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.releaseSettledOfflineSelection(scope);
      },{scope});
      await expect(release()).rejects.toThrow('OFFLINE_SETTLEMENT_REQUIRED');
      expect(await sync()).toEqual(committed);
      await launcher.reload();
      await expect(launcher.getByText('Test cash synced. Routed tickets still need review in Kitchen before prep.')).toBeVisible();
      const done=launcher.getByRole('button',{name:'Done with this test drawer'});
      await done.click();
      await expect(done).toHaveCount(0);
      expect(await selected()).toBeNull();
      expect(requests).toEqual([requests[0],requests[0]]);
      const proof=await pg.query(`SELECT
        (SELECT count(*)::int FROM food_register_cash_postings WHERE tenant_id=$1 AND drawer_id=$2 AND order_id=$3) AS cash,
        (SELECT count(*)::int FROM food_register_kitchen_tickets WHERE tenant_id=$1 AND drawer_id=$2 AND order_id=$3 AND lane='cold') AS prep`,
      [actor.tenant_id,drawer,orderId]);
      expect(proof.rows).toEqual([{cash:1,prep:1}]);
      const recoveryTicket=kitchen.getByRole('article').filter({
        hasText:'Ticket '+orderId.slice(-6).toUpperCase(),
      });
      await expect(recoveryTicket).toHaveCount(0);
      await kitchen.getByRole('button',{name:'Offline cash review'}).click();
      await expect(recoveryTicket).toHaveCount(1);
      await expect(recoveryTicket.getByRole('button',{name:'Send to prep'})).toBeVisible();
      await recoveryTicket.getByRole('button',{name:'Already fulfilled by hand'}).click();
      await expect(kitchen.getByText('Recorded as already fulfilled. Not sent to prep.')).toBeVisible();
      await expect(recoveryTicket).toHaveCount(0);
      await kitchen.getByRole('button',{name:'Active tickets'}).click();
      await expect(kitchen.getByText('Iced tea',{exact:false}).first()).toBeVisible();
      await expect(recoveryTicket).toHaveCount(0);
      const audit=await pg.query(`SELECT offline_recovery_state AS state,offline_receipt_id AS receipt,
        offline_recovery_actor_id AS actor FROM food_register_kitchen_tickets
        WHERE tenant_id=$1 AND drawer_id=$2 AND order_id=$3 AND lane='cold'`,
      [actor.tenant_id,drawer,orderId]);
      expect(audit.rows).toEqual([{state:'fulfilled',receipt:committed!.sales[0].receiptId,actor:actor.id}]);
      expect(await put(path+'/close',{countedCents:1250})).toMatchObject({status:201,body:{varianceCents:0}});
    }finally{await context.setOffline(false); await launcher.close(); await pg.end();}
  });
  await test.step('Private held pickup capacity cannot be overbooked from phone',async()=>{
    const staffStation=randomUUID(),staffStop=randomUUID(),staffDrawer=randomUUID(),staffMenu=randomUUID();
    const staffOrderA=randomUUID(),staffOrderB=randomUUID(),staffDate='2089-12-12';
    const stationPath='/api/modules/food-truck-ops/register/stations/'+staffStation;
    const planPath='/api/modules/food-truck-ops/register/stops/'+staffStop+'/stations/'+staffStation+'/pickup-plan';
    const orderBase='/api/modules/food-truck-ops/register/drawers/'+staffDrawer+'/orders/';
    const prepDb=new Client({connectionString:database.url});
    await prepDb.connect();
    try{
      await prepDb.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
        VALUES ($1,$2,$3,'food-truck-ops','industry_v1:service_event','Phone private allocation stop','planned',$4::jsonb)`,
        [staffStop,actor.tenant_id,actor.id,JSON.stringify({date:staffDate,startTime:'17:00',location:'Disposable fixture',lead:'Fixture staff',
          brief:'',ordersServed:null,closeout:''})]);
    }finally{await prepDb.end();}
    await write(stationPath,{label:'Phone private allocation window',cashierId:actor.id});
    await write(stationPath+'/menus/'+staffMenu,{label:'Fixture pickup menu',effectiveAt:null,taxBasisPoints:0,favoriteItemIds:['fixture-tea'],
      items:[{id:'fixture-tea',name:'Fixture tea',allergyNotes:'',variants:[{id:'standard',name:'Standard',priceCents:250}],modifierGroups:[]}]});
    await write(stationPath+'/drawers/'+staffDrawer,{floatCents:1000});
    for(const held of [staffOrderA,staffOrderB])await write(orderBase+held,{expectedMenuId:staffMenu,channel:'pickup',note:'Private test note',
      tipCents:0,lines:[{itemId:'fixture-tea',variantId:'standard',quantity:1,modifierIds:[]}]});
    await write(planPath+'/'+randomUUID(),{date:staffDate,timezone:'UTC',stopVersion:1,baseRevision:0,paused:false,reviewed:true,
      slots:[{start:'17:15',end:'17:30',limit:1}]});
    await write(planPath+'/menu-review/'+randomUUID(),{planRevision:1,menuId:staffMenu,reviewed:true});
    await page.reload();
    await page.getByRole('region',{name:'Stop schedule'}).getByRole('button',{name:/Phone private allocation stop/}).click();
    await page.getByText('Private pickup slot plan',{exact:true}).click();
    const heldDesk=page.getByRole('region',{name:'Private pickup slot plan',exact:true});
    await heldDesk.getByRole('button',{name:'Load pickup stations'}).click();
    await heldDesk.getByLabel('Pickup planning station').selectOption({label:'Phone private allocation window'});
    await heldDesk.getByRole('button',{name:'View pickup plan',exact:true}).click();
    const assigning=heldDesk.getByRole('region',{name:'Assign held pickup ticket'});
    await assigning.getByRole('button',{name:'Load held pickup tickets'}).click();
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderA);
    await assigning.getByRole('combobox',{name:'Pickup slot',exact:true}).selectOption('17:15');
    await assigning.getByRole('button',{name:'Assign pickup slot',exact:true}).click();
    await expect(assigning.getByText('Recorded slot 17:15 local · Plan revision 1',{exact:true})).toBeVisible();
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderB);
    await assigning.getByRole('combobox',{name:'Pickup slot',exact:true}).selectOption('17:15');
    await assigning.getByRole('button',{name:'Assign pickup slot',exact:true}).click();
    await expect(assigning.getByRole('alert')).toContainText('This slot is at its planned limit');
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderA);
    await assigning.getByRole('button',{name:'Release pickup slot',exact:true}).click();
    await expect(assigning.getByText('Internal slot released.',{exact:true})).toBeVisible();
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderB);
    await assigning.getByRole('combobox',{name:'Pickup slot',exact:true}).selectOption('17:15');
    await assigning.getByRole('button',{name:'Assign pickup slot',exact:true}).click();
    await expect(assigning.getByText('Recorded slot 17:15 local · Plan revision 1',{exact:true})).toBeVisible();
    await expect(assigning.getByText('Private test note')).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  });
  await test.step('Two managers prioritize one active kitchen lane ticket at phone width',async()=>{
    const testStation=randomUUID(),testMenu=randomUUID(),testDrawer=randomUUID(),ticketIds=[randomUUID(),randomUUID()];
    const stationPath='/api/modules/food-truck-ops/register/stations/'+testStation;
    const orderPath='/api/modules/food-truck-ops/register/drawers/'+testDrawer+'/orders/';
    await write(stationPath,{label:'Phone expedite station',cashierId:actor.id});
    await write(stationPath+'/menus/'+testMenu,{label:'Phone expedite menu',taxBasisPoints:0,effectiveAt:null,favoriteItemIds:['prep-entree'],
      items:[{id:'prep-entree',name:'Expedite entree',allergyNotes:'Contains wheat',prepLane:'hot',
        variants:[{id:'standard',name:'Standard',priceCents:500}],modifierGroups:[]},
        {id:'prep-side',name:'Synthetic side',allergyNotes:'',prepLane:'hot',
          variants:[{id:'standard',name:'Standard',priceCents:500}],modifierGroups:[]}]});
    await write(stationPath+'/drawers/'+testDrawer,{floatCents:1000});
    for(const id of ticketIds){
      await write(orderPath+id,{expectedMenuId:testMenu,channel:'walk-up',note:'',tipCents:0,
        lines:[{itemId:id===ticketIds[1]?'prep-entree':'prep-side',variantId:'standard',quantity:1,modifierIds:[]}]});
      const cash=await page.evaluate(async({path,tenant})=>{
        const response=await fetch(path,{method:'POST',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},
          body:JSON.stringify({operationId:'fixture-expedite-paid',expectedVersion:1,receivedCents:500})});
        return {status:response.status,text:await response.text()};
      },{path:orderPath+id+'/cash',tenant:actor.tenant_id});
      expect(cash.status,cash.text).toBe(200);
    }
    const grantDb=new Client({connectionString:database.url});
    await grantDb.connect();
    try{
      await grantDb.query(`INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level)
        SELECT $1,u.id,m.id,'manager' FROM users u CROSS JOIN modules m WHERE u.email=$2 AND m.slug='food-truck-ops'`,[actor.tenant_id,staffEmail]);
    }finally{await grantDb.end();}
    const label='Ticket '+ticketIds[1].slice(-6).toUpperCase();
    await page.reload();
    await page.getByRole('button',{name:'Open kitchen',exact:true}).click();
    await page.getByLabel('Prep lane').selectOption(testStation+':hot');
    const lane=page.getByRole('region',{name:'Hot prep queue'});
    const delayed=lane.getByRole('article').filter({hasText:label});
    await expect(delayed.getByText('Contains wheat',{exact:false})).toBeVisible();
    const normalLabel='Ticket '+ticketIds[0].slice(-6).toUpperCase();
    const noteFilter=lane.getByRole('button',{name:'Show tickets with allergy notes',exact:true});
    const queueWrites:string[]=[];
    const observeQueue=(request:import('@playwright/test').Request)=>{
      if(new URL(request.url()).pathname.startsWith(stationPath+'/kitchen/')&&request.method()!=='GET')queueWrites.push(request.method());
    };
    page.on('request',observeQueue);
    await expect(lane.getByRole('heading',{name:normalLabel,exact:true})).toBeVisible();
    await noteFilter.click();
    await expect(lane.getByText('1 of 2 tickets on this page',{exact:true})).toBeVisible();
    await expect(lane.getByRole('heading',{name:normalLabel,exact:true})).toHaveCount(0);
    await expect(delayed.getByText('Contains wheat',{exact:false})).toBeVisible();
    await noteFilter.click();
    await expect(lane.getByRole('heading',{name:normalLabel,exact:true})).toBeVisible();
    expect(queueWrites).toEqual([]);
    page.off('request',observeQueue);

    await delayed.getByText('Manager expedite review',{exact:true}).click();
    const applicant=delayed.getByRole('region',{name:'Manager expedite review'});
    await applicant.getByRole('button',{name:'Load expedite audit'}).click();
    await applicant.getByLabel('Private operational reason').fill('Synthetic kitchen expedite request');
    await applicant.getByRole('button',{name:'Request expedite',exact:true}).click();
    await expect(applicant.getByText('Awaiting another current manager.',{exact:true})).toBeVisible();
    await expect(applicant.getByRole('button',{name:'Approve expedite',exact:true})).toHaveCount(0);

    const reviewerContext=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844}});
    try{
      await reviewerContext.route('**/*',route=>permitted.has(new URL(route.request().url()).origin)?route.continue():route.abort());
      const reviewer=await reviewerContext.newPage();
      await reviewer.goto(appOrigin+'/app/apps/food-truck-ops');
      await reviewer.getByTestId('input-email').fill(staffEmail);
      await reviewer.getByTestId('input-password').fill(password);
      await reviewer.getByTestId('button-login').click();
      await reviewer.getByRole('button',{name:'Open kitchen',exact:true}).click();
      await reviewer.getByLabel('Prep lane').selectOption(testStation+':hot');
      const reviewingLane=reviewer.getByRole('region',{name:'Hot prep queue'});
      const reviewingTicket=reviewingLane.getByRole('article').filter({hasText:label});
      await reviewingTicket.getByText('Manager expedite review',{exact:true}).click();
      const reviewerDesk=reviewingTicket.getByRole('region',{name:'Manager expedite review'});
      await reviewerDesk.getByRole('button',{name:'Load expedite audit'}).click();
      await reviewerDesk.getByLabel('Private operational reason').fill('Synthetic second manager approval');
      await reviewerDesk.getByRole('button',{name:'Approve expedite',exact:true}).click();
      await expect(reviewingLane.getByRole('article').first()).toContainText(label);
      await expect(reviewingTicket.getByText('Manager-approved priority',{exact:true})).toBeVisible();
      await expect(reviewingTicket.getByRole('button',{name:'Mark ready',exact:true})).toBeVisible();
      expect(await reviewer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
      if(process.env.OPERATOROS_FOOD_CATERING_PREP_HANDOFF_ENABLED==='1'){
        await reviewer.getByRole('button',{name:'Open private catering',exact:true}).click();
        await reviewer.getByRole('button',{name:'Load inquiries',exact:true}).click();
        await reviewer.getByRole('button',{name:'SYN-PHONE-CATERING · Approved quote',exact:true}).click();
        const ready=reviewer.getByRole('region',{name:'Manager prep readiness',exact:true});
        await ready.getByRole('button',{name:'Load prep readiness',exact:true}).click();
        await ready.getByRole('button',{name:'Load private handoff receipts',exact:true}).click();
        const intake=ready.getByRole('form',{name:'Record internal handoff for Iced tea carafes',exact:true});
        await intake.getByRole('combobox',{name:/^Receiving station/}).selectOption(testStation);
        await intake.getByLabel('Internal handoff reference',{exact:true}).fill('SYN-HANDOFF-TEA');
        await intake.getByRole('checkbox',{name:/I received the counted portions/}).check();
        const [saved]=await Promise.all([reviewer.waitForResponse(response=>new URL(response.url()).pathname.includes('/prep-handoffs/')
          &&response.request().method()==='PUT'),intake.getByRole('button',{name:'Record manager handoff',exact:true}).click()]);
        expect(saved.status(),await saved.text()).toBe(201);
        expect(await saved.json()).toMatchObject({stationId:testStation,readyUnits:2,shortfall:0,reference:'SYN-HANDOFF-TEA',reviewRevision:2});
        await expect(ready.getByText(/2 ready, 0 missing · SYN-HANDOFF-TEA/)).toBeVisible();
        await expect(ready.getByText('Ready · Revision 2',{exact:true})).toBeVisible();
      }
    }finally{await reviewerContext.close();}
  });
  await test.step('Manager comps one frozen line on the phone register', async()=>{
    const compStationPath='/api/modules/food-truck-ops/register/stations/'+randomUUID();
    await write(compStationPath,{label:'Phone comp test window',cashierId:actor.id});
    await write(compStationPath+'/menus/'+randomUUID(),{
      label:'Phone comp test menu',taxBasisPoints:800,effectiveAt:null,favoriteItemIds:['comp-entree'],
      items:[{id:'comp-entree',name:'Comp test entree',allergyNotes:'',variants:[{id:'standard',name:'Standard',priceCents:2000}],modifierGroups:[]},
        {id:'comp-drink',name:'Comp test drink',allergyNotes:'',variants:[{id:'standard',name:'Standard',priceCents:500}],modifierGroups:[]}]
    });
    await page.reload();
    await page.getByRole('button',{name:'Open register',exact:true}).click();
    await page.getByLabel('Register station').selectOption({label:'Phone comp test window'});
    await page.getByLabel('Opening cash').fill('10.00');
    await page.getByRole('button',{name:'Open drawer',exact:true}).click();
    const compTiles=page.getByRole('group',{name:'Menu tiles'});
    await compTiles.getByRole('button',{name:/Comp test entree.*20\.00/}).click();
    await compTiles.getByRole('button',{name:/Comp test drink.*5\.00/}).click();
    await page.getByRole('button',{name:'Hold ticket',exact:true}).click();
    await expect(page.getByRole('button',{name:/Resume Comp test entree.*27\.00/})).toBeVisible();
    await page.getByText('Manager discounts',{exact:true}).click();
    const compDesk=page.getByRole('region',{name:'Manager discounts'});
    await compDesk.getByRole('button',{name:'Find eligible unpaid tickets'}).click();
    const compForm=compDesk.getByRole('form',{name:'Authorize register discount'});
    await compForm.getByLabel('Unpaid ticket').selectOption({index:1});
    await compForm.getByLabel('Approval type').selectOption('comp');
    await compForm.getByLabel('Comp item').selectOption({label:'Line 1: Comp test entree · Standard · $20.00'});
    await expect(compForm.getByLabel('Discount amount')).toHaveCount(0);
    await compForm.getByLabel('Approval reason').fill('Synthetic comp reason not on receipt');
    await compForm.getByRole('button',{name:'Approve item comp'}).click();
    await expect(compDesk.getByRole('status')).toHaveText('Comp approved: $20.00 · New total $5.40');
    await page.getByRole('button',{name:/Resume Comp test entree.*5\.40/}).click();
    await page.getByLabel('Cash received').fill('6.00');
    await page.getByRole('button',{name:'Record cash',exact:true}).click();
    const compReceipt=page.getByRole('article',{name:'Receipt',exact:true});
    await expect(compReceipt.getByText('Comped item: Comp test entree $20.00',{exact:true})).toBeVisible();
    await expect(compReceipt.getByText('Tax $0.40 · Total $5.40',{exact:true})).toBeVisible();
    await expect(compReceipt.getByText('Synthetic comp reason not on receipt')).toHaveCount(0);
    await page.getByLabel('Counted cash').fill('15.40');
    await page.getByRole('button',{name:'Close drawer',exact:true}).click();
    await expect(page.getByText('Expected $15.40',{exact:true})).toBeVisible();
  });
  await test.step('A paid required modifier survives the blind close and original receipt lookup',async()=>{
    const path='/api/modules/food-truck-ops/register/stations/'+randomUUID();
    await write(path,{label:'Phone modifier window',cashierId:actor.id});
    await write(path+'/menus/'+randomUUID(),{
      label:'Phone modifier menu',taxBasisPoints:0,effectiveAt:null,favoriteItemIds:['pita'],
      items:[{id:'pita',name:'Fixture pita',allergyNotes:'',variants:[{id:'standard',name:'Standard',priceCents:250}],
        modifierGroups:[{id:'side',name:'Choose a side',minimum:1,maximum:1,
          options:[{id:'pickles',name:'Pickles',cents:25}]}]}],
    });
    await page.reload();
    await page.getByRole('button',{name:'Open register',exact:true}).click();
    await page.getByLabel('Register station').selectOption({label:'Phone modifier window'});
    await page.getByLabel('Opening cash').fill('10.00');
    await page.getByRole('button',{name:'Open drawer',exact:true}).click();
    await page.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Fixture pita.*2[.]50/}).click();
    const add=page.getByRole('button',{name:'Add to ticket',exact:true});
    await expect(add).toBeDisabled();
    await page.getByRole('checkbox',{name:/^Pickles/}).check();
    await add.click();
    await page.getByRole('button',{name:'Hold ticket',exact:true}).click();
    await page.getByRole('button',{name:/Resume Fixture pita.*2[.]75/}).click();
    await page.getByLabel('Cash received').fill('3.00');
    await page.getByRole('button',{name:'Record cash',exact:true}).click();
    await expect(page.getByText('Change due $0.25',{exact:true})).toBeVisible();
    const paid=page.getByRole('article',{name:'Receipt',exact:true});
    const id=(await paid.getByText(/^Receipt [a-f0-9-]{36}$/i).innerText()).slice(8);
    const blind=page.getByRole('form',{name:'Blind cash count'});
    await blind.getByLabel('Counted cash').fill('12.75');
    await expect(page.getByText('Expected $12.75',{exact:true})).toHaveCount(0);
    await blind.getByRole('button',{name:'Close drawer',exact:true}).click();
    await expect(page.getByText('Expected $12.75',{exact:true})).toBeVisible();
    await page.reload();
    await page.getByRole('button',{name:'Open register',exact:true}).click();
    await page.getByLabel('Register station').selectOption({label:'Phone modifier window'});
    await page.getByText('Shift history and receipt lookup',{exact:true}).click();
    const history=page.getByRole('region',{name:'Shift history and receipt lookup'});
    await history.getByRole('button',{name:'Load closed shifts'}).click();
    await expect(history.getByText('Counted $12.75 · Expected $12.75 · Balanced')).toBeVisible();
    await history.getByRole('button',{name:'View original receipts',exact:true}).click();
    await history.getByRole('button',{name:'Receipt '+id.slice(-6).toUpperCase()+' · $2.75',exact:false}).click();
    const original=history.getByRole('article',{name:'Original receipt details'});
    await expect(original.getByRole('heading',{name:'Original receipt '+id})).toBeFocused();
    await original.getByRole('button',{name:'Preview paid receipt'}).click();
    await expect(original.frameLocator('iframe').getByText('↳ Pickles',{exact:true})).toBeVisible();
    const download=page.waitForEvent('download');
    await original.getByRole('button',{name:'Download original receipt'}).click();
    const saved=await download;
    const {readFile}=await import('node:fs/promises');
    const receiptText=await readFile((await saved.path())!,'utf8');
    expect(saved.suggestedFilename()).toBe('receipt-'+id+'.txt');
    expect(receiptText).toContain('Pickles $0.25');
    expect(receiptText).toContain('Cash $3.00 | Applied $2.75 | Change $0.25');
  });
  expect(logins).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('Food Truck exact-host paid modifier prompts a blank physical stock count',async({page,request,context,foodRegisterCatalog})=>{
  void foodRegisterCatalog;
  test.setTimeout(115_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const email='food-spot-count-'+randomUUID()+'@example.test', password='Disposable-Spot-Count-Only-53!';
  const registered=await request.post(apiUrl+'/v1/auth/register',{
    headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net',
      'x-forwarded-proto':'https','x-forwarded-for':'10.78.92.'+randomInt(10,230)},
    data:{email,password,name:'Synthetic Food Truck stock supervisor'},
  });
  expect(registered.status(),await registered.text()).toBe(202);
  const pg=new Client({connectionString:database.url});
  await pg.connect();
  let actor:{id:string;tenant_id:string};
  try{
    const user=await pg.query<{id:string;tenant_id:string}>('SELECT id,current_tenant_id AS tenant_id FROM users WHERE email=$1',[email]);
    expect(user.rows).toHaveLength(1);actor=user.rows[0];
    const grant=await pg.query(`INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members)
      SELECT $1,id,'enabled','admin',true FROM modules WHERE slug='food-truck-ops' AND status IN ('beta','live','active')
      ON CONFLICT (tenant_id,module_id) DO UPDATE SET status='enabled',source='admin',allow_all_members=true`,[actor.tenant_id]);
    expect(grant.rowCount).toBe(1);
  }finally{await pg.end();}
  const appOrigin='https://app.operatoros.net';
  const origins=new Set([rootUrl,appOrigin,'https://auth.operatoros.net']);
  await context.route('**/*',route=>origins.has(new URL(route.request().url()).origin)?route.continue():route.abort());
  await page.setViewportSize({width:390,height:844});
  await page.goto(appOrigin+'/app/apps/food-truck-ops');
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  await page.getByTestId('button-login').click();
  await expect(page).toHaveURL(appOrigin+'/app/apps/food-truck-ops');
  await expect.poll(async()=>(await context.cookies(appOrigin)).some(cookie=>cookie.name==='operatoros_session'&&cookie.httpOnly&&cookie.secure)).toBe(true);
  const write = async (path: string, data: object) => {
    const result = await page.evaluate(async ({ path, data, tenant }) => {
      const response = await fetch(path, {
        method:'PUT', headers:{ 'Content-Type':'application/json', 'X-Tenant-Id':tenant },
        credentials:'same-origin', body:JSON.stringify(data),
      });
      return { status:response.status, body:await response.text() };
    }, { path, data, tenant:actor.tenant_id });
    expect(result.status, result.body).toBe(201);
  };
  await test.step('A paid required modifier survives the blind close and original receipt lookup',async()=>{
    const path='/api/modules/food-truck-ops/register/stations/'+randomUUID();
    await write(path,{label:'Phone modifier window',cashierId:actor.id});
    await write(path+'/menus/'+randomUUID(),{
      label:'Phone modifier menu',taxBasisPoints:0,effectiveAt:null,favoriteItemIds:['pita'],
      items:[{id:'pita',name:'Fixture pita',allergyNotes:'',variants:[{id:'standard',name:'Standard',priceCents:250}],
        modifierGroups:[{id:'side',name:'Choose a side',minimum:1,maximum:1,
          options:[{id:'pickles',name:'Pickles',cents:25}]}]}],
    });
    await page.reload();
    await page.getByRole('button',{name:'Open register',exact:true}).click();
    await page.getByLabel('Register station').selectOption({label:'Phone modifier window'});
    await page.getByLabel('Opening cash').fill('10.00');
    await page.getByRole('button',{name:'Open drawer',exact:true}).click();
    await page.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Fixture pita.*2[.]50/}).click();
    const add=page.getByRole('button',{name:'Add to ticket',exact:true});
    await expect(add).toBeDisabled();
    await page.getByRole('checkbox',{name:/^Pickles/}).check();
    await add.click();
    await page.getByRole('button',{name:'Hold ticket',exact:true}).click();
    await page.getByRole('button',{name:/Resume Fixture pita.*2[.]75/}).click();
    const tender=page.getByRole('region',{name:'Open ticket',exact:true});
    await expect(tender.getByText('1 × Fixture pita · Standard · $2.75',{exact:true})).toBeVisible();
    await expect(tender.getByText('Pickles $0.25',{exact:true})).toBeVisible();
    await page.getByLabel('Cash received').fill('3.00');
    await page.getByRole('button',{name:'Record cash',exact:true}).click();
    await expect(page.getByText('Change due $0.25',{exact:true})).toBeVisible();
    const paid=page.getByRole('article',{name:'Receipt',exact:true});
    const id=(await paid.getByText(/^Receipt [a-f0-9-]{36}$/i).innerText()).slice(8);
    const blind=page.getByRole('form',{name:'Blind cash count'});
    await blind.getByLabel('Counted cash').fill('12.75');
    await expect(page.getByText('Expected $12.75',{exact:true})).toHaveCount(0);
    await blind.getByRole('button',{name:'Close drawer',exact:true}).click();
    await expect(page.getByText('Expected $12.75',{exact:true})).toBeVisible();
    const stockBase=path+'/stock/ingredients';
    await write(stockBase+'/'+randomUUID(),{name:'Fixture independently countable wraps',unit:'each',lowStockAt:null});
    await page.getByText('Stock and recipes',{exact:true}).click();
    const stock=page.getByRole('region',{name:'Stock and recipes',exact:true});
    const usage=stock.getByRole('region',{name:'Cash sale ingredient usage',exact:true});
    await usage.getByRole('button',{name:'Ingredient exceptions',exact:true}).click();
    const exactException=usage.getByRole('listitem').filter({hasText:id});
    await expect(exactException).toHaveCount(1);
    const writeAttempts:string[]=[];
    const observe=(request:import('@playwright/test').Request)=>{
      const pathname=new URL(request.url()).pathname;
      if(pathname.startsWith(path+'/')&&request.method()!=='GET')writeAttempts.push(pathname);
    };
    page.on('request',observe);
    try{
      const [read]=await Promise.all([
        page.waitForResponse(response=>new URL(response.url()).pathname===stockBase&&response.request().method()==='GET'),
        exactException.getByRole('button',{name:'Review a physical spot count',exact:true}).click(),
      ]);
      expect(read.status()).toBe(200);
      const run=stock.getByRole('region',{name:'Physical count run',exact:true});
      await expect(stock.getByText('Physical count run',{exact:true})).toBeFocused();
      await expect(run.getByRole('status')).toContainText('No ingredients are preselected');
      await expect(run.getByRole('checkbox',{name:'Count Fixture independently countable wraps · each',exact:true})).not.toBeChecked();
      await expect(run.getByLabel('Private count reason')).toHaveValue('');
      await expect(run.getByRole('button',{name:'Start count run',exact:true})).toBeDisabled();
      expect(writeAttempts).toEqual([]);
    }finally{page.off('request',observe);}
  });
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
));
        const result=await send(phonePage,tenant,savePath,'PUT',data);
        observed.original={status:result.status,recorded:result.value,data,savePath};
      }finally{await route.abort('failed');}
    },{times:1});
    await fields.getByRole('button',{name:'Record witnessed acceptance'}).click();
    await expect(control.getByRole('alert')).toBeVisible();
    expect(observed.original?.status).toBe(201);
    const {recorded,data,savePath}=observed.original!;
    expect(recorded).toMatchObject({reference:'SYN-WITNESS-REF',quoteId:approved.requestId,quoteSubtotalCents:3702,witnessActorId:managerId});
    await control.getByRole('button',{name:'Check saved acceptance receipt'}).click();
    await expect(control.getByText('Manager-witnessed acceptance recorded')).toBeVisible();
    await expect(control.getByText(/Next: verify deposit and invoice terms separately/)).toBeVisible();
    expect(observed.writes).toBe(1);
    const replay=await send(phonePage,tenant,savePath,'PUT',data);expect(replay.status).toBe(200);expect(replay.value).toEqual(recorded);
    expect((await send(phonePage,tenant,savePath,'PUT',{...data,reference:'SYN-DIFFERENT-REF'})).status).toBe(409);
    expect((await send(phonePage,tenant,path+'/'+randomUUID(),'PUT',data)).status).toBe(409);
    expect((await send(staffPage,tenant,savePath,'PUT',data)).status).toBe(403);
    const desktopPage=await login(desktop,managerEmail),desk2=await open(desktopPage);
    await desk2.getByRole('button',{name:'Load inquiries'}).click();
    await desk2.getByRole('button',{name:'SYN-WITNESS-QUOTE · Approved quote'}).click();
    const reopened=desk2.getByRole('region',{name:'Witnessed customer acceptance'});
    await reopened.getByRole('button',{name:'Load acceptance receipt'}).click();
    await expect(reopened.getByText(/SYN-WITNESS-REF/)).toBeVisible();
    await expect(reopened.getByText(/Not a customer signature, deposit receipt, or invoice/)).toBeVisible();
    await expect(reopened.getByRole('form',{name:'Record witnessed acceptance'})).toHaveCount(0);
    expect(await phonePage.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    const read=await send(desktopPage,tenant,path,'GET');expect(read.value.receipt).toEqual(recorded);
    expect(read.value.recordedReceivedCents).toBeNull();expect(read.value.actualOutstandingCents).toBeNull();
    const proof=new Client({connectionString:database.url});await proof.connect();
    try{const rows=await proof.query('SELECT quote_id,command_id,witness_actor_id,reference FROM food_catering_witnessed_acceptances WHERE tenant_id=$1',[tenant]);
      expect(rows.rows).toEqual([{quote_id:approved.requestId,command_id:recorded.commandId,witness_actor_id:managerId,reference:'SYN-WITNESS-REF'}]);}
    finally{await proof.end();}
  }finally{await Promise.all([phone.close(),desktop.close(),staff.close(),other.close()]);}
});

test('Food Truck exact-host register: Workspace to persisted close and receipt', async ({ page, request, context, browser, foodRegisterCatalog }) => {
  void foodRegisterCatalog;
  test.setTimeout(185_000);
  const { database, apiUrl, rootUrl, webUrl } = assertLocalBrowserTestEnvironment(process.env, { requireExactHosts: true });
  const pilotTenant=process.env.OPERATOROS_FOOD_REGISTER_OFFLINE_PILOT_TENANT_ID;
  if(pilotTenant){
    expect(pilotTenant).toMatch(/^[a-f0-9-]{36}$/);
    expect(new URL(database.url).pathname).toMatch(/(?:^|[/_-])(?:test|disposable)(?:[-_]|$)/);
  }
  const email = 'food-register-' + randomUUID() + '@example.test';
  const password = 'FoodRegister-Disposable-Only-91!';
  const registered = await request.post(apiUrl + '/v1/auth/register', {
    headers: { host: 'auth.operatoros.net', 'x-forwarded-host': 'auth.operatoros.net',
      'x-forwarded-proto': 'https', 'x-forwarded-for': '10.78.14.' + randomInt(10, 230) },
    data: { email, password, name: 'Disposable Food Register Operator' },
  });
  expect(registered.status(), await registered.text()).toBe(202);
  const staffEmail='prep-'+randomUUID()+'@example.test', staffName='Disposable Prep Staff';
  const staffRegistration=await request.post(apiUrl+'/v1/auth/register',{
    headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https',
      'x-forwarded-for':'10.78.15.'+randomInt(10,230)},
    data:{email:staffEmail,password,name:staffName},
  });
  expect(staffRegistration.status(),await staffRegistration.text()).toBe(202);

  const pg = new Client({ connectionString: database.url });
  await pg.connect();
  let actor: {id:string;tenant_id:string};
  try {
    const { rows } = await pg.query<{id:string;tenant_id:string}>(
      'select id,current_tenant_id as tenant_id from users where email=$1', [email]);
    expect(rows).toHaveLength(1);
    actor = rows[0];
    if(pilotTenant){
      // Preselect a disposable tenant that the compiled server was allowed
      // to arm at boot. The browser still enters through normal SSO.
      await pg.query('INSERT INTO tenants(id,name,slug,type,owner_user_id) VALUES ($1,$2,$3,$4,$5)',
        [pilotTenant,'Disposable Food Register Pilot','register-pilot-'+pilotTenant,'company',actor.id]);
      await pg.query("INSERT INTO tenant_users(tenant_id,user_id,role) VALUES ($1,$2,'owner')",[pilotTenant,actor.id]);
      await pg.query('UPDATE users SET current_tenant_id=$1 WHERE id=$2',[pilotTenant,actor.id]);
      actor.tenant_id=pilotTenant;
    }
    const grant = await pg.query(`
      insert into tenant_modules (tenant_id,module_id,status,source,allow_all_members)
      select $1,id,'enabled','admin',true from modules where slug='food-truck-ops' and status in ('beta','live','active')
      on conflict (tenant_id,module_id) do update set status='enabled',source='admin',allow_all_members=true`, [actor.tenant_id]);
    expect(grant.rowCount).toBe(1);
    const member=await pg.query(`INSERT INTO tenant_users (tenant_id,user_id,role)
      SELECT $1,id,'member' FROM users WHERE email=$2`,[actor.tenant_id,staffEmail]);
    expect(member.rowCount).toBe(1);
    await pg.query('UPDATE users SET current_tenant_id=$1 WHERE email=$2',[actor.tenant_id,staffEmail]);

  } finally { await pg.end(); }

  await page.setViewportSize({ width: 390, height: 844 });
  // A compiled app can try public resources; this disposable smoke only permits
  // requests to the three loopback-mapped browser authorities it needs.
  const permitted = new Set([rootUrl, 'https://app.operatoros.net', 'https://auth.operatoros.net']);
  await context.route('**/*', route => permitted.has(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  let logins = 0;
  context.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/auth/login') logins++;
  });
  await page.goto(rootUrl + '/app');
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  const start = new URL(page.url());
  expect(start.searchParams.get('redirect_uri')).toBe('https://app.operatoros.net/sso');
  expect(start.searchParams.get('code_challenge_method')).toBe('S256');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  await page.getByTestId('button-login').click();
  const appOrigin = 'https://app.operatoros.net';
  await expect(page).toHaveURL(/^https:\/\/app\.operatoros\.net\//);
  expect(logins).toBe(1);
  // The callback initially lands at the correct origin before redeeming
  // the code. Wait for the session cookie, not merely the first URL match.
  await expect.poll(async ()=>(await context.cookies(appOrigin)).some(c=>c.name==='operatoros_session')).toBe(true);
  const cookie = (await context.cookies(appOrigin)).find(c => c.name === 'operatoros_session');
  expect(cookie).toMatchObject({ domain: 'app.operatoros.net', secure: true, httpOnly: true, sameSite: 'Lax', path: '/' });
  await expect.poll(()=>new URL(page.url()).searchParams.has('code')).toBe(false);

  const nav = page.getByTestId('nav-my-apps');
  if (!(await nav.isVisible())) await page.getByTestId('button-open-sidebar').click();
  await nav.click();
  const workspace = page.getByTestId('page-my-apps');
  await expect(workspace).toBeVisible();
  const launch = workspace.locator('a[href="/app/apps/food-truck-ops"]').first();
  await expect(launch).toBeVisible();
  await launch.click();
  await expect(page).toHaveURL(appOrigin + '/app/apps/food-truck-ops');
  await page.getByRole('button',{name:'Open private catering'}).click();
  const cater=page.getByRole('region',{name:'Private catering desk'});
  const inquiry=cater.getByRole('form',{name:'Record catering inquiry'});
  await inquiry.getByLabel('Internal reference').fill('SYN-PHONE-CATERING');
  await inquiry.getByLabel('Service date and time (UTC)').fill('2090-01-12T15:00');
  await inquiry.getByLabel('Headcount').fill('48');
  await inquiry.getByRole('button',{name:'Save catering inquiry'}).click();
  await expect(cater.getByRole('region',{name:'Catering prep brief'})).toHaveCount(0);
  const approval=cater.getByRole('form',{name:'Approve catering quote'});
  await approval.getByLabel('Prep deadline (UTC)').fill('2090-01-12T11:00');
  const first=approval.getByRole('group',{name:'Quote line 1'});
  await first.getByLabel('Prep item').fill('Bean trays');
  await first.getByLabel('Quantity').fill('3');
  await first.getByLabel('Price each (cents)').fill('1234');
  await approval.getByRole('button',{name:'Add quote line'}).click();
  const second=approval.getByRole('group',{name:'Quote line 2'});
  await second.getByLabel('Prep item').fill('Iced tea carafes');
  await second.getByLabel('Prep lane').selectOption('cold');
  await second.getByLabel('Quantity').fill('2');
  await second.getByLabel('Price each (cents)').fill('417');
  await approval.getByRole('checkbox').check();
  await approval.getByRole('button',{name:'Approve quote and freeze prep brief'}).click();
  const prepBrief=cater.getByRole('region',{name:'Catering prep brief'});
  await expect(prepBrief.getByText('Hot prep: 3 × Bean trays')).toBeVisible();
  await expect(prepBrief.getByText('Cold prep: 2 × Iced tea carafes')).toBeVisible();
  await expect(prepBrief.getByText(/^2090-01-12 11:00 UTC$/)).toBeVisible();
  await expect(prepBrief.getByText('$45.36')).toHaveCount(0);
  await expect(cater.getByText(/Quote subtotal \$45\.36 before tax or fees/)).toBeVisible();
  await expect(cater.getByRole('form',{name:'Approve catering quote'})).toHaveCount(0);
  if(process.env.OPERATOROS_FOOD_CATERING_DEPOSIT_PLAN_ENABLED==='1'){
    await cater.getByText('Internal deposit target',{exact:true}).click();
    const deposit=cater.getByRole('region',{name:'Internal deposit target'});
    await deposit.getByRole('button',{name:'Load deposit plan'}).click();
    const plan=deposit.getByRole('form',{name:'Review internal deposit target'});
    await plan.getByLabel('Deposit target (dollars)').fill('15.01');
    await plan.getByLabel('Target date/time (UTC, not local)').fill('2090-01-10T18:00');
    await plan.getByLabel('Internal review reference').fill('SYN-PHONE-DEPOSIT');
    await plan.getByRole('checkbox').check();
    await plan.getByRole('button',{name:'Save reviewed deposit target'}).click();
    await expect(deposit.getByText('Subtotal after planned target $30.35 (not an outstanding balance)')).toBeVisible();
    await expect(deposit.getByText(/Nothing is sent or collected/)).toBeVisible();
    await expect(prepBrief.getByText('SYN-PHONE-DEPOSIT')).toHaveCount(0);
    await cater.getByText('Internal deposit target',{exact:true}).click();
  }else await expect(cater.getByText('Internal deposit target',{exact:true})).toHaveCount(0);
  if(process.env.OPERATOROS_FOOD_CATERING_COST_PLAN_ENABLED==='1'){
    await cater.getByText('Internal catering cost worksheet',{exact:true}).click();
    const cost=cater.getByRole('region',{name:'Internal catering cost worksheet'});
    await cost.getByRole('button',{name:'Load cost estimates'}).click();
    const costLine=cost.getByRole('form',{name:'Plan estimated costs for Iced tea carafes'});
    await costLine.getByLabel('Estimated labor (dollars)').fill('2.01');
    await costLine.getByLabel('Internal source reference').fill('SYN-PHONE-COST');
    await costLine.getByLabel('Source date (UTC)').fill('2025-01-01');
    await costLine.getByRole('checkbox').check();
    await costLine.getByRole('button',{name:'Save line estimate'}).click();
    await expect(costLine.getByText(/Estimate revision 1 · SYN-PHONE-COST/)).toBeVisible();
    await expect(cost.getByText('Totals unavailable until labor and materials are known for every line.')).toBeVisible();
    await expect(prepBrief.getByText('SYN-PHONE-COST')).toHaveCount(0);
    await cater.getByText('Internal catering cost worksheet',{exact:true}).click();
  }else await expect(cater.getByText('Internal catering cost worksheet',{exact:true})).toHaveCount(0);
  const prepReadiness=prepBrief.getByRole('region',{name:'Manager prep readiness'});
  await prepReadiness.getByRole('button',{name:'Load prep readiness'}).click();
  const coldReadiness=prepReadiness.getByRole('article',{name:'Iced tea carafes prep readiness'});
  await expect(coldReadiness.getByText('Cold prep · Planned quantity 2',{exact:true})).toBeVisible();
  await coldReadiness.getByText('Record counted portions',{exact:true}).click();
  const counted=coldReadiness.getByRole('form',{name:'Record counted portions for Iced tea carafes'});
  await expect(counted.getByLabel('Counted ready portions')).toHaveValue('');
  await counted.getByLabel('Counted ready portions').fill('1');
  await expect(counted.getByText('1 ready · 1 missing',{exact:true})).toBeVisible();
  const persistedPortions=page.waitForResponse(response=>response.request().method()==='PUT'&&
    /\/prep-readiness\/[^/]+\/[^/]+$/.test(new URL(response.url()).pathname));
  await counted.getByRole('button',{name:'Save counted portions'}).click();
  const confirmedPortions=await persistedPortions;
  expect(confirmedPortions.ok()).toBe(true);
  expect(confirmedPortions.request().postDataJSON()).toEqual({state:'shortage',revision:0,shortfall:1});
  const confirmedPortionsBody=await confirmedPortions.json();
  expect(confirmedPortionsBody).toMatchObject({state:'shortage',revision:1,shortfall:1});
  await expect(coldReadiness.getByText('Shortage: 1 missing · Revision 1',{exact:true})).toBeVisible();
  const shortageShortcut=prepReadiness.getByRole('button',{name:'Review next shortage',exact:true});
  const freshShortage=page.waitForResponse(response=>response.request().method()==='GET'&&
    response.url().endsWith('/prep-readiness')&&response.ok());
  await shortageShortcut.press('Enter');
  await freshShortage;
  await expect(coldReadiness.getByRole('heading',{name:'Iced tea carafes'})).toBeFocused();
  await expect(coldReadiness.getByText('Shortage: 1 missing · Revision 1',{exact:true})).toBeVisible();
  // Simulate loss of the fresh read only; the earlier shortage and its next reread are genuine.
  await page.route('**/prep-readiness',route=>route.abort(),{times:1});
  await shortageShortcut.click();
  await expect(prepReadiness.getByRole('alert')).toBeVisible();
  await expect(coldReadiness).toHaveCount(0);
  await shortageShortcut.click();
  await expect(coldReadiness.getByRole('heading',{name:'Iced tea carafes'})).toBeFocused();
  await coldReadiness.getByRole('button',{name:'Mark ready',exact:true}).click();
  await expect(coldReadiness.getByText('Ready · Revision 2',{exact:true})).toBeVisible();
  await shortageShortcut.click();
  await expect(prepReadiness.getByRole('status')).toHaveText('No recorded shortages on this quote. Lines needing review are not confirmed ready.');
  await expect(coldReadiness.getByRole('heading',{name:'Iced tea carafes'})).not.toBeFocused();
  if(process.env.OPERATOROS_FOOD_CATERING_PREP_HANDOFF_ENABLED==='1'){
    await prepReadiness.getByRole('button',{name:'Load private handoff receipts',exact:true}).click();
    await expect(prepReadiness.getByText(/A different manager must record the receiving station/)).toBeVisible();
    await expect(coldReadiness.getByRole('button',{name:'Record manager handoff'})).toHaveCount(0);
  }else{
    await expect(prepReadiness.getByRole('button',{name:'Load private handoff receipts',exact:true})).toHaveCount(0);
  }
  await expect(prepReadiness.getByText(/\$45\.36/)).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await page.getByRole('button',{name:'Close catering'}).click();
  await page.getByRole('button',{name:'Open private catering'}).click();
  await cater.getByRole('button',{name:'Load inquiries'}).click();
  await cater.getByRole('button',{name:'SYN-PHONE-CATERING · Approved quote'}).click();
  await expect(prepBrief.getByText('Cold prep: 2 × Iced tea carafes')).toBeVisible();
  await prepReadiness.getByRole('button',{name:'Load prep readiness'}).click();
  await expect(coldReadiness.getByText('Ready · Revision 2',{exact:true})).toBeVisible();
  await page.getByRole('button', { name: 'Open register' }).click();

  // Seed the station/menu through the real authenticated same-origin API.
  // No cookie injection, route mocking, component bundle, or test auth route.
  const station = '/api/modules/food-truck-ops/register/stations/' + randomUUID();
  const write = async (path: string, data: object) => {
    const result = await page.evaluate(async ({ path, data, tenant }) => {
      const response = await fetch(path, {
        method:'PUT', headers:{ 'Content-Type':'application/json', 'X-Tenant-Id':tenant },
        credentials:'same-origin', body:JSON.stringify(data),
      });
      return { status:response.status, body:await response.text() };
    }, { path, data, tenant:actor.tenant_id });
    expect(result.status, result.body).toBe(201);
  };
  await write(station, { label: 'Exact-host test window', cashierId: actor.id });
  await page.getByRole('button',{name:'Back to stop schedule'}).click();
  await page.getByRole('button',{name:'Plan a stop',exact:true}).click();
  const planningStop=page.getByRole('form',{name:'Plan a stop'});
  await planningStop.getByLabel('Event name').fill('Exact phone pickup stop');
  await planningStop.getByLabel('Service date').fill('2090-10-19');
  await planningStop.getByLabel('Local start time').fill('17:00');
  await planningStop.getByLabel('Venue or service location').fill('Disposable field');
  await planningStop.getByLabel('Crew lead').fill('Fixture manager');
  await planningStop.getByRole('button',{name:'Save planned stop'}).click();
  const capacitySection=page.getByRole('region',{name:'Selected stop run sheet'});
  await expect(capacitySection.getByRole('heading',{name:'Exact phone pickup stop'})).toBeVisible();
  await capacitySection.getByText('Private pickup slot plan',{exact:true}).click();
  const capacityDesk=capacitySection.getByRole('region',{name:'Private pickup slot plan'});
  await capacityDesk.getByRole('button',{name:'Load pickup stations'}).click();
  await capacityDesk.getByLabel('Pickup planning station').selectOption({label:'Exact-host test window'});
  await capacityDesk.getByRole('button',{name:'View pickup plan',exact:true}).click();
  const capacityForm=capacityDesk.getByRole('form',{name:'Review pickup slot plan'});
  await capacityForm.getByLabel('Station time zone').fill('America/New_York');
  await capacityForm.getByLabel('From (local)').fill('17:15');
  await capacityForm.getByLabel('To (local)').fill('17:45');
  await capacityForm.getByLabel('Planned pickup limit').fill('12');
  await capacityForm.getByLabel(/I reviewed this stop date/).check();
  await capacityForm.getByRole('button',{name:'Save reviewed pickup plan'}).click();
  await expect(capacityDesk.getByText('17:15–17:45 · Planned limit 12',{exact:true})).toBeVisible();
  await expect(capacityDesk.getByText('Revision 1 · America/New_York',{exact:true})).toBeVisible();
  await capacityForm.getByLabel(/Pause preview/).check();
  await capacityForm.getByLabel(/I reviewed this stop date/).check();
  await capacityForm.getByRole('button',{name:'Save reviewed pickup plan'}).click();
  await expect(capacityDesk.getByText('Revision 2 · America/New_York',{exact:true})).toBeVisible();
  await expect(capacityDesk.getByText('17:15–17:45 · Planned limit 12',{exact:true})).toHaveCount(0);
  await expect(capacityDesk.getByText(/Paused\. No pickup windows/)).toBeVisible();
  await capacityForm.getByLabel(/Pause preview/).uncheck();
  await capacityForm.getByLabel(/I reviewed this stop date/).check();
  await capacityForm.getByRole('button',{name:'Save reviewed pickup plan'}).click();
  await expect(capacityDesk.getByText('Revision 3 · America/New_York',{exact:true})).toBeVisible();
  await expect(capacityDesk.getByText('17:15–17:45 · Planned limit 12',{exact:true})).toBeVisible();
  const scheduledPickupMenu={label:'Private pickup candidate',taxBasisPoints:0,effectiveAt:'2090-10-19T20:00:00.000Z',
    favoriteItemIds:['pickup-tea'],items:[{id:'pickup-tea',name:'Future pickup lemonade',allergyNotes:'',
      variants:[{id:'standard',name:'Standard',priceCents:300}],modifierGroups:[]}]};
  await write(station+'/menus/'+randomUUID(),scheduledPickupMenu);
  await page.getByText('Upcoming service menus',{exact:true}).click();
  const menuDesk=page.getByRole('region',{name:'Upcoming service menus'});
  await menuDesk.getByRole('button',{name:'Load stations for menu comparison'}).click();
  await menuDesk.getByLabel('Menu comparison station').selectOption({label:'Exact-host test window'});
  await menuDesk.getByLabel('First station-local service date').fill('2090-10-19');
  await menuDesk.getByLabel('Last station-local service date').fill('2090-10-19');
  await menuDesk.getByRole('button',{name:'Compare station menus'}).click();
  await expect(menuDesk.getByText('One published version fits, but it has not been reviewed.')).toBeVisible();
  await menuDesk.getByRole('button',{name:'Check next menu to review',exact:true}).click();
  const scheduledInline=menuDesk.getByRole('region',{name:'Pickup menu review'});
  await expect(scheduledInline.getByRole('heading',{name:'Pickup menu review',exact:true})).toBeFocused();
  await expect(scheduledInline.getByText('Future pickup lemonade · Standard',{exact:true})).toBeVisible();
  const scheduleConfirm=scheduledInline.getByRole('form',{name:'Confirm pickup menu'});
  await test.step('An invalid menu review timestamp never confirms a save; recheck is read-only',async()=>{
    const stationId=station.split('/').at(-1)!;
    const menuWrites:string[]=[];
    const observe=(req:import('@playwright/test').Request)=>{
      const path=new URL(req.url()).pathname;
      if(req.method()==='PUT'&&path.includes('/stations/'+stationId+'/pickup-plan/menu-review/'))menuWrites.push(path);
    };
    page.on('request',observe);
    try {
      // Preserve Chromium's real signed same-origin read/write path. Corrupt only the
      // first exact readback, after the command has been accepted by the test server.
      await page.evaluate(id=>{
        const native=window.fetch;
        let readPath='';
        window.fetch=async(input,init)=>{
          const target=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.origin);
          const method=init?.method||(input instanceof Request?input.method:'GET');
          const response=await native(input,init);
          if(target.origin!==location.origin||!response.ok)return response;
          const prefix='/stations/'+id+'/pickup-plan/menu-review';
          if(method==='PUT'&&target.pathname.startsWith('/api/modules/food-truck-ops/register/stops/')&&target.pathname.includes(prefix+'/')){
            readPath=target.pathname.slice(0,target.pathname.lastIndexOf('/'));
          }else if(method==='GET'&&readPath&&target.pathname===readPath){
            window.fetch=native;
            const body=await response.json();
            if(body.status!=='reviewed')throw Error('Expected the exact signed menu readback');
            return Response.json({...body,reviewedAt:'1'});
          }
          return response;
        };
      },stationId);
      await scheduleConfirm.getByRole('checkbox').check();
      await scheduleConfirm.getByRole('button',{name:'Confirm scheduled pickup menu',exact:true}).click();
      await expect(scheduledInline.getByRole('alert')).toContainText('not verified for this exact pickup window');
      await expect(menuDesk.getByText('Reviewed menu covers the whole window.')).toHaveCount(0);
      expect(menuWrites).toHaveLength(1);
      await scheduledInline.getByRole('button',{name:'Recheck saved menu review',exact:true}).click();
      await expect(menuDesk.getByText('Reviewed menu covers the whole window.')).toBeVisible();
      expect(menuWrites).toHaveLength(1);
    } finally {
      page.off('request',observe);
    }
  });
  const scheduledReview=capacityDesk.getByRole('region',{name:'Pickup menu review'});
  await scheduledReview.getByRole('button',{name:'Check scheduled pickup menu'}).click();
  await expect(scheduledReview.getByText('Reviewed station menu for this pickup plan.',{exact:true})).toBeVisible();
  await expect(scheduledReview.getByText(/2090-10-19 21:15 UTC to 2090-10-19 21:45 UTC/)).toBeVisible();
  const staffBoard=scheduledReview.getByRole('region',{name:'Current and reviewed service menus'});
  await staffBoard.getByRole('button',{name:'Show staff menu board'}).click();
  await expect(staffBoard.getByRole('heading',{name:'Next reviewed service menu'})).toBeVisible();
  await expect(staffBoard.getByText('Future pickup lemonade · Standard',{exact:true})).toBeVisible();
  await expect(staffBoard.getByText('One published version covers the full reviewed window. Future stock is not inferred.')).toBeVisible();
  const previewMenu=scheduledReview.getByRole('region',{name:'Private pickup menu preview'});
  await previewMenu.getByRole('button',{name:'Preview pickup menu for staff'}).click();
  await expect(previewMenu.getByText('Standard · $3.00',{exact:true})).toBeVisible();
  await expect(previewMenu.getByText('Upcoming menu. Availability is not known in advance.')).toBeVisible();
  await expect(previewMenu.getByText(/future stock|physical count|menu version/i)).toHaveCount(0);
  await expect(previewMenu.getByRole('link')).toHaveCount(0);
  await expect(previewMenu.getByRole('form')).toHaveCount(0);
  // The signed real host must withdraw the displayed price before its next poll.
  try{
    await page.context().setOffline(true);
    await expect(previewMenu.getByRole('status')).toHaveText('Offline. Reconnect to verify the staff menu.',{timeout:1500});
    await expect(previewMenu.getByText('Standard · $3.00',{exact:true})).toHaveCount(0);
  }finally{await page.context().setOffline(false);}
  await expect(previewMenu.getByText('Standard · $3.00',{exact:true})).toBeVisible();
  const overlappingStop=randomUUID(),overlapDb=new Client({connectionString:database.url});
  await overlapDb.connect();
  try{
    await overlapDb.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES ($1,$2,$3,'food-truck-ops','industry_v1:service_event','Overlapping phone stop','planned',$4::jsonb)`,
      [overlappingStop,actor.tenant_id,actor.id,JSON.stringify({date:'2090-10-19',startTime:'17:00',location:'Synthetic overlap',
        lead:'Fixture Manager',brief:'',ordersServed:null,closeout:''})]);
  }finally{await overlapDb.end();}
  const overlapPlan='/api/modules/food-truck-ops/register/stops/'+overlappingStop+'/stations/'+station.split('/').at(-1)+'/pickup-plan';
  await write(overlapPlan+'/'+randomUUID(),{date:'2090-10-19',timezone:'America/New_York',stopVersion:1,baseRevision:0,reviewed:true,
    paused:false,slots:[{start:'17:30',end:'17:50',limit:3}]});
  await menuDesk.getByRole('button',{name:'Compare station menus'}).click();
  await expect(menuDesk.getByText('Another active reviewed stop overlaps at this station. No edition is presented as ready.')).toBeVisible();
  await expect(menuDesk.getByRole('button',{name:'Open menu review for Overlapping phone stop'})).toHaveCount(0);
  await expect(menuDesk.getByText('Reviewed menu covers the whole window.')).toBeVisible();
  await write(station+'/menus/'+randomUUID(),{...scheduledPickupMenu,effectiveAt:'2090-10-19T21:30:00.000Z'});
  await scheduledReview.getByRole('button',{name:'Refresh pickup menu review'}).click();
  await expect(scheduledReview.getByText(/The station menu schedule changed/)).toBeVisible();
  await menuDesk.getByRole('button',{name:'Compare station menus'}).click();
  await expect(menuDesk.getByText('Published edition or window no longer matches the prior review.')).toBeVisible();
  await expect(scheduledReview.getByText('Future pickup lemonade · Standard',{exact:true})).toHaveCount(0);
  await staffBoard.getByRole('button',{name:'Show staff menu board'}).click();
  await expect(staffBoard.getByRole('status')).toContainText('The station menu schedule changed.');
  await expect(previewMenu.getByRole('status')).toContainText('No current preview');
  await expect(previewMenu.getByText('Standard · $3.00',{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await page.getByRole('button',{name:'Open register',exact:true}).click();
  await write(station + '/menus/' + randomUUID() + '?base=none', {
    label: 'Exact-host test menu', taxBasisPoints: 0, effectiveAt: null, favoriteItemIds: ['tea'],
    items: [{ id: 'tea', name: 'Iced tea', allergyNotes: 'Prepared in a shared kitchen',
      variants: [{ id: 'standard', name: 'Standard', priceCents: 250 }], modifierGroups: [] }],
  });
  await page.reload();
  await page.getByRole('button', { name: 'Open register' }).click();
  const configuredPickupTenant=process.env.OPERATOROS_FOOD_REGISTER_PICKUP_PILOT_TENANT_ID;
  await expect(page.getByRole('region',{name:'Pickup display controls'}))
    .toHaveCount(configuredPickupTenant===actor.tenant_id?1:0);
  await page.getByRole('button', { name: 'Edit station menu' }).click();
  const editor = page.getByRole('form', { name: 'Station menu editor' });
  await editor.getByLabel('Kitchen routing').selectOption('cold');
  await editor.getByRole('button',{name:'Add modifier group',exact:true}).click();
  await editor.getByLabel('Group name').fill('Optional garnish');
  await editor.getByLabel('Option name').fill('Lemon');
  await editor.getByLabel('Add-on price').fill('0.25');
  await editor.getByRole('button',{name:'Publish menu',exact:true}).click();
  const modifierReview=editor.getByRole('region',{name:'Review exact modifier changes'});
  await expect(modifierReview.getByText('Iced tea: Optional garnish')).toBeVisible();
  await expect(modifierReview.getByText('Lemon · $0.25')).toBeVisible();
  await expect(modifierReview.getByText(/Existing held and paid tickets keep their original choices/)).toBeVisible();
  await expect(editor.getByText(/Active menu published/)).toHaveCount(0);
  await modifierReview.getByRole('button',{name:'Publish reviewed menu'}).click();
  await expect(editor.getByText(/Active menu published/)).toBeVisible();
  await editor.getByRole('button', { name: 'Reload active menu and discard draft' }).click();
  await expect(editor.getByLabel('Kitchen routing')).toHaveValue('cold');
  await page.getByText('Stock and recipes',{exact:true}).click();
  const stockDesk=page.getByRole('region',{name:'Stock and recipes',exact:true});
  await stockDesk.getByRole('button',{name:'Load ingredients'}).click();
  await test.step('A phone count run records two individual counts and exactly replays one lost response',async()=>{
    const gel=randomUUID(),cups=randomUUID(),reason='Synthetic physical end-of-shift count';
    const stockBase=station+'/stock/ingredients/';
    await write(stockBase+gel,{name:'Fixture measured gel',unit:'mL',lowStockAt:null});
    await write(stockBase+cups,{name:'Fixture measured cups',unit:'each',lowStockAt:null});
    await stockDesk.getByRole('button',{name:'Refresh ingredients',exact:true}).click();
    await stockDesk.getByText('Physical count run',{exact:true}).click();
    const run=stockDesk.getByRole('region',{name:'Physical count run',exact:true});
    await run.getByLabel('Private count reason').fill(reason);
    await run.getByRole('checkbox',{name:'Count Fixture measured gel · mL'}).check();
    await run.getByRole('checkbox',{name:'Count Fixture measured cups · each'}).check();
    await run.getByRole('button',{name:'Start count run'}).click();
    await expect(run.getByRole('heading',{name:'Fixture measured gel'})).toBeFocused();
    const exactGel=(url:URL)=>url.pathname.startsWith(stockBase+gel+'/movements/');
    const writes:{pathname:string;body:unknown}[]=[],statuses:number[]=[];
    page.on('request',req=>{if(req.method()==='PUT'&&exactGel(new URL(req.url())))
      writes.push({pathname:new URL(req.url()).pathname,body:req.postDataJSON()});});
    page.on('response',res=>{if(res.request().method()==='PUT'&&exactGel(new URL(res.url())))statuses.push(res.status());});
    // Let Chromium's guarded exact-host connection perform the first write. Lose only the
    // API result after the signed local server responds, without a second DNS/network path.
    await page.evaluate(path=>{
      const native=window.fetch;
      window.fetch=async(input,init)=>{
        const target=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.origin);
        if(target.origin!==location.origin||!target.pathname.startsWith(path)||init?.method!=='PUT')return native(input,init);
        window.fetch=native;
        const saved=await native(input,init);
        if(saved.status!==201)return saved;
        throw new TypeError('Synthetic count response lost after the local signed server applied it');
      };
    },stockBase+gel+'/movements/');
    await run.getByLabel('Measured quantity (mL)').fill('0');
    await run.getByRole('button',{name:'Record count and next'}).click();
    await expect(stockDesk.getByText('This change is unconfirmed. Retry the original action before submitting another.')).toBeVisible();
    await expect(run.getByRole('heading',{name:'Fixture measured gel'})).toBeVisible();
    await stockDesk.getByRole('button',{name:'Retry original stock action',exact:true}).click();
    await expect(run.getByRole('heading',{name:'Fixture measured cups'})).toBeFocused();
    expect(writes).toHaveLength(2);expect(writes[0]).toEqual(writes[1]);
    expect(statuses).toEqual([201,200]);
    expect(writes[0].body).toEqual({kind:'count',quantity:0,revision:0,reason});
    await run.getByLabel('Measured quantity (each)').fill('8');
    await run.getByRole('button',{name:'Record count and next'}).click();
    await expect(run.getByRole('status')).toHaveText('2 physical counts recorded.');
    const verified=await page.evaluate(async({stockBase,gel,cups,tenant})=>{
      const output=[];
      for(const id of [gel,cups]){
        const response=await fetch(stockBase+id+'/movements',{credentials:'include',cache:'no-store',headers:{'X-Tenant-Id':tenant}});
        if(!response.ok)throw Error('Could not read exact movement history: '+response.status);
        output.push(await response.json());
      }
      return output;
    },{stockBase,gel,cups,tenant:actor.tenant_id});
    for(const [i,qty] of [0,8].entries()){
      expect(verified[i].movements).toHaveLength(1);
      expect(verified[i].movements[0]).toMatchObject({kind:'count',quantity:qty,onHand:qty,revision:1,reason});
    }
  });
  const newIngredient=stockDesk.getByRole('form',{name:'New ingredient'});
  await newIngredient.getByLabel('Ingredient name').fill('Brewed tea');
  await newIngredient.getByLabel('Stock unit').selectOption('mL');
  await newIngredient.getByLabel('Low-stock threshold (optional)').fill('200');
  await newIngredient.getByRole('button',{name:'Add ingredient'}).click();
  const teaStock=stockDesk.getByRole('region',{name:'Ingredient stock'});
  await expect(teaStock.getByText('Not counted yet')).toBeVisible();
  const stockMovement=teaStock.getByRole('form',{name:'Record stock movement'});
  await stockMovement.getByLabel('Counted quantity (mL)').fill('1000');
  await stockMovement.getByLabel('Stock reason').fill('Opening preparation');
  await stockMovement.getByRole('button',{name:'Save stock movement'}).click();
  await expect(teaStock.getByText('1000 mL on hand',{exact:true})).toBeVisible();
  await stockMovement.getByLabel('Stock action').selectOption('waste');
  await stockMovement.getByLabel('Quantity (mL)',{exact:true}).fill('150');
  await stockMovement.getByLabel('Stock reason').fill('Spilled during setup');
  await stockMovement.getByRole('button',{name:'Save stock movement'}).click();
  await expect(teaStock.getByText('850 mL on hand',{exact:true})).toBeVisible();
  const wasteDesk=stockDesk.getByRole('region',{name:'Prep waste review'});
  await wasteDesk.getByRole('button',{name:'Review recent waste'}).click();
  await expect(wasteDesk.getByText('150 mL wasted · 1 entry',{exact:true})).toBeVisible();
  await expect(wasteDesk.getByText('850 mL on hand as of this review',{exact:true})).toBeVisible();
  await expect(wasteDesk.getByText('Spilled during setup')).toHaveCount(0);
  await expect(wasteDesk.getByText('Showing 1 of 1 affected ingredients.',{exact:false})).toBeVisible();
  await teaStock.getByRole('button',{name:'View stock movement history'}).click();
  await expect(teaStock.getByText('Waste recorded · -150 mL · 850 on hand · Spilled during setup')).toBeVisible();
  const reorderIngredient=randomUUID(),reorderIngredientPath=station+'/stock/ingredients/'+reorderIngredient;
  await write(reorderIngredientPath,{name:'Fixture finishing sauce',unit:'mL',lowStockAt:90});
  await write(reorderIngredientPath+'/movements/'+randomUUID(),{kind:'count',quantity:90,revision:0,reason:'Measured fixture stock'});
  await stockDesk.getByRole('button',{name:'Refresh ingredients',exact:true}).click();
  await stockDesk.getByRole('combobox',{name:'Ingredient',exact:true}).selectOption({label:'Fixture finishing sauce · mL'});
  const reorderStock=stockDesk.getByRole('region',{name:'Ingredient stock'});
  await expect(reorderStock.getByText('90 mL on hand · Low stock',{exact:true})).toBeVisible();
  await reorderStock.getByText('Private reorder worksheet',{exact:true}).first().click();
  const reorderUI=reorderStock.getByRole('region',{name:'Private reorder worksheet'});
  await reorderUI.getByRole('button',{name:'Load reorder worksheets'}).click();
  const worksheetForm=reorderUI.getByRole('form',{name:'Build reorder worksheet'});
  await worksheetForm.getByLabel('Target quantity (mL)').fill('500');
  await worksheetForm.getByLabel('Internal source reference').fill('SYN-PHONE-SAUCE');
  await worksheetForm.getByLabel('Private planning note').fill('Verify the measured count before replenishment');
  await expect(worksheetForm.getByText('Planned amount 410 mL',{exact:true})).toBeVisible();
  await worksheetForm.getByRole('button',{name:'Save reorder worksheet'}).click();
  await expect(reorderUI.getByText('410 mL planned · 90 on hand → target 500 · threshold 90',{exact:true})).toBeVisible();
  const markForm=reorderUI.getByRole('form',{name:'Mark reorder worksheet reviewed'});
  await markForm.getByLabel('Review note').fill('Checked measured count and private source');
  await markForm.getByRole('checkbox').check();
  await markForm.getByRole('button',{name:'Mark worksheet reviewed',exact:true}).click();
  await expect(reorderUI.getByText('Marked reviewed. No purchase was placed or sent.',{exact:true})).toBeVisible();
  await expect(reorderUI.getByRole('heading',{name:'Reviewed worksheet',exact:true})).toBeVisible();
  await expect(reorderStock.getByText('90 mL on hand · Low stock',{exact:true})).toBeVisible();
  await expect(reorderUI.getByRole('link')).toHaveCount(0);
  await stockDesk.getByRole('combobox',{name:'Ingredient',exact:true}).selectOption({label:'Brewed tea · mL'});
  const recipeDesk=stockDesk.getByRole('region',{name:'Menu recipes'});
  await recipeDesk.getByRole('button',{name:'Open published menu'}).click();
  await recipeDesk.getByLabel('Menu item and variant').selectOption('tea:standard');
  await recipeDesk.getByRole('button',{name:'Load recipe history'}).click();
  const componentDraft=recipeDesk.getByRole('form',{name:'Recipe draft ingredients'});
  await componentDraft.getByLabel('Recipe ingredient').selectOption({label:'Brewed tea · mL'});
  await recipeDesk.getByLabel('Menu items per batch').fill('4');
  await componentDraft.getByLabel('Batch quantity in the ingredient unit').fill('1001');
  await componentDraft.getByRole('button',{name:'Add or update draft ingredient'}).click();
  await expect(recipeDesk.getByText(/Publish is blocked until every batch quantity divides evenly/)).toBeVisible();
  await expect(recipeDesk.getByRole('button',{name:'Publish recipe revision'})).toBeDisabled();
  await componentDraft.getByLabel('Batch quantity in the ingredient unit').fill('1000');
  await componentDraft.getByRole('button',{name:'Add or update draft ingredient'}).click();
  await recipeDesk.getByRole('button',{name:'Publish recipe revision'}).click();
  await expect(recipeDesk.getByText('Published revision 1',{exact:true})).toBeVisible();
  await expect(recipeDesk.getByText('Batch yield: 4 menu items',{exact:true})).toBeVisible();
  await expect(recipeDesk.getByText('Brewed tea: 250 mL',{exact:true})).toBeVisible();
  await expect(recipeDesk.getByText(/1000 mL per batch/)).toBeVisible();
  await expect(teaStock.getByText('850 mL on hand',{exact:true})).toBeVisible();
  await page.getByLabel('Opening cash').fill('10.00');
  await page.getByRole('button', { name: 'Open drawer' }).click();
  await page.getByRole('button', { name: /Iced tea.*2.50/ }).click();
  await page.getByRole('button', { name: 'Add to ticket' }).click();
  await page.getByRole('button', { name: 'Hold ticket' }).click();
  await expect(page.getByRole('button',{name:/Resume Iced tea.*2.50/})).toBeVisible();
  await page.getByRole('button',{name:/Iced tea.*2.50/}).first().click();
  await page.getByRole('button',{name:'Add to ticket'}).click();
  await page.getByText('Item availability',{exact:true}).click();
  const availability=page.getByRole('region',{name:'Item availability'});
  await availability.getByRole('button',{name:'Mark sold out: Iced tea'}).click();
  const tiles=page.getByRole('group',{name:'Menu tiles'});
  await expect(tiles.getByRole('button',{name:/Iced tea.*Sold out/})).toBeDisabled();
  const draft=page.getByRole('region',{name:'Ticket draft'});
  await expect(draft.getByRole('button',{name:'Hold ticket'})).toBeDisabled();
  await expect(draft.getByText('Remove sold-out items before holding this ticket.')).toBeVisible();
  await expect(draft.getByRole('button',{name:'Remove Iced tea 1'})).toBeEnabled();
  await page.reload();
  await page.getByRole('button',{name:'Open register'}).click();
  await expect(tiles.getByRole('button',{name:/Iced tea.*Sold out/})).toBeDisabled();
  await page.getByText('Manager discounts',{exact:true}).click();
  const discountDesk=page.getByRole('region',{name:'Manager discounts',exact:true});
  await discountDesk.getByRole('button',{name:'Find eligible unpaid tickets'}).click();
  const discountForm=discountDesk.getByRole('form',{name:'Authorize register discount'});
  await expect(discountForm.getByRole('option')).toHaveCount(2);
  await discountForm.getByLabel('Unpaid ticket').selectOption({index:1});
  await discountForm.getByLabel('Discount amount').fill('0.50');
  await discountForm.getByLabel('Approval reason').fill('Synthetic manager accommodation');
  await discountForm.getByRole('button',{name:'Approve discount'}).click();
  await expect(discountDesk.getByRole('status')).toHaveText('Discount approved: $0.50 · New total $2.00');
  await page.getByRole('button', { name: /Resume Iced tea/ }).click();
  await expect(page.getByRole('heading',{name:'Balance due $2.00'})).toBeVisible();
  await page.getByLabel('Cash received').fill('1.00');
  await page.getByRole('button',{name:'Record cash'}).click();
  await expect(page.getByRole('alert').filter({hasText:'A discounted ticket must be paid in one cash tender. No cash was posted.'})).toBeVisible();
  await page.getByLabel('Cash received').fill('3.00');
  await page.getByRole('button', { name: 'Record cash' }).click();
  const receipt = page.getByRole('article', { name: 'Receipt', exact: true });
  await expect(receipt.getByText(/Total \$2\.00/)).toBeVisible();
  await expect(receipt.getByText('Approved discount $0.50',{exact:true})).toBeVisible();
  await expect(receipt.getByText('Synthetic manager accommodation')).toHaveCount(0);
  const printDesk=receipt.getByRole('region',{name:'Print paid receipt'});
  const frame=printDesk.frameLocator('iframe[title="Original paid receipt preview"]');
  await printDesk.getByRole('button',{name:'Preview paid receipt'}).click();
  await expect(frame.getByRole('heading',{name:'Original paid receipt'})).toBeVisible();
  expect(await frame.locator('body').evaluate(el=>parseFloat(getComputedStyle(el).maxWidth))).toBeCloseTo(219.21,0);
  const paidAt=await frame.locator('time').getAttribute('datetime');
  expect(paidAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
  await expect(frame.getByText('−$0.50',{exact:true})).toBeVisible();
  await expect(frame.getByText('Synthetic manager accommodation')).toHaveCount(0);
  await expect(frame.locator('script,form,img,a')).toHaveCount(0);
  await printDesk.getByLabel('Receipt paper').selectOption('80');
  await expect(printDesk.locator('iframe')).toHaveCount(0);
  await printDesk.getByRole('button',{name:'Preview paid receipt'}).click();
  await expect(frame.locator('time')).toHaveAttribute('datetime',paidAt!);
  expect(await frame.locator('body').evaluate(el=>parseFloat(getComputedStyle(el).maxWidth))).toBeCloseTo(302.36,0);
  await printDesk.locator('iframe').evaluate((element)=>{
    const iframe=element as HTMLIFrameElement;
    iframe.contentWindow!.print=()=>{iframe.dataset.printInvoked='true';};
  });
  await printDesk.getByRole('button',{name:'Print paid receipt',exact:true}).click();
  await expect(printDesk.locator('iframe')).toHaveAttribute('data-print-invoked','true');
  await printDesk.getByRole('button',{name:'Close receipt preview'}).click();
  await expect(printDesk.locator('iframe')).toHaveCount(0);
  await page.getByText('Item availability',{exact:true}).click();
  await availability.getByRole('button',{name:'Restock Iced tea'}).click();
  await expect(tiles.getByRole('button',{name:/Iced tea.*2.50/})).toBeEnabled();
  const receiptId = (await receipt.getByText(/^Receipt [a-f0-9-]{36}$/i).innerText()).slice(8);
  await page.getByText('Stock and recipes',{exact:true}).click();
  await stockDesk.getByRole('button',{name:'Load ingredients'}).click();
  await stockDesk.getByRole('combobox',{name:'Ingredient',exact:true}).selectOption({label:'Brewed tea · mL'});
  await expect(teaStock.getByText('600 mL on hand',{exact:true})).toBeVisible();
  await teaStock.getByRole('button',{name:'View stock movement history'}).click();
  await expect(teaStock.getByText('Sale usage · -250 mL · 600 on hand · Paid recipe usage')).toBeVisible();
  const ingredientUsage=stockDesk.getByRole('region',{name:'Cash sale ingredient usage'});
  await ingredientUsage.getByRole('button',{name:'View cash sale usage'}).click();
  await expect(ingredientUsage.getByText('Recipe ingredients deducted',{exact:true})).toBeVisible();
  await expect(ingredientUsage.getByText('Receipt '+receiptId,{exact:false})).toBeVisible();
  const auditDb = new Client({ connectionString:database.url });
  await auditDb.connect();
  try {
    const result = await auditDb.query(
      `SELECT lane,lines FROM food_register_kitchen_tickets WHERE tenant_id=$1 AND station_id=$2`,
      [actor.tenant_id,station.split('/').at(-1)]);
    expect(result.rows).toEqual([{lane:'cold',lines:[{name:'Iced tea',variantName:'Standard',
      quantity:1,allergyNotes:'Prepared in a shared kitchen',modifiers:[]}]}]);
  } finally { await auditDb.end(); }

  await test.step('Recover one actual safe drop after a committed response is lost and the same register tab reloads',async()=>{
    const movement=/\/register\/drawers\/[^/]+\/movements\/[^/]+$/;
    const writes:{path:string;body:unknown}[]=[];
    let firstStatus:number|undefined;
    await page.exposeFunction('observeSafeDropCommitStatus',(status:number)=>{firstStatus=status;});
    const record=(request:import('@playwright/test').Request)=>{
      const path=new URL(request.url()).pathname;
      if(request.method()==='PUT'&&movement.test(path))writes.push({path,body:request.postDataJSON()});
    };
    page.on('request',record);
    await page.evaluate(pattern=>{
      const native=window.fetch;
      window.fetch=async(input,init)=>{
        const target=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.origin);
        if(target.origin!==location.origin||!new RegExp(pattern).test(target.pathname)||init?.method!=='PUT')return native(input,init);
        window.fetch=native;
        const saved=await native(input,init);
        // The browser saw the actual status even if Chromium's page response
        // event is missing for the deliberately discarded fetch response.
        await (window as typeof window&{observeSafeDropCommitStatus:(status:number)=>Promise<void>})
          .observeSafeDropCommitStatus(saved.status);
        if(saved.status!==201)return saved;
        throw new TypeError('Synthetic response lost after the signed local cash movement committed');
      };
    },movement.source);
    try{
      await page.getByText('Cash movements',{exact:true}).click();
      await page.getByLabel('Movement type').selectOption('drop');
      await page.getByLabel('Movement amount').fill('1.00');
      await page.getByLabel('Movement reason').fill('Deposited in shift safe');
      await page.getByRole('button',{name:'Record cash movement'}).click();
      await expect(page.getByText('Last cash movement unconfirmed. Do not move the cash again.')).toBeVisible();
      await expect(page.getByRole('button',{name:'Close drawer',exact:true})).toBeDisabled();
      expect(await page.evaluate(()=>Object.values(sessionStorage).some(value=>value.includes('Deposited in shift safe')))).toBe(false);
      // The safety warning can render as soon as the pending movement is stored,
      // before the signed local server has responded. Do not reload during the PUT.
      await expect.poll(()=>firstStatus,{timeout:10_000,
        message:'The original safe drop must commit before the fixture discards its response'}).toBe(201);
      await expect(page.getByRole('button',{name:'Retry original cash movement'})).toBeEnabled();
      expect(writes).toHaveLength(1);
      await page.reload();
      await page.getByRole('button',{name:'Open register',exact:true}).click();
      await expect(page.getByText('Last cash movement unconfirmed. Do not move the cash again.')).toBeVisible();
      await expect(page.getByRole('button',{name:'Close drawer',exact:true})).toBeDisabled();
      await page.getByLabel('Movement reason').fill('Deposited in shift safe');
      const [replay]=await Promise.all([
        page.waitForResponse(response=>response.request().method()==='PUT'&&movement.test(new URL(response.url()).pathname)),
        page.getByRole('button',{name:'Retry original cash movement'}).click(),
      ]);
      expect(replay.status()).toBe(200);
      await expect(page.getByText('Cash movement recorded.')).toBeVisible();
      expect(writes).toHaveLength(2); expect(writes[1]).toEqual(writes[0]);
      const scope=new Client({connectionString:database.url});await scope.connect();
      try{
        const drawerId=new URL(writes[0].path,'https://app.operatoros.net').pathname.split('/').at(-3);
        expect(drawerId).toMatch(/^[0-9a-f-]{36}$/);
        const result=await scope.query("SELECT kind,amount_cents,reason FROM food_register_movements WHERE tenant_id=$1 AND drawer_id=$2",
          [actor.tenant_id,drawerId]);
        expect(result.rows).toEqual([{kind:'drop',amount_cents:100,reason:'Deposited in shift safe'}]);
      }finally{await scope.end();}
    }finally{page.off('request',record);}
  });
  await page.getByText('Shift history and receipt lookup', { exact: true }).click();
  const managerDesk=page.getByRole('region',{name:'Shift history and receipt lookup'});
  await managerDesk.getByLabel('Receipt or order ID').fill(receiptId);
  await managerDesk.getByRole('button',{name:'Find original receipt'}).click();
  await managerDesk.getByRole('button',{name:'View cash refunds'}).click();
  const refundForm=managerDesk.getByRole('form',{name:'Record cash refund'});
  await refundForm.getByLabel('Cash returned').fill('0.50');
  await refundForm.getByLabel('Refund reason').fill('Synthetic customer accommodation');
  let refundWrites=0;
  const countRefundWrites=(request:import('@playwright/test').Request)=>{
    if(request.method()==='PUT'&&new URL(request.url()).pathname.includes('/cash-refunds/'))refundWrites++;
  };
  page.on('request',countRefundWrites);
  // A recorded refund and an unavailable subsequent read are distinct outcomes.
  await page.evaluate((id)=>{
    const realFetch=window.fetch;
    window.fetch=async (input,init)=>{
      const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,window.location.href);
      const method=init?.method??(input instanceof Request?input.method:'GET');
      if(method==='GET'&&url.origin===window.location.origin&&url.pathname.endsWith('/receipt-lookup')&&url.searchParams.get('receiptId')===id){
        window.fetch=realFetch;
        return new Response(JSON.stringify({error:'Synthetic snapshot refresh unavailable'}),{status:503,headers:{'content-type':'application/json'}});
      }
      return realFetch(input,init);
    };
  },receiptId);
  await refundForm.getByRole('button',{name:'Record cash refund'}).click();
  await expect(managerDesk.getByText('Cash refund recorded: $0.50. This did not send money.')).toBeVisible();
  const freshStatus=managerDesk.getByRole('status',{name:'Cash refund status at lookup'});
  await expect(freshStatus.getByText('Refund status could not be refreshed. The original receipt and any recorded refund are unchanged.')).toBeVisible();
  await expect(freshStatus.getByText('No cash refund recorded at lookup.')).toHaveCount(0);
  await freshStatus.getByRole('button',{name:'Retry refund status',exact:true}).click();
  await expect(freshStatus.getByText('Partial cash refund recorded: $0.50',{exact:true})).toBeVisible();
  expect(refundWrites).toBe(1);
  page.off('request',countRefundWrites);
  await managerDesk.getByRole('button',{name:'View cash refunds'}).click();
  await expect(managerDesk.getByText('Synthetic customer accommodation',{exact:false})).toBeVisible();
  await expect(managerDesk.getByText('Original total $2.00',{exact:true})).toBeVisible();
  const cashSnapshot=managerDesk.getByRole('status',{name:'Cash refund status at lookup'});
  await expect(cashSnapshot.getByText('Partial cash refund recorded: $0.50',{exact:true})).toBeVisible();
  await expect(cashSnapshot.getByText('Recorded cash after refunds: $1.50',{exact:true})).toBeVisible();
  await expect(cashSnapshot).not.toContainText('Synthetic customer accommodation');
  const acknowledge=managerDesk.getByRole('button',{name:'Prepare acknowledgment for $0.50'});
  const preview=managerDesk.getByRole('region',{name:'Cash refund acknowledgment'});
  // The genuine response must travel through Chromium's loopback exact-host mapping.
  // Playwright route.fetch uses Node DNS rather than that mapping.
  const genuineAcknowledgment=page.waitForResponse(response=>new URL(response.url()).origin===appOrigin &&
    new URL(response.url()).pathname.endsWith('/acknowledgment') && response.request().method()==='GET');
  await acknowledge.click();
  const signedAcknowledgment=await genuineAcknowledgment;
  expect(signedAcknowledgment.status(),await signedAcknowledgment.text()).toBe(200);
  const genuineAcknowledgmentBody=await signedAcknowledgment.json();
  expect(genuineAcknowledgmentBody).toMatchObject({receiptId,amountCents:50,currency:'USD'});
  await expect(preview).toContainText('Recorded cash returned: $0.50 USD');
  await page.route(signedAcknowledgment.url(),route=>route.fulfill({
    status:200,json:{...genuineAcknowledgmentBody,receiptId:randomUUID()},
  }));
  await acknowledge.click();
  await expect(managerDesk.getByRole('alert')).toContainText('This exact recorded refund cannot be verified.');
  await expect(preview).toHaveCount(0);
  await page.unroute(signedAcknowledgment.url());
  await acknowledge.click();
  await expect(preview).toContainText('Recorded cash returned: $0.50 USD');
  await expect(preview).toContainText('Original paid receipt reference: '+receiptId);
  await expect(preview).not.toContainText('Synthetic customer accommodation');
  const ackEvent=page.waitForEvent('download');
  await preview.getByRole('button',{name:'Download cash refund acknowledgment'}).click();
  const ackDownload=await ackEvent;
  expect(ackDownload.suggestedFilename()).toMatch(/^cash-refund-[a-f0-9-]+\.txt$/);
  const {readFile}=await import('node:fs/promises');
  const downloaded=await readFile((await ackDownload.path())!,'utf8');
  expect(downloaded).toContain('This did not send money or credit.');
  expect(downloaded).not.toContain('Synthetic customer accommodation');
  if(process.env.OPERATOROS_FOOD_CASH_REFUND_SPLIT_ENABLED==='1'){
    await managerDesk.getByText('Refund category evidence',{exact:true}).click();
    const split=managerDesk.getByRole('region',{name:'Refund category evidence'});
    await split.getByRole('button',{name:'Load category evidence'}).click();
    await expect(split.getByText(/Receipt category totals are unknown/)).toBeVisible();
    const form=split.getByRole('form',{name:'Record documented refund categories'});
    await form.getByLabel('Items refunded (dollars)').fill('0.50');
    await form.getByLabel('Tax refunded (dollars)').fill('0');
    await form.getByLabel('Tip refunded (dollars)').fill('0');
    await form.getByLabel('Internal source reference').fill('SYN-PHONE-RETURN');
    await form.getByLabel('Source date (UTC)').fill(new Date().toISOString().slice(0,10));
    await form.getByRole('checkbox').check();
    await form.getByRole('button',{name:'Save category evidence'}).click();
    await expect(split.getByText(/Documented split: Items \$0\.50 · Tax \$0\.00 · Tip \$0\.00/)).toBeVisible();
    await expect(preview.getByText('SYN-PHONE-RETURN')).toHaveCount(0);
    await managerDesk.getByText('Refund category evidence',{exact:true}).click();
  }else await expect(managerDesk.getByText('Refund category evidence',{exact:true})).toHaveCount(0);
  const costDesk=managerDesk.getByRole('region',{name:'Purchase evidence and recipe estimate'});
  await costDesk.getByRole('button',{name:'Load recipe estimate'}).click();
  await expect(costDesk.getByText(/Estimate withheld until every used ingredient/)).toBeVisible();
  await expect(costDesk.getByText('Used 250 mL',{exact:true})).toBeVisible();
  await costDesk.getByRole('button',{name:'Attach purchase evidence'}).click();
  const source=costDesk.getByRole('form',{name:'Purchase evidence for Brewed tea'});
  await source.getByLabel('Source reference').fill('SYN-TEA-2026');
  await source.getByLabel('Purchase date').fill('2000-01-01');
  await source.getByLabel('Net purchase cents').fill('80');
  await source.getByLabel('Net quantity (mL)').fill('1000');
  await source.getByRole('checkbox').check();
  await source.getByRole('button',{name:'Save purchase evidence'}).click();
  await expect(costDesk.getByText('Estimated ingredient cost $0.20',{exact:true})).toBeVisible();
  await expect(costDesk.getByText('Purchase SYN-TEA-2026 · 2000-01-01 · $0.80 for 1000 mL',{exact:true})).toBeVisible();
  await expect(costDesk.getByRole('button',{name:'Attach purchase evidence'})).toHaveCount(0);
  const discountJournal=managerDesk.getByRole('region',{name:'Manager discount journal'});
  await discountJournal.getByRole('button',{name:'View discount approval'}).click();
  await expect(discountJournal.getByText('Approved discount $0.50 · Original $2.50 · After discount $2.00')).toBeVisible();
  await expect(discountJournal.getByText('Approval reason: Synthetic manager accommodation')).toBeVisible();
  const blind=page.getByRole('form',{name:'Blind cash count'});
  const submittedCounts:unknown[]=[];
  page.on('request',req=>{
    if(req.method()==='PUT'&&/\/drawers\/[^/]+\/close$/.test(new URL(req.url()).pathname))submittedCounts.push(req.postDataJSON());
  });
  await blind.getByText('Count bills and coins',{exact:true}).click();
  await blind.getByLabel('$100 bills',{exact:true}).fill('100000');
  await expect(blind.getByRole('alert')).toHaveText('This count exceeds the maximum for this drawer.');
  await expect(blind.getByRole('button',{name:'Use physically counted total'})).toBeDisabled();
  await blind.getByRole('button',{name:'Clear bill and coin counts'}).click();
  await blind.getByLabel('$10 bills',{exact:true}).fill('1');
  const quarters=blind.getByLabel('25¢ coins',{exact:true});
  await quarters.fill('2');
  await quarters.press('Enter');
  expect(submittedCounts).toEqual([]);
  await blind.getByRole('button',{name:'Use physically counted total'}).click();
  await expect(blind.getByLabel('Counted cash')).toHaveValue('10.50');
  expect(submittedCounts).toEqual([]);
  await expect(page.getByText('Expected $10.50', { exact: true })).toHaveCount(0);
  await blind.getByRole('button', { name: 'Close drawer' }).click();
  await expect(page.getByText('Expected $10.50', { exact: true })).toBeVisible();
  expect(submittedCounts).toEqual([{countedCents:1050}]);

  await page.reload();
  await page.getByRole('button', { name: 'Open register' }).click();
  await page.getByText('Shift history and receipt lookup', { exact: true }).click();
  const history = page.getByRole('region', { name: 'Shift history and receipt lookup' });
  const closedHistoryRead=page.waitForResponse(response=>response.request().method()==='GET'&&
    new URL(response.url()).pathname===station+'/history');
  await history.getByRole('button', { name: 'Load closed shifts' }).click();
  const closedHistoryResponse=await closedHistoryRead;
  expect(closedHistoryResponse.status()).toBe(200);
  const shifts=(await closedHistoryResponse.json()).shifts as {drawerId:string;countedCents:number;expectedCents:number}[];
  const sealedShift=shifts.find(row=>row.countedCents===1050&&row.expectedCents===1050);
  expect(sealedShift?.drawerId).toMatch(/^[a-f0-9-]{36}$/i);
  const sealedDrawer=sealedShift!.drawerId;
  await expect(history.getByText('Counted $10.50 · Expected $10.50 · Balanced')).toBeVisible();
  const [movementRead]=await Promise.all([page.waitForResponse(r=>r.request().method()==='GET'&&
    new URL(r.url()).pathname===station+'/history/'+sealedDrawer+'/movements'),
    history.getByRole('button',{name:'View cash movement audit'}).click()]);
  expect(movementRead.status()).toBe(200);
  const audit=history.getByRole('region',{name:'Cash movement audit'});
  await expect(audit.getByText('Safe drop · $1.00',{exact:true})).toBeVisible();
  await expect(audit.getByText('Deposited in shift safe',{exact:true})).toBeVisible();
  await expect(audit.getByText(/^By Disposable Food Register Operator · /)).toBeVisible();
  await test.step('Open exactly the audited safe drop with one fresh read and no write',async()=>{
    const {movements}=await movementRead.json() as {movements:{id:string;kind:string;amountCents:number;movedAt:string}[]};
    const original=movements.find(move=>move.kind==='drop'&&move.amountCents===100);
    expect(original?.id).toMatch(/^[a-f0-9-]{36}$/i);
    const writes:string[]=[];
    const watch=(r:import('@playwright/test').Request)=>{if(r.method()!=='GET'&&new URL(r.url()).pathname.includes('/safe-drops'))writes.push(r.method());};
    page.on('request',watch);
    try{
      const read=page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname===station+'/history/'+sealedDrawer+'/safe-drops'&&
        new URL(r.url()).searchParams.get('movementId')===original?.id);
      await audit.getByRole('listitem').filter({hasText:'Deposited in shift safe'}).getByRole('button',{name:'Review this exact safe drop'}).click();
      const fresh=await read;
      expect(fresh.status()).toBe(200);
      expect(fresh.headers()['cache-control']).toContain('no-store');
      expect(await fresh.json()).toEqual({drops:[{id:original?.id,amountCents:100,movedAt:original?.movedAt,evidence:null,canAccept:false}],nextCursor:null});
      const targeted=audit.getByRole('region',{name:'Selected safe-drop handoff'});
      await expect(targeted.getByRole('heading',{name:'Selected safe drop'})).toBeFocused();
      await expect(targeted.getByText(/Recorded drop \$1\.00/)).toBeVisible();
      await expect(targeted.getByRole('form')).toHaveCount(0);
      expect(writes).toHaveLength(0);
      await targeted.getByRole('button',{name:'Back to cash movements'}).click();
      await expect(targeted).toHaveCount(0);
    }finally{page.off('request',watch);}
  });

  await history.getByText('Safe-drop handoff',{exact:true}).click();
  const drops=history.getByRole('region',{name:'Safe-drop handoff',exact:true});
  await test.step('Review the complete sealed drawer handoff without moving money',async()=>{
    const [summaryRead]=await Promise.all([
      page.waitForResponse(response=>response.request().method()==='GET'&&
        new URL(response.url()).pathname===station+'/history/'+sealedDrawer+'/safe-drops/handoff-summary'),
      drops.getByRole('button',{name:'Check handoff totals',exact:true}).click(),
    ]);
    expect(summaryRead.status()).toBe(200);
    expect(summaryRead.headers()['cache-control']).toContain('no-store');
    expect(await summaryRead.json()).toMatchObject({drawerId:sealedDrawer,recordedDrops:1,
      receivedDrops:0,waitingDrops:1,recordedCents:100,receivedCents:0,waitingCents:100});
    const overview=drops.getByRole('region',{name:'Drawer handoff totals'});
    await expect(overview.getByLabel('Verified safe-drop amounts')).toContainText('Still awaiting a receipt');
    await expect(overview.getByText('1 · $1.00',{exact:true})).toHaveCount(2);
  });
  await drops.getByRole('button',{name:'Load recorded safe drops',exact:true}).click();
  await expect(drops.getByText(/Recorded drop \$1\.00/)).toBeVisible();
  await expect(drops.getByText('Awaiting independent manager receipt.',{exact:true})).toBeVisible();
  await expect(drops.getByRole('form',{name:/Receive safe drop/})).toHaveCount(0);
  await expect(history.getByText('Counted $10.50 · Expected $10.50 · Balanced')).toBeVisible();
  await test.step('Assigned cashier opens the sealed shift original in two taps, read-only',async()=>{
    const originalInput=history.getByLabel('Receipt or order ID');
    await expect(originalInput).toBeEmpty();
    const writes:string[]=[];
    const watch=(request:import('@playwright/test').Request)=>{
      const url=new URL(request.url());
      if(url.origin===appOrigin&&url.pathname.startsWith('/api/modules/food-truck-ops/register/')&&
        !['GET','HEAD','OPTIONS'].includes(request.method()))writes.push(request.method()+' '+url.pathname);
    };
    page.on('request',watch);
    try{
      const drawerReceipts=page.waitForResponse(response=>response.request().method()==='GET'&&
        new URL(response.url()).pathname==='/api/modules/food-truck-ops/register/drawers/'+sealedDrawer+'/receipts');
      const closedRow=history.getByRole('article').filter({hasText:'Counted $10.50 · Expected $10.50 · Balanced'});
      await closedRow.getByRole('button',{name:'View original receipts',exact:true}).click();
      const listResponse=await drawerReceipts;
      expect(listResponse.status()).toBe(200);
      expect(listResponse.headers()['cache-control']).toContain('no-store');
      const listRows=(await listResponse.json()).receipts as {id:string;drawerId:string;totalCents:number;stationId:string}[];
      expect(listRows.find(row=>row.id===receiptId)).toMatchObject({id:receiptId,drawerId:sealedDrawer,
        stationId:station.split('/').at(-1),totalCents:200});
      const list=closedRow.getByRole('region',{name:'Original receipts for this closed shift'});
      const suffix=receiptId.slice(-6).toLowerCase(),drawerPath='/api/modules/food-truck-ops/register/drawers/'+sealedDrawer+'/receipts/';
      await list.getByLabel('Last six receipt characters').fill(suffix.toUpperCase());
      const suffixRead=page.waitForResponse(response=>new URL(response.url()).pathname===drawerPath+'sealed-'+suffix&&response.request().method()==='GET');
      await list.getByRole('button',{name:'Find one sealed receipt'}).click();
      const suffixResponse=await suffixRead;
      expect(suffixResponse.status()).toBe(200);
      expect(await suffixResponse.json()).toMatchObject({id:receiptId,drawerId:sealedDrawer});
      const wrong=await page.evaluate(async path=>{
        const r=await fetch(path,{headers:{'X-Tenant-Id':localStorage.getItem('activeTenantId')??''},cache:'no-store'});
        return {status:r.status,body:await r.text()};
      },drawerPath.replace(sealedDrawer,randomUUID())+'sealed-'+suffix);
      expect(wrong.status).toBe(404);
      expect(wrong.body).not.toContain(receiptId);
      await expect(history.getByRole('heading',{name:'Original receipt '+receiptId})).toBeFocused();
      await expect(history.getByRole('button',{name:/Record cash refund|Attach purchase evidence/i})).toHaveCount(0);
      const lookup=page.waitForResponse(response=>{
        const url=new URL(response.url());
        return response.request().method()==='GET'&&url.pathname===station+'/receipt-lookup'&&url.searchParams.get('receiptId')===receiptId&&
          url.searchParams.get('cashRefund')==='1';
      });
      await list.getByRole('button',{name:'Receipt '+receiptId.slice(-6).toUpperCase()+' · $2.00',exact:false}).click();
      const selected=await lookup;
      expect(selected.status()).toBe(200);
      const exact=await selected.json();
      expect(exact.receipt).toMatchObject({id:receiptId,drawerId:sealedDrawer,totalCents:200});
      const pane=history.getByRole('article',{name:'Original receipt details'});
      await expect(pane.getByRole('heading',{name:'Original receipt '+receiptId})).toBeFocused();
      await expect(pane.getByText('Read-only original from this closed shift. No cash or receipt records are changed.')).toBeVisible();
      await expect(pane.getByRole('button',{name:'Download original receipt'})).toBeVisible();
      await expect(originalInput).toBeEmpty();
      await pane.getByRole('button',{name:'View cash refunds'}).click();
      await expect(pane.getByText('Synthetic customer accommodation',{exact:false})).toBeVisible();
      await expect(pane.getByRole('form')).toHaveCount(0);
      await expect(pane.getByRole('button',{name:/Record cash refund|Attach purchase evidence/i})).toHaveCount(0);
      await test.step('Closed-shift receipt has a local text fallback when phone printing fails',async()=>{
        const controls=pane.getByRole('region',{name:'Print paid receipt'});
        await expect(controls.getByText(/download the original as a text \(\.txt\) file/i)).toBeVisible();
        await controls.getByRole('button',{name:'Preview paid receipt'}).click();
        const receiptFrame=controls.locator('iframe[title="Original paid receipt preview"]');
        await expect(controls.frameLocator('iframe').getByRole('heading',{name:'Original paid receipt'})).toBeVisible();
        await receiptFrame.evaluate(element=>{
          (element as HTMLIFrameElement).contentWindow!.print=()=>{throw new Error('Fixture blocks printing');};
        });
        await controls.getByRole('button',{name:'Print paid receipt',exact:true}).click();
        await expect(controls.getByRole('alert')).toContainText('Could not open the print dialog. Use Download original receipt');
        await expect(controls.getByText(/cannot confirm paper was printed/i)).toBeVisible();
        const saved=page.waitForEvent('download');
        await controls.getByRole('button',{name:'Download original receipt',exact:true}).click();
        const download=await saved;
        expect(download.suggestedFilename()).toBe('receipt-'+receiptId+'.txt');
        const chunks:Buffer[]=[];
        for await (const chunk of await download.createReadStream())chunks.push(Buffer.from(chunk));
        const value=Buffer.concat(chunks).toString('utf8');
        expect(value).toContain('Original receipt '+receiptId);
        expect(value).toContain('Total $2.00');
        expect(value).not.toContain('Synthetic customer accommodation');
        expect(value).not.toMatch(/cash refund|purchase evidence/i);
        await page.evaluate(()=>{
          type Result={name:string;contents:string;calls:number};
          const fixture=window as Window&{receiptShareResult?:Result;receiptShareMode?:'cancel'|'fail'|'open'};
          fixture.receiptShareMode='cancel';
          Object.defineProperty(navigator,'canShare',{configurable:true,value:({files}:ShareData)=>files?.length===1&&files[0]?.type==='text/plain'});
          Object.defineProperty(navigator,'share',{configurable:true,value:async({files}:ShareData)=>{
            const file=files?.[0];
            if(!file)throw new Error('Exact original file is required');
            const calls=(fixture.receiptShareResult?.calls??0)+1;
            fixture.receiptShareResult={name:file.name,contents:await file.text(),calls};
            if(fixture.receiptShareMode==='cancel')throw new DOMException('Fixture cancelled share','AbortError');
            if(fixture.receiptShareMode==='fail')throw new DOMException('Fixture refuses share','NotAllowedError');
          }});
        });
        const share=controls.getByRole('button',{name:'Share original receipt',exact:true});
        await share.click({timeout:4000});
        await expect(controls.getByRole('status')).toContainText('Share canceled or unavailable. No delivery was confirmed.');
        const shared=()=>page.evaluate(()=>(window as Window&{receiptShareResult?:unknown}).receiptShareResult);
        expect(await shared()).toEqual({name:download.suggestedFilename(),contents:value,calls:1});
        await page.evaluate(()=>{(window as Window&{receiptShareMode:string}).receiptShareMode='fail';});
        await share.click();
        await expect(controls.getByRole('alert')).toContainText('Use Download original receipt');
        await page.evaluate(()=>{(window as Window&{receiptShareMode:string}).receiptShareMode='open';});
        await share.click();
        await expect(controls.getByRole('status')).toContainText('The register cannot confirm delivery.');
        expect(await shared()).toEqual({name:download.suggestedFilename(),contents:value,calls:3});
        await page.evaluate(()=>Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>false}));
        await share.click();
        await expect(controls.getByRole('alert')).toContainText('This browser cannot share the receipt file directly.');
        await expect(controls.getByRole('button',{name:'Download original receipt'})).toBeEnabled();
        expect(await shared()).toEqual({name:download.suggestedFilename(),contents:value,calls:3});
      });
      expect(writes).toEqual([]);
    }finally{page.off('request',watch);}
  });
  await page.getByRole('button',{name:'Open kitchen'}).click();
  const lobby=page.getByRole('region',{name:'Kitchen',exact:true});
  const stationId=station.split('/').at(-1)!;
  await lobby.getByLabel('Prep lane').selectOption(stationId+':cold');
  const kitchen=lobby.getByRole('region',{name:'Cold prep queue'});
  await expect(kitchen.getByText('Iced tea',{exact:false}).first()).toBeVisible();
  await kitchen.getByRole('button',{name:'Manage lane staff'}).click();
  const editorForm=kitchen.getByRole('form',{name:'Lane staff assignment'});
  await editorForm.getByLabel('Assigned prep staff').selectOption({label:staffName});
  await editorForm.getByRole('button',{name:'Save assignment'}).click();
  await expect(editorForm.getByText('Prep staff assigned.')).toBeVisible();

  const staffContext=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844}});
  try{
    await staffContext.route('**/*',route=>permitted.has(new URL(route.request().url()).origin)?route.continue():route.abort());
    const staffPage=await staffContext.newPage();
    await staffPage.goto(appOrigin+'/app/apps/food-truck-ops');
    await expect(staffPage).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
    await staffPage.getByTestId('input-email').fill(staffEmail);
    await staffPage.getByTestId('input-password').fill(password);
    await staffPage.getByTestId('button-login').click();
    await expect(staffPage).toHaveURL(appOrigin+'/app/apps/food-truck-ops');
    await staffPage.getByRole('button',{name:'Open kitchen'}).click();
    await expect(staffPage.getByRole('button',{name:'Open private catering'})).toHaveCount(0);
    const selector=staffPage.getByLabel('Prep lane');
    await selector.selectOption(stationId+':cold');
    await expect(selector.getByRole('option')).toHaveCount(2);
    await expect(staffPage.getByText('Iced tea',{exact:false}).first()).toBeVisible();
    await expect(staffPage.getByRole('button',{name:'Manage lane staff'})).toHaveCount(0);
    const activeQueue=staffPage.getByRole('region',{name:'Cold prep queue'});
    const ticket=activeQueue.getByRole('article').filter({hasText:'Iced tea'});
    const queued=await ticket.locator('time').first().getAttribute('datetime');
    const writes:unknown[]=[];
    const actionPattern=/\/register\/stations\/[^/]+\/kitchen\/cold\/tickets\/[^/]+\/[^/]+\/action$/;
    await staffContext.route(actionPattern,async route=>{
      writes.push(route.request().postDataJSON());
      if(writes.length===1){
        // Playwright replays this request in Node, which does not inherit
        // Chromium's loopback resolver. Pin it to the already-validated local
        // web gateway; keep canonical Host and do not follow redirects.
        const path=new URL(route.request().url()).pathname;
        const posted=await route.fetch({url:webUrl+path,maxRedirects:0,headers:{
          ...await route.request().allHeaders(),host:'app.operatoros.net',
          'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
        }});
        expect(posted.status()).toBe(200);
        return route.abort('failed');
      }
      return route.continue();
    });
    const nextPrep=activeQueue.getByRole('button',{name:'Go to next prep ticket',exact:true});
    const firstRead=staffPage.waitForResponse(res=>{
      const url=new URL(res.url());
      return res.request().method()==='GET'&&url.pathname===station+'/kitchen/cold'&&url.searchParams.get('state')==='active'&&
        !url.searchParams.has('drawerId')&&!url.searchParams.has('orderId');
    });
    await nextPrep.focus();
    await staffPage.keyboard.press('Enter');
    const fresh=await firstRead;
    expect(fresh.status()).toBe(200);
    const first=(await fresh.json()).tickets[0] as {orderId:string;lines:{name:string}[]};
    expect(first.lines.some(row=>row.name==='Iced tea')).toBeTruthy();
    const nextHeading=activeQueue.getByRole('heading',{name:'Ticket '+first.orderId.slice(-6).toUpperCase()});
    await expect(nextHeading).toBeFocused();
    expect(writes).toHaveLength(0);
    await ticket.getByRole('button',{name:'Mark ready'}).click();
    await expect(activeQueue.getByRole('alert').filter({hasText:'Retry the original action'})).toBeVisible();
    await activeQueue.getByRole('button',{name:'Retry ticket action'}).click();
    await expect(activeQueue.getByText('Ticket marked ready.')).toBeVisible();
    expect(writes).toHaveLength(2);
    expect(writes[0]).toEqual(writes[1]);
    await expect(ticket).toHaveCount(0);
    await activeQueue.getByRole('button',{name:'Ready tickets'}).click();
    await expect(nextPrep).toHaveCount(0);
    await expect(ticket).toHaveCount(1);
    await expect(ticket.locator('time').first()).toHaveAttribute('datetime',queued!);
    await ticket.getByRole('button',{name:'Recall to prep'}).click();
    await expect(activeQueue.getByText('Ticket returned to active prep.')).toBeVisible();
    await expect(ticket).toHaveCount(0);
    await activeQueue.getByRole('button',{name:'Active tickets'}).click();
    await expect(ticket).toHaveCount(1);
    await expect(ticket.locator('time').first()).toHaveAttribute('datetime',queued!);
    expect(writes).toHaveLength(3);
    expect(await staffPage.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    await editorForm.getByLabel('Assigned prep staff').selectOption('');
    await editorForm.getByRole('button',{name:'Save assignment'}).click();
    await expect(editorForm.getByText('Prep staff removed.')).toBeVisible();
    await expect(staffPage.getByRole('alert').filter({hasText:'This prep lane is not available.'})).toBeVisible();
    const denied=staffPage.waitForResponse(res=>res.request().method()==='GET'&&new URL(res.url()).pathname===station+'/kitchen/cold');
    await nextPrep.click();
    expect((await denied).status()).toBe(404);
    await expect(activeQueue.getByRole('heading',{name:/^Ticket /})).toHaveCount(0);
    await expect(staffPage.getByText('Iced tea',{exact:false})).toHaveCount(0);
    expect(writes).toHaveLength(3);
  }finally{await staffContext.close();}
  if(pilotTenant) await test.step('signed pilot cash survives a lost response through the compiled same-origin gateway',async()=>{
    const drawer=randomUUID();
    await write(station+'/drawers/'+drawer,{floatCents:1000});
    const pg=new Client({connectionString:database.url});
    await pg.connect();
    const launcherPath='/food-register-offline/index.html';
    const bundle=await build({stdin:{
      resolveDir:resolve(import.meta.dirname,'../src/components/industry'),loader:'ts',
      contents:`import * as cash from './food-offline-session';
        if (location.href==='https://app.operatoros.net/food-register-offline/index.html')
          Object.assign(globalThis,{foodPilot:cash});
        `,
    },bundle:true,write:false,format:'iife',platform:'browser'});
    await context.addInitScript({content:bundle.outputFiles[0].text});
    let launcher=await context.newPage();
    try{
      const menu=(await pg.query<{id:string}>(`SELECT id FROM food_register_menus
        WHERE tenant_id=$1 AND station_id=$2 AND effective_at<=statement_timestamp() ORDER BY effective_at DESC LIMIT 1`,
      [actor.tenant_id,stationId])).rows[0].id;
      const scope={tenant:actor.tenant_id,actor:actor.id,drawer};
      const sale={orderId:randomUUID().toString(),expectedTotalCents:250,receivedCents:300,tipCents:0,
        lines:[{itemId:'tea',variantId:'standard',quantity:1,modifierIds:[]}]};
      type Pilot=typeof import('../src/components/industry/food-offline-session');
      const path='/api/modules/food-truck-ops/register/drawers/'+drawer;
      const put=(path:string,body:unknown)=>page.evaluate(async ({path,body,tenant})=>{
        const res=await fetch(path,{method:'PUT',credentials:'same-origin',
          headers:{'Content-Type':'application/json','X-Tenant-Id':tenant},body:JSON.stringify(body)});
        return {status:res.status,cache:res.headers.get('cache-control'),body:await res.json()};
      },{path,body,tenant:actor.tenant_id});
      await launcher.goto(appOrigin+'/app/apps/food-truck-ops');
      await launcher.getByRole('button',{name:'Open register'}).click();
      await launcher.getByRole('button',{name:'Open offline test drawer'}).click();
      await expect(launcher).toHaveURL(appOrigin+launcherPath);
      await expect(launcher.locator('.status[role="status"]')).toHaveText('Offline screen verified');
      await expect(launcher.evaluate(async ()=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        const original=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(...args:Parameters<IDBObjectStore['put']>){
          const request=original.apply(this,args);
          if(this.name==='current')this.transaction.abort();
          return request;
        };
        try {return await foodPilot.prepareStagedOfflineRegister();}
        finally{IDBObjectStore.prototype.put=original;}
      })).rejects.toThrow('OFFLINE_SELECTION_NOT_SAVED');
      const premature=await pg.query('SELECT 1 FROM food_register_offline_grants WHERE tenant_id=$1 AND drawer_id=$2',
        [scope.tenant,drawer]);
      expect(premature.rowCount).toBe(0);
      const enrollPath=appOrigin+path+'/offline/enrollment';
      const enrollmentAttempts:string[]=[];
      await launcher.route(enrollPath,async route=>{
        enrollmentAttempts.push(route.request().postData()??'');
        const response=await route.fetch({url:webUrl+path+'/offline/enrollment',maxRedirects:0,headers:{
          ...await route.request().allHeaders(),host:'app.operatoros.net',
          'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
        }});
        expect(response.status()).toBe(200);
        await route.abort('failed');
      },{times:1});
      await launcher.getByRole('button',{name:'Prepare test drawer',exact:true}).click();
      await expect(launcher.getByRole('alert')).toContainText('Could not confirm the last action');
      const selected=()=>launcher.evaluate(()=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.inspectOfflineSelection();
      });
      const pendingSelection=await selected();
      expect(pendingSelection).toEqual({...scope,grantId:expect.any(String),menu,station:stationId,state:'linking'});
      const grantId=pendingSelection!.grantId;
      await expect(launcher.evaluate(({scope,sale})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.beginOfflineRegisterHandoff(scope,sale);
      },{scope,sale})).rejects.toThrow('OFFLINE_ENROLLMENT_UNCONFIRMED');
      await launcher.close();
      launcher=await context.newPage();
      await launcher.goto(appOrigin+launcherPath);
      await expect(launcher.locator('.status[role="status"]')).toHaveText('Offline screen verified');
      expect(await selected()).toEqual({...scope,grantId,menu,station:stationId,state:'linking'});
      await launcher.route(enrollPath,route=>{
        enrollmentAttempts.push(route.request().postData()??'');
        return route.continue();
      },{times:1});
      await launcher.getByRole('button',{name:'Retry original drawer setup',exact:true}).click();
      await expect(launcher.getByRole('combobox',{name:'Menu item'})).toBeVisible();
      expect(enrollmentAttempts).toEqual([enrollmentAttempts[0],enrollmentAttempts[0]]);
      expect(await selected()).toEqual({...scope,grantId,menu,station:stationId,state:'linked'});
      await expect(launcher.evaluate(({scope,menu,stationId,grantId})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.prepareOfflineRegister({...scope,drawer:crypto.randomUUID()},menu,stationId,grantId);
      },{scope,menu,stationId,grantId})).rejects.toThrow('OFFLINE_DRAWER_ALREADY_SELECTED');
      const locked=await put(path+'/close',{countedCents:1000});
      expect(locked).toMatchObject({status:409,body:{code:'REGISTER_DRAWER_OFFLINE_PENDING'}});

      await context.setOffline(true);
      expect(await launcher.evaluate(()=>navigator.onLine)).toBe(false);
      await launcher.getByRole('combobox',{name:'Menu item'}).selectOption('tea');
      await launcher.getByRole('button',{name:'Quote test sale'}).click();
      await expect(launcher.getByText('Total $2.50',{exact:true})).toBeVisible();
      await launcher.getByLabel('Test cash tendered (USD)',{exact:true}).fill('3.00');
      await launcher.getByRole('button',{name:'Prepare to collect test cash'}).click();
      await expect(launcher.getByText('Collect test cash $3.00 and give $0.50 change.')).toBeVisible();
      await launcher.getByRole('button',{name:'Confirm test cash received'}).click();
      await expect(launcher.getByText('Saved on this device: 1 · Not sent to kitchen.')).toBeVisible();
      const journal=await launcher.evaluate(({scope})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.inspectOfflineRegister(scope);
      },{scope});
      expect(journal.orderIds).toHaveLength(1);
      const orderId=journal.orderIds[0];
      sale.orderId=orderId;
      const before=await pg.query('SELECT 1 FROM food_register_orders WHERE tenant_id=$1 AND drawer_id=$2 AND id=$3',
        [actor.tenant_id,drawer,orderId]);
      expect(before.rowCount).toBe(0);
      await launcher.close();
      launcher=await context.newPage();
      await launcher.goto(appOrigin+launcherPath);
      await expect(launcher.locator('.status[role="status"]')).toHaveText('Offline screen verified');
      expect(await launcher.evaluate(({scope})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.inspectOfflineRegister(scope);
      },{scope})).toEqual({state:'active',orderIds:[orderId]});
      // A reloaded launcher and its service worker can briefly share the
      // selection lock. Retry only the exact journaled sale when it's busy.
      await expect.poll(async()=>{
        try {
          return await launcher.evaluate(({scope,sale})=>{
            const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
            return foodPilot.beginOfflineRegisterHandoff(scope,sale);
          },{scope,sale});
        } catch (error) {
          if (error instanceof Error && error.message.includes('OFFLINE_SELECTION_BUSY')) return 'busy';
          throw error;
        }
      },{timeout:4_000}).toBe('recorded');
      await context.setOffline(false);

      const requests:string[]=[];
      let committed:{sales:Array<{receiptId:string;changeCents:number}>}|undefined;
      await launcher.route(appOrigin+path+'/offline/cash',async route=>{
        requests.push(route.request().postData()??'');
        if(requests.length>1)return route.continue();
        const response=await route.fetch({url:webUrl+path+'/offline/cash',maxRedirects:0,headers:{
          ...await route.request().allHeaders(),host:'app.operatoros.net',
          'x-forwarded-host':'app.operatoros.net','x-forwarded-proto':'https',
        }});
        expect(response.status(),await response.text()).toBe(200);
        committed=await response.json();
        return route.abort('failed');
      });
      const sync=()=>launcher.evaluate(({scope,orderId})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.syncOfflineRegister(scope,[orderId]);
      },{scope,orderId});
      await launcher.getByRole('button',{name:'Sync test cash now'}).click();
      await expect(launcher.getByRole('alert')).toContainText('Could not confirm the last action');
      expect(committed?.sales[0]).toMatchObject({changeCents:50,receiptId:expect.any(String)});
      const release=()=>launcher.evaluate(({scope})=>{
        const {foodPilot}=globalThis as unknown as {foodPilot:Pilot};
        return foodPilot.releaseSettledOfflineSelection(scope);
      },{scope});
      await expect(release()).rejects.toThrow('OFFLINE_SETTLEMENT_REQUIRED');
      expect(await sync()).toEqual(committed);
      await launcher.reload();
      await expect(launcher.getByText('Test cash synced. Routed tickets still need review in Kitchen before prep.')).toBeVisible();
      const done=launcher.getByRole('button',{name:'Done with this test drawer'});
      await done.click();
      await expect(done).toHaveCount(0);
      expect(await selected()).toBeNull();
      expect(requests).toEqual([requests[0],requests[0]]);
      const proof=await pg.query(`SELECT
        (SELECT count(*)::int FROM food_register_cash_postings WHERE tenant_id=$1 AND drawer_id=$2 AND order_id=$3) AS cash,
        (SELECT count(*)::int FROM food_register_kitchen_tickets WHERE tenant_id=$1 AND drawer_id=$2 AND order_id=$3 AND lane='cold') AS prep`,
      [actor.tenant_id,drawer,orderId]);
      expect(proof.rows).toEqual([{cash:1,prep:1}]);
      const recoveryTicket=kitchen.getByRole('article').filter({
        hasText:'Ticket '+orderId.slice(-6).toUpperCase(),
      });
      await expect(recoveryTicket).toHaveCount(0);
      await kitchen.getByRole('button',{name:'Offline cash review'}).click();
      await expect(recoveryTicket).toHaveCount(1);
      await expect(recoveryTicket.getByRole('button',{name:'Send to prep'})).toBeVisible();
      await recoveryTicket.getByRole('button',{name:'Already fulfilled by hand'}).click();
      await expect(kitchen.getByText('Recorded as already fulfilled. Not sent to prep.')).toBeVisible();
      await expect(recoveryTicket).toHaveCount(0);
      await kitchen.getByRole('button',{name:'Active tickets'}).click();
      await expect(kitchen.getByText('Iced tea',{exact:false}).first()).toBeVisible();
      await expect(recoveryTicket).toHaveCount(0);
      const audit=await pg.query(`SELECT offline_recovery_state AS state,offline_receipt_id AS receipt,
        offline_recovery_actor_id AS actor FROM food_register_kitchen_tickets
        WHERE tenant_id=$1 AND drawer_id=$2 AND order_id=$3 AND lane='cold'`,
      [actor.tenant_id,drawer,orderId]);
      expect(audit.rows).toEqual([{state:'fulfilled',receipt:committed!.sales[0].receiptId,actor:actor.id}]);
      expect(await put(path+'/close',{countedCents:1250})).toMatchObject({status:201,body:{varianceCents:0}});
    }finally{await context.setOffline(false); await launcher.close(); await pg.end();}
  });
  await test.step('Private held pickup capacity cannot be overbooked from phone',async()=>{
    const staffStation=randomUUID(),staffStop=randomUUID(),staffDrawer=randomUUID(),staffMenu=randomUUID();
    const staffOrderA=randomUUID(),staffOrderB=randomUUID(),staffDate='2089-12-12';
    const stationPath='/api/modules/food-truck-ops/register/stations/'+staffStation;
    const planPath='/api/modules/food-truck-ops/register/stops/'+staffStop+'/stations/'+staffStation+'/pickup-plan';
    const orderBase='/api/modules/food-truck-ops/register/drawers/'+staffDrawer+'/orders/';
    const prepDb=new Client({connectionString:database.url});
    await prepDb.connect();
    try{
      await prepDb.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
        VALUES ($1,$2,$3,'food-truck-ops','industry_v1:service_event','Phone private allocation stop','planned',$4::jsonb)`,
        [staffStop,actor.tenant_id,actor.id,JSON.stringify({date:staffDate,startTime:'17:00',location:'Disposable fixture',lead:'Fixture staff',
          brief:'',ordersServed:null,closeout:''})]);
    }finally{await prepDb.end();}
    await write(stationPath,{label:'Phone private allocation window',cashierId:actor.id});
    await write(stationPath+'/menus/'+staffMenu,{label:'Fixture pickup menu',effectiveAt:null,taxBasisPoints:0,favoriteItemIds:['fixture-tea'],
      items:[{id:'fixture-tea',name:'Fixture tea',allergyNotes:'',variants:[{id:'standard',name:'Standard',priceCents:250}],modifierGroups:[]}]});
    await write(stationPath+'/drawers/'+staffDrawer,{floatCents:1000});
    for(const held of [staffOrderA,staffOrderB])await write(orderBase+held,{expectedMenuId:staffMenu,channel:'pickup',note:'Private test note',
      tipCents:0,lines:[{itemId:'fixture-tea',variantId:'standard',quantity:1,modifierIds:[]}]});
    await write(planPath+'/'+randomUUID(),{date:staffDate,timezone:'UTC',stopVersion:1,baseRevision:0,paused:false,reviewed:true,
      slots:[{start:'17:15',end:'17:30',limit:1}]});
    await write(planPath+'/menu-review/'+randomUUID(),{planRevision:1,menuId:staffMenu,reviewed:true});
    await page.reload();
    await page.getByRole('region',{name:'Stop schedule'}).getByRole('button',{name:/Phone private allocation stop/}).click();
    await page.getByText('Private pickup slot plan',{exact:true}).click();
    const heldDesk=page.getByRole('region',{name:'Private pickup slot plan',exact:true});
    await heldDesk.getByRole('button',{name:'Load pickup stations'}).click();
    await heldDesk.getByLabel('Pickup planning station').selectOption({label:'Phone private allocation window'});
    await heldDesk.getByRole('button',{name:'View pickup plan',exact:true}).click();
    const assigning=heldDesk.getByRole('region',{name:'Assign held pickup ticket'});
    await assigning.getByRole('button',{name:'Load held pickup tickets'}).click();
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderA);
    await assigning.getByRole('combobox',{name:'Pickup slot',exact:true}).selectOption('17:15');
    await assigning.getByRole('button',{name:'Assign pickup slot',exact:true}).click();
    await expect(assigning.getByText('Recorded slot 17:15 local · Plan revision 1',{exact:true})).toBeVisible();
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderB);
    await assigning.getByRole('combobox',{name:'Pickup slot',exact:true}).selectOption('17:15');
    await assigning.getByRole('button',{name:'Assign pickup slot',exact:true}).click();
    await expect(assigning.getByRole('alert')).toContainText('This slot is at its planned limit');
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderA);
    await assigning.getByRole('button',{name:'Release pickup slot',exact:true}).click();
    await expect(assigning.getByText('Internal slot released.',{exact:true})).toBeVisible();
    await assigning.getByLabel('Held pickup ticket').selectOption(staffDrawer+':'+staffOrderB);
    await assigning.getByRole('combobox',{name:'Pickup slot',exact:true}).selectOption('17:15');
    await assigning.getByRole('button',{name:'Assign pickup slot',exact:true}).click();
    await expect(assigning.getByText('Recorded slot 17:15 local · Plan revision 1',{exact:true})).toBeVisible();
    await expect(assigning.getByText('Private test note')).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  });
  await test.step('Two managers prioritize one active kitchen lane ticket at phone width',async()=>{
    const testStation=randomUUID(),testMenu=randomUUID(),testDrawer=randomUUID(),ticketIds=[randomUUID(),randomUUID()];
    const stationPath='/api/modules/food-truck-ops/register/stations/'+testStation;
    const orderPath='/api/modules/food-truck-ops/register/drawers/'+testDrawer+'/orders/';
    await write(stationPath,{label:'Phone expedite station',cashierId:actor.id});
    await write(stationPath+'/menus/'+testMenu,{label:'Phone expedite menu',taxBasisPoints:0,effectiveAt:null,favoriteItemIds:['prep-entree'],
      items:[{id:'prep-entree',name:'Expedite entree',allergyNotes:'Contains wheat',prepLane:'hot',
        variants:[{id:'standard',name:'Standard',priceCents:500}],modifierGroups:[]},
        {id:'prep-side',name:'Synthetic side',allergyNotes:'',prepLane:'hot',
          variants:[{id:'standard',name:'Standard',priceCents:500}],modifierGroups:[]}]});
    await write(stationPath+'/drawers/'+testDrawer,{floatCents:1000});
    for(const id of ticketIds){
      await write(orderPath+id,{expectedMenuId:testMenu,channel:'walk-up',note:'',tipCents:0,
        lines:[{itemId:id===ticketIds[1]?'prep-entree':'prep-side',variantId:'standard',quantity:1,modifierIds:[]}]});
      const cash=await page.evaluate(async({path,tenant})=>{
        const response=await fetch(path,{method:'POST',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},
          body:JSON.stringify({operationId:'fixture-expedite-paid',expectedVersion:1,receivedCents:500})});
        return {status:response.status,text:await response.text()};
      },{path:orderPath+id+'/cash',tenant:actor.tenant_id});
      expect(cash.status,cash.text).toBe(200);
    }
    const grantDb=new Client({connectionString:database.url});
    await grantDb.connect();
    try{
      await grantDb.query(`INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level)
        SELECT $1,u.id,m.id,'manager' FROM users u CROSS JOIN modules m WHERE u.email=$2 AND m.slug='food-truck-ops'`,[actor.tenant_id,staffEmail]);
    }finally{await grantDb.end();}
    const label='Ticket '+ticketIds[1].slice(-6).toUpperCase();
    await page.reload();
    await page.getByRole('button',{name:'Open kitchen',exact:true}).click();
    await page.getByLabel('Prep lane').selectOption(testStation+':hot');
    const lane=page.getByRole('region',{name:'Hot prep queue'});
    const delayed=lane.getByRole('article').filter({hasText:label});
    await expect(delayed.getByText('Contains wheat',{exact:false})).toBeVisible();
    const normalLabel='Ticket '+ticketIds[0].slice(-6).toUpperCase();
    const noteFilter=lane.getByRole('button',{name:'Show tickets with allergy notes',exact:true});
    const queueWrites:string[]=[];
    const observeQueue=(request:import('@playwright/test').Request)=>{
      if(new URL(request.url()).pathname.startsWith(stationPath+'/kitchen/')&&request.method()!=='GET')queueWrites.push(request.method());
    };
    page.on('request',observeQueue);
    await expect(lane.getByRole('heading',{name:normalLabel,exact:true})).toBeVisible();
    await noteFilter.click();
    await expect(lane.getByText('1 of 2 tickets on this page',{exact:true})).toBeVisible();
    await expect(lane.getByRole('heading',{name:normalLabel,exact:true})).toHaveCount(0);
    await expect(delayed.getByText('Contains wheat',{exact:false})).toBeVisible();
    await noteFilter.click();
    await expect(lane.getByRole('heading',{name:normalLabel,exact:true})).toBeVisible();
    expect(queueWrites).toEqual([]);
    page.off('request',observeQueue);

    await delayed.getByText('Manager expedite review',{exact:true}).click();
    const applicant=delayed.getByRole('region',{name:'Manager expedite review'});
    await applicant.getByRole('button',{name:'Load expedite audit'}).click();
    await applicant.getByLabel('Private operational reason').fill('Synthetic kitchen expedite request');
    await applicant.getByRole('button',{name:'Request expedite',exact:true}).click();
    await expect(applicant.getByText('Awaiting another current manager.',{exact:true})).toBeVisible();
    await expect(applicant.getByRole('button',{name:'Approve expedite',exact:true})).toHaveCount(0);

    const reviewerContext=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844}});
    try{
      await reviewerContext.route('**/*',route=>permitted.has(new URL(route.request().url()).origin)?route.continue():route.abort());
      const reviewer=await reviewerContext.newPage();
      await reviewer.goto(appOrigin+'/app/apps/food-truck-ops');
      await reviewer.getByTestId('input-email').fill(staffEmail);
      await reviewer.getByTestId('input-password').fill(password);
      await reviewer.getByTestId('button-login').click();
      await reviewer.getByRole('button',{name:'Open kitchen',exact:true}).click();
      await reviewer.getByLabel('Prep lane').selectOption(testStation+':hot');
      const reviewingLane=reviewer.getByRole('region',{name:'Hot prep queue'});
      const reviewingTicket=reviewingLane.getByRole('article').filter({hasText:label});
      await reviewingTicket.getByText('Manager expedite review',{exact:true}).click();
      const reviewerDesk=reviewingTicket.getByRole('region',{name:'Manager expedite review'});
      await reviewerDesk.getByRole('button',{name:'Load expedite audit'}).click();
      await reviewerDesk.getByLabel('Private operational reason').fill('Synthetic second manager approval');
      await reviewerDesk.getByRole('button',{name:'Approve expedite',exact:true}).click();
      await expect(reviewingLane.getByRole('article').first()).toContainText(label);
      await expect(reviewingTicket.getByText('Manager-approved priority',{exact:true})).toBeVisible();
      await expect(reviewingTicket.getByRole('button',{name:'Mark ready',exact:true})).toBeVisible();
      expect(await reviewer.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
      if(process.env.OPERATOROS_FOOD_CATERING_PREP_HANDOFF_ENABLED==='1'){
        await reviewer.getByRole('button',{name:'Open private catering',exact:true}).click();
        await reviewer.getByRole('button',{name:'Load inquiries',exact:true}).click();
        await reviewer.getByRole('button',{name:'SYN-PHONE-CATERING · Approved quote',exact:true}).click();
        const ready=reviewer.getByRole('region',{name:'Manager prep readiness',exact:true});
        await ready.getByRole('button',{name:'Load prep readiness',exact:true}).click();
        await ready.getByRole('button',{name:'Load private handoff receipts',exact:true}).click();
        const intake=ready.getByRole('form',{name:'Record internal handoff for Iced tea carafes',exact:true});
        await intake.getByRole('combobox',{name:/^Receiving station/}).selectOption(testStation);
        await intake.getByLabel('Internal handoff reference',{exact:true}).fill('SYN-HANDOFF-TEA');
        await intake.getByRole('checkbox',{name:/I received the counted portions/}).check();
        const [saved]=await Promise.all([reviewer.waitForResponse(response=>new URL(response.url()).pathname.includes('/prep-handoffs/')
          &&response.request().method()==='PUT'),intake.getByRole('button',{name:'Record manager handoff',exact:true}).click()]);
        expect(saved.status(),await saved.text()).toBe(201);
        expect(await saved.json()).toMatchObject({stationId:testStation,readyUnits:2,shortfall:0,reference:'SYN-HANDOFF-TEA',reviewRevision:2});
        await expect(ready.getByText(/2 ready, 0 missing · SYN-HANDOFF-TEA/)).toBeVisible();
        await expect(ready.getByText('Ready · Revision 2',{exact:true})).toBeVisible();
      }
    }finally{await reviewerContext.close();}
  });
  await test.step('Manager comps one frozen line on the phone register', async()=>{
    const compStationPath='/api/modules/food-truck-ops/register/stations/'+randomUUID();
    await write(compStationPath,{label:'Phone comp test window',cashierId:actor.id});
    await write(compStationPath+'/menus/'+randomUUID(),{
      label:'Phone comp test menu',taxBasisPoints:800,effectiveAt:null,favoriteItemIds:['comp-entree'],
      items:[{id:'comp-entree',name:'Comp test entree',allergyNotes:'',variants:[{id:'standard',name:'Standard',priceCents:2000}],modifierGroups:[]},
        {id:'comp-drink',name:'Comp test drink',allergyNotes:'',variants:[{id:'standard',name:'Standard',priceCents:500}],modifierGroups:[]}]
    });
    await page.reload();
    await page.getByRole('button',{name:'Open register',exact:true}).click();
    await page.getByLabel('Register station').selectOption({label:'Phone comp test window'});
    await page.getByLabel('Opening cash').fill('10.00');
    await page.getByRole('button',{name:'Open drawer',exact:true}).click();
    const compTiles=page.getByRole('group',{name:'Menu tiles'});
    await compTiles.getByRole('button',{name:/Comp test entree.*20\.00/}).click();
    await compTiles.getByRole('button',{name:/Comp test drink.*5\.00/}).click();
    await page.getByRole('button',{name:'Hold ticket',exact:true}).click();
    await expect(page.getByRole('button',{name:/Resume Comp test entree.*27\.00/})).toBeVisible();
    await page.getByText('Manager discounts',{exact:true}).click();
    const compDesk=page.getByRole('region',{name:'Manager discounts'});
    await compDesk.getByRole('button',{name:'Find eligible unpaid tickets'}).click();
    const compForm=compDesk.getByRole('form',{name:'Authorize register discount'});
    await compForm.getByLabel('Unpaid ticket').selectOption({index:1});
    await compForm.getByLabel('Approval type').selectOption('comp');
    await compForm.getByLabel('Comp item').selectOption({label:'Line 1: Comp test entree · Standard · $20.00'});
    await expect(compForm.getByLabel('Discount amount')).toHaveCount(0);
    await compForm.getByLabel('Approval reason').fill('Synthetic comp reason not on receipt');
    await compForm.getByRole('button',{name:'Approve item comp'}).click();
    await expect(compDesk.getByRole('status')).toHaveText('Comp approved: $20.00 · New total $5.40');
    await page.getByRole('button',{name:/Resume Comp test entree.*5\.40/}).click();
    await page.getByLabel('Cash received').fill('6.00');
    await page.getByRole('button',{name:'Record cash',exact:true}).click();
    const compReceipt=page.getByRole('article',{name:'Receipt',exact:true});
    await expect(compReceipt.getByText('Comped item: Comp test entree $20.00',{exact:true})).toBeVisible();
    await expect(compReceipt.getByText('Tax $0.40 · Total $5.40',{exact:true})).toBeVisible();
    await expect(compReceipt.getByText('Synthetic comp reason not on receipt')).toHaveCount(0);
    await page.getByLabel('Counted cash').fill('15.40');
    await page.getByRole('button',{name:'Close drawer',exact:true}).click();
    await expect(page.getByText('Expected $15.40',{exact:true})).toBeVisible();
  });
  await test.step('A paid required modifier survives the blind close and original receipt lookup',async()=>{
    const path='/api/modules/food-truck-ops/register/stations/'+randomUUID();
    await write(path,{label:'Phone modifier window',cashierId:actor.id});
    await write(path+'/menus/'+randomUUID(),{
      label:'Phone modifier menu',taxBasisPoints:0,effectiveAt:null,favoriteItemIds:['pita'],
      items:[{id:'pita',name:'Fixture pita',allergyNotes:'',variants:[{id:'standard',name:'Standard',priceCents:250}],
        modifierGroups:[{id:'side',name:'Choose a side',minimum:1,maximum:1,
          options:[{id:'pickles',name:'Pickles',cents:25}]}]}],
    });
    await page.reload();
    await page.getByRole('button',{name:'Open register',exact:true}).click();
    await page.getByLabel('Register station').selectOption({label:'Phone modifier window'});
    await page.getByLabel('Opening cash').fill('10.00');
    await page.getByRole('button',{name:'Open drawer',exact:true}).click();
    await page.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Fixture pita.*2[.]50/}).click();
    const add=page.getByRole('button',{name:'Add to ticket',exact:true});
    await expect(add).toBeDisabled();
    await page.getByRole('checkbox',{name:/^Pickles/}).check();
    await add.click();
    await page.getByRole('button',{name:'Hold ticket',exact:true}).click();
    await page.getByRole('button',{name:/Resume Fixture pita.*2[.]75/}).click();
    await page.getByLabel('Cash received').fill('3.00');
    await page.getByRole('button',{name:'Record cash',exact:true}).click();
    await expect(page.getByText('Change due $0.25',{exact:true})).toBeVisible();
    const paid=page.getByRole('article',{name:'Receipt',exact:true});
    const id=(await paid.getByText(/^Receipt [a-f0-9-]{36}$/i).innerText()).slice(8);
    const blind=page.getByRole('form',{name:'Blind cash count'});
    await blind.getByLabel('Counted cash').fill('12.75');
    await expect(page.getByText('Expected $12.75',{exact:true})).toHaveCount(0);
    await blind.getByRole('button',{name:'Close drawer',exact:true}).click();
    await expect(page.getByText('Expected $12.75',{exact:true})).toBeVisible();
    await page.reload();
    await page.getByRole('button',{name:'Open register',exact:true}).click();
    await page.getByLabel('Register station').selectOption({label:'Phone modifier window'});
    await page.getByText('Shift history and receipt lookup',{exact:true}).click();
    const history=page.getByRole('region',{name:'Shift history and receipt lookup'});
    await history.getByRole('button',{name:'Load closed shifts'}).click();
    await expect(history.getByText('Counted $12.75 · Expected $12.75 · Balanced')).toBeVisible();
    await history.getByRole('button',{name:'View original receipts',exact:true}).click();
    await history.getByRole('button',{name:'Receipt '+id.slice(-6).toUpperCase()+' · $2.75',exact:false}).click();
    const original=history.getByRole('article',{name:'Original receipt details'});
    await expect(original.getByRole('heading',{name:'Original receipt '+id})).toBeFocused();
    await original.getByRole('button',{name:'Preview paid receipt'}).click();
    await expect(original.frameLocator('iframe').getByText('↳ Pickles',{exact:true})).toBeVisible();
    const download=page.waitForEvent('download');
    await original.getByRole('button',{name:'Download original receipt'}).click();
    const saved=await download;
    const {readFile}=await import('node:fs/promises');
    const receiptText=await readFile((await saved.path())!,'utf8');
    expect(saved.suggestedFilename()).toBe('receipt-'+id+'.txt');
    expect(receiptText).toContain('Pickles $0.25');
    expect(receiptText).toContain('Cash $3.00 | Applied $2.75 | Change $0.25');
  });
  expect(logins).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('Food Truck exact-host paid modifier prompts a blank physical stock count',async({page,request,context,foodRegisterCatalog})=>{
  void foodRegisterCatalog;
  test.setTimeout(115_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const email='food-spot-count-'+randomUUID()+'@example.test', password='Disposable-Spot-Count-Only-53!';
  const registered=await request.post(apiUrl+'/v1/auth/register',{
    headers:{host:'auth.operatoros.net','x-forwarded-host':'auth.operatoros.net',
      'x-forwarded-proto':'https','x-forwarded-for':'10.78.92.'+randomInt(10,230)},
    data:{email,password,name:'Synthetic Food Truck stock supervisor'},
  });
  expect(registered.status(),await registered.text()).toBe(202);
  const pg=new Client({connectionString:database.url});
  await pg.connect();
  let actor:{id:string;tenant_id:string};
  try{
    const user=await pg.query<{id:string;tenant_id:string}>('SELECT id,current_tenant_id AS tenant_id FROM users WHERE email=$1',[email]);
    expect(user.rows).toHaveLength(1);actor=user.rows[0];
    const grant=await pg.query(`INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members)
      SELECT $1,id,'enabled','admin',true FROM modules WHERE slug='food-truck-ops' AND status IN ('beta','live','active')
      ON CONFLICT (tenant_id,module_id) DO UPDATE SET status='enabled',source='admin',allow_all_members=true`,[actor.tenant_id]);
    expect(grant.rowCount).toBe(1);
  }finally{await pg.end();}
  const appOrigin='https://app.operatoros.net';
  const origins=new Set([rootUrl,appOrigin,'https://auth.operatoros.net']);
  await context.route('**/*',route=>origins.has(new URL(route.request().url()).origin)?route.continue():route.abort());
  await page.setViewportSize({width:390,height:844});
  await page.goto(appOrigin+'/app/apps/food-truck-ops');
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  await page.getByTestId('button-login').click();
  await expect(page).toHaveURL(appOrigin+'/app/apps/food-truck-ops');
  await expect.poll(async()=>(await context.cookies(appOrigin)).some(cookie=>cookie.name==='operatoros_session'&&cookie.httpOnly&&cookie.secure)).toBe(true);
  const write = async (path: string, data: object) => {
    const result = await page.evaluate(async ({ path, data, tenant }) => {
      const response = await fetch(path, {
        method:'PUT', headers:{ 'Content-Type':'application/json', 'X-Tenant-Id':tenant },
        credentials:'same-origin', body:JSON.stringify(data),
      });
      return { status:response.status, body:await response.text() };
    }, { path, data, tenant:actor.tenant_id });
    expect(result.status, result.body).toBe(201);
  };
  await test.step('A paid required modifier survives the blind close and original receipt lookup',async()=>{
    const path='/api/modules/food-truck-ops/register/stations/'+randomUUID();
    await write(path,{label:'Phone modifier window',cashierId:actor.id});
    await write(path+'/menus/'+randomUUID(),{
      label:'Phone modifier menu',taxBasisPoints:0,effectiveAt:null,favoriteItemIds:['pita'],
      items:[{id:'pita',name:'Fixture pita',allergyNotes:'',variants:[{id:'standard',name:'Standard',priceCents:250}],
        modifierGroups:[{id:'side',name:'Choose a side',minimum:1,maximum:1,
          options:[{id:'pickles',name:'Pickles',cents:25}]}]}],
    });
    await page.reload();
    await page.getByRole('button',{name:'Open register',exact:true}).click();
    await page.getByLabel('Register station').selectOption({label:'Phone modifier window'});
    await page.getByLabel('Opening cash').fill('10.00');
    await page.getByRole('button',{name:'Open drawer',exact:true}).click();
    await page.getByRole('group',{name:'Menu tiles'}).getByRole('button',{name:/Fixture pita.*2[.]50/}).click();
    const add=page.getByRole('button',{name:'Add to ticket',exact:true});
    await expect(add).toBeDisabled();
    await page.getByRole('checkbox',{name:/^Pickles/}).check();
    await add.click();
    await page.getByRole('button',{name:'Hold ticket',exact:true}).click();
    await page.getByRole('button',{name:/Resume Fixture pita.*2[.]75/}).click();
    const tender=page.getByRole('region',{name:'Open ticket',exact:true});
    await expect(tender.getByText('1 × Fixture pita · Standard · $2.75',{exact:true})).toBeVisible();
    await expect(tender.getByText('Pickles $0.25',{exact:true})).toBeVisible();
    await page.getByLabel('Cash received').fill('3.00');
    await page.getByRole('button',{name:'Record cash',exact:true}).click();
    await expect(page.getByText('Change due $0.25',{exact:true})).toBeVisible();
    const paid=page.getByRole('article',{name:'Receipt',exact:true});
    const id=(await paid.getByText(/^Receipt [a-f0-9-]{36}$/i).innerText()).slice(8);
    const blind=page.getByRole('form',{name:'Blind cash count'});
    await blind.getByLabel('Counted cash').fill('12.75');
    await expect(page.getByText('Expected $12.75',{exact:true})).toHaveCount(0);
    await blind.getByRole('button',{name:'Close drawer',exact:true}).click();
    await expect(page.getByText('Expected $12.75',{exact:true})).toBeVisible();
    const stockBase=path+'/stock/ingredients';
    await write(stockBase+'/'+randomUUID(),{name:'Fixture independently countable wraps',unit:'each',lowStockAt:null});
    await page.getByText('Stock and recipes',{exact:true}).click();
    const stock=page.getByRole('region',{name:'Stock and recipes',exact:true});
    const usage=stock.getByRole('region',{name:'Cash sale ingredient usage',exact:true});
    await usage.getByRole('button',{name:'Ingredient exceptions',exact:true}).click();
    const exactException=usage.getByRole('listitem').filter({hasText:id});
    await expect(exactException).toHaveCount(1);
    const writeAttempts:string[]=[];
    const observe=(request:import('@playwright/test').Request)=>{
      const pathname=new URL(request.url()).pathname;
      if(pathname.startsWith(path+'/')&&request.method()!=='GET')writeAttempts.push(pathname);
    };
    page.on('request',observe);
    try{
      const [read]=await Promise.all([
        page.waitForResponse(response=>new URL(response.url()).pathname===stockBase&&response.request().method()==='GET'),
        exactException.getByRole('button',{name:'Review a physical spot count',exact:true}).click(),
      ]);
      expect(read.status()).toBe(200);
      const run=stock.getByRole('region',{name:'Physical count run',exact:true});
      await expect(stock.getByText('Physical count run',{exact:true})).toBeFocused();
      await expect(run.getByRole('status')).toContainText('No ingredients are preselected');
      await expect(run.getByRole('checkbox',{name:'Count Fixture independently countable wraps · each',exact:true})).not.toBeChecked();
      await expect(run.getByLabel('Private count reason')).toHaveValue('');
      await expect(run.getByRole('button',{name:'Start count run',exact:true})).toBeDisabled();
      expect(writeAttempts).toEqual([]);
    }finally{page.off('request',observe);}
  });
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
