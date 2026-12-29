import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const origin='http://127.0.0.1:47841';
const root='/api/modules/hoa-property-management/board-minutes';
const tenantId=randomUUID();


async function installBundle(context:BrowserContext, fixture:(request:{
  path:string;method:string;headers:Record<string,string>;body:unknown;
})=>{status:number;body?:unknown;abort?:boolean}) {
  const app=await build({stdin:{
    resolveDir:resolve(import.meta.dirname,'../src/components/industry'),
    contents:`import { createRoot } from 'react-dom/client';
      import PropertyBoardMinutes from './PropertyBoardMinutes';
      createRoot(document.getElementById('root')!).render(<PropertyBoardMinutes tenantId={${JSON.stringify(tenantId)}}/>);`,
    loader:'tsx',
  },tsconfig:resolve(import.meta.dirname,'../tsconfig.json'),define:{'process.env.NODE_ENV':'"production"','process.env':'{}'},
    bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',outdir:resolve(import.meta.dirname,'.virtual-hoa')});
  const javascript=app.outputFiles.find(file=>file.path.endsWith('.js'));
  const stylesheet=app.outputFiles.find(file=>file.path.endsWith('.css'));
  if(!javascript)throw new Error('Portal browser fixture bundle missing');
  await context.addInitScript(value=>{localStorage.setItem('activeTenantId',value);},tenantId);
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/portal')return route.fulfill({contentType:'text/html',body:
      '<!doctype html><html lang="en"><head><title>Private property portal</title><link rel="stylesheet" href="/portal.css"></head><body><div id="root"></div><script src="/portal.js"></script></body></html>'});
    if(url.pathname==='/portal.js')return route.fulfill({contentType:'application/javascript',body:javascript.text});
    if(url.pathname==='/portal.css')return route.fulfill({contentType:'text/css',body:stylesheet?.text??''});
    if(url.pathname!==root&&!url.pathname.startsWith(root+'/'))return route.fulfill({status:404});
    const body=req.postData()?req.postDataJSON():null;
    const result=fixture({path:url.pathname.slice(root.length),method:req.method(),headers:req.headers(),body});
    if(result.abort)return route.abort('failed');
    return route.fulfill({status:result.status,json:result.body??{},headers:{'cache-control':'no-store'}});
  });
}

async function openFixture(page:Page) {
  const errors:string[]=[];
  let access=false;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('response',response=>{if(response.url()===origin+root+'/action-owners')access=true;});
  await page.goto(origin+'/portal');
  await expect.poll(()=>access||errors.length>0,{message:'Ownership fixture never fetched access or surfaced a runtime error'}).toBe(true);
  expect(errors,'Preventive fixture runtime errors').toEqual([]);
}

