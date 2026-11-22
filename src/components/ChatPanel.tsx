/**
 * In-room chat panel.
 *
 * Reads messages from useChatStore (session-scoped, in-memory — wiped
 * when the room channel changes). Send goes over the realtime broadcast
 * 'chat' event on the same room:${id} channel that drives state sync,
 * so no extra DB writes and no separate auth flow.
 *
 * On phones (`mode="modal"`) it is a top drawer: slides down from the
 * top (where the Chat button lives), swipe the bottom handle up to
 * dismiss or down to pull it to full height. Sized from visualViewport
 * so the input always sits right above the on-screen keyboard. Desktop
 * hosts mount it `inline` as a side panel.
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Modal, View, Text, TextInput, Pressable, FlatList, StyleSheet,
  KeyboardAvoidingView, Platform, Animated, Easing, PanResponder, Dimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../hooks/useTheme';
import { Spacing, Radius } from '../constants';
import { useChatStore } from '../store/chatStore';
import { useRoomStore } from '../store/roomStore';
import { sendChatMessage } from '../lib/realtimeBroadcast';
import { avatarColorFor } from '../utils/avatarColor';
import { UserAvatar } from './UserAvatar';

export interface ChatPanelProps {
  visible: boolean;
  onClose: () => void;
  /** Identity for outgoing messages. Provided by the host screen since
   *  GameTable / BettingPhase resolve sender slightly differently
   *  (snapshot vs. local store). */
  sender: {
    sessionId: string;
    displayName: string;
    avatar?: string | null;
    avatarUrl?: string | null;
    avatarColor?: string | null;
  } | null;
  /** Field testID prefix — lets the demo find betting-chat-input vs.
   *  chat-input depending on where the panel is mounted. */
  testIdPrefix?: 'chat' | 'betting-chat';
  /** `modal` (default) wraps the body in a React Native Modal —
   *  used on mobile. `inline` renders the body directly so a desktop
   *  layout can mount the chat as a permanent side panel. */
  mode?: 'modal' | 'inline';
  /** Inline hosts without an external re-open path (e.g. DesktopWaitingRoom)
   *  can hide the ✕ button so the user doesn't dead-end the chat. */
  hideCloseButton?: boolean;
}

