import * as AuthSession from 'expo-auth-session';
import type { StoredTokens } from '@/types/music';

const DEFAULT_AUTH_ENDPOINT = 'https://accounts.spotify.com/authorize';
const DEFAULT_TOKEN_ENDPOINT = 'https://accounts.spotify.com/api/token';
const DEFAULT_SCOPES = [
  'user-read-private',
  'user-read-email',
  'user-library-read',
  'playlist-read-private',
];

export interface OAuthConfig {
  clientId: string;
  scopes: string[];
  redirectUri: string;
  discovery: AuthSession.DiscoveryDocument;
  isConfigured: boolean;
}

export function getOAuthConfig(): OAuthConfig {
  // No .env needed at launch: YouTube linking is server-side via the
  // backend device flow, so no client OAuth config is required here.
  const clientId = '';
  const authorizationEndpoint = DEFAULT_AUTH_ENDPOINT;
  const tokenEndpoint = DEFAULT_TOKEN_ENDPOINT;
  const revocationEndpoint = undefined;
  const scopes = DEFAULT_SCOPES;

  const redirectUri = AuthSession.makeRedirectUri({
    scheme: 'tunely',
    path: 'auth/callback',
  });

  return {
    clientId,
    scopes,
    redirectUri,
    discovery: {
      authorizationEndpoint,
      tokenEndpoint,
      revocationEndpoint,
    },
    isConfigured: clientId.length > 0,
  };
}

export function toStoredTokens(tokenResponse: AuthSession.TokenResponse): StoredTokens {
  const expiresAt =
    tokenResponse.expiresIn != null
      ? (tokenResponse.issuedAt + tokenResponse.expiresIn) * 1000
      : undefined;

  return {
    accessToken: tokenResponse.accessToken,
    refreshToken: tokenResponse.refreshToken,
    expiresAt,
    scope: tokenResponse.scope,
    tokenType: tokenResponse.tokenType,
  };
}

export async function exchangeAuthCodeForTokens(
  code: string,
  codeVerifier: string | undefined,
  config: OAuthConfig,
): Promise<StoredTokens> {
  const tokenResponse = await AuthSession.exchangeCodeAsync(
    {
      clientId: config.clientId,
      code,
      redirectUri: config.redirectUri,
      extraParams: codeVerifier ? { code_verifier: codeVerifier } : undefined,
    },
    { tokenEndpoint: config.discovery.tokenEndpoint! },
  );

  return toStoredTokens(tokenResponse);
}

export async function refreshStoredTokens(
  refreshToken: string,
  config: OAuthConfig,
): Promise<StoredTokens> {
  const tokenResponse = await AuthSession.refreshAsync(
    {
      clientId: config.clientId,
      refreshToken,
    },
    { tokenEndpoint: config.discovery.tokenEndpoint! },
  );

  const next = toStoredTokens(tokenResponse);
  if (!next.refreshToken) {
    next.refreshToken = refreshToken;
  }
  return next;
}

export function isTokenExpired(tokens: StoredTokens, skewMs = 60_000): boolean {
  if (!tokens.expiresAt) return false;
  return Date.now() >= tokens.expiresAt - skewMs;
}
