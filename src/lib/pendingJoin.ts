/**
 * Remembers an invite link (/join/CODE) across a Google OAuth redirect so the
 * visitor lands back in the room after signing in. Also holds nickname rules
 * for the Join screen.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

export type PendingJoin = { code: string; asSpectator: boolean; ts: number };

export const PENDING_JOIN_KEY = 'pending_join_v1';
export const PENDING_JOIN_TTL_MS = 30 * 60_000;

export function parsePendingJoin(raw: string | null, now: number): PendingJoin | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    if (!p || typeof p.code !== 'string' || !p.code || typeof p.ts !== 'number') return null;
    if (now - p.ts > PENDING_JOIN_TTL_MS) return null;
    return { code: p.code, asSpectator: !!p.asSpectator, ts: p.ts };
  } catch {
    return null;
  }
}

export function makePendingJoin(code: string, asSpectator: boolean, now: number): PendingJoin {
  return { code: code.toUpperCase(), asSpectator, ts: now };
}

export async function savePendingJoin(p: PendingJoin): Promise<void> {
  await AsyncStorage.setItem(PENDING_JOIN_KEY, JSON.stringify(p));
}

export async function loadPendingJoin(now: number = Date.now()): Promise<PendingJoin | null> {
  const raw = await AsyncStorage.getItem(PENDING_JOIN_KEY);
  const parsed = parsePendingJoin(raw, now);
  if (!parsed && raw) await AsyncStorage.removeItem(PENDING_JOIN_KEY);
  return parsed;
}

export async function clearPendingJoin(): Promise<void> {
  await AsyncStorage.removeItem(PENDING_JOIN_KEY);
}

export function isPlaceholderName(name: string | null | undefined): boolean {
  const t = (name ?? '').trim();
  return t === '' || /^guest/i.test(t);
}

export function pickPrefillName(candidates: Array<string | null | undefined>): string {
  for (const c of candidates) {
    if (!isPlaceholderName(c)) return (c as string).trim();
  }
  return '';
}

export function isValidNickname(name: string): boolean {
  const t = name.trim();
  return t.length >= 1 && t.length <= 20 && !isPlaceholderName(t);
}

const NAME_MAX_LEN = 20;
const METADATA_NAME_KEYS = ['display_name', 'given_name', 'name', 'full_name'] as const;

/**
 * Name to seat a registered user under when joining via an invite link.
 * Prefers the store name; if that is a placeholder ("Guest…"/empty), derives
 * one from auth user_metadata. Returns null when nothing usable exists — the
 * caller should then ask for a nickname instead of seating "Guest".
 */
export function resolveRegisteredJoinName(
  storeName: string | null | undefined,
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  const candidates: unknown[] = [storeName, ...METADATA_NAME_KEYS.map((k) => metadata?.[k])];
  for (const c of candidates) {
    if (typeof c !== 'string') continue;
    const t = c.trim().slice(0, NAME_MAX_LEN).trim();
    if (!isPlaceholderName(t)) return t;
  }
  return null;
}
