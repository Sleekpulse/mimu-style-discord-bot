import { Events, PermissionFlagsBits } from 'discord.js';
import { getEmbed, getSettings, syncFromRemote } from '../database.js';
import { parseMessage } from '../utils/variables.js';

export const name = Events.GuildMemberRemove;
export const once = false;

export async function execute(member) {
  try {
    console.log(`[guildMemberRemove] ${member.user?.tag ?? member.id} left ${member.guild?.name} (${member.guild?.id})`);
    await syncFromRemote();
    const guild = member.guild;
    if (!guild) return;

    const settings = getSettings(guild.id);
    if (!settings.leave_channel_id || !settings.leave_message) {
      console.log(`[guildMemberRemove] No leave config for guild ${guild.id} — skipping.`);
      return;
    }

    const channel = await guild.channels.fetch(settings.leave_channel_id).catch(() => null);
    if (!channel || !channel.isTextBased()) {
      console.log(`[guildMemberRemove] Leave channel ${settings.leave_channel_id} not found/not text in ${guild.id} — skipping.`);
      return;
    }

    const me = guild.members.me;
    const canSend =
      me?.permissions.has(PermissionFlagsBits.ViewChannel) &&
      me?.permissions.has(PermissionFlagsBits.SendMessages);
    if (!canSend) {
      console.log(`[guildMemberRemove] Bot lacks View/Send permission in leave channel — skipping.`);
      return;
    }

    // member.user may be missing for a partial member; fall back to a
    // minimal user-like object built from the member id.
    const user = member.user ?? { id: member.id, username: 'Unknown', globalName: null };

    const payload = parseMessage(
      settings.leave_message,
      { user, guild },
      (embedName) => getEmbed(guild.id, embedName),
    );
    if (!payload.content && payload.embeds.length === 0) return;

    await channel.send(payload);
  } catch (error) {
    console.error('[guildMemberRemove]', error);
  }
}
