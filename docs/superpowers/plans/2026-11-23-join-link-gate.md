# Join-Link Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A non-registered visitor opening `/join/CODE` signs in or picks a nickname on a dedicated Join screen before being seated; registered users go straight in.

**Architecture:** Pure decision helpers (`pendingJoin.ts`, `joinFlow.ts`) hold all branching and are unit-tested; `JoinRoomScreen` renders the gate; `AppNavigator` replaces its inline auto-join with one coordinated "link vs active room" decision that also resumes after a Google redirect.

**Tech Stack:** Expo (RN-Web) + TypeScript, Zustand, Supabase, jest (ts-jest, node env), Playwright smoke.

**Spec:** `docs/superpowers/specs/2026-11-23-join-link-gate-design.md`

## Global Constraints

- Web only; native `nagels://join/` keeps current behaviour.
- Nickname: trimmed, 1–20 chars (`maxLength={20}` as LobbyScreen), must not start with "Guest" (case-insensitive).
- Pending join TTL: 30 minutes; storage key `pending_join_v1`; must survive `clearLocalGuestState()`.
- i18n in en/ru/es/fr; edit locale JSON textually (files contain duplicate keys — never JSON round-trip). RU/ES/FR use informal "ты/tú/tu".
- No `window.alert()` on the join path.
- Discord Activity untouched; `join_room_as_spectator` RPC untouched (no migration).
- New testIDs: `join-screen`, `join-google`, `join-email`, `join-nickname`, `join-submit`, `join-error`, `join-to-lobby`, `join-switch-confirm`, `join-switch-stay`.

## Review Focus

- Refresh on the Join screen (URL already stripped to `/`) → pending join still shows the Join screen, not Welcome. Covered in Task 4 Step 4 (manual) + Task 5 smoke.
- Google cancelled / back button from Google → visitor returns, pending join present, lands on Join screen again (not stuck on Welcome). Task 4 resume logic, unit-tested via `resolveStartup`.
- Pending join older than 30 min → ignored and cleared, normal startup. Task 1 test `ignores stale pending join`.
- Link code typed in lowercase (`/join/k7q2pa`) → upper-cased. Task 1 test `normalizes code`.
- Visitor is host of the mid-game room A → confirm still appears (leaving abandons the game for everyone). Task 2 test `asks when active room is mid-game` covers phase; copy warns in Task 3.

---

### Task 1: Pending join + nickname helpers

**Files:**
- Create: `src/lib/pendingJoin.ts`
- Test: `src/lib/__tests__/pendingJoin.test.ts`

**Interfaces:**
- Produces:
  - `type PendingJoin = { code: string; asSpectator: boolean; ts: number }`
  - `PENDING_JOIN_KEY = 'pending_join_v1'`, `PENDING_JOIN_TTL_MS = 30 * 60_000`
  - `parsePendingJoin(raw: string | null, now: number): PendingJoin | null` — null on missing/garbage/stale
  - `makePendingJoin(code: string, asSpectator: boolean, now: number): PendingJoin` — upper-cases code
  - `savePendingJoin(p: PendingJoin): Promise<void>`, `loadPendingJoin(now?: number): Promise<PendingJoin | null>` (clears stale), `clearPendingJoin(): Promise<void>` — AsyncStorage, like `activeRoom.ts`
  - `isPlaceholderName(name: string | null | undefined): boolean` — empty/whitespace or `/^guest/i`
  - `pickPrefillName(candidates: Array<string | null | undefined>): string` — first non-placeholder, trimmed, else `''`
  - `isValidNickname(name: string): boolean` — trimmed length 1–20 and not placeholder

