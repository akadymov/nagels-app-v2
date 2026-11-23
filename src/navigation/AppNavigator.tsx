/**
 * Nägels Online - Navigation
 * Stack navigator for main app flow
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { NavigationContainer, useNavigation, createNavigationContainerRef } from '@react-navigation/native';
import { createStackNavigator } from '@react-navigation/stack';
import { FeedbackButton } from '../components/FeedbackButton';
import { SettingsModal } from '../components/SettingsModal';
import { TournamentSetupScreen, TournamentRecorderScreen, TournamentTvScreen } from '../screens/tournament';
import { CrossDeviceRejoinGuard } from '../components/CrossDeviceRejoinGuard';
import { ConfirmModal } from '../components/ConfirmModal';
import { useTranslation } from 'react-i18next';
import { useSettingsUIStore } from '../store/settingsUIStore';
import {
  WelcomeScreen,
  PrimerScreen,
  LobbyScreen,
  GameTableScreen,
  WaitingRoomScreen,
  AuthScreen,
  ProfileScreen,
  EmailConfirmedScreen,
} from '../screens';
import { ResetPasswordScreen } from '../screens/ResetPasswordScreen';
import { JoinRoomScreen } from '../screens/JoinRoomScreen';
import { Colors, Spacing, TextStyles } from '../constants';
import { onAuthStateChange } from '../lib/supabase/authService';
import { getGuestSession } from '../lib/supabase/auth';
import { useAuthStore } from '../store/authStore';
import { useRoomStore } from '../store/roomStore';
import { useIsDesktop } from '../hooks/useIsDesktop';
import { useIsDiscordActivity } from '../hooks/useIsDiscordActivity';
import { useDiscordAutoJoin } from '../hooks/useDiscordAutoJoin';
import { getDiscordProfile } from '../lib/discord/bootstrap';
import { isDiscordActivity } from '../lib/discord/context';
import {
  savePendingJoin,
  loadPendingJoin,
  clearPendingJoin,
  makePendingJoin,
  resolveRegisteredJoinName,
} from '../lib/pendingJoin';
import {
  resolveStartup,
  performJoin,
  getActiveRoomInfo,
  leaveActiveRoom,
} from '../lib/joinFlow';
import { DesktopLobbyScreen } from '../screens/desktop/DesktopLobbyScreen';
import { DesktopWelcomeAuth } from '../screens/desktop/DesktopWelcomeAuth';
import { DesktopGameLayout } from '../screens/desktop/DesktopGameLayout';
import { DesktopWaitingRoom } from '../screens/desktop/DesktopWaitingRoom';
import type { LobbyScreenProps } from '../screens/LobbyScreen';
import type { WelcomeScreenProps } from '../screens/WelcomeScreen';
import type { AuthScreenProps } from '../screens/AuthScreen';
import type { GameTableScreenProps } from '../screens/GameTableScreen';
import type { WaitingRoomScreenProps } from '../screens/WaitingRoomScreen';

export type RootStackParamList = {
  Welcome: {
    onQuickStart?: () => void;
    onAlreadyPlay?: () => void;
  };
  Primer: {
    onComplete?: () => void;
    onSkip?: () => void;
  };
  Lobby: undefined;
  JoinRoom: { code: string; asSpectator: boolean; errorKey?: string };
  WaitingRoom: {
    roomCode?: string;
  };
  GameTable: {
    isMultiplayer?: boolean;
    botDifficulty?: 'easy' | 'medium' | 'hard';
    botCount?: number;
    playerName?: string;
    onExit?: () => void;
  };
  Settings: undefined;
  Auth: undefined;
  Profile: undefined;
  EmailConfirmed: undefined;
  ResetPassword: undefined;
  TournamentNew: undefined;
  TournamentAdmin: { code?: string; k?: string; t?: string | number };
  TournamentTable: { code?: string; n?: string | number; k?: string };
  TournamentTv: { code?: string; k?: string };
};

const Stack = createStackNavigator<RootStackParamList>();

const navigationRef = createNavigationContainerRef<RootStackParamList>();

// Capture URL hash AND pathname at module load — before Supabase client and
// React Navigation's linking system consume them. RN's linking rewrites the
// pathname to the matched screen (e.g. /join/ABC → /Welcome) when no screen
// is registered for the path, so live `window.location.pathname` is unreliable.
const _initialHash = (Platform.OS === 'web' && typeof window !== 'undefined')
  ? window.location.hash
  : '';
const _initialPath = (Platform.OS === 'web' && typeof window !== 'undefined')
  ? window.location.pathname
  : '';
// Only treat the redirect as an email-confirmation callback when Supabase
// includes type=signup (or type=email_change) in the hash — Google / OAuth
// callbacks land on the same redirect URL with access_token but no `type`,
// and used to be misrouted to the EmailConfirmed screen.
const _cameFromEmailConfirmation =
  _initialHash.includes('access_token') &&
  !_initialHash.includes('error') &&
  (_initialHash.includes('type=signup') || _initialHash.includes('type=email_change'));
const _cameFromPasswordReset = _initialHash.includes('access_token') && _initialHash.includes('type=recovery');
const _initialJoinMatch = _initialPath.match(/^\/join\/([A-Z0-9]{4,8})/i);
const _initialJoinCode = _initialJoinMatch ? _initialJoinMatch[1].toUpperCase() : null;
let _initialJoinAsSpectator = false;
if (typeof window !== 'undefined' && window.location.search) {
  const params = new URLSearchParams(window.location.search);
  _initialJoinAsSpectator = params.get('as') === 'spectator';
}
// Persist the invite link as a pending join right away (fire-and-forget) so
// CrossDeviceRejoinGuard, which skips while a pending join exists, can't
// race the startup decision with an auth SIGNED_IN rejoin.
if (_initialJoinCode) {
  savePendingJoin(makePendingJoin(_initialJoinCode, _initialJoinAsSpectator, Date.now())).catch(() => {});
}

/**
 * Deep link configuration.
 * nagels://join/ABCDEF  → JoinRoom screen with code pre-filled
 * On web: /join/ABCDEF  → same
 */
