import {
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { getEmbed } from '../database.js';
import { parseMessage } from '../utils/variables.js';
import { LOG_COLORS, sendLogEmbed, truncateField, userText } from '../utils/logger.js';

export const data = new SlashCommandBuilder()
  .setName('announcement')
  .setDescription('Send an announcement message (supports variables and saved embeds)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setDMPermission(false)
  .addChannelOption((option) =>
    option
      .setName('channel')
      .setDescription('Channel to send the announcement in')
      .setRequired(true)
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
  )
  .addStringOption((option) =>
    option
      .setName('message')
      .setDescription('Announcement text; supports variables and {embed:name}')
      .setRequired(true)
      .setMaxLength(4000),
  );

export async function execute(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({
      content: 'You need the **Manage Server** permission to use this command.',
      ephemeral: true,
    });
    return;
  }

  const channel = interaction.options.getChannel('channel');
  const message = interaction.options.getString('message');

  if (!channel || !channel.isTextBased()) {
    await interaction.reply({
      content: 'Please select a valid text or announcement channel.',
      ephemeral: true,
    });
    return;
  }

  const botPermissions = channel.permissionsFor(interaction.guild.members.me);
  if (
    !botPermissions?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ])
  ) {
    await interaction.reply({
      content: `I need the **View Channel**, **Send Messages**, and **Embed Links** permissions in ${channel} to send an announcement there.`,
      ephemeral: true,
    });
    return;
  }

  const payload = parseMessage(
    message,
    { user: interaction.user, guild: interaction.guild },
    (name) => getEmbed(interaction.guildId, name),
  );

  if (!payload.content && payload.embeds.length === 0) {
    await interaction.reply({
      content:
        'The announcement is empty after parsing (check any `{embed:name}` tags — the named embed may not exist).',
      ephemeral: true,
    });
    return;
  }

  try {
    await channel.send(payload);
  } catch (error) {
    console.error('[announcement] Failed to send announcement:', error);
    await interaction.reply({
      content: `I could not send the announcement in ${channel}. Make sure I have the **View Channel**, **Send Messages**, and **Embed Links** permissions there.`,
      ephemeral: true,
    });
    return;
  }

  await interaction.reply({
    content: `✅ Announcement sent to <#${channel.id}>.`,
    ephemeral: true,
  });

  const summaryParts = [];
  if (payload.content) summaryParts.push(payload.content);
  if (payload.embeds.length > 0) summaryParts.push(`[${payload.embeds.length} embed(s) attached]`);
  void sendLogEmbed(interaction.guild, {
    title: '📢 Announcement',
    color: LOG_COLORS.blue,
    fields: [
      { name: 'Action Type', value: 'Announcement', inline: true },
      { name: 'Triggered By', value: userText(interaction.user), inline: true },
      { name: 'Target Channel', value: `<#${channel.id}>`, inline: true },
      { name: 'Message', value: truncateField(summaryParts.join(' ') || '(embed only)') },
    ],
  });
}
