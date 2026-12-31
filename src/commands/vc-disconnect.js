import { SlashCommandBuilder } from 'discord.js';
import {
  getGuildVoiceConnection,
  leaveGuildVoiceChannel,
} from '../utils/voiceManager.js';

export const data = new SlashCommandBuilder()
  .setName('vc-disconnect')
  .setDescription('Leave the voice channel')
  .setDMPermission(false);

export async function execute(interaction) {
  const connection = getGuildVoiceConnection(interaction.guildId);
  if (!connection) {
    await interaction.reply({
      content: 'I am not connected to a voice channel.',
      ephemeral: true,
    });
    return;
  }

  leaveGuildVoiceChannel(interaction.guildId);

  await interaction.reply({
    content: '✅ Disconnected from the voice channel.',
    ephemeral: true,
  });
}
