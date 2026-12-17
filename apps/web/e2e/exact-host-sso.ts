import { expect, type Page, type Response } from '@playwright/test';

const app = 'https://app.operatoros.net';
const loginUrl = 'https://auth.operatoros.net/api/auth/login';

/** Sign a real synthetic actor in from the public /app entry. */
export async function signInToExactAppRoot(page: Page, root: string, email: string, password: string) {
  await page.goto(root + '/app');
  await expect(page).toHaveURL(/^https:\/\/auth\.operatoros\.net\/login\?/);
  expect(new URL(page.url()).searchParams.get('code_challenge_method')).toBe('S256');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(password);
  const isExchange = (response: Response) => response.url() === app + '/api/sso/browser-exchange' &&
    response.request().method() === 'POST';
  let completedExchange: Response | undefined;
  const captureExchange = (response: Response) => { if (isExchange(response)) completedExchange = response; };
  // Listen before submitting so a fast exchange cannot race the login-status check.
  page.on('response', captureExchange);
  try {
    const [login] = await Promise.all([
      page.waitForResponse(response => response.url() === loginUrl && response.request().method() === 'POST'),
      page.getByTestId('button-login').click(),
    ]);
    expect(login.status(), 'Real browser login before PKCE exchange').toBe(200);
    const exchange = completedExchange ?? await page.waitForResponse(isExchange);
    expect(exchange.status(), 'Real browser PKCE exchange').toBe(200);
  } finally {
    page.off('response', captureExchange);
  }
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
