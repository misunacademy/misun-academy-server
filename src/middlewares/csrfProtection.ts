import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import env from '../config/env.js';
import { getTrustedFrontendUrls } from '../config/trustedOrigins.js';

const COOKIE_NAME = 'XSRF-TOKEN';
const TOKEN_LENGTH = 32;

function generateToken(): string {
  return crypto.randomBytes(TOKEN_LENGTH).toString('hex');
}

function getSharedDomain(hostname: string): string | undefined {
  // Prefer the explicitly configured auth cookie domain (same one Better Auth
  // uses for cross-subdomain cookies). Guessing "last two labels" is wrong for
  // multi-part public suffixes like .com.bd, where it would target the suffix.
  const configured = env.AUTH_COOKIE_DOMAIN?.trim();
  if (configured) {
    const bare = configured.replace(/^\./, '').toLowerCase();
    const host = hostname.toLowerCase();
    if (host === bare || host.endsWith(`.${bare}`)) return `.${bare}`;
  }
  return guessSharedDomain(hostname);
}

const MULTIPART_SLDS = new Set(['com', 'co', 'org', 'net', 'ac', 'edu', 'gov']);

function guessSharedDomain(hostname: string): string | undefined {
  const parts = hostname.split('.');
  // IP / localhost / single-label hosts can't share cookies — no domain attr.
  if (parts.length < 2 || parts.some((p) => p === '')) return undefined;
  // Skip raw IPs (v4) — a domain attribute would be rejected by browsers.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return undefined;
  // Multi-part public suffix (api.example.com.bd → .example.com.bd, never
  // .com.bd, which browsers reject and which would target every .com.bd site).
  const tld = parts[parts.length - 1];
  const sld = parts[parts.length - 2];
  if (tld.length === 2 && MULTIPART_SLDS.has(sld)) {
    return parts.length >= 3 ? '.' + parts.slice(-3).join('.') : undefined;
  }
  // Two-label apex (example.com) is already shareable as-is.
  if (parts.length === 2) return '.' + hostname;
  // Three+ labels: share the registrable parent (last two labels), NOT three.
  // app.misunacademy.com -> .misunacademy.com (was: .app.misunacademy.com).
  return '.' + parts.slice(-2).join('.');
}

const getTrustedOrigins = (): string[] => {
  return getTrustedFrontendUrls();
};

function isTrustedOrigin(origin: string): boolean {
  const trusted = getTrustedOrigins();
  return trusted.some((to) => {
    const normalized = to.replace(/\/+$/, '');
    return origin === normalized || origin.startsWith(normalized + '/');
  });
}

export { getSharedDomain };

function setCsrfCookie(req: Request, res: Response): void {
  if (req.cookies?.[COOKIE_NAME]) return;

  const token = generateToken();
  const sharedDomain = getSharedDomain(req.hostname);

  res.cookie(COOKIE_NAME, token, {
    httpOnly: false,
    sameSite: env.NODE_ENV === 'production' ? 'none' : 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    ...(sharedDomain ? { domain: sharedDomain } : {}),
  });
}

const CSRF_EXEMPT_PATHS = [
  '/payments/status',
  '/payments/webhook',
  '/bootcamp/payments/status',
  '/bootcamp/payments/webhook',
  '/digital-products/payments/status',
  '/digital-products/payments/webhook',
  '/digital-products/checkout/sslcommerz',
];

export const csrfProtection = (req: Request, res: Response, next: NextFunction) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    setCsrfCookie(req, res);
    return next();
  }

  if (CSRF_EXEMPT_PATHS.some((p) => req.path.startsWith(p))) {
    return next();
  }

  const existingCookie = req.cookies?.[COOKIE_NAME];
  const headerToken = req.headers['x-csrf-token'] as string | undefined;

  // Double-submit cookie pattern (works when client can read the cookie via JS)
  if (existingCookie && headerToken) {
    if (headerToken === existingCookie) {
      return next();
    }
    return res.status(403).json({
      success: false,
      message: 'CSRF protection: Invalid X-CSRF-Token',
    });
  }

  // Fallback: Origin/Referer validation for cross-origin setups
  const origin = req.headers['origin'] as string | undefined;
  if (origin && isTrustedOrigin(origin)) {
    return next();
  }

  const referer = req.headers['referer'] as string | undefined;
  if (referer && isTrustedOrigin(referer)) {
    return next();
  }

  return res.status(403).json({
    success: false,
    message: 'CSRF protection: Missing X-CSRF-Token header',
  });
};
