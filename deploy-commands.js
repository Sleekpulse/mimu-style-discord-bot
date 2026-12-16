import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REST, Routes } from 'discord.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const { DISCORD_TOKEN, CLIENT_ID, GUILD_ID } = process.env;

if (!DISCORD_TOKEN || !CLIENT_ID) {
  console.error(
    '❌ DISCORD_TOKEN and CLIENT_ID must be set. Copy .env.example to .env and fill them in.',
  );
  process.exit(1);
}

const commandsDir = path.join(__dirname, 'src', 'commands');
const files = fs.readdirSync(commandsDir).filter((file) => file.endsWith('.js'));

const body = [];
for (const file of files) {
  const command = await import(pathToFileURL(path.join(commandsDir, file)).href);
  if (!command.data) {
    console.warn(`[deploy] Skipping ${file}: missing exported "data".`);
    continue;
  }
  body.push(command.data.toJSON());
  console.log(`[deploy] Registered /${command.data.name}`);
}

const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);

try {
  if (GUILD_ID) {
    console.log(`Deploying ${body.length} command(s) to guild ${GUILD_ID} (instant)...`);
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body });
    console.log('✅ Guild commands deployed.');
  } else {
    console.log(`Deploying ${body.length} command(s) globally (can take up to 1 hour to appear)...`);
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body });
    console.log('✅ Global commands deployed.');
  }
} catch (error) {
  console.error('❌ Failed to deploy commands:', error);
  process.exit(1);
}