export const ChatPanel: React.FC<ChatPanelProps> = ({
  visible, onClose, sender, testIdPrefix = 'chat', mode = 'modal', hideCloseButton = false,
}) => {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const messages = useChatStore((s) => s.messages);
  const markRead = useChatStore((s) => s.markRead);
  const setChatOpen = useChatStore((s) => s.setChatOpen);
  const [input, setInput] = useState('');
  const listRef = useRef<FlatList | null>(null);
  const inputRef = useRef<TextInput | null>(null);

  // Refocus helper used after Enter / Send. preventScroll keeps the
  // browser from scrolling ancestor containers to bring the input into
  // view — the chat is always already visible by construction; the
  // default scroll behaviour just yanks the surrounding game UI.
  const refocusInput = () => {
    const node = inputRef.current as any;
    if (!node?.focus) return;
    try {
      node.focus({ preventScroll: true });
    } catch {
      try { node.focus(); } catch {}
    }
  };

  // Scroll the chat list to its bottom. We hit it three ways because a
  // single scrollToEnd often runs before the new message has finished
  // laying out — RN-Web's onContentSizeChange can fire on the OLD
  // scrollHeight, leaving us pinned to a position that's now mid-content
  // (i.e. visible as "chat scrolled to the middle" after sending).
  // 1) scrollToEnd via FlatList ref, 2) direct scrollTop on the host
  // node so we use the freshly measured scrollHeight, 3) re-run on the
  // next animation frame so layout has flushed.
  const scrollListToEnd = () => {
    const list: any = listRef.current;
    if (!list) return;
    try { list.scrollToEnd?.({ animated: false }); } catch {}
    if (Platform.OS === 'web') {
      try {
        const node: any = list.getScrollableNode?.() ?? list.getNode?.();
        if (node && typeof node.scrollTop === 'number') {
          node.scrollTop = node.scrollHeight;
        }
      } catch {}
    }
  };
  const scheduleScrollToEnd = () => {
    if (typeof requestAnimationFrame === 'undefined') {
      scrollListToEnd();
      return;
    }
    requestAnimationFrame(() => {
      scrollListToEnd();
      requestAnimationFrame(scrollListToEnd);
    });
  };
  // ── Top drawer geometry (modal mode) ─────────────────────────────
  // The sheet hangs from the TOP of the VISIBLE viewport and is sized
  // in px from window.visualViewport — the only signal that tracks the
  // on-screen keyboard on both iOS Safari (keyboard overlays, layout
  // viewport scrolls by offsetTop) and Android Chrome (layout viewport
  // shrinks). While the input is focused the sheet fills the whole
  // visible area, so the input sits right above the keyboard with no
  // gap and nothing has to be "lifted".
  const insets = useSafeAreaInsets();
  const [viewport, setViewport] = useState(() => readViewport());
  const [inputFocused, setInputFocused] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (mode !== 'modal' || !visible) return;
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const recompute = () => setViewport(readViewport());
    recompute();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', recompute);
    vv?.addEventListener('scroll', recompute);
    window.addEventListener('resize', recompute);
    return () => {
      vv?.removeEventListener('resize', recompute);
      vv?.removeEventListener('scroll', recompute);
      window.removeEventListener('resize', recompute);
    };
  }, [mode, visible]);

  // iOS Safari draws its form accessory bar (↑ ↓ ✓) over page content
  // above the keyboard and visualViewport.height does not subtract it.
  const iosAccessoryPad = inputFocused && isIOSWeb() ? 44 : 0;
  const fullHeight = Math.max(240, viewport.height - iosAccessoryPad - DRAWER_BOTTOM_GAP);
  const restHeight = Math.min(fullHeight, Math.round(viewport.height * 0.7));
  const sheetHeight = inputFocused || expanded ? fullHeight : restHeight;

  const heightAnim = useRef(new Animated.Value(sheetHeight)).current;
  const slideAnim = useRef(new Animated.Value(-sheetHeight)).current;
  const sheetHeightRef = useRef(sheetHeight);
  sheetHeightRef.current = sheetHeight;
  const fullHeightRef = useRef(fullHeight);
  fullHeightRef.current = fullHeight;
  const closingRef = useRef(false);

  useEffect(() => {
    heightAnim.setValue(sheetHeight);
  }, [sheetHeight, heightAnim]);

  // Slide in from above every time the drawer opens.
  useEffect(() => {
    if (mode !== 'modal' || !visible) return;
    closingRef.current = false;
    setExpanded(false);
    slideAnim.setValue(-sheetHeightRef.current - insets.top);
    Animated.timing(slideAnim, {
      toValue: 0, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: USE_NATIVE_DRIVER,
    }).start();
  }, [mode, visible, slideAnim, insets.top]);

  useEffect(() => {
    if (!visible) {
      setChatOpen(false);
      return;
    }
    // setChatOpen also zeroes `unread` so the badge clears the instant
    // the chat becomes visible — independent of the messages-length
    // dependency that previously did the reset.
    setChatOpen(true);
    markRead();
    scheduleScrollToEnd();
    // Fallback for slow paths where rAF runs before layout settles.
    const t = setTimeout(scrollListToEnd, 120);
    return () => {
      clearTimeout(t);
      setChatOpen(false);
    };
  }, [visible, markRead, setChatOpen, messages.length]);

  // iOS Safari leaves the page scrolled when the on-screen keyboard
  // pushes a focused input into view inside a fixed-position Modal.
  // After we close the chat modal, the GameTable can render shifted
  // until a hard reload — restore window/document scroll explicitly.
  // No-op outside web; cheap on every close.
  const finishClose = () => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      // iOS Safari: closing the chat after the keyboard pushed the
      // viewport leaves the underlying GameTable rendered against stale
      // dimensions — "fixable only by reload" until we force a relayout.
      // Three passes — now, mid-keyboard-retract, post-retract — restore
      // scroll AND dispatch resize so Dimensions listeners recompute.
      const restore = () => {
        try {
          window.scrollTo(0, 0);
          if (typeof document !== 'undefined') {
            document.documentElement.scrollTop = 0;
            if (document.body) document.body.scrollTop = 0;
          }
          window.dispatchEvent(new Event('resize'));
        } catch {}
      };
      restore();
      setTimeout(restore, 250);
      setTimeout(restore, 500);
    }
    onClose();
  };

  // Modal mode: slide the drawer back up, then hand control to the
  // parent. Inline mode closes immediately.
  const handleClose = () => {
    try { inputRef.current?.blur(); } catch {}
    if (mode !== 'modal') { finishClose(); return; }
    if (closingRef.current) return;
    closingRef.current = true;
    Animated.timing(slideAnim, {
      toValue: -sheetHeightRef.current - insets.top - 20,
      duration: 180, easing: Easing.in(Easing.cubic), useNativeDriver: USE_NATIVE_DRIVER,
    }).start(() => finishClose());
  };

  // Drag on the bottom handle: up = dismiss, down = pull the drawer
  // out to (almost) full height; releasing snaps to the nearest state.
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 4,
      onPanResponderMove: (_e, g) => {
        if (g.dy < 0) {
          slideAnim.setValue(g.dy);
        } else {
          slideAnim.setValue(0);
          heightAnim.setValue(Math.min(fullHeightRef.current, sheetHeightRef.current + g.dy));
        }
      },
      onPanResponderRelease: (_e, g) => {
        const tap = Math.abs(g.dy) < 4;
        if (tap) { setExpanded((v) => !v); return; }
        if (g.dy < -60 || g.vy < -0.6) { handleCloseRef.current(); return; }
        Animated.spring(slideAnim, { toValue: 0, useNativeDriver: USE_NATIVE_DRIVER, bounciness: 4 }).start();
        if (g.dy > 60 || g.vy > 0.6) {
          heightAnim.setValue(fullHeightRef.current);
          setExpanded(true);
        } else if (g.dy > 0) {
          heightAnim.setValue(sheetHeightRef.current);
        }
      },
      onPanResponderTerminate: () => {
        Animated.spring(slideAnim, { toValue: 0, useNativeDriver: USE_NATIVE_DRIVER }).start();
        heightAnim.setValue(sheetHeightRef.current);
      },
    }),
  ).current;
  const handleCloseRef = useRef(handleClose);
  handleCloseRef.current = handleClose;

  const send = async () => {
    if (!sender) return;
    const body = input.trim();
    if (!body) return;
    setInput('');
    // Keep focus on the input so the user can keep typing without
    // re-tapping. blurOnSubmit={false} below should cover Enter-key
    // submit, but on RN-Web some versions still fire blur AFTER our
    // sync focus() call. A deferred second focus (next frame) wins that
    // race — without it, desktop users lose the caret after every Enter.
    //
    // preventScroll: on desktop the inline ChatPanel lives in a side
    // pane nested inside scrollable ancestors. The browser's default
    // "scroll focused input into view" yanks the page to the middle
    // after every send. RN-Web 0.19+ forwards focus(options) through to
    // the host element, so passing preventScroll suppresses the jump.
    refocusInput();
    if (typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(refocusInput);
    }
    // iOS Safari: after each send the page picks up a stray horizontal
    // scroll (autocomplete/focus reflow), shifting the chat sheet right
    // and clipping bubbles + the Send button. Snap scrollLeft back now
    // and once more after the autocomplete bar settles.
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const snapX = () => {
        try {
          window.scrollTo(window.scrollX > 0 ? 0 : window.scrollX, window.scrollY);
          if (typeof document !== 'undefined') {
            if (document.documentElement) document.documentElement.scrollLeft = 0;
            if (document.body) document.body.scrollLeft = 0;
          }
        } catch {}
      };
      snapX();
      setTimeout(snapX, 100);
    }
    await sendChatMessage({
      id: `${sender.sessionId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      sessionId: sender.sessionId,
      displayName: sender.displayName,
      body,
      ts: Date.now(),
      avatar: sender.avatar ?? null,
      avatarUrl: sender.avatarUrl ?? null,
      avatarColor: sender.avatarColor ?? null,
      // Snapshot the spectator flag at send time, not render time, so
      // the message keeps its origin even if the user later takes a seat.
      fromSpectator: useRoomStore.getState().isSpectator,
    });
  };

  // In inline mode, visibility is controlled by the parent container —
  // we always render the body; the side-pane decides if it's on screen.
  if (mode === 'inline' && !visible) {
    // Still render so messages keep arriving / unread counter updates;
    // hosts simply don't mount this when they want it hidden.
  }
  const content = (
    <>
          <View style={styles.header}>
            <Text style={[styles.title, { color: colors.textPrimary }]}>
              {t('chat.title', 'Chat')}
            </Text>
            {!hideCloseButton && (
              <Pressable onPress={handleClose} hitSlop={12} testID={`${testIdPrefix}-close`}>
                <Text style={[styles.closeX, { color: colors.textMuted }]}>✕</Text>
              </Pressable>
            )}
          </View>
          <FlatList
            ref={(r) => { listRef.current = r; }}
            data={messages}
            keyExtractor={(m) => m.id}
            style={styles.list}
            contentContainerStyle={styles.listContent}
            // Stick to the bottom whenever new content lands while the
            // panel is visible. We schedule on rAF so the new item's
            // layout is reflected in scrollHeight — a synchronous
            // scrollToEnd here can land on the OLD scrollHeight, which
            // is now mid-content and reads as "chat scrolled to middle".
            onContentSizeChange={() => {
              if (!visible) return;
              scheduleScrollToEnd();
            }}
            onLayout={() => {
              if (!visible) return;
              scheduleScrollToEnd();
            }}
            renderItem={({ item }) => {
              const bg = item.avatarColor || avatarColorFor(item.sessionId);
              const isMe = sender?.sessionId === item.sessionId;
              return (
                <View style={[styles.row, isMe ? styles.rowMe : styles.rowOther]}>
                  {!isMe && (
                    <UserAvatar
                      avatarUrl={item.avatarUrl}
                      emoji={item.avatar}
                      fallback={(item.displayName?.[0] ?? '?').toUpperCase()}
                      backgroundColor={bg}
                      size={28}
                      textSize={14}
                    />
                  )}
                  <View
                    style={[
                      styles.bubble,
                      isMe
                        ? { backgroundColor: colors.accent, borderBottomRightRadius: 2 }
                        : { backgroundColor: colors.background, borderBottomLeftRadius: 2, borderColor: colors.glassLight, borderWidth: 1 },
                    ]}
                  >
                    {!isMe && (
                      <Text style={[styles.author, { color: colors.textMuted }]} numberOfLines={1}>
                        {item.fromSpectator === true && (
                          <Text style={styles.spectatorEye}>{'\u{1F441} '}</Text>
                        )}
                        {item.displayName}
                      </Text>
                    )}
                    <Text
                      style={[
                        styles.body,
                        { color: isMe ? '#ffffff' : colors.textPrimary },
                      ]}
                    >
                      {item.body}
                    </Text>
                  </View>
                </View>
              );
            }}
            ListEmptyComponent={
              <Text style={[styles.empty, { color: colors.textMuted }]}>
                {t('chat.empty', 'No messages yet — say hi!')}
              </Text>
            }
          />
          <View style={[styles.inputRow, { borderTopColor: colors.glassLight }]}>
            <TextInput
              ref={(r) => { inputRef.current = r; }}
              style={[styles.input, { color: colors.textPrimary, borderColor: colors.glassLight, backgroundColor: colors.background }]}
              value={input}
              onChangeText={setInput}
              placeholder={t('chat.placeholder', 'Message')}
              placeholderTextColor={colors.textMuted}
              maxLength={500}
              onSubmitEditing={send}
              onFocus={() => setInputFocused(true)}
              onBlur={() => setInputFocused(false)}
              blurOnSubmit={false}
              returnKeyType="send"
              testID={`${testIdPrefix}-input`}
            />
            <Pressable
              onPress={send}
              disabled={!input.trim() || !sender}
              // iOS Safari: tapping the button while the input is focused
              // fires mousedown first, which blurs the input and eats the
              // subsequent click — so the second message never sends until
              // you tap elsewhere. preventDefault on mousedown keeps focus
              // on the input and lets onPress fire on the first tap.
              {...(Platform.OS === 'web'
                ? { onMouseDown: (e: any) => e.preventDefault?.() }
                : {})}
              style={[
                styles.sendBtn,
                { backgroundColor: colors.accent, opacity: (input.trim() && sender) ? 1 : 0.4 },
              ]}
              testID={`${testIdPrefix}-send`}
            >
              <Text style={styles.sendBtnText}>{t('chat.send', 'Send')}</Text>
            </Pressable>
          </View>
    </>
  );

  if (mode === 'inline') {
    return (
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.inlineSheet, { backgroundColor: colors.surface, borderColor: colors.glassLight }]}
      >
        {content}
      </KeyboardAvoidingView>
    );
  }

  // Backdrop fade follows the drawer: fully dim when open, clear when
  // the drawer has slid out of view.
  const backdropOpacity = slideAnim.interpolate({
    inputRange: [-(sheetHeight + insets.top), 0],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });

  return (
    <Modal visible={visible} animationType="none" transparent onRequestClose={handleClose}>
      <View
        style={[
          styles.drawerRoot,
          // Pin to the VISIBLE viewport (iOS scrolls the layout viewport
          // under a fixed Modal when the keyboard opens).
          Platform.OS === 'web' ? { top: viewport.offsetTop, height: viewport.height } : null,
        ]}
      >
        <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, { opacity: backdropOpacity }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={handleClose} testID={`${testIdPrefix}-backdrop`} />
        </Animated.View>
        <Animated.View
          style={[
            styles.drawer,
            {
              backgroundColor: colors.surface,
              borderColor: colors.glassLight,
              height: heightAnim,
              paddingTop: insets.top,
              transform: [{ translateY: slideAnim }],
            },
          ]}
          testID={`${testIdPrefix}-drawer`}
        >
          {content}
          <View
            {...pan.panHandlers}
            style={styles.handleZone}
            accessibilityRole="adjustable"
            accessibilityLabel={t('chat.dragHandle', 'Drag to resize or close chat')}
            testID={`${testIdPrefix}-handle`}
          >
            <View style={[styles.handleBar, { backgroundColor: colors.textMuted }]} />
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
};

/** Bottom breathing room under the drawer so the backdrop stays tappable. */
const DRAWER_BOTTOM_GAP = 8;
const USE_NATIVE_DRIVER = Platform.OS !== 'web';

function readViewport(): { height: number; offsetTop: number } {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const vv = window.visualViewport;
    return {
      height: Math.round(vv?.height ?? window.innerHeight),
      offsetTop: Math.round(vv?.offsetTop ?? 0),
    };
  }
  return { height: Dimensions.get('window').height, offsetTop: 0 };
}

function isIOSWeb(): boolean {
  if (Platform.OS !== 'web' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  // iPadOS 13+ reports as Macintosh; touch points disambiguate it.
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (navigator as any).maxTouchPoints > 1);
}

const styles = StyleSheet.create({
  drawerRoot: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, overflow: 'hidden' },
  backdrop: { backgroundColor: 'rgba(0,0,0,0.45)' },
  drawer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    borderBottomLeftRadius: Radius.lg,
    borderBottomRightRadius: Radius.lg,
    borderBottomWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    overflow: 'hidden',
  },
  handleZone: {
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    // Large enough to grab with a thumb; the bar itself is decorative.
    // touchAction:none stops the browser from scrolling the page while
    // the finger drags the handle (RN-Web passes it through).
    ...(Platform.OS === 'web' ? ({ cursor: 'grab', touchAction: 'none' } as any) : null),
  },
  handleBar: { width: 44, height: 5, borderRadius: 3, opacity: 0.5 },
  inlineSheet: {
    flex: 1,
    borderRadius: Radius.lg,
    borderWidth: 1,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
  },
  title: { fontSize: 16, fontWeight: '700' },
  closeX: { fontSize: 18, paddingHorizontal: 4 },
  list: { flex: 1 },
  listContent: { padding: Spacing.md, gap: Spacing.sm },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 6, maxWidth: '85%' },
  rowMe: { alignSelf: 'flex-end', flexDirection: 'row-reverse' },
  rowOther: { alignSelf: 'flex-start' },
  avatar: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#ffffff', fontSize: 14, fontWeight: '700' },
  bubble: {
    paddingHorizontal: Spacing.md,
    paddingVertical: 6,
    borderRadius: Radius.md,
    maxWidth: 280,
  },
  author: { fontSize: 11, fontWeight: '700', marginBottom: 1 },
  spectatorEye: { fontSize: 12, opacity: 0.7 },
  body: { fontSize: 14, lineHeight: 18 },
  empty: { textAlign: 'center', paddingVertical: Spacing.lg, fontSize: 13 },
  inputRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
    padding: Spacing.sm,
    borderTopWidth: 1,
    alignItems: 'center',
  },
  input: {
    flex: 1,
    borderWidth: 1,
    borderRadius: Radius.full,
    paddingHorizontal: Spacing.md,
    paddingVertical: 8,
    // 16px minimum — iOS Safari auto-zooms the viewport on focus when
    // input font-size is <16px, which pushes the Send button off-screen.
    fontSize: 16,
  },
  sendBtn: {
    paddingHorizontal: Spacing.lg,
    paddingVertical: 8,
    borderRadius: Radius.full,
  },
  sendBtnText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 14,
  },
});
