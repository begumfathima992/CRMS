import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { pool } from './db.js';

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

// Every /api route except login needs a valid session. The cookie is renewed on each request (30-minute idle timeout).
export async function requireAuth(req, res, next) {
  try {
    const token = req.cookies.crms_session;
    if (!token) return res.status(401).json({ error: 'Please sign in.', requestId: req.requestId });
    const payload = jwt.verify(token, config.jwtSecret);
    const { rows } = await pool.query('SELECT id, email, role, active FROM users WHERE id = $1', [payload.sub]);
    const user = rows[0];
    if (!user || !user.active || user.role !== payload.role) {
      clearSessionCookie(res);
      return res.status(401).json({ error: 'Please sign in again.', requestId: req.requestId });
    }
    setSessionCookie(res, user);
    req.user = user;
    return next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      clearSessionCookie(res);
      return res.status(401).json({ error: 'Your session has expired. Please sign in again.', requestId: req.requestId });
    }
    return next(error);
  }
}

export function adminOnly(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Only admins can do this.', requestId: req.requestId });
  return next();
}
