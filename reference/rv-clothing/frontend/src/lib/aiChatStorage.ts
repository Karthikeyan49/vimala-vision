import type { ChatMessage } from "@/lib/intelligence";

/** The AI Chat transcript of one signed-in person & capability scope. Answers can hold money/multi-location figures, so it is never shared across logins or broadened scopes. */
export const AI_CHAT_KEY_PREFIX = "rv_ai_chat_v1";

export const aiChatKey = (userId: number | string | null | undefined): string => `${AI_CHAT_KEY_PREFIX}_${userId ?? "anon"}`;

export const aiChatScopeStorageKey = (userId: number | string | null | undefined): string =>
  `${AI_CHAT_KEY_PREFIX}_scope_${userId ?? "anon"}`;

export function aiChatScopeKey(
  user: {
    user_id: number;
    role: string;
    all_locations?: boolean;
    locations?: { id: number }[];
    permissions?: string[];
  } | null | undefined,
): string {
  if (!user) return "anon";
  const locs = user.all_locations
    ? "all"
    : [...(user.locations ?? [])]
        .map((l) => l.id)
        .sort((a, b) => a - b)
        .join(",");
  const perms = [...(user.permissions ?? [])].sort().join(",");
  return `${user.user_id}:${user.role}:${locs}:${perms}`;
}

export function loadAiChat(userId: number | string | null | undefined): ChatMessage[] {
  try {
    const raw = localStorage.getItem(aiChatKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed.slice(-30) as ChatMessage[]) : [];
  } catch {
    return [];
  }
}

export function saveAiChat(userId: number | string | null | undefined, messages: ChatMessage[]): void {
  try {
    localStorage.setItem(aiChatKey(userId), JSON.stringify(messages.slice(-30)));
  } catch {
    // ignore storage quota errors
  }
}

export function clearAiChat(userId: number | string | null | undefined): void {
  try {
    localStorage.removeItem(aiChatKey(userId));
  } catch {
    // ignore
  }
}

/**
 * Loads a user's saved AI chat for the given location/permission scope.
 * If the user's scope changed since the saved chat (e.g. all_locations narrowed),
 * clears the stale transcript first so prior broader answers never leak.
 */
export function loadScopedAiChat(
  userId: number | string | null | undefined,
  scopeSig: string,
): ChatMessage[] {
  try {
    const sk = aiChatScopeStorageKey(userId);
    const prevScope = localStorage.getItem(sk);
    if (prevScope !== null && prevScope !== scopeSig) {
      localStorage.removeItem(aiChatKey(userId));
      localStorage.setItem(sk, scopeSig);
      return [];
    }
    localStorage.setItem(sk, scopeSig);
  } catch {
    // ignore storage errors
  }
  return loadAiChat(userId);
}

/** Every saved transcript on this browser — the old single shared one and each person's — gone. Called on sign-out. */
export function clearAllAiChats(): void {
  try {
    const gone: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (key === AI_CHAT_KEY_PREFIX || key.startsWith(`${AI_CHAT_KEY_PREFIX}_`))) gone.push(key);
    }
    for (const key of gone) localStorage.removeItem(key);
  } catch {
    // ignore
  }
}
