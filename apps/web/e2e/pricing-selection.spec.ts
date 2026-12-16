import { expect, test } from '@playwright/test';

const WEB = process.env.E2E_WEB_BASE_URL ?? 'http://127.0.0.1:5000';

for (const width of [1440, 390]) test(`selected TradeFlowKit Stack survives account creation and sign-in handoffs at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 });
  await page.goto(`${WEB}/pricing?product=tradeflowkit&utm_source=pilot#build-stack`);
  const builder = page.locator('#build-stack');
  await builder.getByRole('button', { name: /^BrandForgeOS\s+Select/ }).click();
  await builder.getByRole('button', { name: /^SnapProofOS\s*\+/ }).click();
  await page.getByRole('button', { name: 'Add additional seat', exact: true }).click();
  await page.getByRole('button', { name: 'Add additional seat', exact: true }).click();
  await expect(page.getByTestId('stack-monthly-total')).toHaveText('$208/month');
  expect(new URL(page.url()).searchParams.get('utm_source')).toBe('pilot');

  const registerHref = await page.getByTestId('stack-create-account-cta').getAttribute('href');
  expect(registerHref).toBeTruthy();
  for (const id of ['pricing-create-account', 'pricing-free-apps-cta']) await expect(page.getByTestId(id)).toHaveAttribute('href', registerHref!);
  await page.getByTestId('stack-create-account-cta').click();
  await expect(page.getByRole('heading', { name: 'Create your OperatorOS account' })).toBeVisible();
  const authUrl = new URL(page.url());
  expect(authUrl.searchParams.get('mode')).toBe('register');
  const next = authUrl.searchParams.get('next')!;
  expect(next).toContain('product=tradeflowkit');
  expect(next).toContain('companion=brandforgeos');
  expect(next).toContain('additional=snapproofos');
  expect(next).toContain('seats=2');

  await page.goBack();
  await page.reload();
  await expect(page.getByTestId('additional-seat-count')).toHaveText('2');
  await expect(page.getByTestId('stack-monthly-total')).toHaveText('$208/month');
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Create your OperatorOS account' })).toBeVisible();

  // Exercise the existing auth return destination without creating an account or purchase.
  await page.goto(new URL(next, WEB).toString());
  await expect(builder.getByRole('button', { name: /^TradeFlowKit/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(builder.getByRole('button', { name: /^BrandForgeOS\s*\$0/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(builder.getByRole('button', { name: /^SnapProofOS\s*\+/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('additional-seat-count')).toHaveText('2');
  await expect(page.getByTestId('stack-monthly-total')).toHaveText('$208/month');
  await page.getByTestId('stack-checkout-cta').click();
  await expect(page.getByTestId('button-login')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('next')).toBe(next);
});

test('manipulated preferences stay local and obey the existing checkout seat limit', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const query = new URLSearchParams({
    product: '//outside.example', companion: 'outcall',
    additional: 'snapproofos,brandforgeos,brandforgeos,outcall',
    seats: '9007199254740991', next: 'https://outside.example', role: 'owner', price: '0',
  });
  await page.goto(`${WEB}/pricing?${query}#build-stack`);
  await expect(page.getByTestId('additional-seat-count')).toHaveText('0');
  await expect(page.getByTestId('stack-monthly-total')).toHaveText('$178/month');
  const href = await page.getByTestId('stack-create-account-cta').getAttribute('href');
  expect(new URL(href!, WEB).searchParams.get('next')).toBe('/pricing?product=tradeflowkit&additional=brandforgeos#build-stack');
  for (const seats of ['10001', '2147483642']) {
    await page.goto(`${WEB}/pricing?seats=${seats}#build-stack`);
    await expect(page.getByTestId('additional-seat-count')).toHaveText('0');
    await expect(page.getByTestId('stack-monthly-total')).toHaveText('$149/month');
    const correctedHref = await page.getByTestId('stack-create-account-cta').getAttribute('href');
    expect(new URL(correctedHref!, WEB).searchParams.get('next')).toBe('/pricing?product=tradeflowkit#build-stack');
  }
  await page.goto(`${WEB}/pricing?seats=10000#build-stack`);
  await expect(page.getByTestId('additional-seat-count')).toHaveText('10000');
  await expect(page.getByRole('button', { name: 'Add additional seat', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Remove additional seat', exact: true }).click();
  await expect(page.getByTestId('additional-seat-count')).toHaveText('9999');
  await expect(page.getByRole('button', { name: 'Add additional seat', exact: true })).toBeEnabled();
  expect(errors).toEqual([]);
});

for (const [width, path] of [[1440, '/'], [390, '/pricing?utm_source=pilot&next=https%3A%2F%2Foutside.example']] as const) {
  test(`the public footer links directly to the Chrome extension site at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const expected = 'https://newtab.operatoros.net/';
    // Keep the browser proof deterministic and off the public extension service.
    await page.route(expected, route => route.fulfill({
      status: 200, contentType: 'text/html', body: '<h1>OperatorOS New Tab</h1>',
    }));
    await page.goto(WEB + path);
    const footer = page.getByTestId('marketing-footer');
    const link = footer.getByTestId('footer-column-product').getByRole('link', { name: 'Chrome New Tab Extension', exact: true });
    await expect(link).toHaveAttribute('href', expected);
    await link.focus();
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(expected);
    await expect(page.getByRole('heading', { name: 'OperatorOS New Tab' })).toBeVisible();
  });
}
