import type { FastifyInstance } from 'fastify';
import type {
  AuthTokens,
  GoogleAuthRequest,
  LinkRequest,
  LoginRequest,
  RefreshRequest,
  RefreshResponse,
  RegisterRequest,
} from '@nitro-clash/shared';
import { ApiError } from '../util/validation';
import type { TokenPayload } from '../plugins/auth';
import {
  googleAuth,
  linkEmail,
  login,
  registerEmail,
  registerGuest,
} from '../services/AuthService';
import { getProfile } from '../services/PlayerService';

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  const tokens = (playerId: string): AuthTokens => ({
    accessToken: app.signAccess(playerId),
    refreshToken: app.signRefresh(playerId),
    playerId,
  });

  app.post('/auth/guest', async () => {
    const player = await registerGuest();
    return tokens(player.id);
  });

  app.post<{ Body: RegisterRequest }>('/auth/register', async (req) => {
    const { email, password, displayName } = req.body ?? {};
    const player = await registerEmail(email, password, displayName);
    return tokens(player.id);
  });

  app.post<{ Body: LoginRequest }>('/auth/login', async (req) => {
    const { email, password } = req.body ?? {};
    const player = await login(email, password);
    return tokens(player.id);
  });

  app.post<{ Body: RefreshRequest }>('/auth/refresh', async (req): Promise<RefreshResponse> => {
    const { refreshToken } = req.body ?? {};
    if (!refreshToken) throw new ApiError(400, 'Missing refresh token');
    let payload: TokenPayload;
    try {
      payload = app.jwt.verify<TokenPayload>(refreshToken);
    } catch {
      throw new ApiError(401, 'Invalid refresh token');
    }
    if (payload.typ !== 'refresh') throw new ApiError(401, 'Invalid refresh token');
    return { accessToken: app.signAccess(payload.sub) };
  });

  app.post<{ Body: LinkRequest }>('/auth/link', { preHandler: [app.authenticate] }, async (req) => {
    const { email, password } = req.body ?? {};
    const player = await linkEmail(req.user.sub, email, password);
    return getProfile(player.id);
  });

  app.post<{ Body: GoogleAuthRequest }>('/auth/google', async (req) => {
    const { idToken } = req.body ?? {};
    if (!idToken) throw new ApiError(400, 'Missing idToken');
    const player = await googleAuth(idToken);
    return tokens(player.id);
  });
}
