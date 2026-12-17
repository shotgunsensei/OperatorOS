import { expect, test } from '@playwright/test';

for (const width of [390, 1440]) test(`Food Truck pilot has one honest public demo request at ${width}px`, async ({ page }) => {
  const clipboardDenied = width === 390;
  await page.addInitScript(deny => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => {
      if (deny) throw new Error('Clipboard denied for this test');
      document.documentElement.dataset.fixtureClipboard = value;
    } } });
  }, clipboardDenied);
  await page.setViewportSize({ width, height: 1000 });
  const origin = 'https://operatoros.net';
  const path = '/pilots/food-truck?utm_source=pilot-preview';
  const writes: string[] = [];
  page.on('request', req => { if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method())) writes.push(req.method()); });
  const response = await page.goto(origin + path);
  expect(response?.status()).toBe(200);
  await expect(page).toHaveURL(origin + path);
  await expect(page.getByRole('heading', { level: 1, name: 'From the first order to the drawer close.' })).toBeVisible();
  const cta = page.getByRole('link', { name: 'Email to request a demo', exact: true });
  await expect(cta).toHaveCount(1);
  await expect(cta).toBeVisible();
  const destination = new URL((await cta.getAttribute('href'))!);
  expect(destination.protocol).toBe('mailto:');
  expect(destination.pathname).toBe('john@shotgunninjas.com');
  expect(destination.searchParams.get('subject')).toBe('Food Truck Ops pilot demo');
  expect(destination.searchParams.get('body')).toContain('Truck or business name:');
  expect(destination.searchParams.get('body')).not.toContain('pilot-preview');
  await expect(page.getByText('No account or payment required for the demo.')).toBeVisible();
  await expect(page.getByText('If no email draft opens', { exact: false })).toBeVisible();
  const manual = page.getByRole('group', { name: 'Manual demo email', exact: true });
  await expect(manual).toBeVisible();
  await expect(manual.getByText(destination.pathname, { exact: true })).toBeVisible();
  await expect(manual.getByText(destination.searchParams.get('subject')!, { exact: true })).toBeVisible();
  await expect(manual.getByRole('link')).toHaveCount(0);
  await manual.getByRole('button', { name: 'Copy email template' }).click({ timeout: 4000 });
  const expected = `To: ${destination.pathname}\nSubject: ${destination.searchParams.get('subject')}\n\n${destination.searchParams.get('body')}`;
  if (clipboardDenied) {
    const fallback = manual.getByRole('textbox', { name: 'Demo request email template' });
    await expect(fallback).toHaveValue(expected);
    await expect(fallback).toBeFocused();
    expect(await fallback.evaluate((field: HTMLTextAreaElement) => field.selectionEnd - field.selectionStart)).toBe(expected.length);
    await expect(manual.getByRole('status')).toContainText('Copy the selected template');
  } else {
    expect(await page.locator('html').getAttribute('data-fixture-clipboard')).toBe(expected);
    await expect(manual.getByRole('status')).toContainText('Copied. Paste it into your email and send it when ready.');
  }
  await expect(page.getByRole('link', { name: /buy now|checkout/i })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  expect(writes).toEqual([]);
});
