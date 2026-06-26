import { NextResponse } from 'next/server';
import jwt from 'jsonwebtoken';
import { prisma } from '@/lib/db';

export const runtime = 'nodejs';

/**
 * Dev login: exchange a user handle for a short-lived signed token the browser
 * uses to open the signaling WebSocket. In production replace this with real
 * authentication; the only contract the signaling server relies on is a JWT
 * whose `sub` is the user id, signed with AUTH_JWT_SECRET.
 */
export async function POST(req: Request) {
  let handle: string | undefined;
  try {
    const body = (await req.json()) as { handle?: string };
    handle = body.handle?.trim();
  } catch {
    return NextResponse.json({ error: 'invalid body' }, { status: 400 });
  }
  if (!handle) {
    return NextResponse.json({ error: 'handle required' }, { status: 400 });
  }

  const user = await prisma.user.findUnique({
    where: { handle },
    include: { memberships: { select: { channelId: true } } },
  });
  if (!user) {
    return NextResponse.json({ error: 'unknown user' }, { status: 404 });
  }

  const secret = process.env.AUTH_JWT_SECRET ?? 'dev-only-change-me';
  const token = jwt.sign({ sub: user.id }, secret, { expiresIn: '1h' });

  return NextResponse.json({
    token,
    userId: user.id,
    displayName: user.displayName,
    channelIds: user.memberships.map((m) => m.channelId),
  });
}
