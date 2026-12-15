import { describe, expect, it } from 'vitest';
import { apiNavigations } from '../src/app/api-navigations';

/** Whether the service worker leaves a navigation to `path` on the app's origin to the network. */
const leftToNetwork = (apiUrl: string | undefined, path: string, origin = 'https://app.example'): boolean =>
  apiNavigations(apiUrl, origin).some(pattern => pattern.test(path));

describe('apiNavigations', () => {
  it('leaves the API on the app origin under a prefix to the network', () => {
    for (const path of ['/api/api-docs', '/api/api-docs/', '/api/swagger.json', '/API/api-docs', '/api']) {
      expect(leftToNetwork('https://app.example/api', path)).toBe(true);
    }
  });

  it('keeps answering the app routes with the shell', () => {
    for (const path of ['/', '/places', '/apiary', '/grow/api']) {
      expect(leftToNetwork('https://app.example/api/', path)).toBe(false);
    }
  });

  it('claims no path for an API on another origin or at the root', () => {
    expect(leftToNetwork('https://api.example/api', '/api/api-docs')).toBe(false);
    expect(leftToNetwork('https://app.example', '/places')).toBe(false);
  });

  it('leaves /v1/ to the network whatever the API URL is', () => {
    for (const apiUrl of ['https://app.example/api', 'https://api.example', 'not a url', undefined]) {
      expect(leftToNetwork(apiUrl, '/api/v1/grows/1/export')).toBe(true);
    }
  });
});
