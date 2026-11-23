/**
 * Nägels Online - Join Room Screen
 *
 * Shown when a non-registered visitor opens an invite link (/join/CODE).
 * Offers Google / email sign-in, or joining as a guest under a nickname.
 * The pending join is persisted on mount so a Google redirect can resume it.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  Pressable,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { Spacing, Radius } from '../constants';
import { useTheme } from '../hooks/useTheme';
import { useIsDesktop } from '../hooks/useIsDesktop';
import { useAuthStore } from '../store/authStore';
import { GameLogo } from '../components/GameLogo';
import { GoogleButton } from '../components/GoogleButton';
import { GlassButton } from '../components/buttons';
import { AuthModal } from '../components/AuthModal';
import { connectGoogle } from '../lib/supabase/authService';
import { getPlayerName, setPlayerName } from '../lib/supabase/auth';
import {
  savePendingJoin,
  clearPendingJoin,
  makePendingJoin,
  pickPrefillName,
  isValidNickname,
} from '../lib/pendingJoin';
import { performJoin } from '../lib/joinFlow';

export interface JoinRoomScreenProps {
  code: string;
  asSpectator: boolean;
  /** Error to show on mount (e.g. a registered user's auto-join failed). */
  errorKey?: string;
  onJoined: (target: 'WaitingRoom' | 'GameTable') => void;
  onGoToLobby: () => void;
}

