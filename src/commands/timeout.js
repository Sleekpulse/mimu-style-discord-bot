import {
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { botHasPermission, checkCanModerate } from '../utils/moderation.js';
import { LOG_COLORS, sendLogEmbed, userText } from '../utils/logger.js';

const MAX_TIMEOUT_MS = 28 * 24 * 60 * 60 * 1000; // Discord hard limit (28 days)
const MIN_TIMEOUT_MS = 60 * 1000; // Discord requires at least 60 seconds

const UNIT_MS = {
  s: 1_000,
  sec: 1_000,
  secs: 1_000,
  second: 1_000,
  seconds: 1_000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  days: 86_400_000,
};

/**
 * Parse human-readable durations such as `10m`, `1h`, `7d` (also combined
 * forms like `1h30m`) into milliseconds. Returns null if unparseable.
 */
export function parseDuration(input) {
  if (typeof input !== 'string') return null;
  const text = input.trim().toLowerCase().replace(/\s+/g, '');
  if (!text) return null;

  const pattern = /(\d+)(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)/g;
  let match;
  let consumed = '';
  let total = 0;
  while ((match = pattern.exec(text)) !== null) {
    consumed += match[0];
    total += Number(match[1]) * UNIT_MS[match[2]];
  }
  if (consumed !== text || total <= 0) return null;
  return total;
}

function formatDuration(ms) {
  const seconds = Math.round(ms / 1000);
  if (seconds % 86400 === 0) return `${seconds / 86400}d`;
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

export const data = new SlashCommandBuilder()
  .setName('timeout')
  .setDescription('Timeout a member (max 28 days)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .setDMPermission(false)
  .addUserOption((option) =>
    option.setName('user').setDescription('Member to timeout').setRequired(true),
  )
  .addStringOption((option) =>
    option
      .setName('duration')
      .setDescription('Duration, e.g. 10m, 1h, 1d, 7d (max 28d)')
      .setRequired(true),
  )
  .addStringOption((option) =>
    option.setName('reason').setDescription('Reason for the timeout').setMaxLength(1000),
  );

export async function execute(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers)) {
    await interaction.reply({
      content: 'You need the **Timeout Members** permission to use this command.',
      ephemeral: true,
    });
    return;
  }

  if (!botHasPermission(interaction.guild, PermissionFlagsBits.ModerateMembers)) {
    await interaction.reply({
      content: 'I need the **Timeout Members** permission to timeout members.',
      ephemeral: true,
    });
    return;
  }

  const targetUser = interaction.options.getUser('user');
  const durationInput = interaction.options.getString('duration');
  const reason = interaction.options.getString('reason') ?? 'No reason provided';

  const durationMs = parseDuration(durationInput);
  if (durationMs == null) {
    await interaction.reply({
      content: 'Invalid duration. Use values like `10m`, `1h`, `1d`, or `7d`.',
      ephemeral: true,
    });
    return;
  }
  if (durationMs < MIN_TIMEOUT_MS) {
    await interaction.reply({
      content: 'Duration must be at least **1 minute** (Discord minimum).',
      ephemeral: true,
    });
    return;
  }
  if (durationMs > MAX_TIMEOUT_MS) {
    await interaction.reply({
      content: 'Duration cannot exceed **28 days** (Discord maximum).',
      ephemeral: true,
    });
    return;
  }

  const check = await checkCanModerate(interaction, targetUser);
  if (!check.allowed) {
    await interaction.reply({ content: check.error, ephemeral: true });
    return;
  }

  if (!check.targetMember) {
    await interaction.reply({
      content: `${targetUser} is not a member of this server, so they cannot be timed out.`,
      ephemeral: true,
    });
    return;
  }

  if (!check.targetMember.moderatable) {
    await interaction.reply({
      content: 'I cannot timeout that member. Check my role hierarchy and permissions.',
      ephemeral: true,
    });
    return;
  }

  try {
    await check.targetMember.timeout(durationMs, reason);
  } catch (error) {
    console.error('[timeout] Failed:', error);
    await interaction.reply({
      content: 'I could not timeout that member. Check my role hierarchy and **Timeout Members** permission.',
      ephemeral: true,
    });
    return;
  }

  const until = Math.floor((Date.now() + durationMs) / 1000);
  const embed = new EmbedBuilder()
    .setTitle('⏱️ Member Timed Out')
    .setColor(0xfee75c)
    .addFields(
      { name: 'User', value: `${targetUser} (\`${targetUser.tag ?? targetUser.username}\`)`, inline: true },
      { name: 'Duration', value: formatDuration(durationMs), inline: true },
      { name: 'Until', value: `<t:${until}:F> (<t:${until}:R>)`, inline: true },
      { name: 'Reason', value: reason },
    )
    .setTimestamp();

  await interaction.reply({ embeds: [embed], ephemeral: true });

  void sendLogEmbed(interaction.guild, {
    title: '⏱️ Member Timed Out',
    color: LOG_COLORS.orange,
    fields: [
      { name: 'Action Type', value: 'Timeout', inline: true },
      { name: 'Target', value: userText(targetUser), inline: true },
      { name: 'Moderator', value: userText(interaction.user), inline: true },
      { name: 'Duration', value: formatDuration(durationMs), inline: true },
      { name: 'Until', value: `<t:${until}:F>`, inline: true },
      { name: 'Reason', value: reason },
    ],
  });
}
