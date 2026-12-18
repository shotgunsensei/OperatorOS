import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { resolve } from 'node:path';

let compiled: Awaited<ReturnType<typeof build>>;

test.beforeAll(async () => {
  const web = resolve(import.meta.dirname, '..');
  compiled = await build({
    stdin: { contents: `import {createRoot} from 'react-dom/client';
      import { CallCommandRehearsal, OutCallRehearsal } from './src/components/module-shells/VoiceRehearsal';
      createRoot(document.getElementById('root')).render(<><CallCommandRehearsal /><OutCallRehearsal nextAction={{href:'/verification',label:'Verify my mobile'}} canWrite /><OutCallRehearsal nextAction={{href:'/schedules',label:'Open verified-self call setup'}} canWrite /><OutCallRehearsal nextAction={{href:'/verification',label:'Verify my mobile'}} canWrite={false} /></>);`,
      resolveDir: web, loader: 'tsx' },
    bundle: true, write: false, outfile: 'voice.js', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"test"' },
    plugins: [{ name: 'static-next-links', setup(plugin) {
      plugin.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'stub' }));
      plugin.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default ({children,prefetch,...props}) => <a {...props}>{children}</a>', loader: 'jsx', resolveDir: web }));
    } }],
  });
});

test('voice rehearsal works at phone width without calling, messaging or writing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests: string[] = [];
  page.on('request', request => requests.push(request.url()));
  await page.route('**/*', route => route.request().url() === 'http://localhost:55497/' ? route.fulfill({ body: '<html></html>', contentType: 'text/html' }) : route.abort());
  await page.goto('http://localhost:55497/'); requests.length = 0;
  await page.setContent('<main id="root" style="max-width:100%;color:white;background:#14161d"></main>');
  await page.addStyleTag({ content: compiled.outputFiles!.find(file => file.path.endsWith('.css'))!.text });
  await page.addScriptTag({ content: compiled.outputFiles!.find(file => file.path.endsWith('.js'))!.text });
  await page.getByRole('button', { name: 'After-hours answering' }).click();
  await expect(page.getByText('Closed hours', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Play sample scenario' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Sample transcript shown' })).toBeVisible();
  await expect(page.getByText('Can I still reach the office?', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Take a message' }).click();
  await expect(page.getByText('Can I still reach the office?', { exact: false })).toBeHidden();
  const outcall = page.getByRole('region', { name: 'Rehearse a private callback' });
  const unverified = outcall.nth(0);
  await unverified.getByLabel('Neutral message').selectOption('reminder');
  await expect(unverified.getByText('This is your scheduled reminder.')).toBeVisible();
  await unverified.getByRole('button', { name: 'Simulate ring' }).click();
  await expect(unverified.getByRole('status').filter({ hasText: 'Simulated incoming ring' })).toBeVisible();
  await unverified.getByRole('button', { name: 'Answer rehearsal' }).click();
  await expect(unverified.getByRole('status').filter({ hasText: 'Rehearsal answered' })).toBeVisible();
  await unverified.getByRole('button', { name: 'Cancel rehearsal' }).click();
  await expect(unverified.getByRole('status').filter({ hasText: 'Rehearsal canceled' })).toBeVisible();
  await expect(unverified.getByRole('link', { name: 'Verify my mobile' })).toHaveAttribute('href', '/verification');
  await expect(outcall.nth(1).getByRole('link', { name: 'Open verified-self call setup' })).toHaveAttribute('href', '/schedules');
  await expect(outcall.nth(2).getByRole('link')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => [localStorage.length,sessionStorage.length])).toEqual([0,0]);
  expect(requests).toEqual([]);
});

