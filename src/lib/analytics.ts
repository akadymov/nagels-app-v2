/**
 * Vercel Web Analytics (web only).
 *
 * The script is served by Vercel at /_vercel/insights/*, so it only reports
 * on Vercel deployments; on localhost it runs in debug mode and sends nothing.
 * Automated browsers (Playwright sets navigator.webdriver) are dropped anyway,
 * per the test side-effect hygiene rule in docs/principles.md §8.
 */
import { Platform } from 'react-native';
import { inject } from '@vercel/analytics';

let injected = false;

function isAutomatedContext(): boolean {
  try {
    return typeof navigator !== 'undefined' && navigator.webdriver === true;
  } catch {
    return false;
  }
}

export function initAnalytics(): void {
  if (injected || Platform.OS !== 'web' || typeof document === 'undefined') return;
  injected = true;
  try {
    inject({
      framework: 'expo',
      beforeSend: (event) => (isAutomatedContext() ? null : event),
    });
  } catch (e) {
    console.warn('[analytics] init failed', e);
  }
}
