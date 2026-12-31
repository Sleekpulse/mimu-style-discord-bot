import {
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import {
  addWarning,
  clearWarnings,
  countWarnings,
  getSettings,
  getWarnings,
} from '../database.js';
import {
  botHasPermission,
  checkCanModerate,
  getTargetMember,
} from '../utils/moderation.js';
import { LOG_COLORS, sendLogEmbed, userText } from '../utils/logger.js';

const WARNING_LIMIT = 3;

export const data = new SlashCommandBuilder()
  .setName('warn')
  .setDescription('Warn, list warnings for, or clear warnings from a member')
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .setDMPermission(false)
  .addSubcommand((sub) =>
    sub
      .setName('add')
      .setDescription('Warn a member (auto-quarantine at 3 warnings)')
      .addUserOption((option) =>
        option.setName('user').setDescription('Member to warn').setRequired(true),
      )
      .addStringOption((option) =>
        option.setName('reason').setDescription('Reason for the warning').setRequired(true).setMaxLength(1000),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('list')
      .setDescription('Show a member\u2019s warning history')
      .addUserOption((option) =>
        option.setName('user').setDescription('Member to check').setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('clear')
      .setDescription('Clear all warnings for a member')
      .addUserOption((option) =>
        option.setName('user').setDescription('Member to clear').setRequired(true),
      ),
  );

function requirePermission(interaction) {
  return interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers);
}

/**
 * DM the warned user with the reason, their warning count, and (when the
 * quarantine role was assigned) a quarantine notice. Returns true when the
 * DM was delivered, false when it could not be sent (e.g. DMs closed).
 */
/**
 * Remove every removable role except @everyone and the quarantine role.
 * Managed roles are skipped (Discord forbids removing them); individual
 * failures (e.g. a role above the bot) are counted, not fatal.
 */
async function removeOtherRoles(targetMember, quarantineRole) {
  let removed = 0;
  let failed = 0;
  const candidates = [...targetMember.roles.cache.values()].filter(
    (r) => r.id !== targetMember.guild.id && r.id !== quarantineRole.id,
  );
  const roles = candidates.filter((r) => !r.managed);
  const skipped = candidates.length - roles.length;
  for (const role of roles) {
    try {
      await targetMember.roles.remove(role, 'Auto-quarantine: replaced by quarantine role');
      removed++;
    } catch {
      failed++;
    }
  }
  return { removed, failed, skipped };
}

async function sendWarnDm(targetUser, guild, { reason, total, quarantinedRoleName, rolesRemoved = 0 }) {
  const embed = new EmbedBuilder()
    .setTitle(quarantinedRoleName ? '🚨 You have been quarantined' : '⚠️ You have been warned')
    .setColor(quarantinedRoleName ? 0xed4245 : 0xfee75c)
    .setDescription(`You received a warning in **${guild.name}**.`)
    .addFields(
      { name: 'Reason', value: reason },
      { name: 'Warnings', value: total < WARNING_LIMIT ? `${total} of ${WARNING_LIMIT}` : `${total}` },
    )
    .setFooter({ text: 'If you believe this was a mistake, please contact the staff team.' });

  if (quarantinedRoleName) {
    embed.addFields({
      name: 'Quarantine',
      value: `You have been given the **${quarantinedRoleName}** role because you reached ${WARNING_LIMIT} warnings.${rolesRemoved > 0 ? ' Your other roles were removed.' : ''}`,
    });
  }

  try {
    await targetUser.send({ content: `<@${targetUser.id}>`, embeds: [embed] });
    return true;
  } catch (error) {
    console.error('[warn] Could not DM warned user:', error.message);
    return false;
  }
}

async function handleAdd(interaction) {
  const targetUser = interaction.options.getUser('user');
  const reason = interaction.options.getString('reason');

  const check = await checkCanModerate(interaction, targetUser);
  if (!check.allowed) {
    await interaction.reply({ content: check.error, ephemeral: true });
    return;
  }

  const guildId = interaction.guildId;
  addWarning(guildId, targetUser.id, interaction.user.id, reason);
  const total = countWarnings(guildId, targetUser.id);

  const embed = new EmbedBuilder()
    .setTitle('⚠️ Member Warned')
    .setColor(0xfee75c)
    .addFields(
      { name: 'User', value: `${targetUser} (\`${targetUser.tag ?? targetUser.username}\`)`, inline: true },
      { name: 'Warnings', value: String(total), inline: true },
      { name: 'Reason', value: reason },
    )
    .setFooter({ text: `Warned by ${interaction.user.tag}` })
    .setTimestamp();

  // Auto-quarantine at 3+ warnings.
  let quarantinedRoleName = null;
  let rolesRemoved = 0;
  let rolesFailed = 0;
  let rolesSkipped = 0;
  if (total >= WARNING_LIMIT) {
    const { quarantine_role_id: quarantineRoleId } = getSettings(guildId);

    if (!quarantineRoleId) {
      embed.addFields({
        name: 'Auto-Quarantine',
        value: `This member has reached ${WARNING_LIMIT} warnings, but no quarantine role is set. Configure one with \`/set quarantine role role:<@role>\`.`,
      });
    } else {
      const role = interaction.guild.roles.cache.get(quarantineRoleId)
        ?? (await interaction.guild.roles.fetch(quarantineRoleId).catch(() => null));

      if (!role) {
        embed.addFields({
          name: 'Auto-Quarantine',
          value: 'The configured quarantine role no longer exists. Set a new one with `/set quarantine role role:<@role>`.',
        });
      } else if (!check.targetMember) {
        embed.addFields({
          name: 'Auto-Quarantine',
          value: `${role} is configured, but this user is not currently a member of the server, so the role could not be assigned.`,
        });
      } else if (check.targetMember.roles.cache.has(role.id)) {
        quarantinedRoleName = role.name;
        const { removed, failed, skipped } = await removeOtherRoles(check.targetMember, role);
        rolesRemoved = removed;
        rolesFailed = failed;
        rolesSkipped = skipped;
        embed.addFields({
          name: 'Auto-Quarantine',
          value: `${targetUser} already has the quarantine role ${role}.${removed > 0 ? ` Removed ${removed} other role(s).` : ''}${failed > 0 ? ` ${failed} role(s) could not be removed.` : ''}`,
        });
      } else if (!botHasPermission(interaction.guild, PermissionFlagsBits.ManageRoles)) {
        embed.addFields({
          name: 'Auto-Quarantine',
          value: `This member reached ${WARNING_LIMIT} warnings, but I do not have the **Manage Roles** permission, so I could not assign ${role}.`,
        });
      } else if (
        interaction.guild.members.me &&
        role.position >= interaction.guild.members.me.roles.highest.position
      ) {
        embed.addFields({
          name: 'Auto-Quarantine',
          value: `This member reached ${WARNING_LIMIT} warnings, but ${role} is above my highest role, so I could not assign it. Move my role above it in Server Settings → Roles.`,
        });
      } else {
        try {
          await check.targetMember.roles.add(
            role,
            `Auto-quarantine: reached ${WARNING_LIMIT} warnings`,
          );
          quarantinedRoleName = role.name;
          const { removed, failed, skipped } = await removeOtherRoles(check.targetMember, role);
          rolesRemoved = removed;
          rolesFailed = failed;
          rolesSkipped = skipped;
          embed.addFields({
            name: 'Auto-Quarantine',
            value: `🚨 ${targetUser} has been quarantined with ${role} for reaching ${WARNING_LIMIT} warnings.${removed > 0 ? ` Removed ${removed} other role(s).` : ''}${failed > 0 ? ` ${failed} role(s) could not be removed.` : ''}`,
          });
        } catch (error) {
          console.error('[warn] Failed to assign quarantine role:', error);
          embed.addFields({
            name: 'Auto-Quarantine',
            value: `This member reached ${WARNING_LIMIT} warnings, but I could not assign ${role}. Check my role hierarchy and permissions.`,
          });
        }
      }
    }
  }

  // Notify the warned user by DM (reason + count + quarantine if assigned).
  const dmSent = await sendWarnDm(targetUser, interaction.guild, {
    reason,
    total,
    quarantinedRoleName,
    rolesRemoved,
  });
  embed.addFields({
    name: 'DM Notification',
    value: dmSent
      ? `📩 DM sent to the user with the reason and warning count${quarantinedRoleName ? ', including the quarantine notice' : ''}.`
      : '📩 DM could not be delivered — the user likely has DMs closed or blocked the bot. Please inform them in the server.',
  });

  await interaction.reply({ embeds: [embed], ephemeral: true });

  void sendLogEmbed(interaction.guild, {
    title: '⚠️ Member Warned',
    color: LOG_COLORS.orange,
    fields: [
      { name: 'Action Type', value: 'Warn', inline: true },
      { name: 'Target', value: userText(targetUser), inline: true },
      { name: 'Moderator', value: userText(interaction.user), inline: true },
      { name: 'Reason', value: reason },
      { name: 'Warnings', value: String(total), inline: true },
      { name: 'DM Notification', value: dmSent ? 'Sent' : 'Could not be delivered', inline: true },
    ],
  });
  if (quarantinedRoleName) {
    void sendLogEmbed(interaction.guild, {
      title: '🚨 Auto-Quarantine',
      color: LOG_COLORS.red,
      fields: [
        { name: 'Action Type', value: 'Auto-Quarantine', inline: true },
        { name: 'Target', value: userText(targetUser), inline: true },
        { name: 'Triggered By', value: userText(interaction.user), inline: true },
        { name: 'Quarantine Role', value: `**${quarantinedRoleName}**` },
        {
          name: 'Other Roles',
          value: `Removed: ${rolesRemoved} · Failed: ${rolesFailed} · Skipped (managed): ${rolesSkipped}`,
        },
      ],
    });
  }
}

async function handleList(interaction) {
  const targetUser = interaction.options.getUser('user');
  const warnings = getWarnings(interaction.guildId, targetUser.id);

  if (warnings.length === 0) {
    await interaction.reply({
      content: `${targetUser} has no warnings in this server.`,
      ephemeral: true,
    });
    return;
  }

  const lines = warnings.map((warning, index) => {
    const when = Math.floor(warning.created_at / 1000);
    return `**${index + 1}.** <t:${when}:R> (<t:${when}:f>) by <@${warning.moderator_id}>\n${warning.reason ?? 'No reason given'}`;
  });

  const embed = new EmbedBuilder()
    .setTitle(`Warnings for ${targetUser.tag ?? targetUser.username}`)
    .setColor(0xfee75c)
    .setDescription(lines.join('\n\n').slice(0, 4096))
    .setFooter({ text: `Total warnings: ${warnings.length}` });

  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleClear(interaction) {
  const targetUser = interaction.options.getUser('user');
  const guildId = interaction.guildId;
  const deleted = clearWarnings(guildId, targetUser.id);

  const embed = new EmbedBuilder()
    .setTitle('Warnings Cleared')
    .setColor(0x57f287)
    .setDescription(
      deleted > 0
        ? `Cleared **${deleted}** warning(s) for ${targetUser}.`
        : `${targetUser} had no warnings to clear.`,
    );

  // Clearing warnings also lifts an auto-quarantine: remove the configured
  // quarantine role when the member currently has it. (Roles stripped at
  // quarantine time are not restored automatically.)
  let quarantineRemoved = false;
  const { quarantine_role_id: quarantineRoleId } = getSettings(guildId);
  if (quarantineRoleId) {
    const role = interaction.guild.roles.cache.get(quarantineRoleId)
      ?? (await interaction.guild.roles.fetch(quarantineRoleId).catch(() => null));
    const targetMember = await getTargetMember(interaction.guild, targetUser);

    if (!role) {
      embed.addFields({
        name: 'Quarantine Role',
        value: 'The configured quarantine role no longer exists, so no role could be removed.',
      });
    } else if (!targetMember) {
      embed.addFields({
        name: 'Quarantine Role',
        value: `${targetUser} is not currently a member of this server, so the quarantine role ${role} could not be removed.`,
      });
    } else if (targetMember.roles.cache.has(role.id)) {
      if (role.managed) {
        embed.addFields({
          name: 'Quarantine Role',
          value: `The quarantine role ${role} is a managed role and cannot be removed by the bot. Remove it manually.`,
        });
      } else if (!botHasPermission(interaction.guild, PermissionFlagsBits.ManageRoles)) {
        embed.addFields({
          name: 'Quarantine Role',
          value: `I could not remove the quarantine role ${role} because I do not have the **Manage Roles** permission.`,
        });
      } else if (
        interaction.guild.members.me &&
        role.position >= interaction.guild.members.me.roles.highest.position
      ) {
        embed.addFields({
          name: 'Quarantine Role',
          value: `I could not remove the quarantine role ${role} because it is above my highest role. Move my role above it in Server Settings → Roles.`,
        });
      } else {
        try {
          await targetMember.roles.remove(role, 'Warnings cleared: quarantine lifted');
          quarantineRemoved = true;
          embed.addFields({
            name: 'Quarantine Role',
            value: `🔓 Removed the quarantine role ${role} from ${targetUser}.`,
          });
        } catch (error) {
          console.error('[warn] Failed to remove quarantine role on clear:', error);
          embed.addFields({
            name: 'Quarantine Role',
            value: `I could not remove the quarantine role ${role}. Check my role hierarchy and permissions, or remove it manually.`,
          });
        }
      }
    }
  }

  await interaction.reply({ embeds: [embed], ephemeral: true });

  void sendLogEmbed(interaction.guild, {
    title: '✅ Warnings Cleared',
    color: LOG_COLORS.orange,
    fields: [
      { name: 'Action Type', value: 'Warn Clear', inline: true },
      { name: 'Target', value: userText(targetUser), inline: true },
      { name: 'Moderator', value: userText(interaction.user), inline: true },
      { name: 'Warnings Cleared', value: String(deleted), inline: true },
      {
        name: 'Quarantine Role',
        value: quarantineRemoved
          ? `Removed <@&${quarantineRoleId}>`
          : quarantineRoleId
            ? 'Not removed'
            : 'No quarantine role configured',
      },
    ],
  });
}

export async function execute(interaction) {
  if (!requirePermission(interaction)) {
    await interaction.reply({
      content: 'You need the **Timeout Members** (Moderate Members) permission to use this command.',
      ephemeral: true,
    });
    return;
  }

  const sub = interaction.options.getSubcommand();
  if (sub === 'add') return handleAdd(interaction);
  if (sub === 'list') return handleList(interaction);
  if (sub === 'clear') return handleClear(interaction);

  await interaction.reply({ content: 'Unknown subcommand.', ephemeral: true });
}
