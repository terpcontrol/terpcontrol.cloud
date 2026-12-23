// Inter with its optical-size axis, so a 12 px caption gets the open text cut
// and a 32 px title the tighter display one without anybody asking.
import '@fontsource-variable/inter/opsz.css';
import './theme/tokens.css';
import './styles/global.css';
// The shared shapes before any screen's own styles: where both speak of an element, the screen's rule is the later one and wins.
import './ui/ui.module.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { session } from './api/session';
import { UMAMI_SCRIPT_URL, UMAMI_WEBSITE_ID } from './api/config';
import { startAnalytics } from './app/analytics';
import { App } from './app/App';
import { router } from './app/routes';
import { catchInstallPrompt } from './app/install';
import { followPushTaps } from './app/push-taps';
import { followReleases } from './app/update';
import { warmUp } from './app/warm-up';
import { initI18n } from './i18n/i18n';

// The browser offers the install once, as the page loads; it is kept for the
// screen that offers it later.
catchInstallPrompt();

// A new release reloads the page once its worker has taken over.
followReleases();

// A tapped push leads the open app on, without loading it anew.
followPushTaps(path => router.navigate(path));

// The session and the home are asked for while the catalogues load, rather than once the first render asks.
warmUp(window.location);

// The install's own Umami, if its build names one; see `app/analytics.ts` for what it is told.
startAnalytics({
  scriptUrl: UMAMI_SCRIPT_URL,
  websiteId: UMAMI_WEBSITE_ID,
  routes: router.routes,
  user: () => session.snapshot().user,
  subscribe: session.subscribe,
});

// The catalogues are fetched before the first render: every label on the shell
// is a key, and a frame of raw keys is worse than a frame of nothing.
const start = async () => {
  await initI18n();
  const root = document.getElementById('root');
  if (!root) throw new Error('#root missing');
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
};

void start();
