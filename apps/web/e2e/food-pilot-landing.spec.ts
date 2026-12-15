import { expect, test } from '@playwright/test';

for (const width of [390, 1440]) test(`Food Truck pilot has one honest public demo request at ${width}px`, async ({ page }) => {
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
  await expect(page.getByRole('link', { name: /buy now|checkout/i })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  expect(writes).toEqual([]);
});
