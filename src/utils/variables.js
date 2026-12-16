import { EmbedBuilder } from 'discord.js';

function safeAvatarUrl(user) {
  try {
    return user?.displayAvatarURL?.({ extension: 'png', size: 1024 }) ?? null;
  } catch {
    return null;
  }
}

function safeIconUrl(guild) {
  try {
    return guild?.iconURL?.({ extension: 'png', size: 1024 }) ?? null;
  } catch {
    return null;
  }
}

/**
 * Replace Mimu-style placeholders in a single string.
 * Unknown / unavailable variables are left as-is.
 *
 * @param {string|null|undefined} text
 * @param {{ user?: object|null, guild?: object|null }} context
 * @returns {string|null}
 */
export function parseVariables(text, { user = null, guild = null } = {}) {
  if (text == null) return null;
  let result = String(text);

  result = result.replaceAll('{newline}', '\n');
  result = result.replaceAll('{user_name}', user?.username ?? '{user_name}');
  result = result.replaceAll(
    '{user_tag}',
    user?.globalName ?? user?.username ?? '{user_tag}',
  );
  result = result.replaceAll('{user_avatar}', safeAvatarUrl(user) ?? '{user_avatar}');
  result = result.replaceAll('{user}', user?.id ? `<@${user.id}>` : '{user}');
  result = result.replaceAll('{server_name}', guild?.name ?? '{server_name}');
  result = result.replaceAll(
    '{server_membercount}',
    guild?.memberCount != null ? String(guild.memberCount) : '{server_membercount}',
  );
  result = result.replaceAll('{server_icon}', safeIconUrl(guild) ?? '{server_icon}');

  return result;
}

function parseColor(color) {
  if (!color) return null;
  const hex = String(color).replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  return Number.parseInt(hex, 16);
}

function isUsableUrl(value) {
  return typeof value === 'string' && /^https?:\/\/\S+$/i.test(value.trim());
}

/**
 * Build a Discord EmbedBuilder from a stored embed row, parsing variables
 * in every field. Invalid optional fields (bad URL / colour) are skipped
 * instead of throwing.
 *
 * @param {object} row Row from the `embeds` table.
 * @param {{ user?: object|null, guild?: object|null }} context
 * @returns {EmbedBuilder}
 */
export function parseEmbed(row, context) {
  const p = (value) => parseVariables(value, context);
  const embed = new EmbedBuilder();

  const color = parseColor(row.color);
  if (color != null) embed.setColor(color);

  const title = p(row.title);
  if (title) embed.setTitle(title.slice(0, 256));

  const description = p(row.description);
  if (description) embed.setDescription(description.slice(0, 4096));

  const authorText = p(row.author_text);
  if (authorText) {
    const author = { name: authorText.slice(0, 256) };
    const icon = p(row.author_icon);
    if (isUsableUrl(icon)) author.iconURL = icon.trim();
    embed.setAuthor(author);
  }

  const footerText = p(row.footer_text);
  if (footerText) {
    const footer = { text: footerText.slice(0, 2048) };
    const icon = p(row.footer_icon);
    if (isUsableUrl(icon)) footer.iconURL = icon.trim();
    embed.setFooter(footer);
  }

  const thumbnail = p(row.thumbnail);
  if (isUsableUrl(thumbnail)) embed.setThumbnail(thumbnail.trim());

  const image = p(row.image);
  if (isUsableUrl(image)) embed.setImage(image.trim());

  return embed;
}

/**
 * Parse a welcome/leave message: extract every `{embed:name}` tag, attach
 * the named embed(s) (variables parsed), strip the tags from the plain
 * text, and parse variables in the remaining text.
 *
 * @param {string|null|undefined} content Raw message text.
 * @param {{ user?: object|null, guild?: object|null }} context
 * @param {(name: string) => object|null} [getEmbed] Looks up a saved embed row.
 * @returns {{ content: string|null, embeds: EmbedBuilder[] }}
 */
export function parseMessage(content, context, getEmbed) {
  if (content == null) return { content: null, embeds: [] };

  let text = String(content);
  const embeds = [];

  if (typeof getEmbed === 'function') {
    text = text.replace(/\{embed:([^}]+)\}/g, (_match, rawName) => {
      const row = getEmbed(rawName.trim());
      if (row) embeds.push(parseEmbed(row, context));
      return '';
    });
  } else {
    text = text.replace(/\{embed:[^}]+\}/g, '');
  }

  text = parseVariables(text, context) ?? '';
  // Clean up whitespace left behind where a tag was stripped.
  text = text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { content: text || null, embeds };
}