test('390px board desk records an accountable action and independently signs exact minutes',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const owner={id:randomUUID(),name:'Synthetic Board Officer'};
  let state:Record<string,unknown>|null=null;
  let independent=false;
  let signatures=0;
  const signWrites:unknown[]=[];
  await installBundle(context,({path,method,body,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path==='/action-owners')return {status:200,body:{owners:[owner]}};
    if(path==='')return {status:200,body:{meetings:state?[{id:state.meetingId,meetingOn:state.meetingOn,title:state.title}]:[]}};
    if(method==='PUT'&&path.includes('/drafts/')){
      const draft=body as {meetingOn:string;title:string;items:Array<Record<string,unknown>>};
      expect(draft).toMatchObject({title:'Synthetic board session',meetingOn:'2026-12-12',expectedRevision:null,correctionReason:null,
        items:[{topic:'Exterior maintenance',minutes:'Discussed the synthetic fixture action.',decision:'recorded',
          action:{ownerId:owner.id,description:'Prepare an exterior maintenance scope.',dueOn:'2026-12-20'}}]});
      const [,meetingId,,draftId]=path.split('/');
      state={meetingId,draftId,revision:1,signedAt:null,digest:'a'.repeat(64),supersedesRevision:null,correctionReason:null,
        meetingOn:draft.meetingOn,title:draft.title,items:draft.items};
      return {status:201,body:state};
    }
    if(method==='PUT'&&path.endsWith('/sign')&&state){
      expect(independent).toBe(true);
      expect(body).toEqual({digest:state.digest,historicalRecordConfirmed:true});
      signWrites.push({path,body});
      if(!state.signedAt) {
        signatures++;
        state={...state,signedAt:'2026-12-13T04:30:00.000Z'};
        return {status:200,body:{...state,digest:'b'.repeat(64)}};
      }
      return {status:200,body:state};
    }
    if(method==='GET'&&state&&path==='/'+state.meetingId){
      return {status:200,body:{current:state,canSign:independent&&!state.signedAt,history:[{revision:1,signedAt:state.signedAt,supersedesRevision:null}]}};
    }
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('button',{name:'Create meeting draft',exact:true}).click();
  await page.getByLabel('Meeting title',{exact:true}).fill('Synthetic board session');
  await page.getByLabel('Meeting date',{exact:true}).fill('2026-12-12');
  await page.getByRole('button',{name:'Add agenda item',exact:true}).click();
  await page.getByLabel('Agenda topic',{exact:true}).fill('Exterior maintenance');
  await page.getByLabel('Minutes',{exact:true}).fill('Discussed the synthetic fixture action.');
  await page.getByRole('combobox',{name:'Recorded outcome',exact:true}).selectOption('recorded');
  await page.getByRole('checkbox',{name:'Add an assigned action',exact:true}).check();
  await page.getByRole('combobox',{name:'Assigned officer',exact:true}).selectOption(owner.id);
  await page.getByLabel('Action description',{exact:true}).fill('Prepare an exterior maintenance scope.');
  await page.getByLabel('Action due date',{exact:true}).fill('2026-12-20');
  await page.getByRole('button',{name:'Save frozen draft',exact:true}).click();
  await expect(page.getByText('A different eligible manager must sign this draft.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Sign this exact version',exact:true})).toHaveCount(0);
  independent=true;
  await page.reload();
  await page.getByRole('combobox',{name:'Open a meeting',exact:true}).selectOption({label:'2026-12-12 · Synthetic board session'});
  await expect(page.getByRole('region',{name:'Current minutes'})).toContainText('Synthetic Board Officer');
  await page.getByRole('checkbox',{name:/I independently reviewed/}).check();
  await page.getByRole('button',{name:'Sign this exact version',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Could not confirm the operation.',{timeout:3500});
  await expect(page.getByRole('region',{name:'Current minutes'})).toContainText('Draft minutes');
  await expect(page.getByText('Minutes signed. Prior versions are preserved.',{exact:true})).toHaveCount(0);
  expect(signWrites).toHaveLength(1);
  await page.getByRole('button',{name:'Retry the same sign-off',exact:true}).click();
  await expect(page.getByRole('region',{name:'Current minutes'})).toContainText('Signed minutes');
  expect(signWrites).toHaveLength(2);
  expect(signWrites[1]).toEqual(signWrites[0]);
  await expect(page.getByRole('button',{name:'Draft a correction',exact:true})).toBeVisible();
  expect(signatures).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('390px manager starts an independent agenda from selected currently signed deferred topics',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  const meetingId=randomUUID(),ownerId=randomUUID(),selectedId=randomUUID();
  const old={meetingId,draftId:randomUUID(),revision:1,signedAt:'2026-12-13T04:30:00.000Z',digest:'a'.repeat(64),
    meetingOn:'2026-12-12',title:'Earlier synthetic session',supersedesRevision:null,correctionReason:null,
    items:[{id:selectedId,topic:'Deferred roof review',minutes:'Prior private notes',decision:'deferred',
      action:{ownerId,description:'Prior officer task',dueOn:'2026-12-20'}},
      {id:randomUUID(),topic:'Deferred paint review',minutes:null,decision:'deferred',action:null},
      {id:randomUUID(),topic:'Completed topic',minutes:null,decision:'recorded',action:null}]};
  let stale=false,reads=0,writes=0;
  let saved:Record<string,unknown>|null=null;
  await installBundle(context,({path,method,body,headers})=>{
    expect(headers['x-tenant-id']).toBe(tenantId);
    if(path==='/action-owners')return {status:200,body:{owners:[{id:ownerId,name:'Synthetic officer'}]}};
    if(path==='')return {status:200,body:{meetings:[{id:meetingId,meetingOn:old.meetingOn,title:old.title}]}};
    if(method==='GET'&&path==='/'+meetingId){
      reads++;
      return {status:200,body:{current:stale?{...old,revision:2,digest:'b'.repeat(64)}:old,canSign:false,history:[]}};
    }
    if(method==='PUT'&&path.includes('/drafts/')){
      writes++;
      const [,newId,,draftId]=path.split('/');
      expect(newId).not.toBe(meetingId);
      const draft=body as {items:Array<Record<string,unknown>>};
      expect(draft).toMatchObject({title:'Next synthetic session',meetingOn:'2026-12-22',expectedRevision:null,correctionReason:null,
        items:[{topic:'Deferred roof review',minutes:null,decision:'none',action:null}]});
      expect(draft.items).toHaveLength(1);
      expect(draft.items[0]?.id).not.toBe(selectedId);
      saved={...draft,meetingId:newId,draftId,revision:1,digest:'c'.repeat(64),signedAt:null,supersedesRevision:null};
      return {status:201,body:saved};
    }
    if(method==='GET'&&saved&&path==='/'+saved.meetingId)return {status:200,body:{current:saved,canSign:false,history:[]}};
    return {status:404};
  });
  await openFixture(page);
  await page.getByRole('combobox',{name:'Open a meeting',exact:true}).selectOption(meetingId);
  await page.getByRole('checkbox',{name:'Deferred roof review',exact:true}).check();
  stale=true;
  await page.getByRole('button',{name:'Start separate agenda with selected topics'}).click();
  await expect(page.getByRole('alert')).toContainText('This version changed');
  await expect(page.getByLabel('Meeting title',{exact:true})).toHaveCount(0);
  expect(writes).toBe(0);
  stale=false;
  await page.getByRole('button',{name:'Reload current meeting'}).click();
  await page.getByRole('checkbox',{name:'Deferred roof review',exact:true}).check();
  await page.getByRole('button',{name:'Start separate agenda with selected topics'}).click();
  await expect(page.getByLabel('Agenda topic',{exact:true})).toHaveValue('Deferred roof review');
  await expect(page.getByLabel('Minutes',{exact:true})).toHaveValue('');
  await expect(page.getByRole('combobox',{name:'Recorded outcome',exact:true})).toHaveValue('none');
  await expect(page.getByRole('checkbox',{name:'Add an assigned action'})).not.toBeChecked();
  await expect(page.getByLabel('Meeting date',{exact:true})).toHaveValue('');
  expect(reads).toBe(4);expect(writes).toBe(0);
  await page.getByLabel('Meeting title',{exact:true}).fill('Next synthetic session');
  await page.getByLabel('Meeting date',{exact:true}).fill('2026-12-22');
  await page.getByRole('button',{name:'Save frozen draft',exact:true}).click();
  await expect(page.getByRole('region',{name:'Current minutes'})).toContainText('Draft minutes');
  expect(writes).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});
