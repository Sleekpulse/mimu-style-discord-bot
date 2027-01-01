import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let dataDir = path.join(__dirname, '..', 'data');
try {
  fs.mkdirSync(dataDir, { recursive: true });
} catch {
  // Read-only filesystem (e.g. accidentally imported in a serverless
  // bundle): fall back to the OS temp dir instead of crashing at import.
  dataDir = path.join(os.tmpdir(), 'hthrought-bot-data');
  fs.mkdirSync(dataDir, { recursive: true });
}

const db = new Database(path.join(dataDir, 'bot.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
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

  CREATE INDEX IF NOT EXISTS idx_warnings_guild_user
    ON warnings (guild_id, user_id);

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

// Safe migrations for existing databases: add columns created after the
// original schema, ignoring "duplicate column" errors on re-run.
for (const column of ['boost_channel_id', 'boost_message', 'booster_role_id', 'log_channel_id', 'dm_greet_message']) {
  try {
    db.exec(`ALTER TABLE guild_settings ADD COLUMN ${column} TEXT`);
  } catch (error) {
    if (!/duplicate column/i.test(error.message)) throw error;
  }
}

// ---------------------------------------------------------------------------
// Guild settings
// ---------------------------------------------------------------------------

const SETTING_COLUMNS = new Set([
  'greet_channel_id',
  'greet_message',
  'leave_channel_id',
  'leave_message',
  'quarantine_role_id',
  'boost_channel_id',
  'boost_message',
  'booster_role_id',
  'log_channel_id',
  'dm_greet_message',
]);

export function getSettings(guildId) {
  return (
    db.prepare('SELECT * FROM guild_settings WHERE guild_id = ?').get(guildId) ?? {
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
    }
  );
}

export function setSetting(guildId, column, value) {
  if (!SETTING_COLUMNS.has(column)) {
    throw new Error(`Invalid guild_settings column: ${column}`);
  }
  db.prepare(
    `INSERT INTO guild_settings (guild_id, ${column}) VALUES (?, ?)
     ON CONFLICT(guild_id) DO UPDATE SET ${column} = excluded.${column}`,
  ).run(guildId, value);
}

export const setGreetChannel = (guildId, channelId) =>
  setSetting(guildId, 'greet_channel_id', channelId);
export const setGreetMessage = (guildId, message) =>
  setSetting(guildId, 'greet_message', message);
export const setLeaveChannel = (guildId, channelId) =>
  setSetting(guildId, 'leave_channel_id', channelId);
export const setLeaveMessage = (guildId, message) =>
  setSetting(guildId, 'leave_message', message);
export const setQuarantineRole = (guildId, roleId) =>
  setSetting(guildId, 'quarantine_role_id', roleId);
export const setBoostChannel = (guildId, channelId) =>
  setSetting(guildId, 'boost_channel_id', channelId);
export const setBoostMessage = (guildId, message) =>
  setSetting(guildId, 'boost_message', message);
export const setBoosterRole = (guildId, roleId) =>
  setSetting(guildId, 'booster_role_id', roleId);
export const setLogChannel = (guildId, channelId) =>
  setSetting(guildId, 'log_channel_id', channelId);
export const setDmGreetMessage = (guildId, message) =>
  setSetting(guildId, 'dm_greet_message', message);

// ---------------------------------------------------------------------------
// Embeds
// ---------------------------------------------------------------------------

export function createEmbed(guildId, name) {
  const result = db
    .prepare('INSERT OR IGNORE INTO embeds (guild_id, name) VALUES (?, ?)')
    .run(guildId, name);
  return result.changes > 0;
}

export function getEmbed(guildId, name) {
  return (
    db
      .prepare('SELECT * FROM embeds WHERE guild_id = ? AND name = ?')
      .get(guildId, name) ?? null
  );
}

export function listEmbeds(guildId) {
  return db
    .prepare('SELECT name FROM embeds WHERE guild_id = ? ORDER BY name ASC')
    .all(guildId)
    .map((row) => row.name);
}

export function deleteEmbed(guildId, name) {
  const result = db
    .prepare('DELETE FROM embeds WHERE guild_id = ? AND name = ?')
    .run(guildId, name);
  return result.changes > 0;
}

const EMBED_COLUMNS = new Set([
  'title',
  'description',
  'color',
  'author_text',
  'author_icon',
  'footer_text',
  'footer_icon',
  'thumbnail',
  'image',
]);

export function updateEmbedField(guildId, name, column, value) {
  if (!EMBED_COLUMNS.has(column)) {
    throw new Error(`Invalid embeds column: ${column}`);
  }
  const result = db
    .prepare(`UPDATE embeds SET ${column} = ? WHERE guild_id = ? AND name = ?`)
    .run(value, guildId, name);
  return result.changes > 0;
}

// ---------------------------------------------------------------------------
// Warnings
// ---------------------------------------------------------------------------

export function addWarning(guildId, userId, moderatorId, reason) {
  const createdAt = Date.now();
  const result = db
    .prepare(
      'INSERT INTO warnings (guild_id, user_id, moderator_id, reason, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(guildId, userId, moderatorId, reason, createdAt);
  return {
    id: Number(result.lastInsertRowid),
    guild_id: guildId,
    user_id: userId,
    moderator_id: moderatorId,
    reason,
    created_at: createdAt,
  };
}

export function getWarnings(guildId, userId) {
  return db
    .prepare(
      'SELECT * FROM warnings WHERE guild_id = ? AND user_id = ? ORDER BY created_at ASC, id ASC',
    )
    .all(guildId, userId);
}

export function countWarnings(guildId, userId) {
  const row = db
    .prepare('SELECT COUNT(*) AS count FROM warnings WHERE guild_id = ? AND user_id = ?')
    .get(guildId, userId);
  return row.count;
}

export function clearWarnings(guildId, userId) {
  const result = db
    .prepare('DELETE FROM warnings WHERE guild_id = ? AND user_id = ?')
    .run(guildId, userId);
  return result.changes;
}

// ---------------------------------------------------------------------------
// Remote sync (Vercel/Turso is the source of truth for slash commands; the
// gateway process mirrors it here so welcome/leave events use the same data)
// ---------------------------------------------------------------------------

export async function syncFromRemote() {
  if (process.env.DISABLE_REMOTE_SYNC === '1') return false;
  const token = process.env.DISCORD_TOKEN;
  if (!token) return false;
  const url =
    process.env.VERCEL_SYNC_URL ||
    'https://mimu-style-discord-bot.vercel.app/api/discord?sync=1';
  try {
    const res = await fetch(url, { headers: { Authorization: `Bot ${token}` } });
    if (!res.ok) return false;
    const data = await res.json();
    if (!Array.isArray(data.settings) || !Array.isArray(data.embeds) || !Array.isArray(data.warnings)) {
      return false;
    }
    const replace = db.transaction(() => {
      db.prepare('DELETE FROM guild_settings').run();
      db.prepare('DELETE FROM embeds').run();
      db.prepare('DELETE FROM warnings').run();
      const insSettings = db.prepare(
        `INSERT INTO guild_settings
           (guild_id, greet_channel_id, greet_message, leave_channel_id, leave_message, quarantine_role_id, boost_channel_id, boost_message, booster_role_id, log_channel_id, dm_greet_message)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const s of data.settings) {
        insSettings.run(
          s.guild_id,
          s.greet_channel_id ?? null,
          s.greet_message ?? null,
          s.leave_channel_id ?? null,
          s.leave_message ?? null,
          s.quarantine_role_id ?? null,
          s.boost_channel_id ?? null,
          s.boost_message ?? null,
          s.booster_role_id ?? null,
          s.log_channel_id ?? null,
          s.dm_greet_message ?? null,
        );
      }
      const insEmbed = db.prepare(
        `INSERT INTO embeds
           (guild_id, name, title, description, color, author_text, author_icon, footer_text, footer_icon, thumbnail, image)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const e of data.embeds) {
        insEmbed.run(
          e.guild_id, e.name, e.title ?? null, e.description ?? null, e.color ?? null,
          e.author_text ?? null, e.author_icon ?? null, e.footer_text ?? null,
          e.footer_icon ?? null, e.thumbnail ?? null, e.image ?? null,
        );
      }
      const insWarning = db.prepare(
        'INSERT INTO warnings (guild_id, user_id, moderator_id, reason, created_at) VALUES (?, ?, ?, ?, ?)',
      );
      for (const w of data.warnings) {
        insWarning.run(w.guild_id, w.user_id, w.moderator_id, w.reason ?? null, Number(w.created_at));
      }
    });
    replace();
    return true;
  } catch (error) {
    console.error('[sync] Failed to sync from Vercel:', error.message);
    return false;
  }
}

export default db;
