import {
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { botHasPermission, checkCanModerate } from '../utils/moderation.js';

export const data = new SlashCommandBuilder()
  .setName('unban')
  .setDescription('Unban a user from the server')
  .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
  .setDMPermission(false)
  .addUserOption((option) =>
    option.setName('user').setDescription('User to unban').setRequired(true),
  )
  .addStringOption((option) =>
    option.setName('reason').setDescription('Reason for the unban').setMaxLength(1000),
  );

/**
 * DM the user that they were unbanned (sent only after a successful unban).
 * Returns true when delivered.
 */
async function sendUnbanDm(targetUser, guild, reason) {
  const embed = new EmbedBuilder()
    .setTitle('✅ You were unbanned')
    .setColor(0x57f287)
    .setDescription(`You were unbanned from **${guild.name}** and can rejoin the server.`)
    .addFields({ name: 'Reason', value: reason })
    .setFooter({ text: 'If you believe this was a mistake, please contact the staff team.' });

  try {
    await targetUser.send({ content: `<@${targetUser.id}>`, embeds: [embed] });
    return true;
  } catch (error) {
    console.error('[unban] Could not DM unbanned user:', error.message);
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
      content: 'I need the **Ban Members** permission to unban members.',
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

  try {
    await interaction.guild.bans.remove(targetUser, reason);
  } catch (error) {
    console.error('[unban] Failed:', error);
    await interaction.reply({
      content: 'I could not unban that user. They may not be banned, or I lack permission — check my role hierarchy and **Ban Members** permission.',
      ephemeral: true,
    });
    return;
  }

  const dmSent = await sendUnbanDm(targetUser, interaction.guild, reason);

  const embed = new EmbedBuilder()
    .setTitle('🔓 Member Unbanned')
    .setColor(0x57f287)
    .addFields(
      { name: 'User', value: `${targetUser} (\`${targetUser.tag ?? targetUser.username}\`)`, inline: true },
      { name: 'Unbanned by', value: `${interaction.user}`, inline: true },
      { name: 'Reason', value: reason },
      {
        name: 'DM Notification',
        value: dmSent
          ? '📩 DM sent to the user.'
          : '📩 DM could not be delivered — the user likely has DMs closed or blocked the bot.',
      },
    )
    .setTimestamp();

  await interaction.reply({ embeds: [embed], ephemeral: true });
}