const linking = {
  prefixes: [
    'nagels://',
    'exp://localhost:8081/--/',
    'exp://127.0.0.1:8081/--/',
    ...(Platform.OS === 'web' && typeof window !== 'undefined'
      ? [window.location.origin + '/']
      : []),
  ],
  config: {
    screens: {
      EmailConfirmed: 'auth/callback',
      ResetPassword: 'reset-password',
      TournamentNew: 'tournament/new',
      TournamentAdmin: 'tournament/:code/admin',
      TournamentTable: 'tournament/:code/table/:n',
      TournamentTv: 'tournament/:code/tv',
    },
  },
};

// ============================================================
// AUTH PROVIDER — initialises auth + attempts rejoin
// ============================================================

/**
 * AuthProvider wraps the navigator and handles:
 *   1. Subscribing to Supabase auth state changes
 *   2. Initialising the authStore on first mount
 *   3. Attempting to rejoin an active room after auth is ready
 */
const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { setUser, setDisplayName, setIsLoading, setIsInitialized, isInitialized } = useAuthStore();
  const rejoinAttempted = useRef(false);

  useEffect(() => {
    // Ensure a session exists (creates anonymous if needed)
    getGuestSession().catch(() => {});

    // Subscribe to auth state changes (Supabase fires this on mount with current session)
    const unsubscribe = onAuthStateChange(async (user, isGuest, event) => {
      // In a Discord Activity, force the Discord identity (name + avatar) onto
      // the user here — this listener is the last/central writer of authStore.user
      // and otherwise clobbers the avatar that bootstrap set. getDiscordProfile()
      // is null outside Discord, so web/PWA is unchanged.
      const dp = getDiscordProfile();
      const mergedUser = (dp && user)
        ? { ...user, user_metadata: { ...(user.user_metadata ?? {}), display_name: dp.display_name, avatar_url: dp.avatar_url ?? user.user_metadata?.avatar_url ?? null } }
        : user;
      setUser(mergedUser, isGuest);

      // PASSWORD_RECOVERY event — navigate to reset password screen
      if (event === 'PASSWORD_RECOVERY') {
        (global as any).__passwordRecovery = true;
      }

      // Sync settings from user profile (theme, deck, language)
      if (user?.user_metadata) {
        const { useSettingsStore } = require('../store/settingsStore');
        useSettingsStore.getState().syncFromUserMetadata(user.user_metadata);
        const lang = user.user_metadata.language;
        if (lang) {
          const i18n = require('../i18n/config').default;
          i18n.changeLanguage(lang);
        }
      }

      // Load player session — only use guest name if no auth display name
      try {
        const session = await getGuestSession();
        if (session) {
          const authName = user?.user_metadata?.display_name;
          if (!authName) {
            setDisplayName(session.playerName);
          }
        }
      } catch {
        // Non-fatal
      }

      setIsLoading(false);
      setIsInitialized(true);
    });

    return unsubscribe;
  }, []);

  return <>{children}</>;
};

