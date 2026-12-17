import {expect,test} from '@playwright/test';
import {establishParitySession,parityLoopbackOrigin} from './parity-auth';

test('PulseDesk mobile keeps workspace context and loading space stable',async({page})=>{
  await establishParitySession(page.request);
  await page.setViewportSize({width:390,height:844});
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/modules/pulsedesk/dashboard',async route=>{
    await held;
    await route.continue();
  });
  const origin=process.env.E2E_PRODUCTION_HOSTS==='1'?parityLoopbackOrigin():(process.env.E2E_WEB_URL??'http://127.0.0.1:5000');
  await page.goto(origin+'/app/apps/pulsedesk',{waitUntil:'domcontentloaded'});
  try {
    const loader=page.getByTestId('pulsedesk-service-desk-loading');
    await expect(loader).toBeVisible();
    expect((await loader.boundingBox())?.height).toBeGreaterThanOrEqual(170);
    const header=page.getByTestId('pulsedesk-ecosystem-header');
    const context=header.locator('details > summary').filter({hasText:'Organization:'});
    await expect(context).toContainText('Phase 21 Parity Tenant');
    const nav=header.getByRole('navigation',{name:'OperatorOS account'});
    const collapsed=await nav.boundingBox();
    expect(await nav.evaluate(node=>{
      const centers=Array.from(node.children).map(child=>{
        const rect=child.getBoundingClientRect();
        return rect.top+rect.height/2;
      });
      return Math.max(...centers)-Math.min(...centers);
    })).toBeLessThanOrEqual(1);
    await context.click();
    await expect(header.locator('details[open] > p')).toHaveText('Organization: Phase 21 Parity Tenant · Signed in as Phase 21 Parity');
    await context.click();
    await expect.poll(async()=>Math.round((await nav.boundingBox())?.y??-1)).toBe(Math.round(collapsed?.y??-2));
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  } finally { release(); }
  await expect(page.getByTestId('pulsedesk-workday-brief')).toBeVisible();
});
