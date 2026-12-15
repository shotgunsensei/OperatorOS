import {expect,test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';
test.use({viewport:{width:1440,height:900},actionTimeout:12000});
const app='https://app.operatoros.net';
const auth='https://auth.operatoros.net';
const cases=[
  ['food-truck-ops','Food Truck Ops','Stop schedule'],['consignment','Consignment','Stock queue'],
  ['church-ops','Church Ops','Service Planning & Volunteer Coverage'],['permit-warranty','Permit & Warranty','Project Control Desk'],
  ['hoa-property-management','HOA & Small Property','Maintenance due queue'],['pet-service-manager','Pet Service Manager','Visit agenda'],
] as const;
test('Exact-host desktop Launchpad opens the six industry desks through one OperatorOS sign-in',async({page,context,request})=>{
  test.setTimeout(120_000);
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
    let logins=0;
    context.on('request',req=>{if(req.method()==='POST'&&new URL(req.url()).pathname==='/api/auth/login')logins++;});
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
      for(const [slug,label,heading] of cases){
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
          await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),
            {message:'Native industry desk should fit after opening '+slug}).toBeLessThanOrEqual(1);
        });
      }
    }
    expect(logins).toBe(1);
  }finally{
    try {if(restored.length)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=ANY($1) AND status='beta'",[restored]);}
    finally{await pg.end();}
  }
});