// ============================================================
// REJOIN GUARD — runs once after auth initialised
// ============================================================

/**
 * Inner component that has access to the navigation context.
 * Attempts to rejoin an active room after the auth state is ready.
 */
const RejoinGuard: React.FC = () => {
  const navigation = useNavigation<any>();
  const { isInitialized, user } = useAuthStore();
  const rejoinAttempted = useRef(false);

  // Detect email confirmation (password reset handled by NavigatorGuard)
  const confirmChecked = useRef(false);
  useEffect(() => {
    if (!isInitialized || confirmChecked.current) return;
    confirmChecked.current = true;

    if (_cameFromEmailConfirmation) {
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', window.location.pathname);
      }
      const { useSettingsStore } = require('../store/settingsStore');
      useSettingsStore.getState().resetGamesPlayed();
      navigation.navigate('EmailConfirmed');
      return;
    }

    // Method 2: User has email_confirmed_at that is very recent (< 60 seconds)
    // AND has no OAuth identity attached. Google sign-ups also set
    // email_confirmed_at to "now", so without the OAuth check this fired
    // for every fresh Google login and stole them away from the Lobby.
    if (user && user.email_confirmed_at) {
      const confirmedAt = new Date(user.email_confirmed_at).getTime();
      const now = Date.now();
      const isRecent = (now - confirmedAt) < 60000;
      const identities = user.identities ?? [];
      const hasOAuthIdentity = identities.some((i: any) => i.provider !== 'email');
      if (isRecent && !hasOAuthIdentity) {
        const { useSettingsStore } = require('../store/settingsStore');
        useSettingsStore.getState().resetGamesPlayed();
        navigation.navigate('EmailConfirmed');
        return;
      }
    }

    // Method 3: pendingEmail matches confirmed user (same browser)
    if (user && user.email_confirmed_at) {
      const { useSettingsStore } = require('../store/settingsStore');
      const pendingEmail = useSettingsStore.getState().pendingEmail;
      if (pendingEmail && user.email === pendingEmail) {
        useSettingsStore.getState().resetGamesPlayed();
        navigation.navigate('EmailConfirmed');
      }
    }
  }, [isInitialized, user, navigation]);

  const { t } = useTranslation();
  const [switchPrompt, setSwitchPrompt] = useState<
    { from: string; code: string; asSpectator: boolean } | null
  >(null);

  // Restore the stored active room (today's boot-time rejoin).
  const rejoinActive = useCallback(async (lobbyIfNone: boolean) => {
    try {
      const { tryRestoreActiveRoom } = await import('../lib/activeRoom');
      const target = await tryRestoreActiveRoom();
      if (target === 'GameTable') {
        // Restored room is always multiplayer (active_room_id_v1 is only
        // written by Lobby create/join). GameTableScreen defaults
        // isMultiplayer to false, so without this param it would mount
        // in solo-bot mode and ignore the hydrated room store.
        (navigation as any).navigate('GameTable', { isMultiplayer: true });
      } else if (target === 'WaitingRoom') {
        navigation.navigate(target);
      } else if (lobbyIfNone) {
        // e.g. a paused room: the lobby's frozen-room card is the way back.
        navigation.navigate('Lobby');
      }
    } catch (err) {
      console.warn('[rejoin] tryRestoreActiveRoom threw:', err);
    }
  }, [navigation]);

  // Follow the invite link: registered → join now; otherwise → Join screen.
  const continueWithLink = useCallback(async (
    code: string, asSpectator: boolean, leaveFirst: boolean,
  ) => {
    if (leaveFirst) await leaveActiveRoom();
    const { user: u, isGuest } = useAuthStore.getState();
    if (!(u && !isGuest)) {
      navigation.navigate('JoinRoom', { code, asSpectator });
      return;
    }
    // Never seat a registered user as "Guest": fall back to their auth
    // metadata, and if that has no usable name either, ask for a nickname.
    const displayName = resolveRegisteredJoinName(
      useAuthStore.getState().displayName,
      (u as any)?.user_metadata,
    );
    if (!displayName) {
      navigation.navigate('JoinRoom', { code, asSpectator });
      return;
    }
    const outcome = await performJoin({ code, asSpectator, displayName });
    if (outcome.ok) {
      await clearPendingJoin().catch(() => {});
      navigation.navigate(
        outcome.target,
        outcome.target === 'GameTable' ? { isMultiplayer: true } : undefined,
      );
    } else {
      navigation.navigate('JoinRoom', { code, asSpectator, errorKey: outcome.errorKey });
    }
  }, [navigation]);

  // ONE startup decision: invite link / pending join (post-Google resume) vs
  // the stored active room. Replaces the separate rejoin effect and the
  // NavigatorGuard /join/ block, which used to race each other.
  useEffect(() => {
    if (!isInitialized || rejoinAttempted.current) return;
    rejoinAttempted.current = true;
    void (async () => {
      try {
        // Discord Activity: no invite-link gate, keep the plain rejoin.
        const discord = isDiscordActivity();
        const linkCode = !discord && Platform.OS === 'web' ? _initialJoinCode : null;
        if (linkCode) {
          await savePendingJoin(makePendingJoin(linkCode, _initialJoinAsSpectator, Date.now()));
          // Strip the path so a refresh doesn't re-trigger the link.
          if (typeof window !== 'undefined') window.history.replaceState(null, '', '/');
        }
        const pending = discord ? null : await loadPendingJoin();
        const { user: u, isGuest } = useAuthStore.getState();
        const active = (linkCode || pending) ? await getActiveRoomInfo() : null;
        const decision = resolveStartup({
          linkCode,
          linkSpectator: _initialJoinAsSpectator,
          pending,
          isRegistered: !!u && !isGuest,
          active,
        });
        console.log('[startup] decision:', decision.kind);
        switch (decision.kind) {
          case 'rejoin':
            await rejoinActive(false);
            return;
          case 'same-room':
            await clearPendingJoin().catch(() => {});
            await rejoinActive(true);
            return;
          case 'confirm-switch':
            setSwitchPrompt({ from: decision.from, code: decision.code, asSpectator: decision.asSpectator });
            return;
          case 'join-now':
          case 'join-screen':
            await continueWithLink(decision.code, decision.asSpectator, decision.leaveFirst);
            return;
        }
      } catch (err) {
        console.warn('[startup] decision failed:', err);
      }
    })();
  }, [isInitialized, navigation, rejoinActive, continueWithLink]);

  const handleSwitchLeave = useCallback(() => {
    const p = switchPrompt;
    setSwitchPrompt(null);
    if (p) void continueWithLink(p.code, p.asSpectator, true);
  }, [switchPrompt, continueWithLink]);

  const handleSwitchStay = useCallback(() => {
    setSwitchPrompt(null);
    void (async () => {
      await clearPendingJoin().catch(() => {});
      await rejoinActive(true);
    })();
  }, [rejoinActive]);

  return (
    <ConfirmModal
      visible={!!switchPrompt}
      title={t('join.switchTitle', { from: switchPrompt?.from ?? '' })}
      body={t('join.switchBody', { from: switchPrompt?.from ?? '', to: switchPrompt?.code ?? '' })}
      confirmLabel={t('join.switchLeave')}
      cancelLabel={t('join.switchStay')}
      danger
      onConfirm={handleSwitchLeave}
      onCancel={handleSwitchStay}
      confirmTestID="join-switch-confirm"
      cancelTestID="join-switch-stay"
    />
  );
};

