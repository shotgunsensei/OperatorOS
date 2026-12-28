import { expect, test } from '@playwright/test';

const lanes = [
  ['trades', 'tradeflowkit', 'TradeFlowKit'],
  ['msps', 'techdeck', 'TechDeck'],
  ['healthcare-legal', 'pulsedesk', 'PulseDesk'],
] as const;
const legacyOffer = /\$149|\$99|\$15\b|\$29\b|5 team seats|five seats|monthly application stack|one eligible companion|choose the eligible companion|choose your companion|extra seats|extra eligible companions/i;
const notice = 'New-plan checkout is not open to the public.';

for (const width of [1440, 390]) test(`v2 flagship offer and destination agree at ${width}px`, async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
  for (const [slug, key, product] of lanes) {
    await page.goto(`/for/${slug}?utm_source=sales-kit&utm_campaign=pricing-parity`);
    const lane = page.getByTestId(`audience-page-${slug}`);
    await expect(lane).toBeVisible();
    const panel = lane.getByTestId('lane-price-panel');
    await expect(panel.getByText(notice, { exact: true })).toBeVisible();
    await expect(panel).toContainText('Independently sold tools are not included');
    await expect(lane).not.toContainText(legacyOffer);
    for (const summary of await lane.locator('summary').all()) await summary.click();
    await expect(lane).not.toContainText(legacyOffer);
    const jsonLd = await page.locator('main script[type="application/ld+json"]').textContent();
    expect(JSON.parse(jsonLd!)).toMatchObject({ '@type': 'FAQPage' });
    expect(jsonLd).not.toMatch(legacyOffer);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    const inquiry = `mailto:john@shotgunninjas.com?subject=${encodeURIComponent(`OperatorOS ${product} inquiry`)}`;
    await expect(lane.getByTestId('lane-inquiry-cta')).toHaveAttribute('href', inquiry);
    const cta = lane.getByTestId('lane-pricing-cta');
    await expect(cta).toHaveText(/Review OperatorOS plans/);
    const target = new URL((await cta.getAttribute('href'))!, page.url());
    expect(target.pathname).toBe('/pricing');
    expect(target.searchParams.get('product')).toBe(key);
    expect(target.searchParams.get('utm_campaign')).toBe('pricing-parity');
    expect(target.hash).toBe('#build-stack');
    await cta.click();

    await expect(page).toHaveURL(target.href);
    await expect(page.getByRole('heading', { name: 'Included OperatorOS apps. Pick the seats you need.' })).toBeVisible();
    await expect(page.getByText(notice, { exact: true })).toBeVisible();
    await expect(page.locator('main')).toContainText('Independently sold tools are not included');
    await expect(page.locator('main')).not.toContainText(legacyOffer);
    await expect(page.getByTestId('stack-checkout-cta')).toHaveCount(0);
    await expect(page.getByTestId('public-inquiry-cta')).toHaveAttribute('href', inquiry);
    await expect(page.getByTestId('public-inquiry-cta')).toHaveText('Email about ' + product);
    const footerSignIn = page.getByTestId('marketing-footer').getByRole('link', { name: 'Sign in', exact: true });
    const signIn = new URL((await footerSignIn.getAttribute('href'))!, page.url());
    expect(new URL(signIn.searchParams.get('next')!, page.url()).searchParams.get('product')).toBe(key);
    expect(new URL(signIn.searchParams.get('next')!, page.url()).searchParams.get('utm_campaign')).toBe('pricing-parity');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});
