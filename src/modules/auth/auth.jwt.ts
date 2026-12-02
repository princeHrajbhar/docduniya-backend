import jwt, { type JwtPayload } from 'jsonwebtoken';
import type { UserRole } from './auth.model.js';

const ACCESS_TOKEN_TTL = '15m';
const ACCESS_TOKEN_ALGORITHM = 'HS256' as const;

const getSecret = (key: string): string => {
  const secret = process.env[key];
  if (!secret) throw new Error(`Missing required env var: ${key}`);
  return secret;
};

export interface AccessTokenPayload {
  userId: string;
  role: UserRole;
  sessionId: string;
  tokenType: 'access';
}

export const generateAccessToken = (
  payload: Omit<AccessTokenPayload, 'tokenType'>,
): string => {
  return jwt.sign(
    { ...payload, tokenType: 'access' },
    getSecret('JWT_ACCESS_SECRET'),
    {
      algorithm: ACCESS_TOKEN_ALGORITHM,
      expiresIn: ACCESS_TOKEN_TTL,
    },
  );
};

export const verifyAccessToken = (token: string): AccessTokenPayload => {
  const decoded = jwt.verify(token, getSecret('JWT_ACCESS_SECRET'), {
    algorithms: [ACCESS_TOKEN_ALGORITHM],
  });

  if (typeof decoded === 'string' || !isValidAccessPayload(decoded)) {
    throw new jwt.JsonWebTokenError('Invalid access token payload');
  }

  return decoded;
};

export const generateAccessTokenForSession = (
  userId: string,
  role: UserRole,
  sessionId: string,
): string => generateAccessToken({ userId, role, sessionId });

function isValidAccessPayload(payload: JwtPayload): payload is JwtPayload & AccessTokenPayload {
  return (
    typeof payload.userId === 'string' &&
    typeof payload.sessionId === 'string' &&
    typeof payload.role === 'string' &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(payload.role) &&
    payload.tokenType === 'access'
  );
}
