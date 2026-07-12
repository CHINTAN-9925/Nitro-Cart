// Central configuration, read once from the environment. Secrets never live in
// code — they come from env (see .env.example). Pre-launch security checklist.

function env(key: string, fallback?: string): string {
  const v = process.env[key];
  if (v === undefined || v === '') {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing required env var: ${key}`);
  }
  return v;
}

export const config = {
  port: Number(process.env.API_SERVER_PORT ?? process.env.PORT ?? 3000),
  host: process.env.API_HOST ?? '0.0.0.0',
  databaseUrl: env('DATABASE_URL', 'postgresql://postgres:devpass@localhost:5432/nitroclash'),
  redisUrl: env('REDIS_URL', 'redis://localhost:6379'),
  jwtSecret: env('JWT_SECRET', 'dev-jwt-secret-change-me'),
  accessTokenTtl: process.env.ACCESS_TOKEN_TTL ?? '15m',
  refreshTokenTtl: process.env.REFRESH_TOKEN_TTL ?? '7d',
  /** Shared secret required on POST /matches/complete (server-to-server). */
  matchReportSecret: env('MATCH_REPORT_SECRET', 'dev-match-secret-change-me'),
  /** Game-server ws URLs matchmaking allocates from. */
  gameServerPool: env('GAME_SERVER_POOL', 'ws://localhost:3001')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? '',
  bcryptRounds: Number(process.env.BCRYPT_ROUNDS ?? 12),
  /** CORS allow-list; '*' in dev, explicit origins in prod. */
  corsOrigin: process.env.CORS_ORIGIN ?? '*',
  isProd: process.env.NODE_ENV === 'production',
};

export type Config = typeof config;
