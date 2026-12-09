import { Request, Response, NextFunction } from 'express';
import { getAuth } from '../config/betterAuth.js';
import { StatusCodes } from 'http-status-codes';
import { Role } from '../types/role.js';
import { UserStatus } from '../types/common.js';
import { fromNodeHeaders } from 'better-auth/node';
import { logger } from '../config/logger.js';
import mongoose from 'mongoose';

/*
 * Better Auth's cookie cache (5 min, JWE) lets getSession() answer from the
 * cookie alone, so a suspended or demoted user could keep their old status /
 * role for up to 5 minutes. Re-read role + status from the users collection
 * (one _id point read) with a short per-process cache, so changes apply within
 * USER_STATE_TTL_MS. Admin actions call invalidateUserState() for this
 * instance; other instances catch up within the TTL.
 */
const USER_STATE_TTL_MS = 15_000;
type FreshUserState = { role?: Role; status?: UserStatus } | null;
const userStateCache = new Map<string, { value: FreshUserState; expiresAt: number }>();

export const invalidateUserState = (userId: string) => {
  userStateCache.delete(String(userId));
};

const getFreshUserState = async (userId: string): Promise<FreshUserState | undefined> => {
  const cached = userStateCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const db = mongoose.connection.db;
  if (!db || !mongoose.Types.ObjectId.isValid(userId)) return undefined;

  const doc = await db
    .collection('users')
    .findOne({ _id: new mongoose.Types.ObjectId(userId) }, { projection: { role: 1, status: 1 } });
  const value: FreshUserState = doc ? { role: doc.role as Role, status: doc.status as UserStatus } : null;

  if (userStateCache.size > 10_000) userStateCache.clear();
  userStateCache.set(userId, { value, expiresAt: Date.now() + USER_STATE_TTL_MS });
  return value;
};


// Extend Express Request to include user data
declare module 'express-serve-static-core' {
  interface Request {
    user?: {
      id: string;
      email: string;
      name: string;
      role: Role;
      status: UserStatus;
      emailVerified: boolean;
    };
    session?: any;
  }
}

/**
 * Middleware to verify Better Auth session and attach user to request
 */
export const requireAuth = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const auth = getAuth();
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers as any),
    });

    if (!session || !session.user) {
      return res.status(StatusCodes.UNAUTHORIZED).json({
        success: false,
        message: 'Authentication required. Please log in.',
        correlationId: req.correlationId,
      });
    }

    // Check if email is verified (Better Auth uses boolean for emailVerified)
    if (!session.user.emailVerified) {
      return res.status(StatusCodes.FORBIDDEN).json({
        success: false,
        message: 'Please verify your email address before accessing this resource.',
        correlationId: req.correlationId,
      });
    }

    // Current role/status from the DB (falls back to the session copy only
    // if the DB is unreachable). A deleted user row means no access.
    const fresh = await getFreshUserState(session.user.id);
    if (fresh === null) {
      return res.status(StatusCodes.UNAUTHORIZED).json({
        success: false,
        message: 'Invalid or expired session.',
        correlationId: req.correlationId,
      });
    }

    // Check if account is suspended or deleted
    const status = fresh?.status || (session.user as any).status || UserStatus.Active;
    if (status === UserStatus.Suspended) {
      return res.status(StatusCodes.FORBIDDEN).json({
        success: false,
        message: 'Your account has been suspended. Please contact support.',
        correlationId: req.correlationId,
      });
    }

    if (status === UserStatus.Deleted) {
      return res.status(StatusCodes.FORBIDDEN).json({
        success: false,
        message: 'This account no longer exists.',
        correlationId: req.correlationId,
      });
    }

    // Attach user and session to request
    req.user = {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
      role: fresh?.role || (session.user as any).role || Role.LEARNER,
      status: status,
      emailVerified: session.user.emailVerified,
    };

    req.session = session;

    next();
  } catch (error) {
    logger.error(error, 'Auth middleware error');
    return res.status(StatusCodes.UNAUTHORIZED).json({
      success: false,
      message: 'Invalid or expired session.',
      correlationId: (req as Request).correlationId,
    });
  }
};

/**
 * Middleware to require specific role(s)
 */
export const requireRole = (...allowedRoles: Role[]) => {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(StatusCodes.UNAUTHORIZED).json({
        success: false,
        message: 'Authentication required.',
      });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(StatusCodes.FORBIDDEN).json({
        success: false,
        message: 'You do not have permission to access this resource.',
      });
    }

    next();
  };
};

/**
 * Middleware to require ADMIN or SUPERADMIN role
 */
export const requireAdmin = requireRole(Role.ADMIN, Role.SUPERADMIN);

/**
 * Middleware to require SUPERADMIN role only
 */
export const requireSuperAdmin = requireRole(Role.SUPERADMIN);

/**
 * Middleware to require INSTRUCTOR role or higher
 */
export const requireInstructor = requireRole(
  Role.INSTRUCTOR,
  Role.ADMIN,
  Role.SUPERADMIN
);

/**
 * Middleware to require EMPLOYEE role or higher (admin can also access)
 */
export const requireEmployee = requireRole(
  Role.EMPLOYEE,
  Role.ADMIN,
  Role.SUPERADMIN
);

/**
 * Middleware to require LEARNER role
 */
export const requireLearner = requireRole(Role.LEARNER);


/**
 * Optional auth middleware - attaches user if session exists, but doesn't require it
 */
export const optionalAuth = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const auth = getAuth();
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers as any),
    });

    const fresh = session?.user ? await getFreshUserState(session.user.id) : undefined;
    const freshStatus = fresh?.status || (session?.user as any)?.status || UserStatus.Active;
    // A session whose user row no longer exists is treated as anonymous.
    if (session && session.user && fresh !== null) {
      req.user = {
        id: session.user.id,
        email: session.user.email,
        name: session.user.name,
        role: fresh?.role || (session.user as any).role || Role.LEARNER,
        status: freshStatus,
        emailVerified: session.user.emailVerified,
      };
      req.session = session;
    }

    next();
  } catch {
    // Silently fail for optional auth
    next();
  }
};
