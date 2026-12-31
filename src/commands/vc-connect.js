import { SlashCommandBuilder } from 'discord.js';
import {
  botCanJoinChannel,
  joinGuildVoiceChannel,
} from '../utils/voiceManager.js';

export const data = new SlashCommandBuilder()
  .setName('vc-connect')
  .setDescription('Join your current voice channel')
  .setDMPermission(false);

export async function execute(interaction) {
  const voiceChannel = interaction.member?.voice?.channel;
  if (!voiceChannel) {
    await interaction.reply({
      content: 'You need to be in a voice channel first.',
      ephemeral: true,
    });
    return;
  }

  if (!botCanJoinChannel(voiceChannel)) {
    await interaction.reply({
      content: `I need the **Connect** and **Speak** permissions in ${voiceChannel} to join it.`,
      ephemeral: true,
    });
    return;
  }

  try {
    joinGuildVoiceChannel(voiceChannel);
  } catch (error) {
    console.error('[vc-connect] Failed to join voice channel:', error);
    await interaction.reply({
      content: 'I could not join that voice channel. Please try again.',
      ephemeral: true,
    });
    return;
  }

  await interaction.reply({
    content: `✅ Connected to <#${voiceChannel.id}>.`,
    ephemeral: true,
  });
}
