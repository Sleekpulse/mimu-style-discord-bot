import { Events, PermissionFlagsBits } from 'discord.js';
import { getEmbed, getSettings, syncFromRemote } from '../database.js';
import { parseMessage } from '../utils/variables.js';

export const name = Events.GuildMemberAdd;
export const once = false;

export async function execute(member) {
  try {
    console.log(`[guildMemberAdd] ${member.user?.tag ?? member.id} joined ${member.guild?.name} (${member.guild?.id})`);
    await syncFromRemote();
    const guild = member.guild;
    const settings = getSettings(guild.id);

    // DM welcome (independent of the public greet config; failures here
    // must never interrupt the public welcome below).
    if (settings.dm_greet_message) {
      try {
        const user = member.user ?? { id: member.id, username: 'Unknown', globalName: null };
        const dmPayload = parseMessage(
          settings.dm_greet_message,
          { user, guild },
          (embedName) => getEmbed(guild.id, embedName),
        );
        if (!dmPayload.content && dmPayload.embeds.length === 0) {
          console.log(`[guildMemberAdd] DM greet message empty after parsing for guild ${guild.id} — skipping DM.`);
        } else {
          await member.send(dmPayload);
          console.log(`[guildMemberAdd] DM welcome sent to ${user.username ?? user.id} in guild ${guild.id}.`);
        }
      } catch (error) {
        console.warn(`[guildMemberAdd] Could not DM welcome to member ${member.id} in guild ${guild.id}:`, error.message);
      }
    }

    if (!settings.greet_channel_id || !settings.greet_message) {
      console.log(`[guildMemberAdd] No greet config for guild ${guild.id} — skipping.`);
      return;
    }

    const channel = await guild.channels.fetch(settings.greet_channel_id).catch(() => null);
    if (!channel || !channel.isTextBased()) {
      console.log(`[guildMemberAdd] Greet channel ${settings.greet_channel_id} not found/not text in ${guild.id} — skipping.`);
      return;
    }

    const me = guild.members.me;
    const canSend =
      me?.permissions.has(PermissionFlagsBits.ViewChannel) &&
      me?.permissions.has(PermissionFlagsBits.SendMessages);
    if (!canSend) {
      console.log(`[guildMemberAdd] Bot lacks View/Send permission in greet channel — skipping.`);
      return;
    }

    const payload = parseMessage(
      settings.greet_message,
      { user: member.user, guild },
      (embedName) => getEmbed(guild.id, embedName),
    );
    if (!payload.content && payload.embeds.length === 0) {
      console.log(`[guildMemberAdd] Greet message empty after parsing — skipping.`);
      return;
    }

    await channel.send(payload);
    console.log(`[guildMemberAdd] Welcome sent in #${channel.name} (${guild.id}).`);
  } catch (error) {
    console.error('[guildMemberAdd]', error);
  }
}
