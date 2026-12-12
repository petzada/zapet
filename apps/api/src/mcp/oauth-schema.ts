// Nomes das tabelas e colunas do servidor OAuth do MCP (plugins `jwt()` e `mcp()` do Better
// Auth) no schema `auth`, em snake_case, como as do login (migration 0002_auth). A migration
// 0018_mcp cria exatamente estas tabelas; o teste com `validateSchema` confere que batem.

/** `fooBarId` → `foo_bar_id`; `requirePKCE` → `require_pkce`. */
function snake(field: string): string {
  return field.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

function fields(names: readonly string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, snake(name)]));
}

/** Chaves de assinatura dos access tokens (JWT, RFC 9068). A privada vai cifrada pelo plugin. */
export const JWT_SCHEMA = {
  jwks: {
    modelName: 'jwks',
    fields: fields(['publicKey', 'privateKey', 'createdAt', 'expiresAt']),
  },
};

const TOKEN_FIELDS = [
  'clientId',
  'sessionId',
  'userId',
  'referenceId',
  'authorizationCodeId',
  'requestedUserInfoClaims',
  'expiresAt',
  'createdAt',
] as const;

export const OAUTH_SCHEMA = {
  oauthClient: {
    modelName: 'oauth_clients',
    fields: fields([
      'clientId',
      'clientSecret',
      'clientDiscoveryId',
      'skipConsent',
      'enableEndSession',
      'subjectType',
      'clientCredentialsScopes',
      'userId',
      'createdAt',
      'updatedAt',
      'softwareId',
      'softwareVersion',
      'softwareStatement',
      'redirectUris',
      'postLogoutRedirectUris',
      'backchannelLogoutUri',
      'backchannelLogoutSessionRequired',
      'tokenEndpointAuthMethod',
      'applicationType',
      'jwksUri',
      'grantTypes',
      'responseTypes',
      'requirePKCE',
      'dpopBoundAccessTokens',
      'referenceId',
    ]),
  },
  oauthResource: {
    modelName: 'oauth_resources',
    fields: fields([
      'accessTokenTtl',
      'refreshTokenTtl',
      'signingAlgorithm',
      'signingKeyId',
      'allowedScopes',
      'customClaims',
      'dpopBoundAccessTokensRequired',
      'createdAt',
      'updatedAt',
      'policyVersion',
    ]),
  },
  oauthClientResource: {
    modelName: 'oauth_client_resources',
    fields: fields(['clientId', 'resourceId', 'createdAt']),
  },
  oauthRefreshToken: {
    modelName: 'oauth_refresh_tokens',
    fields: fields([
      ...TOKEN_FIELDS,
      'rotatedAt',
      'rotationReplayResponse',
      'rotationReplayExpiresAt',
      'authTime',
    ]),
  },
  oauthAccessToken: {
    modelName: 'oauth_access_tokens',
    fields: fields([...TOKEN_FIELDS, 'refreshId']),
  },
  oauthConsent: {
    modelName: 'oauth_consents',
    fields: fields([
      'clientId',
      'userId',
      'referenceId',
      'requestedUserInfoClaims',
      'createdAt',
      'updatedAt',
    ]),
  },
  oauthClientAssertion: {
    modelName: 'oauth_client_assertions',
    fields: fields(['expiresAt']),
  },
};
