import crypto from 'node:crypto';
import { createClient } from '@libsql/client';
import { parseEmbed, parseMessage } from '../src/utils/variables.js';
import { parseDuration } from '../src/utils/duration.js';

// Serverless slash-command handler for Vercel (Discord Interactions Endpoint).
// The gateway bot in src/index.js remains the process that delivers
// welcome/leave member events; this file only answers slash commands over
// HTTP using Turso (libSQL) for storage and the Discord REST API for actions.

const PERM = {
  KICK: 2n,
  BAN: 4n,
  ADMINISTRATOR: 8n,
  MANAGE_GUILD: 32n,
  MANAGE_ROLES: 268435456n,
  MODERATE: 1n << 40n,
};
const MAX_TIMEOUT_MS = 28 * 24 * 60 * 60 * 1000;
const MIN_TIMEOUT_MS = 60 * 1000;

// ---------------------------------------------------------------------------
// Turso / libSQL storage (same tables as src/database.js)
// ---------------------------------------------------------------------------

let client = null;
let schemaReady = false;

function db() {
  if (!client) {
    client = createClient({
      url: process.env.TURSO_DATABASE_URL,
      authToken: process.env.TURSO_AUTH_TOKEN,
    });
  }
  return client;
}

async function ensureSchema() {
  if (schemaReady) return;
  await db().executeMultiple(`
    CREATE TABLE IF NOT EXISTS guild_settings (
      guild_id TEXT PRIMARY KEY,
      greet_channel_id TEXT,
      greet_message TEXT,
      leave_channel_id TEXT,
      leave_message TEXT,
      quarantine_role_id TEXT,
      boost_channel_id TEXT,
      boost_message TEXT,
      booster_role_id TEXT,
      log_channel_id TEXT,
      dm_greet_message TEXT
    );
    CREATE TABLE IF NOT EXISTS embeds (
      guild_id TEXT NOT NULL,
      name TEXT NOT NULL,
      title TEXT,
      description TEXT,
      color TEXT,
      author_text TEXT,
      author_icon TEXT,
      footer_text TEXT,
      footer_icon TEXT,
      thumbnail TEXT,
      image TEXT,
      PRIMARY KEY (guild_id, name)
    );
    CREATE TABLE IF NOT EXISTS warnings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      moderator_id TEXT NOT NULL,
      reason TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS voice_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      channel_id TEXT,
      action TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL
    );
  `);
  // Safe migrations for existing Turso databases (ignore duplicate-column).
  for (const column of ['boost_channel_id', 'boost_message', 'booster_role_id', 'log_channel_id', 'dm_greet_message']) {
    try {
      await db().execute(`ALTER TABLE guild_settings ADD COLUMN ${column} TEXT`);
    } catch (err) {
      if (!/duplicate column/i.test(err?.message || '')) throw err;
    }
  }
  schemaReady = true;
}

async function getSettings(guildId) {
  await ensureSchema();
  const res = await db().execute({ sql: 'SELECT * FROM guild_settings WHERE guild_id = ?', args: [guildId] });
  const row = res.rows[0];
  return row
    ? { ...row }
    : {
        guild_id: guildId,
        greet_channel_id: null,
        greet_message: null,
        leave_channel_id: null,
        leave_message: null,
        quarantine_role_id: null,
        boost_channel_id: null,
        boost_message: null,
        booster_role_id: null,
        log_channel_id: null,
        dm_greet_message: null,
      };
}

const SETTING_COLUMNS = new Set([
  'greet_channel_id', 'greet_message', 'leave_channel_id', 'leave_message', 'quarantine_role_id',
  'boost_channel_id', 'boost_message', 'booster_role_id', 'log_channel_id', 'dm_greet_message',
]);

async function setSetting(guildId, column, value) {
  if (!SETTING_COLUMNS.has(column)) throw new Error(`Bad column ${column}`);
  await ensureSchema();
  await db().execute({
    sql: `INSERT INTO guild_settings (guild_id, ${column}) VALUES (?, ?)
          ON CONFLICT(guild_id) DO UPDATE SET ${column} = excluded.${column}`,
    args: [guildId, value],
  });
}

async function createEmbed(guildId, name) {
  await ensureSchema();
  const res = await db().execute({
    sql: 'INSERT OR IGNORE INTO embeds (guild_id, name) VALUES (?, ?)',
    args: [guildId, name],
  });
  return res.rowsAffected > 0;
}

async function getEmbed(guildId, name) {
  await ensureSchema();
  const res = await db().execute({
    sql: 'SELECT * FROM embeds WHERE guild_id = ? AND name = ?',
    args: [guildId, name],
  });
  return res.rows[0] ? { ...res.rows[0] } : null;
}

async function listEmbeds(guildId) {
  await ensureSchema();
  const res = await db().execute({
    sql: 'SELECT name FROM embeds WHERE guild_id = ? ORDER BY name ASC',
    args: [guildId],
  });
  return res.rows.map((r) => r.name);
}

async function deleteEmbed(guildId, name) {
  await ensureSchema();
  const res = await db().execute({
    sql: 'DELETE FROM embeds WHERE guild_id = ? AND name = ?',
    args: [guildId, name],
  });
  return res.rowsAffected > 0;
}

const EMBED_COLUMNS = new Set([
  'title', 'description', 'color', 'author_text', 'author_icon',
  'footer_text', 'footer_icon', 'thumbnail', 'image',
]);

async function updateEmbedField(guildId, name, column, value) {
  if (!EMBED_COLUMNS.has(column)) throw new Error(`Bad column ${column}`);
  await ensureSchema();
  await db().execute({
    sql: `UPDATE embeds SET ${column} = ? WHERE guild_id = ? AND name = ?`,
    args: [value, guildId, name],
  });
}

async function addWarning(guildId, userId, moderatorId, reason) {
  await ensureSchema();
  await db().execute({
    sql: 'INSERT INTO warnings (guild_id, user_id, moderator_id, reason, created_at) VALUES (?, ?, ?, ?, ?)',
    args: [guildId, userId, moderatorId, reason, Date.now()],
  });
}

async function getWarnings(guildId, userId) {
  await ensureSchema();
  const res = await db().execute({
    sql: 'SELECT * FROM warnings WHERE guild_id = ? AND user_id = ? ORDER BY created_at ASC, id ASC',
    args: [guildId, userId],
  });
  return res.rows.map((r) => ({ ...r }));
}

async function countWarnings(guildId, userId) {
  const warnings = await getWarnings(guildId, userId);
  return warnings.length;
}

async function clearWarnings(guildId, userId) {
  await ensureSchema();
  const res = await db().execute({
    sql: 'DELETE FROM warnings WHERE guild_id = ? AND user_id = ?',
    args: [guildId, userId],
  });
  return res.rowsAffected;
}

// ---------------------------------------------------------------------------
// Discord REST + permission / hierarchy helpers
// ---------------------------------------------------------------------------

