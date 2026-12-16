import {
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { botHasPermission, checkCanModerate } from '../utils/moderation.js';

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
    )
    .setTimestamp();

  await interaction.reply({ embeds: [embed], ephemeral: true });
}
