import {
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { botHasPermission, checkCanModerate } from '../utils/moderation.js';
import { LOG_COLORS, sendLogEmbed, userText } from '../utils/logger.js';

export const data = new SlashCommandBuilder()
  .setName('kick')
  .setDescription('Kick a member from the server')
  .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
  .setDMPermission(false)
  .addUserOption((option) =>
    option.setName('user').setDescription('Member to kick').setRequired(true),
  )
  .addStringOption((option) =>
    option.setName('reason').setDescription('Reason for the kick').setMaxLength(1000),
  );

/**
 * DM the user the kick reason before kicking (after a kick they may no
 * longer share a server, which can block DMs). Returns true when delivered.
 */
async function sendKickDm(targetUser, guild, reason) {
  const embed = new EmbedBuilder()
    .setTitle('👢 You were kicked')
    .setColor(0xed4245)
    .setDescription(`You were kicked from **${guild.name}**.`)
    .addFields({ name: 'Reason', value: reason })
    .setFooter({ text: 'If you believe this was a mistake, please contact the staff team.' });

  try {
    await targetUser.send({ content: `<@${targetUser.id}>`, embeds: [embed] });
    return true;
  } catch (error) {
    console.error('[kick] Could not DM kicked user:', error.message);
    return false;
  }
}

export async function execute(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.KickMembers)) {
    await interaction.reply({
      content: 'You need the **Kick Members** permission to use this command.',
      ephemeral: true,
    });
    return;
  }

  if (!botHasPermission(interaction.guild, PermissionFlagsBits.KickMembers)) {
    await interaction.reply({
      content: 'I need the **Kick Members** permission to kick members.',
      ephemeral: true,
    });
    return;
  }

  const targetUser = interaction.options.getUser('user');
  const reason = interaction.options.getString('reason') ?? 'No reason provided';

  const check = await checkCanModerate(interaction, targetUser);
  if (!check.allowed) {
    await interaction.reply({ content: check.error, ephemeral: true });
    return;
  }

  if (!check.targetMember) {
    await interaction.reply({
      content: `${targetUser} is not a member of this server, so they cannot be kicked.`,
      ephemeral: true,
    });
    return;
  }

  const dmSent = await sendKickDm(targetUser, interaction.guild, reason);

  try {
    await check.targetMember.kick(reason);
  } catch (error) {
    console.error('[kick] Failed:', error);
    await interaction.reply({
      content: 'I could not kick that member. Check my role hierarchy and **Kick Members** permission.',
      ephemeral: true,
    });
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle('👢 Member Kicked')
    .setColor(0xed4245)
    .addFields(
      { name: 'User', value: `${targetUser} (\`${targetUser.tag ?? targetUser.username}\`)`, inline: true },
      { name: 'Kicked by', value: `${interaction.user}`, inline: true },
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
    title: '👢 Member Kicked',
    color: LOG_COLORS.red,
    fields: [
      { name: 'Action Type', value: 'Kick', inline: true },
      { name: 'Target', value: userText(targetUser), inline: true },
      { name: 'Moderator', value: userText(interaction.user), inline: true },
      { name: 'Reason', value: reason },
      { name: 'DM Notification', value: dmSent ? 'Sent' : 'Could not be delivered' },
    ],
  });
}