// ============================================================
// LOADING SCREEN — shown while auth initialises
// ============================================================

const AuthLoadingScreen: React.FC = () => (
  <View style={loadingStyles.container}>
    <ActivityIndicator color={Colors.accent} size="large" />
  </View>
);

const loadingStyles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.background,
    justifyContent: 'center',
    alignItems: 'center',
  },
});

// ============================================================
// MAIN NAVIGATOR
// ============================================================

// Route wrappers that pick desktop vs mobile at runtime.
function LobbyRoute(props: LobbyScreenProps) {
  const isDesktop = useIsDesktop();
  return isDesktop ? <DesktopLobbyScreen {...props} /> : <LobbyScreen {...props} />;
}

function WelcomeRoute(
  props: WelcomeScreenProps & { authProps: AuthScreenProps; lobbyProps: LobbyScreenProps },
) {
  const isDesktop = useIsDesktop();
  const { authProps, lobbyProps, ...welcomeProps } = props;
  if (isDesktop) {
    return <DesktopWelcomeAuth welcome={welcomeProps} auth={authProps} lobby={lobbyProps} />;
  }
  return <WelcomeScreen {...welcomeProps} />;
}

function AuthRoute(
  props: AuthScreenProps & { welcomeProps: WelcomeScreenProps; lobbyProps: LobbyScreenProps },
) {
  const isDesktop = useIsDesktop();
  const { welcomeProps, lobbyProps, ...authProps } = props;
  if (isDesktop) {
    return <DesktopWelcomeAuth welcome={welcomeProps} auth={authProps} lobby={lobbyProps} />;
  }
  return <AuthScreen {...authProps} />;
}

