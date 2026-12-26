import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page, type Request } from '@playwright/test';
import { establishParitySession } from './parity-auth';

const WEB = process.env.E2E_PRODUCTION_HOSTS === '1'
  ? 'https://127.0.0.1'
  : (process.env.E2E_WEB_URL ?? 'http://127.0.0.1:5000');
const contracts = JSON.parse(readFileSync(resolve(process.cwd(), '../../docs/parity/visual-contracts.json'), 'utf8'));

// OutCall's shell can expose named controls before its dynamically imported
// workspace and lazy overview art have even issued their static requests.
// A momentarily empty in-flight set is not proof that those assets settled.
async function waitForOutCallWorkspace(page: Page, timeout = 10_000) {
  const shell = page.getByTestId('outcall-module-shell');
  await expect(shell.getByRole('heading', { name: 'Readiness and safety' })).toBeVisible({ timeout });
  const hero = shell.locator('img[src="/app-brand/outcall-hero.webp"]');
  await expect(hero).toBeVisible({ timeout });
  await hero.scrollIntoViewIfNeeded({ timeout });
  await expect.poll(() => hero.evaluate(async (node: HTMLImageElement) => {
    if (!node.complete || node.naturalWidth === 0 || new URL(node.currentSrc).origin !== location.origin) return false;
    try { await node.decode(); return node.naturalWidth > 0; } catch { return false; }
  }), { message: 'OutCall overview artwork must load and decode locally before leaving the route', timeout }).toBe(true);
}

test('every module critical route has live controls and no page, console, network, placeholder, or HTTP failure', async ({ page }) => {
  test.setTimeout(240_000);
  await establishParitySession(page.request);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];
  const failedResponses: string[] = [];
  let advancingToNextContract = false;
  const testOrigin = new URL(WEB).origin;
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('pageerror', error => pageErrors.push(error.message));
  const staticInFlight = new Set<Request>();
  page.on('request', request => {
    if (['stylesheet', 'script', 'image', 'font'].includes(request.resourceType())) staticInFlight.add(request);
  });
  page.on('requestfinished', request => staticInFlight.delete(request));
  page.on('requestfailed', request => {
    staticInFlight.delete(request);
    const failure = request.failure()?.errorText ?? '';
    const url = new URL(request.url());
    // Next cancels speculative RSC prefetches when this contract immediately
    // advances to the next module. The user navigation and final document
    // response remain successful, so these client-side cancellations are not
    // transport failures.
    if (request.method() === 'GET' && failure === 'net::ERR_ABORTED' && url.searchParams.has('_rsc')) return;
    // Route workspaces cancel their own read-only initial fetches during
    // unmount. Ignore that cancellation only while this crawler is deliberately
    // replacing the document with the next contract; an abort at any other time
    // remains a release failure.
    if (
      advancingToNextContract
      && request.method() === 'GET'
      && failure === 'net::ERR_ABORTED'
      && url.origin === testOrigin
      && url.pathname.startsWith('/api/')
    ) return;
    failedRequests.push(`${request.method()} ${request.url()} ${failure}`);
  });
  page.on('response', response => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.request().method()} ${response.url()}`);
  });

  for (const contract of contracts.modules) {
    advancingToNextContract = true;
    // Load waits for document assets; hydrated or lazy assets can start later.
    const response = await page.goto(`${WEB}${contract.criticalRoute}`, { waitUntil: 'load' });
    advancingToNextContract = false;
    expect(response?.status(), contract.moduleSlug).toBeLessThan(400);
    await expect(page.locator('body')).toContainText(contract.moduleName);
    if (contract.moduleSlug === 'outcall') await waitForOutCallWorkspace(page);
    await expect(page.locator('body')).not.toContainText(/404|500|something went wrong|migration pending|coming soon|not implemented/i);
    const controls = await page.locator('a,button,input,select,textarea,[role="button"],[role="link"]').evaluateAll(elements => elements.map(element => {
      const html = element as HTMLElement;
      const anchor = element as HTMLAnchorElement;
      const style = getComputedStyle(html);
      const visible = style.display !== 'none' && style.visibility !== 'hidden' && html.getBoundingClientRect().width > 0 && html.getBoundingClientRect().height > 0;
      const labelledText = Array.from((element as HTMLInputElement).labels ?? [])
        .map(label => label.textContent?.trim() ?? '')
        .filter(Boolean)
        .join(' ');
      const name = html.getAttribute('aria-label') || html.getAttribute('title') || html.textContent?.trim() || labelledText || (element as HTMLInputElement).placeholder || '';
      return { tag: element.tagName, visible, name, href: anchor.href || null, disabled: (element as HTMLButtonElement).disabled || false };
    }));
    const visibleControls = controls.filter(control => control.visible && !control.disabled);
    expect(visibleControls.length, `${contract.moduleSlug} must expose a visible control`).toBeGreaterThan(0);
    expect(visibleControls.filter(control => !control.name), `${contract.moduleSlug} controls need accessible names`).toEqual([]);
    expect(visibleControls.filter(control => control.tag === 'A' && (!control.href || /#$|javascript:/i.test(control.href))), `${contract.moduleSlug} anchors need valid targets`).toEqual([]);
    // Do not manufacture errors by replacing a document while its assets load.
    // A genuine static failure remains recorded above, and a hung asset fails
    // this bounded wait. API polling and speculative RSC reads do not hold it.
    await expect.poll(() => [...staticInFlight].map(request => request.url()), {
      message: `${contract.moduleSlug} static requests must settle before the next route`,
      timeout: 10_000,
    }).toEqual([]);
  }
  expect(consoleErrors, 'browser console errors').toEqual([]);
  expect(pageErrors, 'browser page errors').toEqual([]);
  expect(failedRequests, 'failed browser network requests').toEqual([]);
  expect(failedResponses, 'HTTP 4xx/5xx browser responses').toEqual([]);
});
