import { Events, PermissionFlagsBits } from 'discord.js';
import { getEmbed, getSettings, syncFromRemote } from '../database.js';
import { parseMessage } from '../utils/variables.js';

export const name = Events.GuildMemberRemove;
export const once = false;

export async function execute(member) {
  try {
    await syncFromRemote();
    const guild = member.guild;
    if (!guild) return;

    const settings = getSettings(guild.id);
    if (!settings.leave_channel_id || !settings.leave_message) return;

    const channel = await guild.channels.fetch(settings.leave_channel_id).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    const me = guild.members.me;
    const canSend =
      me?.permissions.has(PermissionFlagsBits.ViewChannel) &&
      me?.permissions.has(PermissionFlagsBits.SendMessages);
    if (!canSend) return;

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
