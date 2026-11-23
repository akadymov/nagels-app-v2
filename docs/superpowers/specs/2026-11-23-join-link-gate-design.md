# Join-link gate: sign in or pick a nickname before entering a room

Status: approved by Akula 2026-11-23.

## Intent

An invite link (`/join/CODE`) is the main way new players arrive. Today the
link silently creates an anonymous session and seats the visitor under
whatever name `authStore` holds — "Guest" for a first-timer — so friends
around the table can't tell who is who. Akula wants a visitor who is not
signed in to be offered sign-in first, and, if they decline, to pick a
nickname before they are seated.

Source: in-app feedback 2026-11-22 ("при переходе по ссылке на комнату…").

## Goals

- A non-registered visitor opening `/join/CODE` lands on a dedicated Join
  screen before being seated.
- The screen offers: sign in with Google, sign in with email, or play as
  guest with a nickname.
- The nickname field is pre-filled with the visitor's last nickname
  (if any, and not "Guest"); one tap on "Join" seats them (option A,
  chosen by Akula — the screen is shown to every non-registered visitor,
  including returning guests).
- A registered (non-anonymous) user skips the screen and is seated
  straight away, as today.
- After Google sign-in round-trips through `/auth/callback`, the join
  resumes automatically for the same code.
- Spectator links (`/join/CODE?as=spectator`) use the same screen; the
  primary button reads "Watch" and joins as spectator.
- Errors (room not found, finished, full, too many spectators) render on
  the screen instead of `window.alert()`.

## Non-goals

- Changing the in-lobby join-by-code flow (LobbyScreen) — untouched.
- Discord Activity: it never routes through `/join/` (identity comes from
  Discord); leave it as is.
- Fixing the separate May bug "lobby nickname not applied in room until
  Done in settings" — related, but its own task. The Join screen must
  however make sure ITS nickname reaches the room (see below).
- Native (iOS/Android app) deep links `nagels://join/...` — web only for
  now; native keeps current behaviour.

## Anti-goals

- The gate must not lose people: no mandatory sign-in, no more than one
  tap for a returning guest, no dead end if sign-in fails or is cancelled.
- Never seat a guest under the literal name "Guest".

## Constraints

- Mobile-first (see `.claude/rules/mobile-first.md`): 6.1"–6.7", thumb-zone
  primary button, 44pt targets; desktop must also look sane.
- i18n EN / RU / ES (+ FR, which exists in locales). Locale JSON files
  contain duplicate keys — edit them textually, never round-trip through
  a JSON parser.
- Tests must not trigger external side effects (principles §8). Join does
  not notify anyone today; keep it that way.
- Google sign-in redirects the whole tab away and back. The main Google
  button flow (`GoogleButton` → `connectGoogle` / `linkGoogleToAnonymous`
  in `authService.ts`) returns to `window.location.origin`; an account
  that already exists goes through `OAuthCollisionModal`
  (`identity_already_exists` → local sign-out → `signInWithGoogle()`),
  i.e. possibly two round trips. `/auth/callback` is already the
  EmailConfirmed route. The current guard strips `/join/CODE` from the
  URL immediately, so the code must be persisted across all of this.

## Approaches considered

1. **Dedicated Join screen (chosen).** New route `join/:code`; the
   navigator guard sends non-registered visitors there instead of
   auto-joining. Clean, refresh-safe, easy to smoke-test. Cost: a new
   screen and route.
2. Modal over Welcome, triggered by the existing guard. No new route, but
   the logic stays inside the already-crowded `NavigatorGuard` and
   behaves worse on refresh.
3. Redirect into Lobby with the code pre-filled. Cheapest, but drops a
   newcomer into the general lobby to work out what to press.

Akula picked 1.

## Design

### Flow

```
/join/CODE[?as=spectator]
  └─ wait for auth init (anonymous session is created as today)
      ├─ registered user (user && !isGuest) → join immediately (current code path)
      └─ otherwise → JoinRoom screen
            ├─ Google → (pending join already persisted) → existing GoogleButton flow
            │        → returns to origin (maybe via collision modal, 2nd hop)
            │        → on app start, pending join found + registered → join immediately
            ├─ Email → AuthModal; on successful sign-in → join immediately
            └─ Guest: nickname (prefilled) → [Join / Watch]
                     → save nickname (local + profile) → joinRoom(nickname, code)
```

