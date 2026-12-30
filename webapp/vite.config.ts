import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * The app is a static bundle served by nginx in front of an API on another
 * origin, so nothing here proxies: `VITE_API_URL` names the API in development
 * and in the image alike, and the server answers CORS for both.
 */
/** The version the app states about itself, read from its own package rather than typed a second time. */
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/**
 * The commit the bundle is built from, short: `APP_COMMIT` where the build is handed it (the image has no `.git`, so
 * `up.sh` passes it in), else the checkout's own `HEAD`. Anything that is not a commit hash - no git, no checkout, a
 * stray value - is empty, and the app then states its version without one.
 */
const commitOf = (): string => {
  let commit = process.env.APP_COMMIT ?? '';
  if (!commit) {
    try {
      commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      commit = '';
    }
  }
  commit = commit.trim().toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(commit) ? commit.slice(0, 7) : '';
};

/** What the app is compiled with, which the vitest configs take too: the version, the commit and the `@` alias. */
export const shared = {
  define: { __APP_VERSION__: JSON.stringify(version), __APP_COMMIT__: JSON.stringify(commitOf()) },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
};

/**
 * The contract's runtime modules are pre-bundled once and cached, and Vite keys
 * that cache on the lockfile and this config - not on the modules, which
 * `npm run generate` rewrites in place behind a linked package. A development
 * server left running then hands the browser yesterday's contract, and a table
 * added since is undefined in it. So this plugin's name carries a hash of the
 * modules, which keys the cache on what they say, and a running server restarts
 * when they change.
 */
const CONTRACT = fileURLToPath(new URL('../shared-types/v1-schemas', import.meta.url));

const contractHash = (): string => {
  if (!existsSync(CONTRACT)) return 'none';
  const hash = createHash('sha1');
  for (const file of readdirSync(CONTRACT)
    .filter(name => name.endsWith('.js'))
    .sort())
    hash.update(file).update(readFileSync(join(CONTRACT, file)));
  return hash.digest('hex').slice(0, 12);
};

const followContract = (): Plugin => ({
  name: `contract-${contractHash()}`,
  apply: 'serve',
  configureServer(server) {
    let restart: ReturnType<typeof setTimeout> | undefined;
    server.watcher.add(CONTRACT);
    server.watcher.on('change', file => {
      if (!file.startsWith(CONTRACT) || !file.endsWith('.js')) return;
      // A generate writes every module at once: one restart for all of them.
      clearTimeout(restart);
      restart = setTimeout(() => void server.restart(), 500);
    });
  },
});

/**
 * An install's own markup at the end of every page - a feedback widget, analytics - from `VITE_CUSTOM_SCRIPT_TAG`
 * (the image's build arg `CUSTOM_SCRIPT_TAG`). It goes into `index.html` itself rather than through React, because
 * such a snippet is a plain `<script src>` that expects to be parsed with the page; markup set as `innerHTML` never
 * runs its scripts. Whoever builds the image writes it, as with `CUSTOM_LINKS_HTML`; empty adds nothing.
 */
const customScriptTag = (tag: string): Plugin => ({
  name: 'custom-script-tag',
  transformIndexHtml: html => (tag.trim() ? html.replace('</body>', `  ${tag.trim()}\n  </body>`) : html),
});

export default defineConfig(({ mode }) => ({
  ...shared,
  plugins: [
    react(),
    followContract(),
    // `loadEnv` because Vite has not yet read `.env*` into `process.env` while the config is being evaluated.
    customScriptTag(loadEnv(mode, process.cwd(), 'VITE_').VITE_CUSTOM_SCRIPT_TAG ?? ''),
    VitePWA({
      registerType: 'autoUpdate',
      // `public/manifest.webmanifest` is the manifest, linked from index.html.
      // Generating a second one would leave two answers to the same question.
      manifest: false,
      // The worker is written out in `src/sw.ts` rather than generated, because
      // a push is handed to the worker and to nothing else, and a generated one
      // has no handler for it. What it precaches is decided here.
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectManifest: {
        // Offline means the shell and every language's catalogue. The rest of `assets/` -
        // icons, pictures, feeding schemes - is kept once it is looked at.
        globPatterns: ['**/*.{js,css,html,woff2}', 'assets/i18n/*.json'],
        // The app speaks English, German and Spanish; the other subsets of the face
        // are downloaded if a name ever needs them, not kept for offline.
        globIgnores: ['**/*-{cyrillic,cyrillic-ext,greek,greek-ext,vietnamese}-*.woff2'],
        // The plugin trusts every file under `assets/` to carry its hash in its name and precaches it without a
        // revision - which a precached file is then never fetched again for. The catalogues live under `assets/`
        // too and keep their names, so a release's new code ran on the first release's words and showed raw keys.
        // Only what Vite actually hashed may go without a revision; the same pattern nginx.conf trusts for a year.
        dontCacheBustURLsMatching: /-[A-Za-z0-9_-]{8}\.(js|css|woff2)$/,
      },
      devOptions: { enabled: false },
    }),
  ],
  optimizeDeps: {
    // The contract's runtime half is CommonJS, and a linked package is not
    // pre-bundled unless it is named: without this the development server hands
    // the browser a module it cannot take a named export out of, while the
    // production build - which converts it - works. Only the modules that carry
    // no schema are imported this way; the index would bring zod with it.
    include: [
      '@fg2/shared-types/v1-schemas/feeding.js',
      '@fg2/shared-types/v1-schemas/grow-days.js',
      '@fg2/shared-types/v1-schemas/socket-report.js',
      '@fg2/shared-types/v1-schemas/value-age.js',
      '@fg2/shared-types/v1-schemas/climate-presets.js',
      '@fg2/shared-types/v1-schemas/alert-routing.js',
      '@fg2/shared-types/v1-schemas/alarm-figures.js',
      '@fg2/shared-types/v1-schemas/called.js',
      '@fg2/shared-types/v1-schemas/vpd.js',
      '@fg2/shared-types/v1-schemas/maintenance.js',
      '@fg2/shared-types/v1-schemas/configuration-fields.js',
      '@fg2/shared-types/v1-schemas/day-night.js',
      '@fg2/shared-types/v1-schemas/capture.js',
      '@fg2/shared-types/v1-schemas/plan-clock.js',
      '@fg2/shared-types/v1-schemas/steering.js',
      '@fg2/shared-types/v1-schemas/pages.js',
      '@fg2/shared-types/v1-schemas/place-names.js',
      '@fg2/shared-types/v1-schemas/usernames.js',
      '@fg2/shared-types/v1-schemas/measurement-rules.js',
      '@fg2/shared-types/v1-schemas/entitlement.js',
      '@fg2/shared-types/v1-schemas/firmware-channels.js',
    ],
  },
  // `npm run start:public` is the development server for other machines too - a phone on the network, a host
  // reached by name - so it listens on every address and answers to whatever name it is reached by. That turns
  // off Vite's guard against DNS rebinding, which is why it is a mode of its own and not what `npm start` does.
  server: mode === 'public' ? { port: 4200, host: true, allowedHosts: true } : { port: 4200 },
  preview: { port: 4200 },
  build: { outDir: 'dist', sourcemap: true },
}));