function GameTableRoute(props: GameTableScreenProps) {
  const isDesktop = useIsDesktop();
  return isDesktop ? <DesktopGameLayout {...props} /> : <GameTableScreen {...props} />;
}

function WaitingRoomRoute(props: WaitingRoomScreenProps) {
  const isDesktop = useIsDesktop();
  return isDesktop ? <DesktopWaitingRoom {...props} /> : <WaitingRoomScreen {...props} />;
}

export interface AppNavigatorProps {
  onWelcomeComplete?: () => void;
  onPrimerComplete?: () => void;
}

/**
 * Navigator-level guard: runs on every screen, handles password reset
 * and rejoin logic after auth initializes.
 */
const NavigatorGuard: React.FC = () => {
  useDiscordAutoJoin();
  const navigation = useNavigation<any>();
  const { isInitialized, isLoading, user } = useAuthStore();
  const guardRan = useRef(false);

  useEffect(() => {
    if (isLoading || !isInitialized || guardRan.current) return;
    guardRan.current = true;

    // Password reset detection (URL hash or auth event)
    if (_cameFromPasswordReset || (global as any).__passwordRecovery) {
      (global as any).__passwordRecovery = false;
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', window.location.pathname);
      }
      console.log('[NavigatorGuard] Password reset detected → ResetPassword');
      navigation.navigate('ResetPassword');
      return;
    }

    // Also check URL path directly (deep link fallback)
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location.pathname === '/reset-password') {
      console.log('[NavigatorGuard] URL path /reset-password → ResetPassword');
      navigation.navigate('ResetPassword');
      return;
    }
  }, [isLoading, isInitialized, navigation]);

  return null;
};

/**
 * Renders the global feedback FAB above every screen.
 * Tracks the current route so submissions include screen context.
 */
