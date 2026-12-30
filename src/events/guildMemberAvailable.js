import { Events } from 'discord.js';
import { handleBoostGained } from './guildMemberUpdate.js';

export const name = Events.GuildMemberAvailable;
export const once = false;

// discord.js emits guildMemberAvailable (NOT guildMemberUpdate) when an
// update arrives for a member who is not in cache — the common case in large
// guilds, where only a handful of members are cached. A first-time boost by
// such a member therefore only appears here, with premiumSince already set.
const RECENT_BOOST_MS = 10 * 60 * 1000;
const announced = new Set();

export async function execute(member) {
  try {
    if (!member.premiumSince) return;

    const since =
      member.premiumSince instanceof Date
        ? member.premiumSince.getTime()
        : Date.parse(member.premiumSince);
    if (!Number.isFinite(since)) return;

    const isRecent = Date.now() - since < RECENT_BOOST_MS && since <= Date.now() + 30_000;
    if (!isRecent) {
      // Long-time booster first seen by the bot: make sure they have the
      // auto booster role, but do not announce a stale boost.
      await handleBoostGained(member, { announce: false });
      return;
    }

    const key = `${member.guild.id}:${member.id}:${since}`;
    if (announced.has(key)) return;
    announced.add(key);
    if (announced.size > 1000) announced.delete(announced.values().next().value);

    console.log(
      `[guildMemberAvailable] ${member.user?.tag ?? member.id} became available with a recent boost in ${member.guild.name} (${member.guild.id}) — handling boost.`,
    );
    await handleBoostGained(member);
  } catch (error) {
    console.error('[guildMemberAvailable]', error);
  }
}
