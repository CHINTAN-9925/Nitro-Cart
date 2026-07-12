import type {
  AuthTokens,
  BattlePassPurchaseResponse,
  BattlePassView,
  DailyChallengesResponse,
  InventoryResponse,
  LeaderboardResponse,
  LeaderboardType,
  LeavePenaltyResponse,
  Loadout,
  MatchmakingStatus,
  PlayerProfile,
  PurchaseResponse,
  ShopResponse,
} from '@nitro-clash/shared';

const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:3000';
const ACCESS_KEY = 'nitro_access';
const REFRESH_KEY = 'nitro_refresh';
const PID_KEY = 'nitro_pid';

/**
 * Typed REST client for the Nitro Clash API. Persists tokens in localStorage,
 * transparently refreshes an expired access token once, and exposes every
 * resource the menu screens need. All economy authority lives on the server —
 * this is a thin transport.
 */
export class ApiClient {
  private access: string | null = localStorage.getItem(ACCESS_KEY);
  private refresh: string | null = localStorage.getItem(REFRESH_KEY);
  playerId: string | null = localStorage.getItem(PID_KEY);

  get isLoggedIn(): boolean {
    return this.access !== null;
  }

  private store(t: AuthTokens): void {
    this.access = t.accessToken;
    this.refresh = t.refreshToken;
    this.playerId = t.playerId;
    localStorage.setItem(ACCESS_KEY, t.accessToken);
    localStorage.setItem(REFRESH_KEY, t.refreshToken);
    localStorage.setItem(PID_KEY, t.playerId);
  }

  logout(): void {
    this.access = this.refresh = this.playerId = null;
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
    localStorage.removeItem(PID_KEY);
  }

  // ---- Auth ----

  async guest(): Promise<AuthTokens> {
    const t = await this.raw<AuthTokens>('POST', '/auth/guest');
    this.store(t);
    return t;
  }
  async register(email: string, password: string, displayName?: string): Promise<AuthTokens> {
    const t = await this.raw<AuthTokens>('POST', '/auth/register', { email, password, displayName });
    this.store(t);
    return t;
  }
  async login(email: string, password: string): Promise<AuthTokens> {
    const t = await this.raw<AuthTokens>('POST', '/auth/login', { email, password });
    this.store(t);
    return t;
  }
  async link(email: string, password: string): Promise<PlayerProfile> {
    return this.authed<PlayerProfile>('POST', '/auth/link', { email, password });
  }

  /** Try to refresh the access token. Returns false if not possible. */
  private async tryRefresh(): Promise<boolean> {
    if (!this.refresh) return false;
    try {
      const { accessToken } = await this.raw<{ accessToken: string }>('POST', '/auth/refresh', {
        refreshToken: this.refresh,
      });
      this.access = accessToken;
      localStorage.setItem(ACCESS_KEY, accessToken);
      return true;
    } catch {
      return false;
    }
  }

  // ---- Resources ----

  me(): Promise<PlayerProfile> {
    return this.authed<PlayerProfile>('GET', '/players/me');
  }
  setDisplayName(displayName: string): Promise<PlayerProfile> {
    return this.authed<PlayerProfile>('PATCH', '/players/me', { displayName });
  }
  inventory(): Promise<InventoryResponse> {
    return this.authed<InventoryResponse>('GET', '/inventory');
  }
  loadout(): Promise<{ loadout: Loadout }> {
    return this.authed<{ loadout: Loadout }>('GET', '/inventory/loadout');
  }
  equip(slot: string, itemId: string): Promise<{ loadout: Loadout }> {
    return this.authed<{ loadout: Loadout }>('POST', '/inventory/equip', { slot, itemId });
  }
  shop(): Promise<ShopResponse> {
    return this.authed<ShopResponse>('GET', '/shop/items');
  }
  purchase(itemId: string, currency: 'soft' | 'premium'): Promise<PurchaseResponse> {
    return this.authed<PurchaseResponse>('POST', '/shop/purchase', { itemId, currency });
  }
  challenges(): Promise<DailyChallengesResponse> {
    return this.authed<DailyChallengesResponse>('GET', '/challenges/daily');
  }
  // Phase 5: battle pass.
  battlePass(): Promise<BattlePassView> {
    return this.authed<BattlePassView>('GET', '/battlepass');
  }
  buyBattlePass(): Promise<BattlePassPurchaseResponse> {
    return this.authed<BattlePassPurchaseResponse>('POST', '/battlepass/purchase');
  }
  leavePenalty(): Promise<LeavePenaltyResponse> {
    return this.authed<LeavePenaltyResponse>('POST', '/players/leave-penalty');
  }
  leaderboard(type: LeaderboardType, scope = 'global'): Promise<LeaderboardResponse> {
    return this.raw<LeaderboardResponse>('GET', `/leaderboard/${type}?scope=${scope}&limit=50`);
  }

  // ---- Matchmaking ----

  queue(): Promise<MatchmakingStatus> {
    return this.authed<MatchmakingStatus>('POST', '/matchmaking/queue');
  }
  cancelQueue(): Promise<MatchmakingStatus> {
    return this.authed<MatchmakingStatus>('DELETE', '/matchmaking/queue');
  }
  matchmakingStatus(): Promise<MatchmakingStatus> {
    return this.authed<MatchmakingStatus>('GET', '/matchmaking/status');
  }

  // ---- Transport ----

  private async authed<T>(method: string, path: string, body?: unknown): Promise<T> {
    try {
      return await this.raw<T>(method, path, body, this.access);
    } catch (err) {
      if (err instanceof ApiHttpError && err.status === 401 && (await this.tryRefresh())) {
        return this.raw<T>(method, path, body, this.access);
      }
      throw err;
    }
  }

  private async raw<T>(method: string, path: string, body?: unknown, token?: string | null): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers['authorization'] = `Bearer ${token}`;
    const res = await fetch(`${API_URL}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      let message = res.statusText;
      try {
        message = (await res.json()).error ?? message;
      } catch {
        /* non-JSON error */
      }
      throw new ApiHttpError(res.status, message);
    }
    return (await res.json()) as T;
  }
}

export class ApiHttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiHttpError';
  }
}

export const api = new ApiClient();
