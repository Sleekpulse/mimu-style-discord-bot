import {
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { getEmbed, getSettings } from '../database.js';
import { parseMessage } from '../utils/variables.js';
import { LOG_COLORS, sendLogEmbed, userText } from '../utils/logger.js';

export const data = new SlashCommandBuilder()
  .setName('test')
  .setDescription('Test the configured welcome/leave/boost/DM messages')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setDMPermission(false)
  .addSubcommand((sub) =>
    sub.setName('greet').setDescription('Test the welcome message in the greet channel'),
  )
  .addSubcommand((sub) =>
    sub.setName('leave').setDescription('Test the leave message in the leave channel'),
  )
  .addSubcommand((sub) =>
    sub.setName('boost').setDescription('Test the boost announcement in the boost channel'),
  )
  .addSubcommand((sub) =>
    sub.setName('dm-greet').setDescription('Test the DM welcome message in your own DMs'),
  );

export async function execute(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({
      content: 'You need the **Manage Server** permission to use this command.',
      ephemeral: true,
    });
    return;
  }

  const sub = interaction.options.getSubcommand();
  const settings = getSettings(interaction.guildId);
  const label = sub;

  if (sub === 'dm-greet') {
    const dmMessage = settings.dm_greet_message;
    if (!dmMessage) {
      await interaction.reply({
        content: 'No DM welcome message is set. Use `/set dm-greet message:<text>` first.',
        ephemeral: true,
      });
      return;
    }

    const payload = parseMessage(
      dmMessage,
      { user: interaction.user, guild: interaction.guild },
      (name) => getEmbed(interaction.guildId, name),
    );
    if (!payload.content && payload.embeds.length === 0) {
      await interaction.reply({
        content: 'The configured DM welcome message is empty after parsing (check any `{embed:name}` tags).',
        ephemeral: true,
      });
      return;
    }

    try {
      await interaction.user.send(payload);
    } catch (error) {
      console.error('[test] Failed to send DM greet test:', error);
      await interaction.reply({
        content: 'I could not send you a DM. Make sure your DMs are open for server members (or unblock the bot), then try again.',
        ephemeral: true,
      });
      return;
    }

    await interaction.reply({
      content: '✅ Sent a test DM greet message to your DMs.',
      ephemeral: true,
    });

    void sendLogEmbed(interaction.guild, {
      title: '🧪 Test Message',
      color: LOG_COLORS.blue,
      fields: [
        { name: 'Action Type', value: 'Test', inline: true },
        { name: 'Triggered By', value: userText(interaction.user), inline: true },
        { name: 'Test Type', value: 'dm-greet', inline: true },
        { name: 'Target Channel', value: 'Direct Messages' },
      ],
    });
    return;
  }

  const channelId =
    sub === 'greet'
      ? settings.greet_channel_id
      : sub === 'boost'
        ? settings.boost_channel_id
        : settings.leave_channel_id;
  const message =
    sub === 'greet'
      ? settings.greet_message
      : sub === 'boost'
        ? settings.boost_message
        : settings.leave_message;

  if (!channelId) {
    await interaction.reply({
      content: `No ${label} channel is set. Use \`/set ${label} channel channel:<#channel>\` first.`,
      ephemeral: true,
    });
    return;
  }

  if (!message) {
    await interaction.reply({
      content: `No ${label} message is set. Use \`/set ${label} message message:<text>\` first.`,
      ephemeral: true,
    });
    return;
  }

  const channel = await interaction.guild.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    await interaction.reply({
      content: `The configured ${label} channel could not be found or is not a text channel. Please set it again with \`/set ${label} channel\`.`,
      ephemeral: true,
    });
    return;
  }

  // The invoker is used as the test member for variable parsing.
  const payload = parseMessage(
    message,
    { user: interaction.user, guild: interaction.guild },
    (name) => getEmbed(interaction.guildId, name),
  );

  if (!payload.content && payload.embeds.length === 0) {
    await interaction.reply({
      content: `The configured ${label} message is empty after parsing (check any \`{embed:name}\` tags).`,
      ephemeral: true,
    });
    return;
  }

  try {
    await channel.send(payload);
  } catch (error) {
    console.error(`[test] Failed to send ${label} message:`, error);
    await interaction.reply({
      content: `I could not send a message in ${channel}. Make sure I have the **View Channel** and **Send Messages** permissions there.`,
      ephemeral: true,
    });
    return;
  }

  await interaction.reply({
    content: `✅ Sent a test ${label} message to ${channel}.`,
    ephemeral: true,
  });

  void sendLogEmbed(interaction.guild, {
    title: '🧪 Test Message',
    color: LOG_COLORS.blue,
    fields: [
      { name: 'Action Type', value: 'Test', inline: true },
      { name: 'Triggered By', value: userText(interaction.user), inline: true },
      { name: 'Test Type', value: label, inline: true },
      { name: 'Target Channel', value: `<#${channel.id}>` },
    ],
  });
}
