/**
 * Seed: creates two demo users and a DIRECT channel between them.
 * Run with: pnpm db:seed
 *
 * The seed is idempotent (uses upserts) so it can be re-run safely.
 */
import { PrismaClient, ChannelKind, ChannelRole } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const alice = await prisma.user.upsert({
    where: { handle: "alice" },
    update: {},
    create: { handle: "alice", displayName: "Alice" },
  });

  const bob = await prisma.user.upsert({
    where: { handle: "bob" },
    update: {},
    create: { handle: "bob", displayName: "Bob" },
  });

  // Deterministic id so re-seeding finds the same room.
  const channelId = "demo-direct-alice-bob";
  await prisma.channel.upsert({
    where: { id: channelId },
    update: {},
    create: {
      id: channelId,
      name: "Alice ↔ Bob",
      kind: ChannelKind.DIRECT,
      members: {
        create: [
          { userId: alice.id, role: ChannelRole.OWNER },
          { userId: bob.id, role: ChannelRole.MEMBER },
        ],
      },
    },
  });

  console.log("Seeded users alice/bob and channel", channelId);
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect();
    process.exit(1);
  });