### Screen sketch (mobile)

```
          Nägels
   You're invited to room
          K7Q2PA

   [  Continue with Google  ]
   [  Sign in with email    ]

   ───────────  or  ───────────

   Nickname
   [ Andrey______________ ]
   [      Join as guest  →  ]   ← primary, thumb zone
   (error text here, if any)
```

Spectator link: subtitle "You're invited to watch room K7Q2PA", primary
button "Watch as guest".

### Pending join persistence

Store `{ code, asSpectator, ts }` in `localStorage` under one key when the
visitor lands on `/join/CODE`, clear it once a join succeeds or the user
leaves the Join screen deliberately ("Go to lobby"). It must survive
`clearLocalGuestState()` (today that only removes `active_room_id_v1` and
`player_name`, so it does). Resume is URL-independent: once auth is
initialised (any landing URL — origin, `/auth/callback`), if a pending
join younger than 30 minutes exists, route as from a fresh `/join/CODE`
(registered → join; else → Join screen). The existing module-level
`_initialJoinCode` capture stays as the first source. [builder's call]

Google uses the existing `GoogleButton` component and its flow (same as
Welcome/Auth screens), not `linkGoogle()` — one consistent path, and the
collision case is already handled. [builder's call]

### Nickname

- Prefill order: `authStore.displayName` → stored player name
  (`getPlayerName` in `src/lib/supabase/auth`) → empty. Any name that
  starts with "Guest" (case-insensitive — covers the store default
  `'Guest'` and the auto-generated `Guest #NNNN`) counts as empty and is
  never prefilled. [builder's call]
- Validation: trimmed, 1–20 chars (reuse whatever limit the lobby
  nickname input uses), must not start with "Guest". Join button is
  disabled while invalid.
- Spectators: the nickname is saved locally/profile only (chat messages
  carry the sender's display name); `join_room_as_spectator` takes no
  name and is NOT changed — no migration. [builder's call]
- On join: save via the same helper the Lobby uses (`setPlayerName` /
  `authStore.setDisplayName`) so the name sticks for next time, then call
  `gameClient.joinRoom(nickname, code)` with that exact name, so the seat
  carries it regardless of the separate May bug.

### Errors

Map `joinRoom` / `joinRoomAsSpectator` errors to i18n keys (reuse the
existing `spectator.*` keys and add `join.*` for player-side ones), show
inline under the button, keep the screen usable (retry, or "Go to lobby"
link). A registered user whose auto-join fails is also routed to the Join
screen, in its error state, instead of `alert()`. [builder's call]

`AuthModal` has only `onClose`; add an `onSignedIn` callback (or watch
`isGuest` flip to false) to continue the join after email sign-in.
[builder's call]

### Visitor already has an active room (decided by Akula: ask)

`RejoinGuard` sends anyone with a stored `active_room_id_v1` back to that
room on startup. A pending join link takes precedence over the silent
rejoin, resolved like this:

- active room is the same code as the link → just rejoin it;
- active room is in `waiting` or `finished` (or no longer exists) → leave
  it silently and continue with the link;
- active room is mid-game (`betting`/`playing`/`scoring`/paused) → show a
  confirm: "You're in a game in room A. Leave it and go to room B?"
  — Leave → existing leave flow, then continue with the link;
  — Stay → drop the pending join, rejoin room A.

The rejoin guard and the join flow must run as one decision, not race.

### testIDs (new)

`join-screen`, `join-google`, `join-email`, `join-nickname`,
`join-submit`, `join-error`, `join-to-lobby`, `join-switch-confirm`,
`join-switch-stay`.

## Left to the builder

- Exact file placement (`src/screens/JoinRoomScreen.tsx` expected) and
  refactoring the join/spectate logic out of `NavigatorGuard` into a
  reusable helper both the guard and the screen call.
- Desktop layout details (centered card is fine).
- Smoke coverage: one spec — anonymous context opens `/join/CODE` of a
  room created by a second context, sees `join-screen`, enters a
  nickname, joins, and the host sees that nickname in the WaitingRoom.
