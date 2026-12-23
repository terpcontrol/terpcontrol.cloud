import { anonymous, context, loginAsAdmin } from '../support/api';

describe('service endpoints', () => {
  it('answers the liveness probe', async () => {
    await anonymous().get('/healthz').expect(200);
  });

  it('reports ready once the admin account exists', async () => {
    await anonymous().get('/readyz').expect(200);
  });

  it('bootstraps the configured admin account', async () => {
    const admin = await loginAsAdmin();
    expect(admin.isAdmin).toBe(true);
    expect(admin.username).toBe(context.admin.username);
  });

  it('serves the OpenAPI document', async () => {
    const response = await anonymous().get('/swagger.json').expect(200);
    expect(response.body.openapi ?? response.body.swagger).toBeDefined();
    expect(Object.keys(response.body.paths).length).toBeGreaterThan(10);
  });

  // The page links its assets relative to the URL it came from, so every
  // spelling that reaches it has to get links that resolve from there - a page
  // whose assets 404 renders blank.
  it.each(['/api-docs', '/api-docs/', '/API-Docs'])('serves the documentation page at %s with assets that resolve from there', async path => {
    const page = await anonymous().get(path).expect(200);
    expect(page.text).toContain('swagger-ui');

    const assets = [...page.text.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1]);
    expect(assets).toEqual(expect.arrayContaining([expect.stringMatching(/swagger-ui-init\.js$/)]));
    for (const asset of assets) {
      // Relative, so the page works behind a proxy that serves the API under
      // a prefix.
      expect(asset).not.toMatch(/^\//);
      const resolved = new URL(asset, `http://api.invalid${path}`).pathname;
      await anonymous().get(resolved).expect(200);
    }
  });

  it.each([
    ['/api-docs/?filter=device', '../api-docs?filter=device'],
    ['/API-Docs/', '../api-docs'],
  ])('sends %s on to the page with a relative redirect', async (path, location) => {
    // A query string hides the trailing slash the page's links depend on, and
    // the assets are matched case-sensitively. The redirect is relative, so
    // behind a proxy's `/api` prefix it keeps the prefix instead of landing on
    // the webapp.
    const response = await anonymous().get(path).expect(301);
    expect(response.headers.location).toBe(location);
    expect(new URL(location, `https://example.invalid/api${path}`).pathname).toBe('/api/api-docs');
  });

  it.each(['/api-docs', '/api-docs/'])('lays the page at %s out for a phone, without a bar asking for another document', async path => {
    const page = await anonymous().get(path).expect(200);
    expect(page.text).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(page.text).toContain('.swagger-ui .topbar { display: none }');
  });

  it('lets the sign-in popup keep its opener on its way through the app and back', async () => {
    // The popup goes to the app's consent screen on another origin and comes
    // back to oauth2-redirect.html, which hands the code to `window.opener`.
    // Helmet's `same-origin` would cut that opener on the first step.
    for (const path of ['/api-docs', '/api-docs/']) {
      expect((await anonymous().get(path).expect(200)).headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups');
    }
    const redirect = await anonymous().get('/api-docs/oauth2-redirect.html').expect(200);
    expect(redirect.headers['cross-origin-opener-policy']).toBe('unsafe-none');
    expect(redirect.text).toContain('oauth2-redirect.js');
    await anonymous().get('/api-docs/oauth2-redirect.js').expect(200);

    // Nor may the redirect that starts it: Chromium applies the policy on a redirect too.
    const start = await anonymous().get('/oauth/authorize?response_type=code&client_id=garmin');
    expect(start.headers['cross-origin-opener-policy']).toBe('unsafe-none');

    // Everything else keeps helmet's policy.
    expect((await anonymous().get('/healthz').expect(200)).headers['cross-origin-opener-policy']).toBe('same-origin');
  });

  it('documents the endpoints that need no token as needing none', async () => {
    const response = await anonymous().get('/swagger.json').expect(200);

    // The document asks for the bearer everywhere, so an endpoint anyone may
    // call has to say so - otherwise logging in reads as impossible without
    // having logged in.
    for (const [path, method] of [
      ['/v1/sessions', 'post'],
      ['/v1/sessions/refresh', 'post'],
      ['/v1/users', 'post'],
      ['/v1/password-resets', 'post'],
      ['/v1/password-resets/{token}', 'get'],
      ['/v1/email-changes/{code}/redemptions', 'post'],
      ['/device/register', 'post'],
      ['/device/claimcode', 'post'],
      ['/device/firmware/{firmware_id}/{binary}', 'get'],
      ['/healthz', 'get'],
      ['/readyz', 'get'],
    ]) {
      expect(response.body.paths[path]?.[method]?.security).toEqual([]);
    }

    // And one that does need it says nothing, inheriting the requirement.
    expect(response.body.paths['/v1/devices'].get.security).toBeUndefined();
  });
});
