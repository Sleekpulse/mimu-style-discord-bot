import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, Collection, Events, GatewayIntentBits } from 'discord.js';
import { syncFromRemote } from './database.js';
import { executeVoiceJob } from './utils/voiceManager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildVoiceStates,
  ],
});

client.commands = new Collection();

async function loadCommands() {
  const commandsDir = path.join(__dirname, 'commands');
  const files = fs.readdirSync(commandsDir).filter((file) => file.endsWith('.js'));
  for (const file of files) {
    const command = await import(pathToFileURL(path.join(commandsDir, file)).href);
    if (!command.data || typeof command.execute !== 'function') {
      console.warn(`[loader] Skipping ${file}: missing exported "data" or "execute".`);
      continue;
    }
    client.commands.set(command.data.name, command);
    console.log(`[loader] Loaded command /${command.data.name}`);
  }
}

async function loadEvents() {
  const eventsDir = path.join(__dirname, 'events');
  const files = fs.readdirSync(eventsDir).filter((file) => file.endsWith('.js'));
  for (const file of files) {
    const event = await import(pathToFileURL(path.join(eventsDir, file)).href);
    if (!event.name || typeof event.execute !== 'function') {
      console.warn(`[loader] Skipping ${file}: missing exported "name" or "execute".`);
      continue;
    }
    if (event.once) {
      client.once(event.name, (...args) => event.execute(...args, client));
    } else {
      client.on(event.name, (...args) => event.execute(...args, client));
    }
    console.log(`[loader] Loaded event ${event.name}`);
  }
}

// Voice job bridge: the Vercel serverless handler cannot hold voice
// connections, so /vc-* commands there insert rows into Turso `voice_jobs`
// and this gateway process polls + executes them. When the Interactions
// Endpoint is unset and commands arrive via the gateway instead, the
// src/commands/vc-*.js handlers run voiceManager directly (no bridge needed).
let voicePollTimer = null;
let voicePolling = false;

async function startVoiceJobPoller(client) {
  if (voicePollTimer) return;

  const url = process.env.TURSO_DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN;
  if (!url || !authToken) {
    console.log('[voice-bridge] Turso env vars not set — voice job polling disabled (local /vc-* commands still work).');
    return;
  }

  let turso;
  try {
    const { createClient } = await import('@libsql/client');
    turso = createClient({ url, authToken });
    await turso.execute(`
      CREATE TABLE IF NOT EXISTS voice_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guild_id TEXT NOT NULL,
        channel_id TEXT,
        action TEXT NOT NULL,
        requested_by TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL
      )
    `);
  } catch (error) {
    console.error('[voice-bridge] Failed to initialise Turso client:', error.message);
    return;
  }

  const tick = async () => {
    if (voicePolling) return;
    voicePolling = true;
    try {
      const res = await turso.execute(
        "SELECT id, guild_id, channel_id, action, requested_by FROM voice_jobs WHERE status = 'pending' ORDER BY id ASC LIMIT 10",
      );
      for (const row of res.rows) {
        const jobId = Number(row.id);
        let status = 'done';
        try {
          await executeVoiceJob(client, row);
          console.log(`[voice-bridge] Job ${jobId} (${row.action}) done.`);
        } catch (error) {
          status = 'failed';
          console.error(`[voice-bridge] Job ${jobId} (${row.action}) failed:`, error.message);
        }
        await turso
          .execute({ sql: 'UPDATE voice_jobs SET status = ? WHERE id = ?', args: [status, jobId] })
          .catch((error) => console.error(`[voice-bridge] Failed to update job ${jobId}:`, error.message));
      }
    } catch (error) {
      console.error('[voice-bridge] Poll failed:', error.message);
    } finally {
      voicePolling = false;
    }
  };

  voicePollTimer = setInterval(() => {
    void tick();
  }, 2000);
  console.log('[voice-bridge] Polling Turso voice_jobs every 2s.');
  void tick();
}

client.once(Events.ClientReady, (readyClient) => {
  console.log(`✅ Logged in as ${readyClient.user.tag}`);
  console.log(`   Serving ${readyClient.guilds.cache.size} guild(s)`);
  void syncFromRemote();
  void startVoiceJobPoller(readyClient);
});

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error('❌ DISCORD_TOKEN is not set. Copy .env.example to .env and add your token.');
  process.exit(1);
}

await loadCommands();
await loadEvents();

client.login(token).catch((error) => {
  console.error('❌ Failed to log in:', error.message);
  process.exit(1);
});