- [ ] **Step 1: Write failing tests** — `parsePendingJoin` returns object for fresh JSON; `ignores stale pending join` (ts = now − 31 min → null); garbage string → null; `normalizes code` (`makePendingJoin('k7q2pa', false, 0).code === 'K7Q2PA'`); `isPlaceholderName('Guest')`, `('guest #4821')`, `('  ')` true, `('Andrey')` false; `pickPrefillName(['Guest', 'Guest #12', ' Andrey '])` → `'Andrey'`, all placeholders → `''`; `isValidNickname('')` false, 21 chars false, `'Ryabina'` true, `'Guest'` false.
- [ ] **Step 2: Run** `npx jest src/lib/__tests__/pendingJoin.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement** in `src/lib/pendingJoin.ts` (AsyncStorage from `@react-native-async-storage/async-storage`, same import as `src/lib/activeRoom.ts`).
- [ ] **Step 4: Run** same command — PASS.
- [ ] **Step 5: Commit** `feat(join): pending-join storage and nickname helpers`.

### Task 2: Join flow decisions + join action

**Files:**
- Create: `src/lib/joinFlow.ts`
- Test: `src/lib/__tests__/joinFlow.test.ts`
- Modify: `src/navigation/AppNavigator.tsx:383-450` (move the join/spectate bodies out, no behaviour change yet)

**Interfaces:**
- Consumes: `gameClient.joinRoom(displayName, code)`, `gameClient.joinRoomAsSpectator(code)`, `setActiveRoom`, `subscribeRoom`, `useRoomStore` (exactly as the current guard uses them).
- Produces:
  - `type ActiveRoomInfo = { code: string; phase: string } | null`
  - `decideActiveRoomConflict(active: ActiveRoomInfo, linkCode: string): 'none' | 'same' | 'leave-silently' | 'ask'` — `null` → none; same code → same; phase `waiting`/`finished` → leave-silently; anything else → ask
  - `mapJoinError(raw: string, asSpectator: boolean): string` — i18n key; spectator: reuse the existing `errMap` from the guard (`spectator.tooMany`, `spectator.cannotJoinAsPlayerAndSpectator`, `spectator.roomNotFound`, `spectator.roomFinished`, fallback `spectator.cannotJoin`); player: `room_not_found`→`join.errorNotFound`, `room_full`→`join.errorFull`, `room_finished`/`not_waiting`→`join.errorStarted`, fallback `join.errorGeneric`
  - `type JoinOutcome = { ok: true; target: 'WaitingRoom' | 'GameTable' } | { ok: false; errorKey: string }`
  - `performJoin(args: { code: string; asSpectator: boolean; displayName: string }): Promise<JoinOutcome>` — player → `WaitingRoom`, spectator → `GameTable`; never alerts; catches throws → `join.errorGeneric`
  - `getActiveRoomInfo(): Promise<ActiveRoomInfo>` — reads `getActiveRoom()` + `get_room_state` (as `tryRestoreActiveRoom` does) and returns `{ code, phase }`

- [ ] **Step 1: Write failing tests** for `decideActiveRoomConflict` (null→none; `{code:'AAAAAA',phase:'playing'}` vs `'AAAAAA'`→same; waiting→leave-silently; finished→leave-silently; `asks when active room is mid-game` for `betting`, `playing`, `scoring`, `paused`) and `mapJoinError` (each mapping above incl. substring match like `'Error: room_not_found'`).
- [ ] **Step 2: Run** `npx jest src/lib/__tests__/joinFlow.test.ts` — FAIL.
- [ ] **Step 3: Implement** `src/lib/joinFlow.ts`; check the real error strings returned by `supabase/functions/game-action/actions/joinRoom.ts` and use them in the player map (adjust the test if names differ).
- [ ] **Step 4: Replace** the inline join/spectate code in `NavigatorGuard` with `performJoin` + `navigation.navigate(target, target === 'GameTable' ? { isMultiplayer: true } : undefined)`; on failure keep a temporary `alert` (removed in Task 4).
- [ ] **Step 5: Run** `npx jest` and `npx tsc --noEmit 2>&1 | grep -v '^supabase/functions'` — all pass, no output.
- [ ] **Step 6: Commit** `refactor(join): extract join flow and conflict decision`.

### Task 3: JoinRoom screen + route + i18n

**Files:**
- Create: `src/screens/JoinRoomScreen.tsx`
- Modify: `src/navigation/AppNavigator.tsx` (`RootStackParamList` + `Stack.Screen name="JoinRoom"` next to `Lobby`), `src/components/AuthModal.tsx` (add optional `onSignedIn?: () => void`, called when sign-in succeeds), `src/i18n/locales/{en,ru,es,fr}.json`

**Interfaces:**
- Consumes: Task 1 helpers, Task 2 `performJoin`, `GoogleButton` (`onPress={connectGoogle}` — same flow as `AuthScreen.tsx:187`), `AuthModal`.
- Produces: route `JoinRoom: { code: string; asSpectator: boolean; errorKey?: string }`; screen props `onJoined(target)`, `onGoToLobby()`.

Behaviour: on mount `savePendingJoin`; prefill `pickPrefillName([authStore.displayName, await getPlayerName()])`; submit disabled unless `isValidNickname`; on submit → `setPlayerName` + `useAuthStore.setDisplayName` → `performJoin({ displayName: nickname, ... })` → success: `clearPendingJoin()` + `onJoined(target)`; failure: show `t(errorKey)` in `join-error`. If `errorKey` route param present, show it on mount. "Go to lobby" → `clearPendingJoin()` + `onGoToLobby()`. Email → `AuthModal` with `onSignedIn` → `performJoin` with `authStore.displayName`. Primary button in the bottom part of the screen; desktop: centered card max 420px.

i18n keys (`join.*`): `title` ("You're invited to room {{code}}"), `titleSpectator` ("You're invited to watch room {{code}}"), `google`, `email`, `or`, `nickname`, `nicknamePlaceholder`, `submit` ("Join as guest"), `submitSpectator` ("Watch as guest"), `toLobby`, `errorNotFound`, `errorFull`, `errorStarted`, `errorGeneric`, `switchTitle` ("You're in a game in room {{from}}"), `switchBody` ("Leave it and go to room {{to}}? If you're the host, the game ends for everyone."), `switchLeave`, `switchStay`.

- [ ] **Step 1: Build the screen** with testIDs `join-screen`, `join-google`, `join-email`, `join-nickname`, `join-submit`, `join-error`, `join-to-lobby`.
- [ ] **Step 2: Add the keys** to all four locales textually.
- [ ] **Step 3: Verify** `npx tsc --noEmit 2>&1 | grep -v '^supabase/functions'` — no output; `node -e` JSON.parse on each locale — ok.
- [ ] **Step 4: Commit** `feat(join): JoinRoom screen with sign-in or nickname`.

### Task 4: Navigator: one startup decision, resume after Google, conflict confirm

**Files:**
- Modify: `src/navigation/AppNavigator.tsx` (`NavigatorGuard` join block, `RejoinGuard` rejoin effect lines 260-280)
- Modify: `src/lib/joinFlow.ts` (+ test)

**Interfaces:**
- Produces: `resolveStartup(args: { linkCode: string | null; linkSpectator: boolean; pending: PendingJoin | null; isRegistered: boolean; active: ActiveRoomInfo }): { kind: 'rejoin' } | { kind: 'join-now'; code: string; asSpectator: boolean } | { kind: 'join-screen'; code: string; asSpectator: boolean } | { kind: 'confirm-switch'; from: string; code: string; asSpectator: boolean } | { kind: 'same-room' }`

Rules: link source = `linkCode ?? pending?.code`; no source → `rejoin` (current behaviour). Conflict first: `decideActiveRoomConflict` → `same` → `same-room` (rejoin it); `ask` → `confirm-switch`; `leave-silently` → leave (via `gameClient.leaveRoom` + `clearActiveRoom`) then continue; then `isRegistered` → `join-now`, else `join-screen`.

- [ ] **Step 1: Write failing tests** for `resolveStartup`: no link+no pending → rejoin; link+guest+no active → join-screen; pending only (post-Google) + registered → join-now; link equals active code → same-room; link + active mid-game → confirm-switch with `from`; link + active waiting + registered → join-now.
- [ ] **Step 2: Run** `npx jest src/lib/__tests__/joinFlow.test.ts` — FAIL.
- [ ] **Step 3: Implement** `resolveStartup`; run — PASS.
- [ ] **Step 4: Wire** a single startup effect (after `isInitialized`) that: persists the link as pending, strips the URL, computes `resolveStartup`, and navigates. `RejoinGuard`'s rejoin effect runs only for `kind === 'rejoin' | 'same-room'` (move it under the same decision; no second independent rejoin). `confirm-switch` renders a `ConfirmModal` (`src/components/ConfirmModal.tsx`) with testIDs `join-switch-confirm` / `join-switch-stay`: Leave → existing leave flow then continue as `join-now`/`join-screen`; Stay → `clearPendingJoin()` + rejoin. `join-now` failure → navigate `JoinRoom` with `errorKey` (no alert). Remove the temporary alert from Task 2.
- [ ] **Step 5: Verify** `npx jest` passes; tsc clean; `npm run test:lint` shows no new orphans; run `npm run test:lint -- --update-todo`.
- [ ] **Step 6: Commit** `feat(join): gate invite links, resume after Google, confirm room switch`.

### Task 5: Smoke coverage

**Files:**
- Create: `tests/smoke/join-link.spec.ts`

- [ ] **Step 1: Write** two tests using the `MOBILE_VP` profile from `tests/smoke/chat-tooltip.spec.ts`:
  - `join link with bad code shows the gate and an inline error` — `page.goto('/join/ZZZZZZ')`; `join-screen` visible; `join-nickname` value does not start with "Guest"; `join-submit` disabled while empty; fill `Ryabina`; click submit; `join-error` visible; no `dialog` event fired.
  - `guest joins via link with a nickname the host sees` — host context `createRoomAsHost` (fixtures/multiplayer); guest context opens `/join/<code>`, fills `Ryabina`, submits; host page shows text `Ryabina` in the WaitingRoom within 15s.
- [ ] **Step 2: Run** `npx playwright test tests/smoke/join-link.spec.ts` against the :8081 dev server — 2 passed.
- [ ] **Step 3: Run** `npm run smoke` — all green.
- [ ] **Step 4: Commit** `test(smoke): invite-link gate`.
