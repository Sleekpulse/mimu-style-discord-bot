import {
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { botHasPermission, checkCanModerate } from '../utils/moderation.js';
import { LOG_COLORS, sendLogEmbed, userText } from '../utils/logger.js';

export const data = new SlashCommandBuilder()
  .setName('ban')
  .setDescription('Ban a user from the server')
  .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
  .setDMPermission(false)
  .addUserOption((option) =>
    option.setName('user').setDescription('User to ban').setRequired(true),
  )
  .addStringOption((option) =>
    option.setName('reason').setDescription('Reason for the ban').setMaxLength(1000),
  )
  .addIntegerOption((option) =>
    option
      .setName('delete_days')
      .setDescription('Delete recent messages from the last N days (0-7)')
      .setMinValue(0)
      .setMaxValue(7),
  );

/**
 * DM the user the ban reason before banning (after a ban they may no longer
 * share a server, which can block DMs). Returns true when delivered.
 */
async function sendBanDm(targetUser, guild, reason) {
  const embed = new EmbedBuilder()
    .setTitle('🔨 You were banned')
    .setColor(0xed4245)
    .setDescription(`You were banned from **${guild.name}**.`)
    .addFields({ name: 'Reason', value: reason })
    .setFooter({ text: 'If you believe this was a mistake, please contact the staff team.' });

  try {
    await targetUser.send({ content: `<@${targetUser.id}>`, embeds: [embed] });
    return true;
  } catch (error) {
    console.error('[ban] Could not DM banned user:', error.message);
    return false;
  }
}

export async function execute(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.BanMembers)) {
    await interaction.reply({
      content: 'You need the **Ban Members** permission to use this command.',
      ephemeral: true,
    });
    return;
  }

  if (!botHasPermission(interaction.guild, PermissionFlagsBits.BanMembers)) {
    await interaction.reply({
      content: 'I need the **Ban Members** permission to ban members.',
      ephemeral: true,
    });
    return;
  }

  const targetUser = interaction.options.getUser('user');
  const reason = interaction.options.getString('reason') ?? 'No reason provided';
  const deleteDays = interaction.options.getInteger('delete_days') ?? 0;

  const check = await checkCanModerate(interaction, targetUser);
  if (!check.allowed) {
    await interaction.reply({ content: check.error, ephemeral: true });
    return;
  }

  const dmSent = await sendBanDm(targetUser, interaction.guild, reason);

  try {
    await interaction.guild.bans.create(targetUser, {
      deleteMessageSeconds: deleteDays * 24 * 60 * 60,
      reason,
    });
  } catch (error) {
    console.error('[ban] Failed:', error);
    await interaction.reply({
      content: 'I could not ban that user. Check my role hierarchy and **Ban Members** permission.',
      ephemeral: true,
    });
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle('🔨 Member Banned')
    .setColor(0xed4245)
    .addFields(
      { name: 'User', value: `${targetUser} (\`${targetUser.tag ?? targetUser.username}\`)`, inline: true },
      { name: 'Banned by', value: `${interaction.user}`, inline: true },
      { name: 'Messages deleted', value: `${deleteDays} day(s)`, inline: true },
      { name: 'Reason', value: reason },
      {
        name: 'DM Notification',
        value: dmSent
          ? '📩 DM sent to the user with the reason.'
          : '📩 DM could not be delivered — the user likely has DMs closed or blocked the bot.',
      },
    )
    .setTimestamp();

  await interaction.reply({ embeds: [embed], ephemeral: true });

  void sendLogEmbed(interaction.guild, {
    title: '🔨 Member Banned',
    color: LOG_COLORS.red,
    fields: [
      { name: 'Action Type', value: 'Ban', inline: true },
      { name: 'Target', value: userText(targetUser), inline: true },
      { name: 'Moderator', value: userText(interaction.user), inline: true },
      { name: 'Reason', value: reason },
      { name: 'Messages Deleted', value: `${deleteDays} day(s)`, inline: true },
      { name: 'DM Notification', value: dmSent ? 'Sent' : 'Could not be delivered', inline: true },
    ],
  });
}
