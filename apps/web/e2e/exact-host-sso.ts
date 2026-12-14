import { expect, type Page } from '@playwright/test';

const app = 'https://app.operatoros.net';

/** Sign a real synthetic actor in from the public /app entry. */
export async function signInToExactAppRoot(page: Page, root: string, email: string, password: string) {
  await page.goto(root + '/app');
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  expect(new URL(page.url()).searchParams.get('code_challenge_method')).toBe('S256');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  const [exchange] = await Promise.all([
    page.waitForResponse(response => response.url() === app + '/api/sso/browser-exchange' &&
      response.request().method() === 'POST'),
    page.getByTestId('button-login').click(),
  ]);
  expect(exchange.status(), 'Real browser PKCE exchange').toBe(200);
  // A cookie and a scrubbed code can both be observed while /sso is still
  // about to redirect. Do not let a caller navigate until that redirect lands.
  await page.waitForURL(app + '/', { waitUntil: 'domcontentloaded' });
  await expect.poll(async () => (await page.context().cookies(app)).find(cookie =>
    cookie.name === 'operatoros_session')).toMatchObject({
    domain: 'app.operatoros.net', secure: true, httpOnly: true, sameSite: 'Lax',
  });
  const identity = await page.evaluate(async () => {
    const response = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
    return { status: response.status, user: (await response.json()).user };
  });
  expect(identity).toMatchObject({ status: 200, user: { email } });
}
