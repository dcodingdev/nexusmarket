import { Request, Response, NextFunction, RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { AuthUser, UserRole } from '@repo/types';

const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'access_secret';

// Explicitly typing as RequestHandler fixes the "Overload" error
export const authenticate: RequestHandler = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ message: 'Unauthorized' });
    return;
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, ACCESS_SECRET) as AuthUser;
    // We cast to any here ONLY for the assignment to avoid DB lookup logic
    (req as any).user = decoded;
    next();
  } catch (error) {
    res.status(403).json({ message: 'Invalid token' });
    return;
  }
};

export const authorize = (roles: UserRole[]): RequestHandler => {
  return (req, res, next) => {
    const user = (req as any).user;
    if (!user || !roles.includes(user.role)) {
      res.status(403).json({ message: 'Forbidden' });
      return;
    }
    next();
  };
};

export const attachAuthenticatedUser: RequestHandler = authenticate;

const getInternalSecret = (): string => {
  const secret = process.env.INTERNAL_SERVICE_SECRET || process.env.JWT_ACCESS_SECRET;
  if (secret) return secret;
  return process.env.NODE_ENV === 'production' ? '' : 'access_secret';
};

export const createInternalServiceHeaders = (serviceName: string): Record<string, string> => {
  const secret = getInternalSecret();
  if (!secret) {
    throw new Error('INTERNAL_SERVICE_SECRET or JWT_ACCESS_SECRET is required for internal service calls');
  }
  const token = jwt.sign(
    { type: 'internal_service', service: serviceName },
    secret,
    {
      expiresIn: '60s',
      audience: 'nexusmarket-internal',
      issuer: serviceName,
    }
  );
  return { 'x-internal-token': token };
};

export const authenticateInternalService: RequestHandler = (req, res, next) => {
  const token = req.headers['x-internal-token'];
  if (!token || typeof token !== 'string') {
    res.status(401).json({ success: false, message: 'Unauthorized: Internal service token required' });
    return;
  }

  const secret = getInternalSecret();
  if (!secret) {
    res.status(500).json({ success: false, message: 'Internal authentication misconfigured' });
    return;
  }

  try {
    const decoded = jwt.verify(token, secret, { audience: 'nexusmarket-internal' }) as {
      type?: string;
      service?: string;
    };
    if (decoded.type !== 'internal_service' || !decoded.service) {
      res.status(403).json({ success: false, message: 'Forbidden: Invalid internal service token' });
      return;
    }
    (req as any).internalService = decoded.service;
    next();
  } catch {
    res.status(403).json({ success: false, message: 'Forbidden: Invalid internal service token' });
  }
};