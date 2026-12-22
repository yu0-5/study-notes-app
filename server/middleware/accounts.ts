import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Router, json, type Request, type Response } from 'express';
import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';

const cookie = 'study_sid';
const lifetime = 7 * 24 * 3600 * 1000;
const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(10).max(128),
});
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const options = () => ({ httpOnly: true, sameSite: 'strict' as const, secure: process.env.NODE_ENV === 'production', path: '/api' });
function derive(value: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(value, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key));
  });
}
function digest(req: IncomingMessage) {
  const token = /(?:^|;\s*)study_sid=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
  return token && hash(token);
}

export function accounts(db: PrismaClient) {
  async function identify(req: IncomingMessage) {
    const id = digest(req);
    if (!id) return null;
    const session = await db.session.findUnique({ where: { digest: id },
      select: { user: { select: { id: true, email: true } }, expiresAt: true } });
    return session && session.expiresAt > new Date() ? session.user : null;
  }
  const router = Router();
  const attempts = new Map<string, { count: number; until: number }>();
  let running = 0;
  router.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'GET' && (req.get('x-study-client') !== '1' || req.get('sec-fetch-site') === 'cross-site')) {
      res.status(403).json({ message: '请从当前站点提交请求' }); return;
    }
    next();
  });
  router.get('/api/account/session', async (req, res) => {
    res.json({ enabled: true, user: await identify(req) });
  });
  function enter(register: boolean) {
    return async (req: Request, res: Response) => {
      const parsed = credentials.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ message: '请输入有效邮箱和 10 到 128 位密码' }); return; }
      const { email, password } = parsed.data;
      const now = Date.now();
      for (const [key, item] of attempts) if (item.until <= now) attempts.delete(key);
      const key = req.ip + ':' + email;
      const limit = attempts.get(key) ?? { count: 0, until: now + 600000 };
      if (running >= 2 || limit.count >= 10 || attempts.size > 5000) {
        res.status(429).json({ message: '尝试过于频繁，请稍后重试' }); return;
      }
      limit.count++;
      attempts.set(key, limit);
      running++;
      try {
        const existing = register ? null : await db.user.findUnique({ where: { email } });
        const [salt, expected] = existing?.password.split(':') ?? [randomBytes(16).toString('hex'), ''];
        const result = await derive(password, salt);
        if (!register && (!existing || !timingSafeEqual(result, Buffer.from(expected, 'hex')))) {
          res.status(401).json({ message: '邮箱或密码有误' }); return;
        }
        const token = randomBytes(32).toString('hex');
        const previous = digest(req);
        const user = await db.$transaction(async tx => {
          const account = existing ?? await tx.user.create({ data: {
            email, password: salt + ':' + result.toString('hex'), workspace: { create: {} },
          } });
          await tx.session.deleteMany({ where: { OR: [{ expiresAt: { lte: new Date() } }, ...(previous ? [{ digest: previous }] : [])] } });
          await tx.session.create({ data: { userId: account.id, digest: hash(token), expiresAt: new Date(Date.now() + lifetime) } });
          return { id: account.id, email };
        });
        attempts.delete(key);
        res.cookie(cookie, token, { ...options(), maxAge: lifetime });
        res.status(register ? 201 : 200).json({ user });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          res.status(409).json({ message: '此邮箱已注册，请登录' }); return;
        }
        throw error;
      } finally { running--; }
    };
  }
  router.post('/api/account/register', json({ limit: '4kb' }), enter(true));
  router.post('/api/account/login', json({ limit: '4kb' }), enter(false));
  router.use('/api', async (req, res, next) => {
    const user = await identify(req);
    // 用户身份来自会话。额外校验页面身份，避免另一个标签页换号后把旧草稿写入新账号。
    if (!user || req.get('x-study-user') !== user.id) {
      res.status(401).json({ message: '登录已过期或账号已切换，请重新登录' }); return;
    }
    res.locals.userId = user.id;
    next();
  });
  router.post('/api/account/logout', async (req, res) => {
    await db.session.deleteMany({ where: { digest: digest(req)!, userId: res.locals.userId } });
    res.clearCookie(cookie, options()).sendStatus(204);
  });
  return { router, identify };
}