export const JoinRoomScreen: React.FC<JoinRoomScreenProps> = ({
  code,
  asSpectator,
  errorKey,
  onJoined,
  onGoToLobby,
}) => {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const isDesktop = useIsDesktop();
  const roomCode = code.toUpperCase();

  const [nickname, setNickname] = useState('');
  const [error, setError] = useState<string | null>(errorKey ?? null);
  const [joining, setJoining] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [authVisible, setAuthVisible] = useState(false);
  const touchedRef = useRef(false);

  // Persist the pending join (survives the Google redirect) and prefill.
  useEffect(() => {
    let cancelled = false;
    savePendingJoin(makePendingJoin(roomCode, asSpectator, Date.now())).catch(() => {});
    (async () => {
      const stored = await getPlayerName().catch(() => '');
      if (cancelled || touchedRef.current) return;
      const prefill = pickPrefillName([useAuthStore.getState().displayName, stored]);
      if (prefill) setNickname(prefill);
    })();
    return () => { cancelled = true; };
  }, [roomCode, asSpectator]);

  useEffect(() => {
    if (errorKey) setError(errorKey);
  }, [errorKey]);

  const runJoin = useCallback(async (displayName: string) => {
    setJoining(true);
    setError(null);
    const outcome = await performJoin({ code: roomCode, asSpectator, displayName });
    if (outcome.ok) {
      await clearPendingJoin().catch(() => {});
      setJoining(false);
      onJoined(outcome.target);
      return;
    }
    setJoining(false);
    setError(outcome.errorKey);
  }, [roomCode, asSpectator, onJoined]);

  const canSubmit = isValidNickname(nickname) && !joining;

  const handleSubmit = useCallback(async () => {
    if (!isValidNickname(nickname) || joining) return;
    const name = nickname.trim();
    await setPlayerName(name);
    useAuthStore.getState().setDisplayName(name);
    await runJoin(name);
  }, [nickname, joining, runJoin]);

  const handleGoogle = useCallback(async () => {
    setError(null);
    setGoogleLoading(true);
    try {
      await connectGoogle();
      // signInWithOAuth navigates the page away; if we're still here, let
      // the user retry.
      setTimeout(() => setGoogleLoading(false), 6000);
    } catch (err) {
      setGoogleLoading(false);
      const msg = (err as Error).message;
      setError(msg || 'join.errorGeneric');
    }
  }, []);

  const handleEmailSignedIn = useCallback(() => {
    setAuthVisible(false);
    runJoin(useAuthStore.getState().displayName);
  }, [runJoin]);

  const handleToLobby = useCallback(async () => {
    await clearPendingJoin().catch(() => {});
    onGoToLobby();
  }, [onGoToLobby]);

  const title = asSpectator
    ? t('join.titleSpectator', { code: roomCode })
    : t('join.title', { code: roomCode });

  const content = (
    <>
      <View style={styles.top}>
        <GameLogo size="md" />
        <Text style={[styles.title, { color: colors.textPrimary }]}>
          {title}
        </Text>

        <View style={styles.authButtons}>
          <GoogleButton
            onPress={handleGoogle}
            loading={googleLoading}
            disabled={joining}
            label={t('join.google')}
            testID="join-google"
            style={styles.authButton}
          />
          <GlassButton
            title={t('join.email')}
            onPress={() => setAuthVisible(true)}
            variant="secondary"
            size="large"
            disabled={joining}
            accentColor={colors.accent}
            style={styles.authButton}
            testID="join-email"
          />
        </View>

        <View style={styles.divider}>
          <View style={[styles.dividerLine, { backgroundColor: colors.glassLight }]} />
          <Text style={[styles.dividerText, { color: colors.textMuted }]}>{t('join.or')}</Text>
          <View style={[styles.dividerLine, { backgroundColor: colors.glassLight }]} />
        </View>
      </View>

      <View style={styles.bottom}>
        <Text style={[styles.label, { color: colors.textSecondary }]}>{t('join.nickname')}</Text>
        <TextInput
          testID="join-nickname"
          style={[
            styles.input,
            {
              backgroundColor: colors.surface,
              borderColor: colors.glassLight,
              color: colors.textPrimary,
            },
          ]}
          value={nickname}
          onChangeText={(v) => { touchedRef.current = true; setNickname(v); }}
          placeholder={t('join.nicknamePlaceholder')}
          placeholderTextColor={colors.textMuted}
          maxLength={20}
          autoCapitalize="words"
          autoCorrect={false}
          returnKeyType="go"
          onSubmitEditing={handleSubmit}
          editable={!joining}
          accessibilityLabel={t('join.nickname')}
        />
        <GlassButton
          title={asSpectator ? t('join.submitSpectator') : t('join.submit')}
          onPress={handleSubmit}
          variant="primary"
          size="large"
          disabled={!canSubmit}
          loading={joining}
          accentColor={colors.accent}
          style={styles.submit}
          testID="join-submit"
        />
        {error && (
          <Text style={[styles.error, { color: colors.error }]} testID="join-error">
            {t(error, { code: roomCode, defaultValue: t('join.errorGeneric') })}
          </Text>
        )}
        <Pressable
          onPress={handleToLobby}
          style={styles.toLobby}
          testID="join-to-lobby"
          accessibilityRole="button"
          hitSlop={8}
        >
          <Text style={[styles.toLobbyText, { color: colors.accent }]}>{t('join.toLobby')}</Text>
        </Pressable>
      </View>
    </>
  );

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: colors.background }]}
      edges={['top', 'bottom']}
      testID="join-screen"
    >
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={[styles.scroll, isDesktop && styles.scrollDesktop]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {isDesktop ? (
            <View
              style={[
                styles.card,
                { backgroundColor: colors.surface, borderColor: colors.glassLight },
              ]}
            >
              {content}
            </View>
          ) : (
            <View style={styles.mobile}>{content}</View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>

      <AuthModal
        visible={authVisible}
        onClose={() => setAuthVisible(false)}
        onSignedIn={handleEmailSignedIn}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  flex: { flex: 1 },
  scroll: {
    flexGrow: 1,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.lg,
  },
  scrollDesktop: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  mobile: {
    flex: 1,
    justifyContent: 'space-between',
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
  },
  card: {
    width: '100%',
    maxWidth: 420,
    borderRadius: Radius.lg,
    borderWidth: 1,
    padding: Spacing.xl,
    gap: Spacing.lg,
  },
  top: {
    alignItems: 'center',
    gap: Spacing.md,
    paddingTop: Spacing.lg,
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
    marginTop: Spacing.sm,
  },
  authButtons: {
    width: '100%',
    gap: Spacing.sm,
    marginTop: Spacing.md,
  },
  authButton: {
    width: '100%',
    minHeight: 44,
  },
  divider: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    marginTop: Spacing.sm,
  },
  dividerLine: { flex: 1, height: 1 },
  dividerText: { fontSize: 13, marginHorizontal: Spacing.md },
  bottom: {
    width: '100%',
    paddingTop: Spacing.lg,
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    marginBottom: Spacing.xs,
  },
  input: {
    fontSize: 16,
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.md,
    minHeight: 48,
    marginBottom: Spacing.sm,
  },
  submit: {
    width: '100%',
    minHeight: 48,
  },
  error: {
    fontSize: 14,
    textAlign: 'center',
    marginTop: Spacing.sm,
  },
  toLobby: {
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: Spacing.sm,
  },
  toLobbyText: {
    fontSize: 15,
    fontWeight: '600',
    textDecorationLine: 'underline',
  },
});

export default JoinRoomScreen;
