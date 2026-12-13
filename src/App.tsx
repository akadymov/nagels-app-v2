/**
 * Nägels Online - Main App Component
 */

import React, { useEffect, useState } from 'react';
import { StatusBar, StatusBarStyle, StyleSheet, Platform, View, ActivityIndicator } from 'react-native';
import { I18nextProvider } from 'react-i18next';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { AppNavigator } from './navigation';
import i18n from './i18n/config';
import { useTheme } from './hooks/useTheme';
import { useSettingsStore } from './store/settingsStore';
import { OAuthCollisionModal } from './components/OAuthCollisionModal';
import { ConfirmRoot } from './lib/confirmDialog';
import { bootstrapDiscord } from './lib/discord/bootstrap';
import { isDiscordActivity } from './lib/discord/context';
import { useIsDiscordActivity } from './hooks/useIsDiscordActivity';
import { useIsDesktop } from './hooks/useIsDesktop';
import { initAnalytics } from './lib/analytics';

function AppContent() {
  const { colors } = useTheme();
  const isDiscord = useIsDiscordActivity();
  const isDesktop = useIsDesktop();

  // Safe-area handling differs by surface:
  // - normal web/PWA: respect the top inset (notch) as before.
  // - Discord DESKTOP: Discord pads the top itself → drop our inset.
  // - Discord MOBILE: env(safe-area-inset) doesn't reach the Activity webview,
  //   so SafeAreaView edges add nothing. Use explicit padding to clear Discord's
  //   top dimming (which covers the logo + trump), the home indicator, and the
  //   side dimming. Values are first-pass; tune on-device.
  return (
    <SafeAreaView
      style={[
        styles.safeArea,
        { backgroundColor: colors.background },
        isDiscord && !isDesktop ? { paddingTop: 48, paddingBottom: 24, paddingHorizontal: 8 } : null,
      ]}
      edges={isDiscord ? [] : ['top']}
    >
      <StatusBar
        barStyle={colors.statusBarStyle as StatusBarStyle}
        backgroundColor={colors.statusBarBg}
      />
      <AppNavigator />
      <ConfirmRoot />
    </SafeAreaView>
  );
}

