import { Events, PermissionFlagsBits } from 'discord.js';
import { getEmbed, getSettings, syncFromRemote } from '../database.js';
import { parseMessage } from '../utils/variables.js';

export const name = Events.GuildMemberUpdate;
export const once = false;

async function fetchRole(guild, roleId) {
  return guild.roles.cache.get(roleId) ?? (await guild.roles.fetch(roleId).catch(() => null));
}

export async function execute(oldMember, newMember) {
  try {
    const gainedBoost = !oldMember.premiumSince && Boolean(newMember.premiumSince);
    const lostBoost = Boolean(oldMember.premiumSince) && !newMember.premiumSince;
    if (!gainedBoost && !lostBoost) return;

    const guild = newMember.guild;
    const user = newMember.user ?? { id: newMember.id, username: 'Unknown', globalName: null };
    console.log(
      `[guildMemberUpdate] ${user.tag ?? user.username ?? newMember.id} ${gainedBoost ? 'started boosting' : 'stopped boosting'} in ${guild.name} (${guild.id})`,
    );

    await syncFromRemote();
    const settings = getSettings(guild.id);
    const me = guild.members.me;

    if (gainedBoost) {
      // a) Auto booster role (optional custom role; Nitro's native booster
      //    role is managed and is assigned by Discord itself).
      if (settings.booster_role_id) {
        const role = await fetchRole(guild, settings.booster_role_id);
        if (!role) {
          console.log(`[guildMemberUpdate] Booster role ${settings.booster_role_id} no longer exists in ${guild.id} — skipping auto-role.`);
        } else if (newMember.roles.cache.has(role.id)) {
          console.log(`[guildMemberUpdate] ${user.username} already has the booster role — skipping.`);
        } else if (role.managed) {
          console.log(`[guildMemberUpdate] Booster role ${role.name} is managed and cannot be assigned — skipping.`);
        } else if (!me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
          console.log(`[guildMemberUpdate] Bot lacks Manage Roles in ${guild.id} — cannot assign booster role.`);
        } else if (me && role.position >= me.roles.highest.position) {
          console.log(`[guildMemberUpdate] Booster role ${role.name} is at/above the bot's highest role in ${guild.id} — cannot assign.`);
        } else {
          try {
            await newMember.roles.add(role, 'Server boost detected');
            console.log(`[guildMemberUpdate] Assigned booster role ${role.name} to ${user.username} in ${guild.id}.`);
          } catch (error) {
            console.error('[guildMemberUpdate] Failed to assign booster role:', error.message);
          }
        }
      }

      // b) Boost announcement.
      if (settings.boost_channel_id && settings.boost_message) {
        const channel = await guild.channels.fetch(settings.boost_channel_id).catch(() => null);
        if (!channel || !channel.isTextBased()) {
          console.log(`[guildMemberUpdate] Boost channel ${settings.boost_channel_id} not found/not text in ${guild.id} — skipping announcement.`);
          return;
        }

        const canSend =
          me?.permissions.has(PermissionFlagsBits.ViewChannel) &&
          me?.permissions.has(PermissionFlagsBits.SendMessages) &&
          me?.permissions.has(PermissionFlagsBits.EmbedLinks);
        if (!canSend) {
          console.log(`[guildMemberUpdate] Bot lacks View/Send/EmbedLinks permission in boost channel — skipping announcement.`);
          return;
        }

        const payload = parseMessage(
          settings.boost_message,
          { user, guild },
          (embedName) => getEmbed(guild.id, embedName),
        );
        if (!payload.content && payload.embeds.length === 0) {
          console.log(`[guildMemberUpdate] Boost message empty after parsing — skipping announcement.`);
          return;
        }

        try {
          await channel.send(payload);
          console.log(`[guildMemberUpdate] Boost announcement sent in #${channel.name} (${guild.id}).`);
        } catch (error) {
          console.error('[guildMemberUpdate] Failed to send boost announcement:', error.message);
        }
      }
      return;
    }

    // Boost lost: best-effort removal of the custom booster role only.
    if (settings.booster_role_id) {
      const role = await fetchRole(guild, settings.booster_role_id);
      if (!role) {
        console.log(`[guildMemberUpdate] Booster role ${settings.booster_role_id} no longer exists in ${guild.id} — nothing to remove.`);
      } else if (!newMember.roles.cache.has(role.id)) {
        console.log(`[guildMemberUpdate] ${user.username} no longer has the booster role — nothing to remove.`);
      } else if (role.managed) {
        console.log(`[guildMemberUpdate] Booster role ${role.name} is managed and cannot be removed by the bot — skipping removal.`);
      } else if (!me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
        console.log(`[guildMemberUpdate] Bot lacks Manage Roles in ${guild.id} — cannot remove booster role.`);
      } else if (me && role.position >= me.roles.highest.position) {
        console.log(`[guildMemberUpdate] Booster role ${role.name} is at/above the bot's highest role in ${guild.id} — cannot remove.`);
      } else {
        try {
          await newMember.roles.remove(role, 'Server boost ended');
          console.log(`[guildMemberUpdate] Removed booster role ${role.name} from ${user.username} in ${guild.id}.`);
        } catch (error) {
          console.error('[guildMemberUpdate] Failed to remove booster role:', error.message);
        }
      }
    }
  } catch (error) {
    console.error('[guildMemberUpdate]', error);
  }
}