const GlobalFeedbackOverlay: React.FC = () => {
  const isDiscord = useIsDiscordActivity();
  const [routeName, setRouteName] = useState<string | undefined>(undefined);

  useEffect(() => {
    const update = () => {
      if (navigationRef.isReady()) {
        setRouteName(navigationRef.getCurrentRoute()?.name);
      }
    };
    update();
    const unsub = navigationRef.addListener?.('state', update);
    return () => {
      if (typeof unsub === 'function') unsub();
    };
  }, []);

  if (isDiscord || routeName === 'TournamentTv') return null;
  return <FeedbackButton screenName={routeName} />;
};

export const AppNavigator: React.FC<AppNavigatorProps> = () => {
  const { isLoading, isInitialized } = useAuthStore();

  return (
    <NavigationContainer ref={navigationRef} linking={linking}>
      <AuthProvider>
        <CrossDeviceRejoinGuard navigationRef={navigationRef} />
        <Stack.Navigator
          initialRouteName="Welcome"
          screenOptions={{
            headerShown: false,
            // flex:1 here is *load-bearing on web*. Without it the
            // Stack card renders with flex: 0 0 auto, so the card grows
            // to the height of its content (e.g. all Settings sections
            // stacked, ~1180 px) instead of clamping to the viewport
            // (~932 px). The ScrollView inside SettingsScreen then sees
            // a 1136 px tall parent slot, fits its content with no
            // overflow, and `overflow:auto` never engages — vertical
            // scroll dies on Settings/Profile across mobile browsers.
            cardStyle: { backgroundColor: Colors.backgroundDark, flex: 1 },
            transitionSpec: {
              open: { animation: 'timing', config: { duration: 300 } },
              close: { animation: 'timing', config: { duration: 300 } },
            },
          }}
        >
          <Stack.Screen name="Welcome">
            {(props) => (
              <>
                <RejoinGuard />
                <NavigatorGuard />
                {isLoading ? (
                  <AuthLoadingScreen />
                ) : (
                  <WelcomeRoute
                    onQuickStart={() => (props.navigation as any).navigate('Primer')}
                    onAlreadyPlay={() => (props.navigation as any).navigate('Lobby')}
                    onSignIn={() => (props.navigation as any).navigate('Auth')}
                    authProps={{
                      // Welcome is the stack root — goBack() is a no-op
                      // here, so "Continue as Guest" in the embedded
                      // AuthScreen would do nothing. Route it to the
                      // Lobby instead (same as Skip to Menu).
                      onBack: () => (props.navigation as any).navigate('Lobby'),
                      onSuccess: () => (props.navigation as any).navigate('Lobby'),
                    }}
                    lobbyProps={{
                      onQuickMatch: (difficulty, botCount, playerName) => {
                        (props.navigation as any).navigate('GameTable', {
                          isMultiplayer: false,
                          botDifficulty: difficulty,
                          botCount,
                          playerName,
                        });
                      },
                      onRoomCreated: () => (props.navigation as any).navigate('WaitingRoom'),
                      onRoomJoined: () => (props.navigation as any).navigate('WaitingRoom'),
                      onSettings: () => useSettingsUIStore.getState().open(),
                    }}
                  />
                )}
              </>
            )}
          </Stack.Screen>

            <Stack.Screen name="Primer">
              {(props) => (
                <PrimerScreen
                  onComplete={() => props.navigation.navigate('Lobby' as never)}
                  onSkip={() => props.navigation.navigate('Lobby' as never)}
                  navigation={props.navigation as any}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="Lobby">
              {(props) => (
                <LobbyRoute
                  onQuickMatch={(difficulty, botCount, playerName) => {
                    (props.navigation as any).navigate('GameTable', {
                      isMultiplayer: false,
                      botDifficulty: difficulty,
                      botCount,
                      playerName,
                    });
                  }}
                  onRoomCreated={() => (props.navigation as any).navigate('WaitingRoom')}
                  onRoomJoined={() => (props.navigation as any).navigate('WaitingRoom')}
                  onSettings={() => useSettingsUIStore.getState().open()}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="JoinRoom">
              {(props) => (
                <JoinRoomScreen
                  code={props.route.params?.code ?? ''}
                  asSpectator={!!props.route.params?.asSpectator}
                  errorKey={props.route.params?.errorKey}
                  onJoined={(target) => {
                    if (target === 'GameTable') {
                      (props.navigation as any).navigate('GameTable', { isMultiplayer: true });
                    } else {
                      (props.navigation as any).navigate('WaitingRoom');
                    }
                  }}
                  onGoToLobby={() => (props.navigation as any).navigate('Lobby')}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="WaitingRoom">
              {(props) => (
                <WaitingRoomRoute
                  onGameStart={() => {
                    (props.navigation as any).navigate('GameTable', { isMultiplayer: true });
                  }}
                  onLeave={() => (props.navigation as any).goBack()}
                  onSettings={() => useSettingsUIStore.getState().open()}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="GameTable">
              {(props) => (
                <GameTableRoute
                  isMultiplayer={props.route?.params?.isMultiplayer || false}
                  botDifficulty={props.route?.params?.botDifficulty}
                  botCount={props.route?.params?.botCount}
                  playerName={props.route?.params?.playerName}
                  onExit={() => (props.navigation as any).goBack()}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="TournamentNew">
              {(props) => (
                <TournamentSetupScreen
                  onCreated={({ code, secret, tableCount }) =>
                    (props.navigation as any).navigate('TournamentAdmin', { code, k: secret, t: tableCount })}
                />
              )}
            </Stack.Screen>
            <Stack.Screen name="TournamentAdmin">
              {(props) => (
                <TournamentSetupScreen
                  code={props.route?.params?.code}
                  secret={props.route?.params?.k}
                  initialTableCount={Number(props.route?.params?.t) || undefined}
                />
              )}
            </Stack.Screen>
            <Stack.Screen name="TournamentTable">
              {(props) => (
                <TournamentRecorderScreen
                  code={props.route?.params?.code as string}
                  tableNumber={Number(props.route?.params?.n)}
                  secret={props.route?.params?.k as string}
                  onExit={() => (props.navigation as any).navigate('Lobby')}
                />
              )}
            </Stack.Screen>
            <Stack.Screen name="TournamentTv">
              {(props) => (
                <TournamentTvScreen code={props.route?.params?.code} secret={props.route?.params?.k} />
              )}
            </Stack.Screen>

            <Stack.Screen name="Auth">
              {(props) => (
                <AuthRoute
                  onBack={() => (props.navigation as any).goBack()}
                  onSuccess={() => (props.navigation as any).navigate('Lobby')}
                  welcomeProps={{
                    onQuickStart: () => (props.navigation as any).navigate('Primer'),
                    onAlreadyPlay: () => (props.navigation as any).navigate('Lobby'),
                    onSignIn: () => {},
                  }}
                  lobbyProps={{
                    onQuickMatch: (difficulty, botCount, playerName) => {
                      (props.navigation as any).navigate('GameTable', {
                        isMultiplayer: false,
                        botDifficulty: difficulty,
                        botCount,
                        playerName,
                      });
                    },
                    onRoomCreated: () => (props.navigation as any).navigate('WaitingRoom'),
                    onRoomJoined: () => (props.navigation as any).navigate('WaitingRoom'),
                    onSettings: () => useSettingsUIStore.getState().open(),
                  }}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="Profile">
              {(props) => (
                <ProfileScreen
                  onBack={() => (props.navigation as any).goBack()}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="ResetPassword">
              {(props) => (
                <ResetPasswordScreen
                  onComplete={() => (props.navigation as any).navigate('Lobby')}
                />
              )}
            </Stack.Screen>

            <Stack.Screen name="EmailConfirmed">
              {(props) => (
                <EmailConfirmedScreen
                  onContinue={() => (props.navigation as any).navigate('Lobby')}
                />
              )}
            </Stack.Screen>
          </Stack.Navigator>
        <GlobalFeedbackOverlay />
        <SettingsModal />
      </AuthProvider>
    </NavigationContainer>
  );
};

export default AppNavigator;