export default function App() {
  const hydrate = useSettingsStore((s) => s.hydrate);

  // In a Discord Activity we must finish the SDK ready() handshake and URL
  // mapping before any networked screen mounts. Outside Discord the gate is
  // already open, so normal web/PWA behavior is unchanged.
  const [ready, setReady] = useState(!isDiscordActivity());

  useEffect(() => {
    if (!isDiscordActivity()) return; // gate already open
    bootstrapDiscord()
      .catch((e) => console.error('[Discord] bootstrap failed', e))
      .finally(() => setReady(true));
  }, []);

  useEffect(() => {
    initAnalytics();
  }, []);

  useEffect(() => {
    hydrate();
    // Fix mobile web scroll + viewport height
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const style = document.createElement('style');
      // --app-height is set from JS below (visualViewport-aware).
      // Fall back to 100dvh for browsers without visualViewport, and
      // finally to 100vh for very old browsers.
      style.textContent = `
        :root {
          --app-height: 100dvh;
        }
        @supports not (height: 100dvh) {
          :root { --app-height: 100vh; }
        }
        * { -webkit-overflow-scrolling: touch !important; }
        /* Pin html+body to the visual viewport so the document can never
           scroll the app behind the browser chrome. iOS Safari ignores
           plain "overflow: hidden" once a Modal mounts and unmounts —
           position:fixed plus inset:0 keeps the root anchored regardless. */
        html, body {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          width: 100%;
          height: var(--app-height);
          margin: 0;
          overflow: hidden !important;
          overscroll-behavior: none;
          touch-action: pan-y !important;
        }
        #root {
          touch-action: pan-y !important;
          overflow: hidden;
          height: var(--app-height);
          display: flex;
          flex-direction: column;
        }
        /* Force the first 4 levels of wrapper divs (RN-web,
           SafeAreaProvider, navigation stack, screen wrapper) to be a
           flex column that doesn't introduce its own min-height. */
        #root > div,
        #root > div > div,
        #root > div > div > div,
        #root > div > div > div > div {
          display: flex !important;
          flex-direction: column !important;
          flex: 1 !important;
          min-height: 0 !important;
        }
        /* Propagate min-height/width: 0 to *every* descendant of
           #root with !important. Without this override, intermediate
           non-View wrappers from React Navigation and SafeAreaProvider
           default to min-height: auto (= content size). A flex parent
           of a ScrollView with min-height: auto cannot shrink, so its
           overflow:auto child never clips, and vertical scroll dies on
           every screen deeper than the navigation card. */
        #root div {
          min-height: 0 !important;
          min-width: 0 !important;
        }
        /* Force scroll on RN-web ScrollView wrappers explicitly.
           ScrollView renders the outer div with inline
           overflow-y:auto/scroll; on iOS Safari that occasionally
           shows but the touch-scroll handler doesn't engage unless
           -webkit-overflow-scrolling:touch is set with !important. */
        div[style*="overflow-y: auto"],
        div[style*="overflow-y: scroll"],
        div[style*="overflow:auto"],
        div[style*="overflow: auto"],
        div[style*="overflow:scroll"],
        div[style*="overflow: scroll"] {
          -webkit-overflow-scrolling: touch !important;
          touch-action: pan-y !important;
          overflow-y: auto !important;
        }
      `;
      document.head.appendChild(style);

      // Keep --app-height in sync with the *visible* viewport, and
      // force the document back to scrollY=0. iOS Safari leaves a stray
      // scroll offset after a Modal closes (the chat panel, scoreboard,
      // settings, etc.) which yanks the top of the app behind the URL
      // bar; resetting on every resize/scroll/visibility tick keeps the
      // root anchored.
      const setAppHeight = () => {
        const h =
          (typeof window !== 'undefined' && window.visualViewport?.height) ||
          window.innerHeight;
        document.documentElement.style.setProperty('--app-height', `${h}px`);
        // Re-anchor — cheap and idempotent.
        if (window.scrollY !== 0 || window.scrollX !== 0) {
          window.scrollTo(0, 0);
        }
      };

      setAppHeight();
      window.addEventListener('resize', setAppHeight);
      window.addEventListener('orientationchange', setAppHeight);
      window.addEventListener('focus', setAppHeight);
      document.addEventListener('visibilitychange', setAppHeight);
      window.visualViewport?.addEventListener('resize', setAppHeight);
      window.visualViewport?.addEventListener('scroll', setAppHeight);

      // iOS Safari ignores `maximum-scale=1` and `user-scalable=no` in
      // the viewport meta for accessibility, so the user (or an
      // accidental two-finger touch) can pinch-zoom the page. Once
      // zoomed, the visual viewport stays shifted right after every
      // focus/input change and the game/chat gets clipped on the right
      // edge until full page reload. Cancelling the WebKit-only
      // `gesturestart`/`gesturechange` events fully suppresses pinch
      // zoom — and double-tap zoom is killed by touch-action below.
      const blockGesture = (e: Event) => { e.preventDefault(); };
      document.addEventListener('gesturestart', blockGesture, { passive: false });
      document.addEventListener('gesturechange', blockGesture, { passive: false });
      document.addEventListener('gestureend', blockGesture, { passive: false });
      // If the page somehow ended up scaled (e.g. native iOS Accessibility
      // zoom feature), snap visualViewport offsets back to 0 on every
      // tick so the chat sheet and the game table never render shifted.
      const snapViewport = () => {
        if (window.visualViewport && (window.visualViewport.offsetLeft !== 0 || window.visualViewport.offsetTop !== 0)) {
          window.scrollTo(0, 0);
        }
      };
      window.visualViewport?.addEventListener('scroll', snapViewport);
      window.visualViewport?.addEventListener('resize', snapViewport);

      // PWA install support — manifest link, theme color, apple-touch
      // hints, and service worker registration. The default Expo web
      // template ships none of these, so Chrome won't surface the
      // "Install app" affordance and Android's add-to-home-screen
      // creates a plain bookmark instead of a standalone PWA. Inject
      // them at runtime instead of forking the HTML template.
      const ensureHead = (selector: string, build: () => HTMLElement) => {
        if (!document.head.querySelector(selector)) {
          document.head.appendChild(build());
        }
      };
      ensureHead('link[rel="manifest"]', () => {
        const l = document.createElement('link');
        l.rel = 'manifest';
        l.href = '/manifest.json';
        return l;
      });
      ensureHead('meta[name="theme-color"]', () => {
        const m = document.createElement('meta');
        m.name = 'theme-color';
        m.content = '#13428f';
        return m;
      });
      ensureHead('meta[name="apple-mobile-web-app-capable"]', () => {
        const m = document.createElement('meta');
        m.name = 'apple-mobile-web-app-capable';
        m.content = 'yes';
        return m;
      });
      ensureHead('meta[name="apple-mobile-web-app-status-bar-style"]', () => {
        const m = document.createElement('meta');
        m.name = 'apple-mobile-web-app-status-bar-style';
        m.content = 'black-translucent';
        return m;
      });
      ensureHead('link[rel="apple-touch-icon"]', () => {
        const l = document.createElement('link');
        l.rel = 'apple-touch-icon';
        l.href = '/icons/icon.svg';
        return l;
      });

      // Register the service worker. Required for Chrome installability.
      // Wrapped in a load handler so it doesn't block first paint, and
      // gated on navigator.serviceWorker because some embedded
      // browsers (e.g. older Telegram in-app browser) don't ship it.
      if ('serviceWorker' in navigator) {
        const register = () => {
          navigator.serviceWorker
            .register('/sw.js')
            .catch((err) => console.warn('[SW] registration failed:', err));
        };
        if (document.readyState === 'complete') register();
        else window.addEventListener('load', register, { once: true });
      }

      // Capture beforeinstallprompt early so the install modal can later
      // trigger the native prompt without re-listening.
      if (!isDiscordActivity()) {
        void import('./lib/pwaInstall').then(({ setupPwaInstallListener }) => {
          setupPwaInstallListener();
        });
      }
    }
  }, [hydrate]);

  // OAuth collision UI now lives in <OAuthCollisionModal /> below — it
  // renders an in-app modal where the Switch button itself preserves the
  // user-gesture needed for the cross-origin redirect to Google. Chrome
  // PWA standalone blocks redirects issued after an async window.confirm,
  // which is what the previous inline handler was doing.

  // Service Worker → window bridge: when a push notification is clicked the
  // SW posts {kind:'push:navigate'} to a focused client. Delegate to
  // tryRestoreActiveRoom so RejoinGuard places the user back into their room.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const handler = async (event: MessageEvent) => {
      const msg = event.data;
      if (msg?.kind !== 'push:navigate') return;
      try {
        const { tryRestoreActiveRoom } = await import('./lib/activeRoom');
        await tryRestoreActiveRoom();
      } catch (err) {
        console.warn('[push] navigate handler failed:', err);
      }
    };
    navigator.serviceWorker.addEventListener('message', handler);
    return () => navigator.serviceWorker.removeEventListener('message', handler);
  }, []);

  return (
    <SafeAreaProvider>
      <I18nextProvider i18n={i18n}>
        {ready ? (
          <AppContent />
        ) : (
          <View style={styles.splash}>
            <ActivityIndicator size="large" color="#ffffff" />
          </View>
        )}
        <OAuthCollisionModal />
      </I18nextProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  splash: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0b0b0f',
  },
});
