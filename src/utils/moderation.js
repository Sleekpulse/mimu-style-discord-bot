import { PermissionFlagsBits } from 'discord.js';

/**
 * Fetch a guild member for a user without throwing if they have left / are
 * not in the guild. Falls back to the cached member when available.
 */
export async function getTargetMember(guild, user) {
  if (!guild || !user) return null;
  return (
    guild.members.cache.get(user.id) ??
    (await guild.members.fetch(user.id).catch(() => null))
  );
}

/**
 * Check whether `interaction.member` (and the bot) may moderate `target`.
 * Prevents moderating yourself, the bot, the server owner, and anyone
 * with an equal-or-higher role than the caller / the bot.
 *
 * @returns {{ allowed: boolean, error?: string, targetMember?: object|null }}
 */
export async function checkCanModerate(interaction, targetUser) {
  const guild = interaction.guild;
  const caller = interaction.member;

  if (!targetUser) return { allowed: false, error: 'That user could not be found.' };
  if (targetUser.id === interaction.user.id) {
    return { allowed: false, error: 'You cannot moderate yourself.' };
  }
  if (targetUser.id === interaction.client.user.id) {
    return { allowed: false, error: 'I cannot moderate myself.' };
  }
  if (targetUser.id === guild.ownerId) {
    return { allowed: false, error: 'The server owner cannot be moderated.' };
  }

  const targetMember = await getTargetMember(guild, targetUser);

  const callerIsOwner = guild.ownerId === interaction.user.id;
  if (!callerIsOwner && targetMember) {
    const callerHighest = caller?.roles?.highest?.position ?? 0;
    if (targetMember.roles.highest.position >= callerHighest) {
      return {
        allowed: false,
        error: 'You cannot moderate a member with an equal or higher role than yours.',
        targetMember,
      };
    }
  }

  const me = guild.members.me;
  if (me && targetMember) {
    if (targetMember.roles.highest.position >= me.roles.highest.position) {
      return {
        allowed: false,
        error: 'I cannot moderate a member with an equal or higher role than mine.',
        targetMember,
      };
    }
  }

  return { allowed: true, targetMember };
}

/** Check the bot itself holds a guild permission. */
export function botHasPermission(guild, permission) {
  return Boolean(guild?.members?.me?.permissions?.has(permission));
}

export { PermissionFlagsBits };
