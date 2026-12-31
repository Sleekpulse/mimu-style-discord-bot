import { EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import { getSettings } from '../database.js';

export const LOG_COLORS = {
  red: 0xed4245,
  orange: 0xfee75c,
  green: 0x57f287,
  blue: 0x5865f2,
  grey: 0x2b2d31,
};

function clip(value, max) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** `<@id> (tag · id)` for a user-like object (or a bare ID string). */
export function userText(user) {
  if (!user) return 'Unknown user';
  if (typeof user === 'string') return `<@${user}> (\`${user}\`)`;
  const tag = user.tag ?? user.username ?? 'unknown';
  return `<@${user.id}> (\`${tag}\` · ${user.id})`;
}

export function truncateField(value, max = 1024) {
  return clip(value, max);
}

/**
 * Send an embed-only log entry to the guild's configured log channel.
 * Never throws: missing config/permissions or REST failures are logged to
 * the console and reported as `false`. Callers should fire-and-forget with
 * `void sendLogEmbed(...)` so logging never delays or breaks the main action.
 *
 * @param {object} guild discord.js Guild
 * @param {{ title: string, color?: number, description?: string,
 *           fields?: Array<{name: string, value: string, inline?: boolean}> }} entry
 */
export async function sendLogEmbed(guild, { title, color = LOG_COLORS.blue, description, fields = [] }) {
  try {
    if (!guild) return false;
    const { log_channel_id: channelId } = getSettings(guild.id);
    if (!channelId) return false;

    const channel =
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId).catch(() => null));
    if (!channel?.isTextBased()) {
      console.error(`[logger] Log channel ${channelId} not found/not text in guild ${guild.id} — skipping log.`);
      return false;
    }

    const me = guild.members.me;
    const perms = me ? channel.permissionsFor(me) : null;
    if (
      !perms?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ])
    ) {
      console.error(`[logger] Bot lacks View/Send/EmbedLinks in log channel ${channelId} — skipping log.`);
      return false;
    }

    const embed = new EmbedBuilder()
      .setTitle(clip(title, 256))
      .setColor(color)
      .setTimestamp();
    if (description) embed.setDescription(clip(description, 4096));
    if (fields.length > 0) {
      embed.addFields(
        fields.map((f) => ({
          name: clip(f.name, 256),
          value: clip(f.value, 1024) || '-',
          inline: Boolean(f.inline),
        })),
      );
    }

    await channel.send({ embeds: [embed] });
    return true;
  } catch (error) {
    console.error('[logger] Failed to send log embed:', error.message);
    return false;
  }
}
