import { test, expect } from '@playwright/test';
import { ensureDevServer } from '../fixtures/smoke';
import { enterLobbyAsGuest, createRoomAsHost } from '../fixtures/multiplayer';

// Full mobile profile — see tests/smoke/chat-tooltip.spec.ts for why
// `browser.newContext()` needs it spelled out.
const MOBILE_VP = {
  viewport: { width: 430, height: 932 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) ' +
    'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 ' +
    'Mobile/15E148 Safari/604.1',
} as const;

/**
 * Smoke — invite-link gate. A non-registered visitor opening
 * `/join/CODE` sees the JoinRoom screen (sign in or pick a nickname)
 * instead of being silently signed in as "Guest NNNN".
 */

test.beforeAll(async () => {
  await ensureDevServer();
});

test.describe('invite-link gate', () => {
  test('join link with bad code shows the gate and an inline error', async ({ browser }) => {
    const ctx = await browser.newContext({ ...MOBILE_VP });
    const page = await ctx.newPage();
    let dialogFired = false;
    page.on('dialog', async (d) => {
      dialogFired = true;
      await d.dismiss();
    });

    try {
      await page.goto('/join/ZZZZZZ');
      await expect(page.locator('[data-testid="join-screen"]').first()).toBeVisible({ timeout: 15_000 });

      const nick = page.locator('[data-testid="join-nickname"]').first();
      await expect(nick).toBeVisible();
      expect(await nick.inputValue()).not.toMatch(/^Guest/);

      const submit = page.locator('[data-testid="join-submit"]').first();
      await expect(submit).toBeDisabled();

      await nick.fill('Ryabina');
      await submit.click();

      await expect(page.locator('[data-testid="join-error"]').first()).toBeVisible({ timeout: 15_000 });
      expect(dialogFired).toBe(false);
    } finally {
      await ctx.close();
    }
  });

  test('guest joins via link with a nickname the host sees', async ({ browser }) => {
    const ctxHost = await browser.newContext({ ...MOBILE_VP });
    const ctxGuest = await browser.newContext({ ...MOBILE_VP });
    const host = await ctxHost.newPage();
    const guest = await ctxGuest.newPage();

    try {
      await enterLobbyAsGuest(host);
      const code = await createRoomAsHost(host, 2, 'host');

      await guest.goto(`/join/${code}`);
      await expect(guest.locator('[data-testid="join-screen"]').first()).toBeVisible({ timeout: 15_000 });
      await guest.locator('[data-testid="join-nickname"]').first().fill('Ryabina');
      await guest.locator('[data-testid="join-submit"]').first().click();

      await expect(host.getByText('Ryabina').first()).toBeVisible({ timeout: 15_000 });
    } finally {
      await ctxHost.close();
      await ctxGuest.close();
    }
  });

  // Regression: the server reuses an EXISTING room_sessions.display_name, so
  // a guest who already has a session ("Guest NNNN") used to be seated under
  // that old name. The guest first creates a room of their own (guaranteeing
  // a session row), then follows the host's link — a waiting room is left
  // silently — and picks a nickname. The host must see the nickname.
  test('returning guest (existing session) joins via link under the new nickname', async ({ browser }) => {
    const ctxHost = await browser.newContext({ ...MOBILE_VP });
    const ctxGuest = await browser.newContext({ ...MOBILE_VP });
    const host = await ctxHost.newPage();
    const guest = await ctxGuest.newPage();

    try {
      await enterLobbyAsGuest(host);
      const code = await createRoomAsHost(host, 2, 'host');

      await enterLobbyAsGuest(guest);
      await createRoomAsHost(guest, 2, 'guest-own-room');

      await guest.goto(`/join/${code}`);
      await expect(guest.locator('[data-testid="join-screen"]').first()).toBeVisible({ timeout: 15_000 });
      await guest.locator('[data-testid="join-nickname"]').first().fill('Ryabina');
      await guest.locator('[data-testid="join-submit"]').first().click();

      await expect(host.getByText('Ryabina').first()).toBeVisible({ timeout: 15_000 });
    } finally {
      await ctxHost.close();
      await ctxGuest.close();
    }
  });
});