async function discordApi(path, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(`https://discord.com/api/v10${path}`, {
    method,
    headers: {
      Authorization: `Bot ${process.env.DISCORD_TOKEN}`,
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const err = new Error(json?.message || `Discord API error ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

function hasPerm(member, bit) {
  if (!member) return false;
  try {
    const perms = BigInt(member.permissions || '0');
    return (perms & PERM.ADMINISTRATOR) !== 0n || (perms & bit) !== 0n;
  } catch {
    return false;
  }
}

async function fetchModerationContext(interaction, targetId) {
  const guildId = interaction.guild_id;
  const me = await discordApi('/users/@me').catch(() => null);
  const [guild, roles, targetMember, botMember] = await Promise.all([
    discordApi(`/guilds/${guildId}`).catch(() => null),
    discordApi(`/guilds/${guildId}/roles`).catch(() => []),
    discordApi(`/guilds/${guildId}/members/${targetId}`).catch(() => null),
    me ? discordApi(`/guilds/${guildId}/members/${me.id}`).catch(() => null) : null,
  ]);

  // REST guild-member objects have no `permissions` field for bots, so derive
  // the bot's guild permissions by OR-ing @everyone plus its roles
  // (an Administrator bit in any role grants everything, as Discord does).
  let effectiveBotMember = botMember;
  if (botMember) {
    let perms = 0n;
    for (const role of roles || []) {
      if (role.id === guildId || (botMember.roles || []).includes(role.id)) {
        try {
          perms |= BigInt(role.permissions || '0');
        } catch {
          // ignore unparseable permission bits
        }
      }
    }
    effectiveBotMember = { ...botMember, permissions: perms.toString() };
  }

  const rolePos = (roleIds = []) =>
    (roleIds || []).reduce((max, id) => {
      const role = (roles || []).find((r) => r.id === id);
      return role ? Math.max(max, role.position) : max;
    }, 0);

  let error = null;
  const callerId = interaction.member?.user?.id;
  if (targetId === callerId) {
    error = 'You cannot moderate yourself.';
  } else if (me && targetId === me.id) {
    error = 'I cannot moderate myself.';
  } else if (guild?.owner_id === targetId) {
    error = 'The server owner cannot be moderated.';
  } else if (targetMember && guild?.owner_id !== callerId) {
    if (rolePos(targetMember.roles) >= rolePos(interaction.member?.roles)) {
      error = 'You cannot moderate a member with an equal or higher role than yours.';
    }
  }
  if (!error && effectiveBotMember && targetMember) {
    if (rolePos(targetMember.roles) >= rolePos(effectiveBotMember.roles)) {
      error = 'I cannot moderate a member with an equal or higher role than mine.';
    }
  }

  return { me, guild, roles: roles || [], targetMember, botMember: effectiveBotMember, error, rolePos };
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

const ephemeral = (content, embeds) => ({ content, embeds, flags: 64 });

function userCtx(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    globalName: user.global_name ?? null,
    displayAvatarURL: () =>
      user.avatar
        ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=1024`
        : `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(user.id) >> 22n) % 6}.png`,
  };
}

async function guildCtx(guildId) {
  let guild = null;
  try {
    guild = await discordApi(`/guilds/${guildId}?with_counts=true`);
  } catch {
    guild = null;
  }
  return {
    id: guildId,
    name: guild?.name,
    memberCount: guild?.approximate_member_count ?? guild?.member_count ?? null,
    iconURL: () =>
      guild?.icon ? `https://cdn.discordapp.com/icons/${guildId}/${guild.icon}.png?size=1024` : null,
  };
}

async function parseMessageWithDb(message, ctx, guildId) {
  const names = [...String(message).matchAll(/\{embed:([^}]+)\}/g)].map((m) => m[1].trim());
  const cache = new Map();
  for (const name of new Set(names)) {
    const row = await getEmbed(guildId, name);
    if (row) cache.set(name, row);
  }
  const parsed = parseMessage(message, ctx, (n) => cache.get(n) ?? null);
  return { content: parsed.content ?? undefined, embeds: parsed.embeds.map((e) => e.toJSON()) };
}

async function previewEmbed(interaction, row) {
  const guild = await guildCtx(interaction.guild_id);
  return parseEmbed(row, { user: userCtx(interaction.member?.user), guild }).toJSON();
}

function normalizeHex(input) {
  const raw = String(input).trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(raw)) return `#${raw.split('').map((c) => c + c).join('').toUpperCase()}`;
  if (/^[0-9a-fA-F]{6}$/.test(raw)) return `#${raw.toUpperCase()}`;
  return null;
}

function flattenOptions(data) {
  let group = null;
  let sub = null;
  const opts = new Map();
  const options = data.options || [];
  if (options.length === 1 && options[0].type === 2) {
    group = options[0].name;
    const inner = options[0].options?.[0];
    if (inner) {
      sub = inner.name;
      for (const o of inner.options || []) opts.set(o.name, o.value);
    }
  } else if (options.length === 1 && options[0].type === 1) {
    sub = options[0].name;
    for (const o of options[0].options || []) opts.set(o.name, o.value);
  } else {
    for (const o of options) opts.set(o.name, o.value);
  }
  return { group, sub, opts };
}

function formatDuration(ms) {
  const s = Math.round(ms / 1000);
  if (s % 86400 === 0) return `${s / 86400}d`;
  if (s % 3600 === 0) return `${s / 3600}h`;
  if (s % 60 === 0) return `${s / 60}m`;
  return `${s}s`;
}

// ---------------------------------------------------------------------------
// Command handlers (mirror src/commands/*)
// ---------------------------------------------------------------------------

// Embed-only action logger (serverless REST version). Schedules the send
// via waitUntil so it never delays the interaction response; never throws.
const LOG_COLORS = {
  red: 0xed4245,
  orange: 0xfee75c,
  green: 0x57f287,
  blue: 0x5865f2,
  grey: 0x2b2d31,
};

function clipLogText(value, max) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function logUserText(user) {
  if (!user) return 'Unknown user';
  if (typeof user === 'string') return `<@${user}> (\`${user}\`)`;
  const tag = user.username ?? user.global_name ?? 'unknown';
  return `<@${user.id}> (\`${tag}\` · ${user.id})`;
}

function truncateLogField(value, max = 1024) {
  return clipLogText(value, max);
}

async function sendLogEmbedRest(guildId, { title, color = LOG_COLORS.blue, description, fields = [] }) {
  const task = (async () => {
    try {
      const settings = await getSettings(guildId);
      const channelId = settings.log_channel_id;
      if (!channelId) return false;

      const embed = {
        title: clipLogText(title, 256),
        color,
        timestamp: new Date().toISOString(),
      };
      if (description) embed.description = clipLogText(description, 4096);
      if (fields.length > 0) {
        embed.fields = fields.map((f) => ({
          name: clipLogText(f.name, 256),
          value: clipLogText(f.value, 1024) || '-',
          inline: Boolean(f.inline),
        }));
      }

      await discordApi(`/channels/${channelId}/messages`, {
        method: 'POST',
        body: { embeds: [embed] },
      });
      return true;
    } catch (error) {
      console.error('[logger] Failed to send log embed:', error.message);
      return false;
    }
  })();

  try {
    const { waitUntil } = await import('@vercel/functions');
    waitUntil(task);
  } catch {
    await task;
  }
  return true;
}

function logConfigChangeRest(interaction, guildId, setting, value) {
  void sendLogEmbedRest(guildId, {
    title: '⚙️ Config Change',
    color: LOG_COLORS.blue,
    fields: [
      { name: 'Action Type', value: 'Config Change', inline: true },
      { name: 'Triggered By', value: logUserText(interaction.member?.user), inline: true },
      { name: 'Setting', value: setting, inline: true },
      { name: 'New Value', value: truncateLogField(value) },
    ],
  });
}

async function handleEmbed(interaction, group, sub, opts) {
  const guildId = interaction.guild_id;
  if (!hasPerm(interaction.member, PERM.MANAGE_GUILD)) {
    return ephemeral('You need the **Manage Server** permission to use this command.');
  }

  if (!group && sub === 'create') {
    const name = String(opts.get('name') || '').trim();
    if (!name) return ephemeral('Please provide a non-empty embed name.');
    if (!(await createEmbed(guildId, name))) {
      return ephemeral(`An embed named \`${name}\` already exists. Use \`/embed edit\` to change it or \`/embed delete\` to remove it.`);
    }
    void sendLogEmbedRest(guildId, {
      title: '📝 Embed Created',
      color: LOG_COLORS.blue,
      fields: [
        { name: 'Action Type', value: 'Embed Create', inline: true },
        { name: 'Triggered By', value: logUserText(interaction.member?.user), inline: true },
        { name: 'Embed', value: `\`${name}\``, inline: true },
      ],
    });
    return ephemeral(`✅ Created embed \`${name}\`.\nAdd fields with e.g. \`/embed edit title embed:${name} title:Hello {user_name}\`.`);
  }

  if (!group && sub === 'show') {
    const name = String(opts.get('name') || '').trim();
    const row = await getEmbed(guildId, name);
    if (!row) return ephemeral(`No embed named \`${name}\` exists in this server.`);
    return ephemeral(undefined, [await previewEmbed(interaction, row)]);
  }

  if (!group && sub === 'delete') {
    const name = String(opts.get('name') || '').trim();
    if (!(await deleteEmbed(guildId, name))) return ephemeral(`No embed named \`${name}\` exists in this server.`);
    void sendLogEmbedRest(guildId, {
      title: '📝 Embed Deleted',
      color: LOG_COLORS.blue,
      fields: [
        { name: 'Action Type', value: 'Embed Delete', inline: true },
        { name: 'Triggered By', value: logUserText(interaction.member?.user), inline: true },
        { name: 'Embed', value: `\`${name}\``, inline: true },
      ],
    });
    return ephemeral(`🗑️ Deleted embed \`${name}\`.`);
  }

  if (!group && sub === 'list') {
    const names = await listEmbeds(guildId);
    if (names.length === 0) {
      return ephemeral('This server has no saved embeds yet. Create one with `/embed create name:<name>`.');
    }
    return ephemeral(undefined, [{
      title: 'Saved embeds',
      color: 0x5865f2,
      description: names.map((n) => `\`${n}\``).join('\n'),
    }]);
  }

  if (group === 'edit') {
    const name = String(opts.get('embed') || '').trim();
    if (!(await getEmbed(guildId, name))) {
      return ephemeral(`No embed named \`${name}\` exists. Create it first with \`/embed create name:${name}\`.`);
    }
    let label = sub;
    if (sub === 'author' || sub === 'footer') {
      const text = opts.get('text');
      const icon = opts.get('icon');
      if (text === undefined && icon === undefined) {
        return ephemeral(`Provide at least a \`text\` or an \`icon\` to update the ${sub} of \`${name}\`.`);
      }
      if (text !== undefined) await updateEmbedField(guildId, name, `${sub}_text`, text);
      if (icon !== undefined) await updateEmbedField(guildId, name, `${sub}_icon`, icon);
    } else if (sub === 'title' || sub === 'description') {
      await updateEmbedField(guildId, name, sub, opts.get(sub));
    } else if (sub === 'color') {
      const normalized = normalizeHex(opts.get('color'));
      if (!normalized) return ephemeral('Invalid colour. Use a hex code such as `#5865F2` or `5865F2`.');
      await updateEmbedField(guildId, name, 'color', normalized);
    } else if (sub === 'thumbnail' || sub === 'image') {
      const value = String(opts.get('image'));
      await updateEmbedField(guildId, name, sub, /^(clear|none)$/i.test(value.trim()) ? null : value);
    } else {
      return ephemeral('Unknown subcommand.');
    }
    const row = await getEmbed(guildId, name);
    void sendLogEmbedRest(guildId, {
      title: '📝 Embed Edited',
      color: LOG_COLORS.blue,
      fields: [
        { name: 'Action Type', value: 'Embed Edit', inline: true },
        { name: 'Triggered By', value: logUserText(interaction.member?.user), inline: true },
        { name: 'Embed', value: `\`${name}\``, inline: true },
        { name: 'Field Modified', value: label },
      ],
    });
    return ephemeral(`✅ Updated the **${label}** of embed \`${name}\`. Preview:`, [await previewEmbed(interaction, row)]);
  }

  return ephemeral('Unknown subcommand.');
}

async function handleSet(interaction, group, sub, opts) {
  const guildId = interaction.guild_id;
  if (!hasPerm(interaction.member, PERM.MANAGE_GUILD)) {
    return ephemeral('You need the **Manage Server** permission to use this command.');
  }
  if (group === 'greet' && sub === 'channel') {
    await setSetting(guildId, 'greet_channel_id', opts.get('channel'));
    logConfigChangeRest(interaction, guildId, 'greet channel', `<#${opts.get('channel')}>`);
    return ephemeral(`✅ Welcome messages will now be sent in <#${opts.get('channel')}>.`);
  }
  if (group === 'greet' && sub === 'message') {
    await setSetting(guildId, 'greet_message', opts.get('message'));
    logConfigChangeRest(interaction, guildId, 'greet message', opts.get('message'));
    return ephemeral('✅ Welcome message updated. Test it with `/test greet`.');
  }
  if (group === 'leave' && sub === 'channel') {
    await setSetting(guildId, 'leave_channel_id', opts.get('channel'));
    logConfigChangeRest(interaction, guildId, 'leave channel', `<#${opts.get('channel')}>`);
    return ephemeral(`✅ Leave messages will now be sent in <#${opts.get('channel')}>.`);
  }
  if (group === 'leave' && sub === 'message') {
    await setSetting(guildId, 'leave_message', opts.get('message'));
    logConfigChangeRest(interaction, guildId, 'leave message', opts.get('message'));
    return ephemeral('✅ Leave message updated. Test it with `/test leave`.');
  }
  if (group === 'boost' && sub === 'channel') {
    const channelId = opts.get('channel');
    let channel = null;
    try {
      channel = await discordApi(`/channels/${channelId}`);
    } catch {
      channel = null;
    }
    if (!channel || ![0, 5].includes(channel.type)) {
      return ephemeral(`The selected channel <#${channelId}> could not be found or is not a text/announcement channel.`);
    }
    if (!(await botHasChannelPerms(guildId, channel))) {
      return ephemeral(`I need the **View Channel**, **Send Messages**, and **Embed Links** permissions in <#${channelId}> to send boost announcements there. The boost channel was not changed.`);
    }
    await setSetting(guildId, 'boost_channel_id', channelId);
    logConfigChangeRest(interaction, guildId, 'boost channel', `<#${channelId}>`);
    return ephemeral(`✅ Boost announcements will now be sent in <#${channelId}>.`);
  }
  if (group === 'boost' && sub === 'message') {
    await setSetting(guildId, 'boost_message', opts.get('message'));
    logConfigChangeRest(interaction, guildId, 'boost message', opts.get('message'));
    return ephemeral('✅ Boost announcement message updated. Test it with `/test boost`.');
  }
  if (group === 'booster' && sub === 'role') {
    const roleId = opts.get('role');
    if (!roleId || roleId === guildId) {
      return ephemeral('Please choose a real role (not @everyone) as the booster role.');
    }
    const roles = await discordApi(`/guilds/${guildId}/roles`).catch(() => []);
    const role = (roles || []).find((r) => r.id === roleId) || null;
    if (!role) {
      return ephemeral(`<@&${roleId}> could not be found. Please choose a role that exists in this server.`);
    }
    if (role.managed) {
      return ephemeral(`<@&${roleId}> is a managed/integration role (such as the native Nitro Booster role) and cannot be assigned manually by the bot. Please choose a regular role.`);
    }
    const me = await discordApi('/users/@me').catch(() => null);
    const botMember = me
      ? await discordApi(`/guilds/${guildId}/members/${me.id}`).catch(() => null)
      : null;
    let botPerms = 0n;
    let botHighest = 0;
    for (const r of roles || []) {
      if (r.id === guildId || (botMember?.roles || []).includes(r.id)) {
        try {
          botPerms |= BigInt(r.permissions || '0');
        } catch {
          // ignore unparseable permission bits
        }
        if ((botMember?.roles || []).includes(r.id)) botHighest = Math.max(botHighest, r.position);
      }
    }
    const canManageRoles =
      (botPerms & PERM.ADMINISTRATOR) !== 0n || (botPerms & PERM.MANAGE_ROLES) !== 0n;
    if (!canManageRoles) {
      return ephemeral(`I do not have the **Manage Roles** permission, so I cannot assign <@&${roleId}> automatically. The booster role was not changed.`);
    }
    if (role.position >= botHighest) {
      return ephemeral(`<@&${roleId}> is above (or equal to) my highest role, so I cannot assign it. Move my role above it in Server Settings → Roles. The booster role was not changed.`);
    }
    await setSetting(guildId, 'booster_role_id', roleId);
    logConfigChangeRest(interaction, guildId, 'booster role', `<@&${roleId}>`);
    return ephemeral(`✅ <@&${roleId}> will now be assigned automatically to members who boost this server.`);
  }
  if (group === 'quarantine' && sub === 'role') {
    const roleId = opts.get('role');
    if (!roleId || roleId === guildId) {
      return ephemeral('Please choose a real role (not @everyone) as the quarantine role.');
    }
    await setSetting(guildId, 'quarantine_role_id', roleId);
    logConfigChangeRest(interaction, guildId, 'quarantine role', `<@&${roleId}>`);
    return ephemeral(`✅ <@&${roleId}> will now be assigned automatically to members who reach **3 warnings**.\nMake sure my role is above it in Role settings and that I have the **Manage Roles** permission.`);
  }
  if (group === 'log' && sub === 'channel') {
    const channelId = opts.get('channel');
    let channel = null;
    try {
      channel = await discordApi(`/channels/${channelId}`);
    } catch {
      channel = null;
    }
    if (!channel || ![0, 5].includes(channel.type)) {
      return ephemeral(`The selected channel <#${channelId}> could not be found or is not a text/announcement channel.`);
    }
    if (!(await botHasChannelPerms(guildId, channel))) {
      return ephemeral(`I need the **View Channel**, **Send Messages**, and **Embed Links** permissions in <#${channelId}> to send action logs there. The log channel was not changed.`);
    }
    await setSetting(guildId, 'log_channel_id', channelId);
    // Confirmation embed in the newly configured log channel.
    logConfigChangeRest(interaction, guildId, 'log channel', `<#${channelId}>`);
    return ephemeral(`✅ Bot action logs will now be sent in <#${channelId}>.`);
  }
  if (!group && sub === 'dm-greet') {
    const rawMessage = String(opts.get('message') || '');
    if (/^(disable|off)$/i.test(rawMessage.trim())) {
      await setSetting(guildId, 'dm_greet_message', null);
      logConfigChangeRest(interaction, guildId, 'dm-greet message', 'disabled');
      return ephemeral('✅ DM welcoming is disabled. New members will no longer receive a DM welcome message.');
    }
    await setSetting(guildId, 'dm_greet_message', rawMessage);
    logConfigChangeRest(interaction, guildId, 'dm-greet message', rawMessage);
    return ephemeral('✅ DM welcome message updated. Test it with `/test dm-greet`.');
  }
  return ephemeral('Unknown subcommand.');
}

async function handleTest(interaction, sub) {
  const guildId = interaction.guild_id;
  if (!hasPerm(interaction.member, PERM.MANAGE_GUILD)) {
    return ephemeral('You need the **Manage Server** permission to use this command.');
  }
  const settings = await getSettings(guildId);
  const label = sub;

  if (sub === 'dm-greet') {
    const dmMessage = settings.dm_greet_message;
    if (!dmMessage) {
      return ephemeral('No DM welcome message is set. Use `/set dm-greet message:<text>` first.');
    }

    const guild = await guildCtx(guildId);
    const payload = await parseMessageWithDb(dmMessage, { user: userCtx(interaction.member?.user), guild }, guildId);
    if (!payload.content && (!payload.embeds || payload.embeds.length === 0)) {
      return ephemeral('The configured DM welcome message is empty after parsing (check any `{embed:name}` tags).');
    }

    try {
      const dm = await discordApi('/users/@me/channels', {
        method: 'POST',
        body: { recipient_id: interaction.member.user.id },
      });
      const body = {};
      if (payload.content) body.content = payload.content;
      if (payload.embeds?.length) body.embeds = payload.embeds;
      await discordApi(`/channels/${dm.id}/messages`, { method: 'POST', body });
    } catch {
      return ephemeral('I could not send you a DM. Make sure your DMs are open for server members (or unblock the bot), then try again.');
    }

    void sendLogEmbedRest(guildId, {
      title: '🧪 Test Message',
      color: LOG_COLORS.blue,
      fields: [
        { name: 'Action Type', value: 'Test', inline: true },
        { name: 'Triggered By', value: logUserText(interaction.member?.user), inline: true },
        { name: 'Test Type', value: 'dm-greet', inline: true },
        { name: 'Target Channel', value: 'Direct Messages' },
      ],
    });
    return ephemeral('✅ Sent a test DM greet message to your DMs.');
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
  if (!channelId) return ephemeral(`No ${label} channel is set. Use \`/set ${label} channel channel:<#channel>\` first.`);
  if (!message) return ephemeral(`No ${label} message is set. Use \`/set ${label} message message:<text>\` first.`);

  const guild = await guildCtx(guildId);
  const payload = await parseMessageWithDb(message, { user: userCtx(interaction.member?.user), guild }, guildId);
  const body = {};
  if (payload.content) body.content = payload.content;
  if (payload.embeds.length) body.embeds = payload.embeds;
  if (!body.content && !body.embeds) {
    return ephemeral(`The configured ${label} message is empty after parsing (check any \`{embed:name}\` tags).`);
  }
  try {
    await discordApi(`/channels/${channelId}/messages`, { method: 'POST', body });
  } catch {
    return ephemeral(`I could not send a message in <#${channelId}>. Make sure I have the **View Channel** and **Send Messages** permissions there.`);
  }
  void sendLogEmbedRest(guildId, {
    title: '🧪 Test Message',
    color: LOG_COLORS.blue,
    fields: [
      { name: 'Action Type', value: 'Test', inline: true },
      { name: 'Triggered By', value: logUserText(interaction.member?.user), inline: true },
      { name: 'Test Type', value: label, inline: true },
      { name: 'Target Channel', value: `<#${channelId}>` },
    ],
  });
  return ephemeral(`✅ Sent a test ${label} message to <#${channelId}>.`);
}

async function removeOtherRolesRest(ctx, guildId, targetId, quarantineRoleId) {
  let removed = 0;
  let failed = 0;
  const candidates = (ctx.roles || []).filter(
    (r) => r.id !== guildId && r.id !== quarantineRoleId && (ctx.targetMember?.roles || []).includes(r.id),
  );
  const targets = candidates.filter((r) => !r.managed);
  const skipped = candidates.length - targets.length;
  for (const role of targets) {
    try {
      await discordApi(`/guilds/${guildId}/members/${targetId}/roles/${role.id}`, {
        method: 'DELETE',
        headers: { 'X-Audit-Log-Reason': 'Auto-quarantine: replaced by quarantine role' },
      });
      removed++;
    } catch {
      failed++;
    }
  }
  return { removed, failed, skipped };
}

async function sendWarnDmRest(targetId, guildName, { reason, total, quarantinedRoleName, rolesRemoved = 0 }) {
  const embed = {
    title: quarantinedRoleName ? '🚨 You have been quarantined' : '⚠️ You have been warned',
    color: quarantinedRoleName ? 0xed4245 : 0xfee75c,
    description: `You received a warning in **${guildName}**.`,
    fields: [
      { name: 'Reason', value: reason },
      { name: 'Warnings', value: total < 3 ? `${total} of 3` : `${total}` },
    ],
    footer: { text: 'If you believe this was a mistake, please contact the staff team.' },
  };
  if (quarantinedRoleName) {
    embed.fields.push({
      name: 'Quarantine',
      value: `You have been given the **${quarantinedRoleName}** role because you reached 3 warnings.${rolesRemoved > 0 ? ' Your other roles were removed.' : ''}`,
    });
  }
  try {
    const dm = await discordApi('/users/@me/channels', {
      method: 'POST',
      body: { recipient_id: targetId },
    });
    await discordApi(`/channels/${dm.id}/messages`, {
      method: 'POST',
      body: { content: `<@${targetId}>`, embeds: [embed] },
    });
    return true;
  } catch {
    return false;
  }
}

async function sendRemovalDmRest(targetId, guildName, { title, reason }) {
  const embed = {
    title,
    color: 0xed4245,
    description: `You were ${title.includes('banned') ? 'banned from' : 'kicked from'} **${guildName}**.`,
    fields: [{ name: 'Reason', value: reason }],
    footer: { text: 'If you believe this was a mistake, please contact the staff team.' },
  };
  try {
    const dm = await discordApi('/users/@me/channels', {
      method: 'POST',
      body: { recipient_id: targetId },
    });
    await discordApi(`/channels/${dm.id}/messages`, {
      method: 'POST',
      body: { content: `<@${targetId}>`, embeds: [embed] },
    });
    return true;
  } catch {
    return false;
  }
}

async function handleWarn(interaction, sub, opts) {
  const guildId = interaction.guild_id;
  if (!hasPerm(interaction.member, PERM.MODERATE)) {
    return ephemeral('You need the **Timeout Members** (Moderate Members) permission to use this command.');
  }
  const targetId = opts.get('user');
  const targetName = interaction.data.resolved?.users?.[targetId]?.username || targetId;

  if (sub === 'list') {
    const warnings = await getWarnings(guildId, targetId);
    if (warnings.length === 0) return ephemeral(`<@${targetId}> has no warnings in this server.`);
    const description = warnings
      .map((w, i) => {
        const when = Math.floor(Number(w.created_at) / 1000);
        return `**${i + 1}.** <t:${when}:R> (<t:${when}:f>) by <@${w.moderator_id}>\n${w.reason ?? 'No reason given'}`;
      })
      .join('\n\n')
      .slice(0, 4096);
    return ephemeral(undefined, [{
      title: `Warnings for ${targetName}`,
      color: 0xfee75c,
      description,
      footer: { text: `Total warnings: ${warnings.length}` },
    }]);
  }

  if (sub === 'clear') {
    const deleted = await clearWarnings(guildId, targetId);

    const embed = {
      title: 'Warnings Cleared',
      color: 0x57f287,
      description: deleted > 0
        ? `Cleared **${deleted}** warning(s) for <@${targetId}>.`
        : `<@${targetId}> had no warnings to clear.`,
    };

    // Clearing warnings also lifts an auto-quarantine: remove the configured
    // quarantine role when the member currently has it. (Roles stripped at
    // quarantine time are not restored automatically.) Hierarchy errors from
    // fetchModerationContext are intentionally ignored here — a quarantined
    // member's highest role is usually the quarantine role itself, which can
    // sit above the calling moderator.
    let quarantineRemoved = false;
    const settings = await getSettings(guildId);
    const quarantineRoleId = settings.quarantine_role_id;
    if (quarantineRoleId) {
      const ctx = await fetchModerationContext(interaction, targetId);
      const role = ctx.roles.find((r) => r.id === quarantineRoleId) || null;

      if (!role) {
        embed.fields = [{
          name: 'Quarantine Role',
          value: 'The configured quarantine role no longer exists, so no role could be removed.',
        }];
      } else if (!ctx.targetMember) {
        embed.fields = [{
          name: 'Quarantine Role',
          value: `<@${targetId}> is not currently a member of this server, so the quarantine role <@&${quarantineRoleId}> could not be removed.`,
        }];
      } else if ((ctx.targetMember.roles || []).includes(quarantineRoleId)) {
        if (role.managed) {
          embed.fields = [{
            name: 'Quarantine Role',
            value: `The quarantine role <@&${quarantineRoleId}> is a managed role and cannot be removed by the bot. Remove it manually.`,
          }];
        } else if (!hasPerm(ctx.botMember, PERM.MANAGE_ROLES)) {
          embed.fields = [{
            name: 'Quarantine Role',
            value: `I could not remove the quarantine role <@&${quarantineRoleId}> because I do not have the **Manage Roles** permission.`,
          }];
        } else if (ctx.botMember && role.position >= ctx.rolePos(ctx.botMember.roles)) {
          embed.fields = [{
            name: 'Quarantine Role',
            value: `I could not remove the quarantine role <@&${quarantineRoleId}> because it is above my highest role. Move my role above it in Server Settings → Roles.`,
          }];
        } else {
          try {
            await discordApi(`/guilds/${guildId}/members/${targetId}/roles/${quarantineRoleId}`, {
              method: 'DELETE',
              headers: { 'X-Audit-Log-Reason': 'Warnings cleared: quarantine lifted' },
            });
            quarantineRemoved = true;
            embed.fields = [{
              name: 'Quarantine Role',
              value: `🔓 Removed the quarantine role <@&${quarantineRoleId}> from <@${targetId}>.`,
            }];
          } catch {
            embed.fields = [{
              name: 'Quarantine Role',
              value: `I could not remove the quarantine role <@&${quarantineRoleId}>. Check my role hierarchy and permissions, or remove it manually.`,
            }];
          }
        }
      }
    }

    void sendLogEmbedRest(guildId, {
      title: '✅ Warnings Cleared',
      color: LOG_COLORS.orange,
      fields: [
        { name: 'Action Type', value: 'Warn Clear', inline: true },
        { name: 'Target', value: logUserText({ id: targetId, username: targetName }), inline: true },
        { name: 'Moderator', value: logUserText(interaction.member?.user), inline: true },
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
    return ephemeral(undefined, [embed]);
  }

  if (sub === 'add') {
    const reason = opts.get('reason');
    const ctx = await fetchModerationContext(interaction, targetId);
    if (ctx.error) return ephemeral(ctx.error);

    await addWarning(guildId, targetId, interaction.member.user.id, reason);
    const total = await countWarnings(guildId, targetId);

    const embed = {
      title: '⚠️ Member Warned',
      color: 0xfee75c,
      fields: [
        { name: 'User', value: `<@${targetId}> (\`${targetName}\`)`, inline: true },
        { name: 'Warnings', value: String(total), inline: true },
        { name: 'Reason', value: reason },
      ],
      footer: { text: `Warned by ${interaction.member.user.username}` },
      timestamp: new Date().toISOString(),
    };

    let quarantinedRoleName = null;
    let rolesRemoved = 0;
    let rolesFailed = 0;
    let rolesSkipped = 0;
    if (total >= 3) {
      const settings = await getSettings(guildId);
      const roleId = settings.quarantine_role_id;
      if (!roleId) {
        embed.fields.push({
          name: 'Auto-Quarantine',
          value: 'This member has reached 3 warnings, but no quarantine role is set. Configure one with `/set quarantine role role:<@role>`.',
        });
      } else {
        const role = ctx.roles.find((r) => r.id === roleId) || null;
        if (!role) {
          embed.fields.push({
            name: 'Auto-Quarantine',
            value: 'The configured quarantine role no longer exists. Set a new one with `/set quarantine role role:<@role>`.',
          });
        } else if (!ctx.targetMember) {
          embed.fields.push({
            name: 'Auto-Quarantine',
            value: `<@&${roleId}> is configured, but this user is not currently a member of the server, so the role could not be assigned.`,
          });
        } else if ((ctx.targetMember.roles || []).includes(roleId)) {
          quarantinedRoleName = role.name;
          const { removed, failed, skipped } = await removeOtherRolesRest(ctx, guildId, targetId, roleId);
          rolesRemoved = removed;
          rolesFailed = failed;
          rolesSkipped = skipped;
          embed.fields.push({
            name: 'Auto-Quarantine',
            value: `<@${targetId}> already has the quarantine role <@&${roleId}>.${removed > 0 ? ` Removed ${removed} other role(s).` : ''}${failed > 0 ? ` ${failed} role(s) could not be removed.` : ''}`,
          });
        } else if (!hasPerm(ctx.botMember, PERM.MANAGE_ROLES)) {
          embed.fields.push({
            name: 'Auto-Quarantine',
            value: `This member reached 3 warnings, but I do not have the **Manage Roles** permission, so I could not assign <@&${roleId}>.`,
          });
        } else if (ctx.botMember && role.position >= ctx.rolePos(ctx.botMember.roles)) {
          embed.fields.push({
            name: 'Auto-Quarantine',
            value: `This member reached 3 warnings, but <@&${roleId}> is above my highest role, so I could not assign it. Move my role above it in Server Settings → Roles.`,
          });
        } else {
          try {
            await discordApi(`/guilds/${guildId}/members/${targetId}/roles/${roleId}`, {
              method: 'PUT',
              headers: { 'X-Audit-Log-Reason': 'Auto-quarantine: reached 3 warnings' },
            });
            quarantinedRoleName = role.name;
            const { removed, failed, skipped } = await removeOtherRolesRest(ctx, guildId, targetId, roleId);
            rolesRemoved = removed;
            rolesFailed = failed;
            rolesSkipped = skipped;
            embed.fields.push({
              name: 'Auto-Quarantine',
              value: `🚨 <@${targetId}> has been quarantined with <@&${roleId}> for reaching 3 warnings.${removed > 0 ? ` Removed ${removed} other role(s).` : ''}${failed > 0 ? ` ${failed} role(s) could not be removed.` : ''}`,
            });
          } catch {
            embed.fields.push({
              name: 'Auto-Quarantine',
              value: `This member reached 3 warnings, but I could not assign <@&${roleId}>. Check my role hierarchy and permissions.`,
            });
          }
        }
      }
    }

    const dmSent = await sendWarnDmRest(targetId, ctx.guild?.name || 'this server', {
      reason,
      total,
      quarantinedRoleName,
      rolesRemoved,
    });
    embed.fields.push({
      name: 'DM Notification',
      value: dmSent
        ? `📩 DM sent to the user with the reason and warning count${quarantinedRoleName ? ', including the quarantine notice' : ''}.`
        : '📩 DM could not be delivered — the user likely has DMs closed or blocked the bot. Please inform them in the server.',
    });
    void sendLogEmbedRest(guildId, {
      title: '⚠️ Member Warned',
      color: LOG_COLORS.orange,
      fields: [
        { name: 'Action Type', value: 'Warn', inline: true },
        { name: 'Target', value: logUserText({ id: targetId, username: targetName }), inline: true },
        { name: 'Moderator', value: logUserText(interaction.member?.user), inline: true },
        { name: 'Reason', value: reason },
        { name: 'Warnings', value: String(total), inline: true },
        { name: 'DM Notification', value: dmSent ? 'Sent' : 'Could not be delivered', inline: true },
      ],
    });
    if (quarantinedRoleName) {
      void sendLogEmbedRest(guildId, {
        title: '🚨 Auto-Quarantine',
        color: LOG_COLORS.red,
        fields: [
          { name: 'Action Type', value: 'Auto-Quarantine', inline: true },
          { name: 'Target', value: logUserText({ id: targetId, username: targetName }), inline: true },
          { name: 'Triggered By', value: logUserText(interaction.member?.user), inline: true },
          { name: 'Quarantine Role', value: `**${quarantinedRoleName}**` },
          { name: 'Other Roles', value: `Removed: ${rolesRemoved} · Failed: ${rolesFailed} · Skipped (managed): ${rolesSkipped}` },
        ],
      });
    }
    return ephemeral(undefined, [embed]);
  }

  return ephemeral('Unknown subcommand.');
}

async function handleKick(interaction, opts) {
  const guildId = interaction.guild_id;
  if (!hasPerm(interaction.member, PERM.KICK)) {
    return ephemeral('You need the **Kick Members** permission to use this command.');
  }
  const targetId = opts.get('user');
  const reason = opts.get('reason') ?? 'No reason provided';
  const ctx = await fetchModerationContext(interaction, targetId);
  if (ctx.error) return ephemeral(ctx.error);
  if (!hasPerm(ctx.botMember, PERM.KICK)) return ephemeral('I need the **Kick Members** permission to kick members.');
  if (!ctx.targetMember) return ephemeral(`<@${targetId}> is not a member of this server, so they cannot be kicked.`);

  // DM before kicking: afterwards the user may share no server with the bot.
  const dmSent = await sendRemovalDmRest(targetId, ctx.guild?.name || 'this server', {
    title: '👢 You were kicked',
    reason,
  });

  try {
    await discordApi(`/guilds/${guildId}/members/${targetId}`, { method: 'DELETE', body: { reason } });
  } catch {
    return ephemeral('I could not kick that member. Check my role hierarchy and **Kick Members** permission.');
  }
  const targetName = interaction.data.resolved?.users?.[targetId]?.username || targetId;
  void sendLogEmbedRest(guildId, {
    title: '👢 Member Kicked',
    color: LOG_COLORS.red,
    fields: [
      { name: 'Action Type', value: 'Kick', inline: true },
      { name: 'Target', value: logUserText({ id: targetId, username: targetName }), inline: true },
      { name: 'Moderator', value: logUserText(interaction.member?.user), inline: true },
      { name: 'Reason', value: reason },
      { name: 'DM Notification', value: dmSent ? 'Sent' : 'Could not be delivered' },
    ],
  });
  return ephemeral(undefined, [{
    title: '👢 Member Kicked',
    color: 0xed4245,
    fields: [
      { name: 'User', value: `<@${targetId}> (\`${targetName}\`)`, inline: true },
      { name: 'Kicked by', value: `<@${interaction.member.user.id}>`, inline: true },
      { name: 'Reason', value: reason },
      {
        name: 'DM Notification',
        value: dmSent
          ? '📩 DM sent to the user with the reason.'
          : '📩 DM could not be delivered — the user likely has DMs closed or blocked the bot.',
      },
    ],
    timestamp: new Date().toISOString(),
  }]);
}

async function handleBan(interaction, opts) {
  const guildId = interaction.guild_id;
  if (!hasPerm(interaction.member, PERM.BAN)) {
    return ephemeral('You need the **Ban Members** permission to use this command.');
  }
  const targetId = opts.get('user');
  const reason = opts.get('reason') ?? 'No reason provided';
  const deleteDays = opts.get('delete_days') ?? 0;
  const ctx = await fetchModerationContext(interaction, targetId);
  if (ctx.error) return ephemeral(ctx.error);
  if (!hasPerm(ctx.botMember, PERM.BAN)) return ephemeral('I need the **Ban Members** permission to ban members.');

  // DM before banning: afterwards the user may share no server with the bot.
  const dmSent = await sendRemovalDmRest(targetId, ctx.guild?.name || 'this server', {
    title: '🔨 You were banned',
    reason,
  });

  try {
    await discordApi(`/guilds/${guildId}/bans/${targetId}`, {
      method: 'PUT',
      body: { delete_message_seconds: deleteDays * 86400, reason },
    });
  } catch {
    return ephemeral('I could not ban that user. Check my role hierarchy and **Ban Members** permission.');
  }
  const targetName = interaction.data.resolved?.users?.[targetId]?.username || targetId;
  void sendLogEmbedRest(guildId, {
    title: '🔨 Member Banned',
    color: LOG_COLORS.red,
    fields: [
      { name: 'Action Type', value: 'Ban', inline: true },
      { name: 'Target', value: logUserText({ id: targetId, username: targetName }), inline: true },
      { name: 'Moderator', value: logUserText(interaction.member?.user), inline: true },
      { name: 'Reason', value: reason },
      { name: 'Messages Deleted', value: `${deleteDays} day(s)`, inline: true },
      { name: 'DM Notification', value: dmSent ? 'Sent' : 'Could not be delivered', inline: true },
    ],
  });
  return ephemeral(undefined, [{
    title: '🔨 Member Banned',
    color: 0xed4245,
    fields: [
      { name: 'User', value: `<@${targetId}> (\`${targetName}\`)`, inline: true },
      { name: 'Banned by', value: `<@${interaction.member.user.id}>`, inline: true },
      { name: 'Messages deleted', value: `${deleteDays} day(s)`, inline: true },
      { name: 'Reason', value: reason },
      {
        name: 'DM Notification',
        value: dmSent
          ? '📩 DM sent to the user with the reason.'
          : '📩 DM could not be delivered — the user likely has DMs closed or blocked the bot.',
      },
    ],
    timestamp: new Date().toISOString(),
  }]);
}

async function handleUnban(interaction, opts) {
  const guildId = interaction.guild_id;
  if (!hasPerm(interaction.member, PERM.BAN)) {
    return ephemeral('You need the **Ban Members** permission to use this command.');
  }
  const targetId = opts.get('user');
  const reason = opts.get('reason') ?? 'No reason provided';
  const ctx = await fetchModerationContext(interaction, targetId);
  if (ctx.error) return ephemeral(ctx.error);
  if (!hasPerm(ctx.botMember, PERM.BAN)) return ephemeral('I need the **Ban Members** permission to unban members.');

  try {
    await discordApi(`/guilds/${guildId}/bans/${targetId}`, {
      method: 'DELETE',
      body: { reason },
    });
  } catch {
    return ephemeral('I could not unban that user. They may not be banned, or I lack permission — check my role hierarchy and **Ban Members** permission.');
  }

  const targetName = interaction.data.resolved?.users?.[targetId]?.username || targetId;
  void sendLogEmbedRest(guildId, {
    title: '🔓 Member Unbanned',
    color: LOG_COLORS.green,
    fields: [
      { name: 'Action Type', value: 'Unban', inline: true },
      { name: 'Target', value: logUserText({ id: targetId, username: targetName }), inline: true },
      { name: 'Moderator', value: logUserText(interaction.member?.user), inline: true },
      { name: 'Reason', value: reason },
      { name: 'DM Notification', value: 'Not sent' },
    ],
  });
  return ephemeral(undefined, [{
    title: '🔓 Member Unbanned',
    color: 0x57f287,
    fields: [
      { name: 'User', value: `<@${targetId}> (\`${targetName}\`)`, inline: true },
      { name: 'Unbanned by', value: `<@${interaction.member.user.id}>`, inline: true },
      { name: 'Reason', value: reason },
    ],
    timestamp: new Date().toISOString(),
  }]);
}

async function handleTimeout(interaction, opts) {
  const guildId = interaction.guild_id;
  if (!hasPerm(interaction.member, PERM.MODERATE)) {
    return ephemeral('You need the **Timeout Members** permission to use this command.');
  }
  const targetId = opts.get('user');
  const reason = opts.get('reason') ?? 'No reason provided';
  const durationMs = parseDuration(opts.get('duration') || '');
  if (durationMs == null) return ephemeral('Invalid duration. Use values like `10m`, `1h`, `1d`, or `7d`.');
  if (durationMs < MIN_TIMEOUT_MS) return ephemeral('Duration must be at least **1 minute** (Discord minimum).');
  if (durationMs > MAX_TIMEOUT_MS) return ephemeral('Duration cannot exceed **28 days** (Discord maximum).');

  const ctx = await fetchModerationContext(interaction, targetId);
  if (ctx.error) return ephemeral(ctx.error);
  if (!hasPerm(ctx.botMember, PERM.MODERATE)) return ephemeral('I need the **Timeout Members** permission to timeout members.');
  if (!ctx.targetMember) return ephemeral(`<@${targetId}> is not a member of this server, so they cannot be timed out.`);

  try {
    await discordApi(`/guilds/${guildId}/members/${targetId}`, {
      method: 'PATCH',
      body: { communication_disabled_until: new Date(Date.now() + durationMs).toISOString(), reason },
    });
  } catch {
    return ephemeral('I could not timeout that member. Check my role hierarchy and **Timeout Members** permission.');
  }

  const targetName = interaction.data.resolved?.users?.[targetId]?.username || targetId;
  const until = Math.floor((Date.now() + durationMs) / 1000);
  void sendLogEmbedRest(guildId, {
    title: '⏱️ Member Timed Out',
    color: LOG_COLORS.orange,
    fields: [
      { name: 'Action Type', value: 'Timeout', inline: true },
      { name: 'Target', value: logUserText({ id: targetId, username: targetName }), inline: true },
      { name: 'Moderator', value: logUserText(interaction.member?.user), inline: true },
      { name: 'Duration', value: formatDuration(durationMs), inline: true },
      { name: 'Until', value: `<t:${until}:F>`, inline: true },
      { name: 'Reason', value: reason },
    ],
  });
  return ephemeral(undefined, [{
    title: '⏱️ Member Timed Out',
    color: 0xfee75c,
    fields: [
      { name: 'User', value: `<@${targetId}> (\`${targetName}\`)`, inline: true },
      { name: 'Duration', value: formatDuration(durationMs), inline: true },
      { name: 'Until', value: `<t:${until}:F> (<t:${until}:R>)`, inline: true },
      { name: 'Reason', value: reason },
    ],
    timestamp: new Date().toISOString(),
  }]);
}

async function botHasChannelPerms(guildId, channel, requiredBits = [1024n, 2048n, 16384n]) {
  const me = await discordApi('/users/@me').catch(() => null);
  if (!me) return false;
  const [roles, botMember] = await Promise.all([
    discordApi(`/guilds/${guildId}/roles`).catch(() => []),
    discordApi(`/guilds/${guildId}/members/${me.id}`).catch(() => null),
  ]);
  if (!botMember) return false;

  let perms = 0n;
  for (const role of roles || []) {
    if (role.id === guildId || (botMember.roles || []).includes(role.id)) {
      try {
        perms |= BigInt(role.permissions || '0');
      } catch {
        // ignore unparseable permission bits
      }
    }
  }
  if ((perms & PERM.ADMINISTRATOR) !== 0n) return true;

  const overwrites = channel.permission_overwrites || [];
  const applyOverwrite = (current, ow) => {
    if (!ow) return current;
    try {
      return (current & ~BigInt(ow.deny || '0')) | BigInt(ow.allow || '0');
    } catch {
      return current;
    }
  };
  perms = applyOverwrite(perms, overwrites.find((o) => o.type === 0 && o.id === guildId));

  let denyAll = 0n;
  let allowAll = 0n;
  for (const ow of overwrites) {
    if (ow.type === 0 && (botMember.roles || []).includes(ow.id)) {
      try {
        denyAll |= BigInt(ow.deny || '0');
        allowAll |= BigInt(ow.allow || '0');
      } catch {
        // ignore unparseable permission bits
      }
    }
  }
  perms = (perms & ~denyAll) | allowAll;
  perms = applyOverwrite(perms, overwrites.find((o) => o.type === 1 && o.id === me.id));

  return requiredBits.every((bit) => (perms & bit) !== 0n);
}

async function handleAnnouncement(interaction, opts) {
  const guildId = interaction.guild_id;
  if (!hasPerm(interaction.member, PERM.MANAGE_GUILD)) {
    return ephemeral('You need the **Manage Server** permission to use this command.');
  }

  const channelId = opts.get('channel');
  const message = opts.get('message');

  let channel = null;
  try {
    channel = await discordApi(`/channels/${channelId}`);
  } catch {
    channel = null;
  }
  if (!channel || ![0, 5].includes(channel.type)) {
    return ephemeral(`The selected channel <#${channelId}> could not be found or is not a text/announcement channel.`);
  }

  if (!(await botHasChannelPerms(guildId, channel))) {
    return ephemeral(`I need the **View Channel**, **Send Messages**, and **Embed Links** permissions in <#${channelId}> to send an announcement there.`);
  }

  const guild = await guildCtx(guildId);
  const payload = await parseMessageWithDb(
    message,
    { user: userCtx(interaction.member?.user), guild },
    guildId,
  );

  if (!payload.content && (!payload.embeds || payload.embeds.length === 0)) {
    return ephemeral('The announcement is empty after parsing (check any `{embed:name}` tags — the named embed may not exist).');
  }

  const body = {};
  if (payload.content) body.content = payload.content;
  if (payload.embeds?.length) body.embeds = payload.embeds;

  try {
    await discordApi(`/channels/${channelId}/messages`, { method: 'POST', body });
  } catch {
    return ephemeral(`I could not send the announcement in <#${channelId}>. Make sure I have the **View Channel**, **Send Messages**, and **Embed Links** permissions there.`);
  }

  const summaryParts = [];
  if (payload.content) summaryParts.push(payload.content);
  if (payload.embeds?.length) summaryParts.push(`[${payload.embeds.length} embed(s) attached]`);
  void sendLogEmbedRest(guildId, {
    title: '📢 Announcement',
    color: LOG_COLORS.blue,
    fields: [
      { name: 'Action Type', value: 'Announcement', inline: true },
      { name: 'Triggered By', value: logUserText(interaction.member?.user), inline: true },
      { name: 'Target Channel', value: `<#${channelId}>`, inline: true },
      { name: 'Message', value: truncateLogField(summaryParts.join(' ') || '(embed only)') },
    ],
  });
  return ephemeral(`✅ Announcement sent to <#${channelId}>.`);
}

// Serverless cannot hold voice connections: queue the work for the gateway
// Daemon, which polls Turso `voice_jobs` and executes it (src/index.js).
const VOICE_BITS = [1024n, 1048576n, 2097152n]; // ViewChannel, Connect, Speak

async function insertVoiceJob(guildId, channelId, action, requestedBy) {
  await ensureSchema();
  await db().execute({
    sql: 'INSERT INTO voice_jobs (guild_id, channel_id, action, requested_by, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    args: [guildId, channelId, action, requestedBy, 'pending', Date.now()],
  });
}

async function resolveCallerVoiceChannel(interaction) {
  const userId = interaction.member?.user?.id;
  if (!userId) return null;
  const voiceState = await discordApi(`/guilds/${interaction.guild_id}/voice-states/${userId}`).catch(() => null);
  const channelId = voiceState?.channel_id;
  if (!channelId) return null;
  const channel = await discordApi(`/channels/${channelId}`).catch(() => null);
  if (!channel || ![2, 13].includes(channel.type)) return null;
  return channel;
}

async function handleVcConnect(interaction) {
  const guildId = interaction.guild_id;
  const channel = await resolveCallerVoiceChannel(interaction);
  if (!channel) {
    return ephemeral('You need to be in a voice channel first.');
  }
  if (!(await botHasChannelPerms(guildId, channel, VOICE_BITS))) {
    return ephemeral(`I need the **Connect** and **Speak** permissions in <#${channel.id}> to join it.`);
  }
  await insertVoiceJob(guildId, channel.id, 'connect', interaction.member.user.id);
  return ephemeral(`✅ Queued connection to <#${channel.id}> for the gateway bot.`);
}

async function handleVcDisconnect(interaction) {
  await insertVoiceJob(interaction.guild_id, null, 'disconnect', interaction.member.user.id);
  return ephemeral('✅ Queued disconnect request for the gateway bot.');
}

async function handleVcGame(interaction, sub) {
  const guildId = interaction.guild_id;
  if (sub === 'start') {
    const channel = await resolveCallerVoiceChannel(interaction);
    if (!channel) {
      return ephemeral('You need to be in a voice channel first.');
    }
    if (!(await botHasChannelPerms(guildId, channel, VOICE_BITS))) {
      return ephemeral(`I need the **Connect** and **Speak** permissions in <#${channel.id}> to start a session there.`);
    }
    await insertVoiceJob(guildId, channel.id, 'game_start', interaction.member.user.id);
    return ephemeral(`🎮 Queued voice game session start in <#${channel.id}> for the gateway bot.`);
  }
  if (sub === 'stop') {
    await insertVoiceJob(guildId, null, 'game_stop', interaction.member.user.id);
    return ephemeral('⏹️ Queued voice game session stop for the gateway bot.');
  }
  return ephemeral('Unknown subcommand.');
}

async function handleCommand(interaction) {
  const data = interaction.data || {};
  const { group, sub, opts } = flattenOptions(data);

  if (!interaction.guild_id) return ephemeral('This command can only be used in a server.');

  switch (data.name) {
    case 'embed':
      return handleEmbed(interaction, group, sub, opts);
    case 'set':
      return handleSet(interaction, group, sub, opts);
    case 'test':
      return handleTest(interaction, sub);
    case 'announcement':
      return handleAnnouncement(interaction, opts);
    case 'warn':
      return handleWarn(interaction, sub, opts);
    case 'kick':
      return handleKick(interaction, opts);
    case 'ban':
      return handleBan(interaction, opts);
    case 'unban':
      return handleUnban(interaction, opts);
    case 'timeout':
      return handleTimeout(interaction, opts);
    case 'vc-connect':
      return handleVcConnect(interaction);
    case 'vc-disconnect':
      return handleVcDisconnect(interaction);
    case 'vc-game':
      return handleVcGame(interaction, sub);
    default:
      return ephemeral('Unknown command.');
  }
}

// ---------------------------------------------------------------------------
// Vercel function entry (Discord Interactions Endpoint)
// ---------------------------------------------------------------------------

async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body);
  if (req.body && typeof req.body === 'object') return Buffer.from(JSON.stringify(req.body));
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function verifySignature(signatureHex, timestamp, rawBody) {
  const publicKeyHex = process.env.DISCORD_PUBLIC_KEY;
  if (!publicKeyHex || !signatureHex || !timestamp) return false;
  try {
    const der = Buffer.concat([
      Buffer.from('302a300506032b6570032100', 'hex'),
      Buffer.from(publicKeyHex, 'hex'),
    ]);
    const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
    const message = Buffer.concat([Buffer.from(timestamp), rawBody]);
    return crypto.verify(null, message, key, Buffer.from(signatureHex, 'hex'));
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  if (req.method === 'GET') {
    // Config sync for the gateway bot process (src/index.js), which reads a
    // local SQLite mirror. Authenticated with the bot token itself.
    if (String(req.url || '').includes('sync=1')) {
      if (req.headers.authorization !== `Bot ${process.env.DISCORD_TOKEN}`) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      await ensureSchema();
      const settings = (await db().execute('SELECT * FROM guild_settings')).rows.map((r) => ({ ...r }));
      const embeds = (await db().execute('SELECT * FROM embeds')).rows.map((r) => ({ ...r }));
      const warnings = (await db().execute('SELECT * FROM warnings ORDER BY id ASC')).rows.map((r) => ({ ...r }));
      return res.status(200).json({ settings, embeds, warnings });
    }
    return res.status(200).json({
      ok: true,
      service: 'mimu-style-discord-bot',
      note: 'Slash commands are served here. Welcome/leave member events require the gateway bot process (src/index.js).',
    });
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let raw;
  try {
    raw = await readRawBody(req);
  } catch {
    raw = Buffer.alloc(0);
  }

  let interaction;
  try {
    interaction = JSON.parse(raw.toString('utf8'));
  } catch {
    return res.status(400).json({ error: 'Invalid JSON' });
  }

  const signature = req.headers['x-signature-ed25519'];
  const timestamp = req.headers['x-signature-timestamp'];
  if (!verifySignature(signature, timestamp, raw)) {
    return res.status(401).json({ error: 'Invalid request signature' });
  }

  if (interaction.type === 1) {
    return res.status(200).json({ type: 1 }); // PONG
  }
  if (interaction.type !== 2) {
    return res.status(200).json({ type: 1 });
  }

  // Slow moderation actions (multiple REST calls + role changes + DMs) can
  // exceed Discord's 3-second initial-response window on a cold start, which
  // surfaces as "The application did not respond". Defer ephemerally first,
  // then edit the result in via the interaction followup endpoint.
  const { group: deferGroup, sub: deferSub } = flattenOptions(interaction.data || {});
  const shouldDefer =
    ['kick', 'ban', 'unban', 'timeout', 'vc-connect', 'vc-disconnect', 'vc-game'].includes(interaction.data?.name) ||
    (interaction.data?.name === 'warn' && (deferSub === 'add' || deferSub === 'clear')) ||
    (interaction.data?.name === 'set' && deferGroup === 'log') ||
    (interaction.data?.name === 'test' && deferSub === 'dm-greet');

  if (shouldDefer) {
    res.status(200).json({ type: 5, data: { flags: 64 } });
    const followupPath = `/webhooks/${interaction.application_id}/${interaction.token}/messages/@original`;
    const task = (async () => {
      try {
        const data = await handleCommand(interaction);
        await discordApi(followupPath, {
          method: 'PATCH',
          body: { content: data.content, embeds: data.embeds },
        });
      } catch (err) {
        console.error('[vercel-discord] deferred command failed:', err);
        await discordApi(followupPath, {
          method: 'PATCH',
          body: { content: 'There was an error while running this command.' },
        }).catch(() => {});
      }
    })();
    try {
      const { waitUntil } = await import('@vercel/functions');
      waitUntil(task);
    } catch {
      await task;
    }
    return;
  }

  try {
    const data = await handleCommand(interaction);
    return res.status(200).json({ type: 4, data });
  } catch (err) {
    console.error('[vercel-discord] command failed:', err);
    return res.status(200).json({
      type: 4,
      data: { content: 'There was an error while running this command.', flags: 64 },
    });
  }
}
