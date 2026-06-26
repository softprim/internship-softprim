import { prisma } from "./db.js";

/**
 * Channel membership lookups with a short in-memory cache so per-chunk routing
 * never hits Postgres. Cache entries expire after `CACHE_TTL_MS`; membership
 * changes are rare relative to chunk traffic.
 */
const CACHE_TTL_MS = 30_000;

interface CacheEntry {
  memberIds: string[];
  at: number;
}
const cache = new Map<string, CacheEntry>();

function now(): number {
  // Date.now is fine in the server runtime (workflow scripts are the exception).
  return Date.now();
}

export async function getChannelMemberIds(channelId: string): Promise<string[]> {
  const hit = cache.get(channelId);
  if (hit && now() - hit.at < CACHE_TTL_MS) return hit.memberIds;

  const members = await prisma.channelMember.findMany({
    where: { channelId },
    select: { userId: true },
  });
  const memberIds = members.map((m) => m.userId);
  cache.set(channelId, { memberIds, at: now() });
  return memberIds;
}

export async function getUserChannelIds(userId: string): Promise<string[]> {
  const rows = await prisma.channelMember.findMany({
    where: { userId },
    select: { channelId: true },
  });
  return rows.map((r) => r.channelId);
}

/** True if `userId` is a member of `channelId` (cached). */
export async function isMember(
  userId: string,
  channelId: string,
): Promise<boolean> {
  const ids = await getChannelMemberIds(channelId);
  return ids.includes(userId);
}

export function invalidateChannel(channelId: string): void {
  cache.delete(channelId);
}
