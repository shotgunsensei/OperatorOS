import {expect,test,type Page,type Locator} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';
test.use({viewport:{width:1440,height:900},actionTimeout:12000});
const app='https://app.operatoros.net';
const auth='https://auth.operatoros.net';
const cases=[
  ['food-truck-ops','Food Truck Ops','Stop schedule','Plan a stop','Event name','Save planned stop'],
  ['consignment','Consignment','Stock queue','Add your first consignor','Name or business','Save consignor'],
  ['church-ops','Church Ops','Service Planning & Volunteer Coverage','Plan a service','Service name','Save service plan'],
  ['permit-warranty','Permit & Warranty','Project Control Desk','New project','Project name','Create project'],
  ['hoa-property-management','HOA & Small Property','Maintenance due queue','Add your first unit','Association or property name','Save unit'],
  ['pet-service-manager','Pet Service Manager','Visit agenda','Add household','Household name','Save household'],
] as const;

// Start from the current browser focus; never call focus() on the target.
async function tabTo(page:Page,target:Locator,label:string,limit=65){
  await expect(target,label).toBeAttached();
  const reached=()=>target.evaluate(node=>node===node.ownerDocument.activeElement);
  for(let n=0;n<limit&&!(await reached());n++)await page.keyboard.press('Tab');
  await expect(target,'Tab order must reach '+label+' without a pointer').toBeFocused({timeout:1000});
  expect(await target.evaluate(node=>node.matches(':focus-visible')),label+' must retain keyboard-visible focus').toBe(true);
}
test('Exact-host desktop Launchpad opens the six industry desks through one OperatorOS sign-in',async({page,context,request})=>{
  test.setTimeout(210_000);
  const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
  const email='six-workspaces-'+randomUUID()+'@example.test',password='Fixture-Desktop-Six-112!';
  const ip='10.78.99.112';
  const allowed=new Set([rootUrl,app,auth]);
  await context.route('**/*',route=>allowed.has(new URL(route.request().url()).origin)
    ? route.continue({headers:{...route.request().headers(),'x-forwarded-for':ip}}):route.abort());
  const registered=await request.post(apiUrl+'/v1/auth/register',{maxRedirects:0,headers:{host:'auth.operatoros.net',
    'x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':ip},data:{email,password,name:'Synthetic Six App Manager'}});
  expect(registered.status(),await registered.text()).toBe(202);
  const pg=new Client({connectionString:database.url});
  await pg.connect();
  const restored:string[]=[];
  try{
    const user=await pg.query<{id:string;current_tenant_id:string}>('SELECT id,current_tenant_id FROM users WHERE email=$1',[email]);
    expect(user.rows).toHaveLength(1);
    const actor=user.rows[0];
    for(const [slug] of cases){
      const found=await pg.query<{id:string;status:string}>('SELECT id,status FROM modules WHERE slug=$1 AND base_url=$2 AND archived_at IS NULL',[slug,'/app/apps/'+slug]);
      expect(found.rows,slug).toHaveLength(1);
      const module=found.rows[0];
      if(module.status==='coming_soon'){
        await pg.query("UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon'",[module.id]);restored.push(module.id);
      }
      await pg.query(`INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES($1,$2,'enabled','admin',false)
        ON CONFLICT(tenant_id,module_id) DO UPDATE SET status='enabled',source='admin',allow_all_members=false`,[actor.current_tenant_id,module.id]);
      await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES($1,$2,$3,'manager')",[actor.current_tenant_id,actor.id,module.id]);
    }
    let logins=0, industryWrites=0;
    context.on('request',req=>{
      const path=new URL(req.url()).pathname;
      if(req.method()==='POST'&&path==='/api/auth/login')logins++;
      if(!['GET','HEAD','OPTIONS'].includes(req.method())&&/\/industry-operations(?:\/|$)/.test(path))industryWrites++;
    });
    await page.goto(rootUrl+'/app');
    await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
    expect(new URL(page.url()).searchParams.get('code_challenge_method')).toBe('S256');
    await page.getByTestId('input-email').fill(email);
    await page.getByTestId('input-password').fill(password);
    // The callback page already uses the app origin, before it has a workspace session.
    // Do not leave it until the real PKCE exchange and its exact Launchpad redirect finish.
    const workspaceExchange=page.waitForResponse(response=>response.request().method()==='POST'
      && response.url()===app+'/api/sso/browser-exchange');
    await page.getByTestId('button-login').click();
    expect((await workspaceExchange).ok(),'Workspace browser exchange did not establish a session').toBe(true);
    await expect(page).toHaveURL(app+'/');
    await expect(page.getByRole('heading',{name:'Launchpad',exact:true})).toBeVisible();
    await expect(page.getByRole('region',{name:'Industry apps',exact:true})).toBeVisible();
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
      await page.setViewportSize(viewport);
      for(const [slug,label,heading,start,field,save] of cases){
        await test.step(viewport.width+'px '+slug,async()=>{
          await page.goto(app+'/app');
          const card=page.getByRole('region',{name:'Industry apps',exact:true}).getByRole('link',{name:label,exact:true});
          await expect(card,slug).toHaveAttribute('href','/app/apps/'+slug);
          await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),
            {message:'Launchpad should fit before opening '+slug}).toBeLessThanOrEqual(1);
          if(viewport.width===1440){
            await card.focus();
            await expect(card).toBeFocused();
            await page.keyboard.press('Enter');
          }else await card.click();
          await expect(page).toHaveURL(app+'/app/apps/'+slug);
          await expect(page.getByRole('heading',{name:heading,exact:true}),slug).toBeVisible();
          const header=page.getByTestId(slug+'-ecosystem-header');
          const details=header.locator('details').filter({has:page.locator('summary').getByText(/^Organization:/)});
          if(viewport.width===390){
            const summary=details.locator('summary');
            await expect(summary).toBeVisible();
            await expect(details.locator('p')).toBeHidden();
            const bounds=await summary.boundingBox();
            expect(bounds?.height??0).toBeGreaterThanOrEqual(44);
            const customers=header.getByRole('button',{name:'Shared customers',exact:true});
            await expect(customers).toHaveAttribute('aria-expanded','false');
            const customerBounds=await customers.boundingBox();
            expect(customerBounds?.height??0).toBeGreaterThanOrEqual(44);
            expect(Math.abs((bounds?.y??0)-(customerBounds?.y??0)),slug+' workspace toolbar uses one context row').toBeLessThan(4);
            if(slug==='food-truck-ops'){
              await summary.focus();
              await page.keyboard.press('Enter');
              await expect(details.locator('p')).toBeVisible();
              await expect(details.locator('p')).toContainText('Signed in as Synthetic Six App Manager');
              await page.keyboard.press('Enter');
              await expect(details.locator('p')).toBeHidden();
              await expect(summary).toBeFocused();
              await customers.focus();
              await page.keyboard.press('Enter');
              await expect(customers).toHaveAttribute('aria-expanded','true');
              await expect(header.getByRole('region',{name:'Shared customers',exact:true})).toBeVisible();
              await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
              await page.keyboard.press('Enter');
              await expect(customers).toHaveAttribute('aria-expanded','false');
              await expect(header.getByRole('region',{name:'Shared customers',exact:true})).toHaveCount(0);
              await expect(customers).toBeFocused();
            }
          } else {
            await expect(details).toBeHidden();
            await expect(header.getByText(/Signed in as Synthetic Six App Manager/).first()).toBeVisible();
          }
          const workspace=page.locator('main[data-industry="'+slug+'"]');
          const skip=workspace.getByRole('link',{name:'Skip to the work area',exact:true});
          await tabTo(page,skip,slug+' work area skip link');
          await page.keyboard.press('Enter');
          const desk=workspace.locator('#industry-desk');
          await expect(desk).toBeFocused();
          await expect(page).toHaveURL(app+'/app/apps/'+slug);
          const begin=desk.getByRole('button',{name:start,exact:true});
          await expect(begin).toBeEnabled();
          if(viewport.width===1440){
            await tabTo(page,begin,slug+' '+start);
            await page.keyboard.press('Enter');
          }else await begin.click();
          const firstField=desk.getByRole('textbox',{name:field,exact:true});
          if(slug==='food-truck-ops'&&viewport.width===390){
            const planning=desk.getByRole('form',{name:'Plan a stop',exact:true});
            const nameBounds=await firstField.boundingBox();
            const dateBounds=await planning.getByLabel('Service date',{exact:true}).boundingBox();
            const timeBounds=await planning.getByLabel('Local start time',{exact:true}).boundingBox();
            expect(nameBounds?.width??0).toBeGreaterThanOrEqual(280);
            expect(nameBounds?.height??0).toBeGreaterThanOrEqual(44);
            expect(Math.abs((dateBounds?.y??0)-(timeBounds?.y??0))).toBeLessThan(3);
            expect((timeBounds?.x??0)-(dateBounds?.x??0)).toBeGreaterThan(100);
          }
          if(slug==='consignment'){
            await expect(firstField).toBeFocused();
            await expect(firstField).toBeInViewport({ratio:1});
            if(viewport.width===390)expect((await firstField.boundingBox())?.height??0).toBeGreaterThanOrEqual(44);
          }
          if(viewport.width===1440){
            await tabTo(page,firstField,slug+' '+field);
            await page.keyboard.type('Synthetic setup preview');
          }else await firstField.fill('Synthetic setup preview');
          await expect(firstField).toHaveValue('Synthetic setup preview');
          await expect(desk.getByRole('button',{name:save,exact:true})).toBeVisible();
          await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),
            {message:'Open workflow should fit the viewport for '+slug}).toBeLessThanOrEqual(1);
          // Capture the first draft with only synthetic data, after the exact
          // signed workspace and its no-overflow check have succeeded.
          await page.screenshot({
            path:test.info().outputPath(`industry-first-draft-${slug}-${viewport.width}px.png`),
            animations:'disabled',
            caret:'hide',
          });
        });
      }
    }
    expect(logins).toBe(1);
    expect(industryWrites).toBe(0);
  }finally{
    try {if(restored.length)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=ANY($1) AND status='beta'",[restored]);}
    finally{await pg.end();}
  }
});
