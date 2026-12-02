import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { pool } from './db.js';

export const roles = ['admin', 'support_worker', 'safeguarding_lead'];
const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production',
  path: '/',
  maxAge: 30 * 60 * 1000,
};

export function setSessionCookie(res, user) {
  const token = jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, { expiresIn: '30m' });
  res.cookie('crms_session', token, cookieOptions);
}

export function clearSessionCookie(res) {
  res.clearCookie('crms_session', { ...cookieOptions, maxAge: undefined });
}

export async function requireAuth(req, res, next) {
  try {
    const token = req.cookies.crms_session;
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    const payload = jwt.verify(token, config.jwtSecret);
    const { rows } = await pool.query(
      'SELECT id, name, email, role, worker_id, active FROM users WHERE id = $1',
      [payload.sub],
    );
    const user = rows[0];
    if (!user || !user.active || user.role !== payload.role) {
      clearSessionCookie(res);
      return res.status(401).json({ error: 'Session is no longer valid.' });
    }
    setSessionCookie(res, user);
    req.user = user;
    return next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      clearSessionCookie(res);
      return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    }
    return next(error);
  }
}

export function allowRoles(...allowed) {
  return (req, res, next) => {
    if (!allowed.includes(req.user?.role)) return res.status(403).json({ error: 'Insufficient permissions.' });
    return next();
  };
}
