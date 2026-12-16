import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, Collection, Events, GatewayIntentBits } from 'discord.js';
import { syncFromRemote } from './database.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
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

client.once(Events.ClientReady, (readyClient) => {
  console.log(`✅ Logged in as ${readyClient.user.tag}`);
  console.log(`   Serving ${readyClient.guilds.cache.size} guild(s)`);
  void syncFromRemote();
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
