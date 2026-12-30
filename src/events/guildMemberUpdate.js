import { Events, PermissionFlagsBits } from 'discord.js';
import { getEmbed, getSettings, syncFromRemote } from '../database.js';
import { parseMessage } from '../utils/variables.js';

export const name = Events.GuildMemberUpdate;
export const once = false;

async function fetchRole(guild, roleId) {
  return guild.roles.cache.get(roleId) ?? (await guild.roles.fetch(roleId).catch(() => null));
}

function userOf(member) {
  return member.user ?? { id: member.id, username: 'Unknown', globalName: null };
}

async function loadContext(member) {
  await syncFromRemote();
  const guild = member.guild;
  return {
    guild,
    settings: getSettings(guild.id),
    me: guild.members.me,
    user: userOf(member),
  };
}

async function applyBoosterRole(member, { guild, settings, me, user }) {
  if (!settings.booster_role_id) return;

  const role = await fetchRole(guild, settings.booster_role_id);
  if (!role) {
    console.log(`[boost] Booster role ${settings.booster_role_id} no longer exists in ${guild.id} — skipping auto-role.`);
  } else if (member.roles.cache.has(role.id)) {
    console.log(`[boost] ${user.username} already has the booster role — skipping.`);
  } else if (role.managed) {
    console.log(`[boost] Booster role ${role.name} is managed and cannot be assigned — skipping.`);
  } else if (!me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
    console.log(`[boost] Bot lacks Manage Roles in ${guild.id} — cannot assign booster role.`);
  } else if (me && role.position >= me.roles.highest.position) {
    console.log(`[boost] Booster role ${role.name} is at/above the bot's highest role in ${guild.id} — cannot assign.`);
  } else {
    try {
      await member.roles.add(role, 'Server boost detected');
      console.log(`[boost] Assigned booster role ${role.name} to ${user.username} in ${guild.id}.`);
    } catch (error) {
      console.error('[boost] Failed to assign booster role:', error.message);
    }
  }
}

async function sendBoostAnnouncement(member, { guild, settings, me, user }) {
  if (!settings.boost_channel_id || !settings.boost_message) return;

  const channel = await guild.channels.fetch(settings.boost_channel_id).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    console.log(`[boost] Boost channel ${settings.boost_channel_id} not found/not text in ${guild.id} — skipping announcement.`);
    return;
  }

  const canSend =
    me?.permissions.has(PermissionFlagsBits.ViewChannel) &&
    me?.permissions.has(PermissionFlagsBits.SendMessages) &&
    me?.permissions.has(PermissionFlagsBits.EmbedLinks);
  if (!canSend) {
    console.log(`[boost] Bot lacks View/Send/EmbedLinks permission in boost channel — skipping announcement.`);
    return;
  }

  const payload = parseMessage(
    settings.boost_message,
    { user, guild },
    (embedName) => getEmbed(guild.id, embedName),
  );
  if (!payload.content && payload.embeds.length === 0) {
    console.log(`[boost] Boost message empty after parsing — skipping announcement.`);
    return;
  }

  try {
    await channel.send(payload);
    console.log(`[boost] Boost announcement sent in #${channel.name} (${guild.id}).`);
  } catch (error) {
    console.error('[boost] Failed to send boost announcement:', error.message);
  }
}

async function removeBoosterRole(member, { guild, settings, me, user }) {
  if (!settings.booster_role_id) return;

  const role = await fetchRole(guild, settings.booster_role_id);
  if (!role) {
    console.log(`[boost] Booster role ${settings.booster_role_id} no longer exists in ${guild.id} — nothing to remove.`);
  } else if (!member.roles.cache.has(role.id)) {
    console.log(`[boost] ${user.username} no longer has the booster role — nothing to remove.`);
  } else if (role.managed) {
    console.log(`[boost] Booster role ${role.name} is managed and cannot be removed by the bot — skipping removal.`);
  } else if (!me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
    console.log(`[boost] Bot lacks Manage Roles in ${guild.id} — cannot remove booster role.`);
  } else if (me && role.position >= me.roles.highest.position) {
    console.log(`[boost] Booster role ${role.name} is at/above the bot's highest role in ${guild.id} — cannot remove.`);
  } else {
    try {
      await member.roles.remove(role, 'Server boost ended');
      console.log(`[boost] Removed booster role ${role.name} from ${user.username} in ${guild.id}.`);
    } catch (error) {
      console.error('[boost] Failed to remove booster role:', error.message);
    }
  }
}

/**
 * Shared handler for a detected boost. Used by guildMemberUpdate (cached
 * members) and guildMemberAvailable (uncached members — discord.js emits
 * that instead of guildMemberUpdate when the member is not cached).
 */
export async function handleBoostGained(newMember, { announce = true } = {}) {
  const ctx = await loadContext(newMember);
  await applyBoosterRole(newMember, ctx);
  if (announce) await sendBoostAnnouncement(newMember, ctx);
}

export async function execute(oldMember, newMember) {
  try {
    const gainedBoost = !oldMember.premiumSince && Boolean(newMember.premiumSince);
    const lostBoost = Boolean(oldMember.premiumSince) && !newMember.premiumSince;
    if (!gainedBoost && !lostBoost) return;

    const guild = newMember.guild;
    const user = userOf(newMember);
    console.log(
      `[guildMemberUpdate] ${user.tag ?? user.username ?? newMember.id} ${gainedBoost ? 'started boosting' : 'stopped boosting'} in ${guild.name} (${guild.id})`,
    );

    if (gainedBoost) {
      await handleBoostGained(newMember);
      return;
    }

    const ctx = await loadContext(newMember);
    await removeBoosterRole(newMember, ctx);
  } catch (error) {
    console.error('[guildMemberUpdate]', error);
  }
}
