import { SlashCommandBuilder } from 'discord.js';
import {
  botCanJoinChannel,
  getGameSession,
  startGameSession,
  stopGameSession,
} from '../utils/voiceManager.js';

export const data = new SlashCommandBuilder()
  .setName('vc-game')
  .setDescription('Start or stop a voice game/audio session')
  .setDMPermission(false)
  .addSubcommand((sub) =>
    sub.setName('start').setDescription('Start a voice game session in your channel'),
  )
  .addSubcommand((sub) =>
    sub.setName('stop').setDescription('Stop the active voice game session'),
  );

export async function execute(interaction) {
  const sub = interaction.options.getSubcommand();

  if (sub === 'start') {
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
        content: `I need the **Connect** and **Speak** permissions in ${voiceChannel} to start a session there.`,
        ephemeral: true,
      });
      return;
    }

    try {
      startGameSession(interaction.guildId, voiceChannel, interaction.user.id);
    } catch (error) {
      console.error('[vc-game] Failed to start session:', error);
      await interaction.reply({
        content: 'I could not start a voice session there. Please try again.',
        ephemeral: true,
      });
      return;
    }

    await interaction.reply({
      content: `🎮 Voice game session started in <#${voiceChannel.id}>.`,
      ephemeral: true,
    });
    return;
  }

  if (sub === 'stop') {
    if (!getGameSession(interaction.guildId)) {
      await interaction.reply({
        content: 'There is no active voice game session to stop.',
        ephemeral: true,
      });
      return;
    }

    stopGameSession(interaction.guildId);
    await interaction.reply({
      content: '⏹️ Voice game session stopped.',
      ephemeral: true,
    });
    return;
  }

  await interaction.reply({ content: 'Unknown subcommand.', ephemeral: true });
}