test('CallCommand optional two-step guide has no network before opening and works by keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const mediaRequests: string[] = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === 'http://localhost:55497' && url.pathname === '/') {
      return route.fulfill({ body: '<html></html>', contentType: 'text/html' });
    }
    if (url.origin === 'http://localhost:55497' && url.pathname.startsWith('/media/operatoros/workflows/callcommand/')) {
      mediaRequests.push(url.pathname);
      return route.fulfill({ path: resolve(import.meta.dirname, '..', 'public', url.pathname.slice(1)), contentType: 'image/webp' });
    }
    return route.abort();
  });
  await page.goto('http://localhost:55497/');
  await page.setContent('<main id="root" style="max-width:100%;color:white;background:#14161d;font:16px system-ui"></main>');
  await page.addStyleTag({ content: compiled.outputFiles!.find(file => file.path.endsWith('.css'))!.text });
  await page.addScriptTag({ content: compiled.outputFiles!.find(file => file.path.endsWith('.js'))!.text });
  const guide = page.locator('details').filter({ hasText: 'Show me the rehearsal' });
  const toggle = guide.locator('summary');
  await expect(toggle).toBeVisible({ timeout: 2500 });
  await expect(guide).toHaveJSProperty('open', false);
  await expect(guide.locator('img')).toHaveCount(0);
  expect(mediaRequests).toEqual([]);
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(guide).toHaveJSProperty('open', true);
  await expect(guide.getByText('Synthetic example only')).toBeVisible();
  await expect(guide.getByText('Select After-hours answering', { exact: false })).toBeVisible();
  await expect(guide.getByText('Select Play sample scenario', { exact: false })).toBeVisible();
  await expect.poll(() => guide.locator('img').evaluateAll(images => images.filter(img => (img as HTMLImageElement).naturalWidth > 0).length)).toBe(2);
  expect(mediaRequests.sort()).toEqual(['/media/operatoros/workflows/callcommand/choose-scenario.webp', '/media/operatoros/workflows/callcommand/read-transcript.webp']);
  await page.keyboard.press('Space');
  await expect(guide).toHaveJSProperty('open', false);
  await expect(toggle).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('OutCall guide waits for keyboard opening and uses only its own media', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const mediaRequests: string[] = [];
  const origin = 'http://localhost:55497';
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname === '/') {
      return route.fulfill({ body: '<html></html>', contentType: 'text/html' });
    }
    if (url.origin === origin && /^\/media\/operatoros\/workflows\/(callcommand|outcall)\/[\w-]+\.webp$/.test(url.pathname)) {
      mediaRequests.push(url.pathname);
      return route.fulfill({ path: resolve(import.meta.dirname, '..', 'public', url.pathname.slice(1)), contentType: 'image/webp' });
    }
    return route.abort();
  });
  await page.goto(origin);
  await page.setContent('<main id="root" style="max-width:100%;color:white;background:#14161d;font:16px system-ui"></main>');
  await page.addStyleTag({ content: compiled.outputFiles!.find(file => file.path.endsWith('.css'))!.text });
  await page.addScriptTag({ content: compiled.outputFiles!.find(file => file.path.endsWith('.js'))!.text });

  const callcommand = page.getByRole('region', { name: 'Rehearse your first call' });
  const outcall = page.getByRole('region', { name: 'Rehearse a private callback' }).first();
  const guide = outcall.locator('details').filter({ hasText: 'Show me the callback rehearsal' });
  const summary = guide.locator('summary');
  await expect(summary).toBeVisible({ timeout: 2500 });
  await expect(guide).toHaveJSProperty('open', false);
  await expect(page.locator('img')).toHaveCount(0);
  expect(mediaRequests).toEqual([]);

  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(guide).toHaveJSProperty('open', true);
  await expect(guide.getByText('Synthetic example only.', { exact: false })).toBeVisible();
  await expect(guide.getByText('Select Simulate ring', { exact: false })).toBeVisible();
  await expect(guide.getByText('Verify my mobile', { exact: false })).toBeVisible();
  await expect.poll(() => guide.locator('img').evaluateAll(images => images.filter(img => (img as HTMLImageElement).naturalWidth > 0).length)).toBe(2);
  expect(mediaRequests.sort()).toEqual(['/media/operatoros/workflows/outcall/end-rehearsal.webp', '/media/operatoros/workflows/outcall/simulated-ring.webp']);
  await expect(callcommand.locator('img')).toHaveCount(0);

  await page.keyboard.press('Space');
  await expect(guide).toHaveJSProperty('open', false);
  await expect(summary).toBeFocused();
  await expect(outcall.locator('img')).toHaveCount(0);
  await callcommand.locator('summary').click();
  await expect(callcommand.locator('img')).toHaveCount(2);
  await expect(outcall.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
});
