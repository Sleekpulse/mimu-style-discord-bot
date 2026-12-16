import { Events, PermissionFlagsBits } from 'discord.js';
import { getEmbed, getSettings, syncFromRemote } from '../database.js';
import { parseMessage } from '../utils/variables.js';

export const name = Events.GuildMemberAdd;
export const once = false;

export async function execute(member) {
  try {
    await syncFromRemote();
    const guild = member.guild;
    const settings = getSettings(guild.id);
    if (!settings.greet_channel_id || !settings.greet_message) return;

    const channel = await guild.channels.fetch(settings.greet_channel_id).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    const me = guild.members.me;
    const canSend =
      me?.permissions.has(PermissionFlagsBits.ViewChannel) &&
      me?.permissions.has(PermissionFlagsBits.SendMessages);
    if (!canSend) return;

    const payload = parseMessage(
      settings.greet_message,
      { user: member.user, guild },
      (embedName) => getEmbed(guild.id, embedName),
    );
    if (!payload.content && payload.embeds.length === 0) return;

    await channel.send(payload);
  } catch (error) {
    console.error('[guildMemberAdd]', error);
  }
}
