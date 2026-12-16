import {expect,test,type Page} from '@playwright/test';
import {randomInt,randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {assertLocalBrowserTestEnvironment} from '../../../scripts/parity/lib/database.mjs';
import {signInToExactAppRoot} from './exact-host-sso';

const app='https://app.operatoros.net',slug='church-ops';
const workspace='/app/apps/'+slug,ops='/api/modules/'+slug+'/industry-operations';

async function signed(page:Page,tenant:string,path:string,method='GET',body?:unknown){
 expect(new URL(page.url()).origin).toBe(app);
 return page.evaluate(async({tenant,path,method,body})=>{
  const reply=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',
   headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  return {status:reply.status,data:await reply.json()};
 },{tenant,path,method,body});
}

test('Signed phone isolates Church readiness across campuses and records only the reviewed blocker',async({page,browser,context,request})=>{
 test.setTimeout(85_000);
 const {database,apiUrl,rootUrl}=assertLocalBrowserTestEnvironment(process.env,{requireExactHosts:true});
 const allowed=new Set([rootUrl,app,'https://auth.operatoros.net']);
 const pg=new Client({connectionString:database.url});
 const foreign=await browser.newContext({viewport:{width:390,height:844}});
 let promoted=false,moduleId:string|undefined;
 await pg.connect();
 try {
  const identity=await pg.query<{safe:boolean}>(
   "SELECT current_database()=$1 AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe",
   [new URL(database.url).pathname.slice(1)]);
  expect(identity.rows[0]?.safe).toBe(true);
  const emails=[0,1].map(()=>`church-readiness-${randomUUID()}@example.test`);
  const password='Synthetic-Readiness-2026!';
  const testOctet=randomInt(10,180);
  for(const [index,ctx] of [context,foreign].entries()){
   const ip=`10.89.31.${testOctet+index}`;
   await ctx.route('**/*',route=>allowed.has(new URL(route.request().url()).origin)?
    route.continue({headers:{...route.request().headers(),'x-forwarded-for':ip}}):route.abort());
   const registered=await request.post(apiUrl+'/v1/auth/register',{headers:{host:'auth.operatoros.net',
    'x-forwarded-host':'auth.operatoros.net','x-forwarded-proto':'https','x-forwarded-for':ip},
    data:{email:emails[index],password,name:'Synthetic Readiness Coordinator'}});
   expect(registered.status(),await registered.text()).toBe(202);
  }
  const {rows:users}=await pg.query<{id:string;email:string;current_tenant_id:string}>(
   'SELECT id,email,current_tenant_id FROM users WHERE email=ANY($1)',[emails]);
  expect(users).toHaveLength(2);
  const actors=emails.map(email=>users.find(row=>row.email===email)!);
  const {rows:modules}=await pg.query<{id:string;status:string}>(
   'SELECT id,status FROM modules WHERE slug=$1 AND archived_at IS NULL',[slug]);
  expect(modules).toHaveLength(1);
  moduleId=modules[0].id;
  if(modules[0].status==='coming_soon')promoted=(await pg.query(
   "UPDATE modules SET status='beta' WHERE id=$1 AND status='coming_soon'",[moduleId])).rowCount===1;
  for(const user of actors){
   await pg.query("INSERT INTO tenant_modules(tenant_id,module_id,status,source,allow_all_members) VALUES ($1,$2,'enabled','admin',false)",[user.current_tenant_id,moduleId]);
   await pg.query("INSERT INTO tenant_user_module_access(tenant_id,user_id,module_id,access_level) VALUES ($1,$2,$3,'manager')",[user.current_tenant_id,user.id,moduleId]);
  }
  const [coordinator,other]=actors,tenant=coordinator.current_tenant_id;
  expect(tenant).not.toBe(other.current_tenant_id);
  const outsider=await foreign.newPage();
  await page.setViewportSize({width:390,height:844});
  await signInToExactAppRoot(outsider,rootUrl,other.email,password);
  await signInToExactAppRoot(page,rootUrl,coordinator.email,password);
  const future=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10);
  const due=new Date(Date.now()-86_400_000).toISOString().slice(0,10);
  async function record(actor:Page,scope:string,kind:string,title:string,data:Record<string,unknown>){
   const response=await signed(actor,scope,ops,'POST',{kind,title,data});
   expect(response.status,JSON.stringify(response.data)).toBe(201);
   return response.data as {id:string;version:number};
  }
  const service=async(actor:Page,scope:string,location:string)=>record(actor,scope,'service','Synthetic service plan',{
   date:future,time:'09:00',location,handoff:'',
  });
  const blocker=async(actor:Page,scope:string,serviceId:string,title:string)=>record(actor,scope,'service_blocker',title,{
   due,serviceId,owner:'Setup team',detail:'Private synthetic checklist evidence',decision:'',
  });
  const north=await service(page,tenant,'North Campus'),south=await service(page,tenant,'South Campus');
  const remote=await service(outsider,other.current_tenant_id,'Foreign Campus');
  const untouched=await blocker(page,tenant,north.id,'Check northern access');
  const target=await blocker(page,tenant,south.id,'Check southern power');
  const foreignItem=await blocker(outsider,other.current_tenant_id,remote.id,'Foreign campus issue');
  const denied=await signed(outsider,tenant,ops);
  expect(denied.status).toBe(404);
  expect(denied.data).not.toHaveProperty('records');
  const readback=async()=> (await pg.query<{id:string;version:number;status:string;decision:string}>(
   "SELECT id,version,status,data->>'decision' AS decision FROM module_workflow_items WHERE id=ANY($1) ORDER BY id",
   [[target.id,untouched.id,foreignItem.id]])).rows;
  const original=await readback();
  expect(original).toHaveLength(3);
  const mutations:unknown[]=[];
  page.on('request',req=>{
   if(new URL(req.url()).pathname.startsWith(ops)&&req.method()!=='GET')mutations.push({path:new URL(req.url()).pathname,body:req.postDataJSON()});
  });
  await page.goto(app+workspace);
  await expect(page.getByRole('heading',{name:'Service Planning & Volunteer Coverage',exact:true})).toBeVisible();
  const selector=page.getByRole('combobox',{name:'Service location',exact:true});
  await selector.selectOption({label:'North Campus'},{timeout:7000});
  await page.getByText('Readiness blocker queue',{exact:true}).click();
  const queue=page.getByRole('region',{name:'Readiness blocker queue'});
  await expect(queue.getByRole('button',{name:/Check northern access.*North Campus/})).toBeVisible();
  await expect(queue.getByText('Private synthetic checklist evidence')).toHaveCount(0);
  await expect(queue.getByText('Foreign campus issue',{exact:false})).toHaveCount(0);
  const focus=queue.getByRole('button',{name:/Check southern power.*South Campus/});
  await focus.click();
  const desk=page.getByRole('region',{name:'Coverage and handoff'});
  const card=desk.getByRole('article',{name:'Check southern power',exact:true});
  await expect(card.getByRole('heading',{name:'Check southern power',exact:true})).toBeFocused();
  await expect(desk.getByRole('article',{name:'Check northern access',exact:true})).toHaveCount(0);
  expect(await readback()).toEqual(original);
  expect(mutations).toEqual([]);
  await card.getByRole('textbox',{name:'Decision note'}).fill('Verified the dedicated backup outlet.');
  await card.getByRole('button',{name:'Sign manager exception'}).click();
  await expect(card).toContainText('Manager exception signed');
  await expect(focus).toHaveCount(0);
  expect(mutations).toHaveLength(1);
  expect(mutations[0]).toMatchObject({path:ops+'/'+target.id,body:{expectedVersion:target.version,status:'exception'}});
  expect(await readback()).toEqual(original.map(row=>row.id===target.id?
   {...row,version:row.version+1,status:'exception',decision:'Verified the dedicated backup outlet.'}:row));
  await page.reload();
  await page.getByText('Readiness blocker queue',{exact:true}).click();
  await expect(queue.getByRole('button',{name:/Check northern access/})).toBeVisible();
  await expect(focus).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
 }finally{
  await foreign.close();
  try{if(promoted)await pg.query("UPDATE modules SET status='coming_soon' WHERE id=$1 AND status='beta'",[moduleId]);}
  finally{await pg.end();}
 }
});
