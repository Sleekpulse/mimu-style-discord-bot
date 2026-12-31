import { ChannelType, PermissionFlagsBits } from 'discord.js';
import {
  createAudioPlayer,
  getVoiceConnection,
  joinVoiceChannel,
  VoiceConnectionStatus,
} from '@discordjs/voice';

// Active audio/game sessions keyed by guildId. An entry is created by
// /vc-game start (or a 'game_start' voice job) and removed by /vc-game stop
// (or a 'game_stop' job / disconnect). Ready to plug in trivia, audio clips
// or soundboard playback onto session.player next.
const sessions = new Map();

export function botCanJoinChannel(channel) {
  const me = channel.guild?.members?.me;
  const perms = me ? channel.permissionsFor(me) : null;
  return Boolean(
    perms?.has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak]),
  );
}

export function joinGuildVoiceChannel(channel) {
  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: channel.guildId,
    adapterCreator: channel.guild.voiceAdapterCreator,
  });
  connection.on('error', (error) => {
    console.error(`[voice] Connection error in guild ${channel.guildId}:`, error.message);
  });
  return connection;
}

export function getGuildVoiceConnection(guildId) {
  return getVoiceConnection(guildId) ?? null;
}

export function getGameSession(guildId) {
  return sessions.get(guildId) ?? null;
}

export function stopGameSession(guildId) {
  const session = sessions.get(guildId);
  if (!session) return false;
  try {
    session.player.stop(true);
  } catch {
    // Player may already be stopped/destroyed; clearing the session is enough.
  }
  sessions.delete(guildId);
  return true;
}

export function startGameSession(guildId, channel, requestedBy = null) {
  const connection = joinGuildVoiceChannel(channel);

  let session = sessions.get(guildId);
  if (!session) {
    const player = createAudioPlayer();
    session = {
      player,
      connection,
      channelId: channel.id,
      requestedBy,
      startedAt: Date.now(),
    };
    player.on('error', (error) => {
      console.error(`[voice] AudioPlayer error in guild ${guildId}:`, error.message);
    });
    connection.on(VoiceConnectionStatus.Destroyed, () => {
      if (sessions.get(guildId) === session) sessions.delete(guildId);
    });
    sessions.set(guildId, session);
  } else {
    session.connection = connection;
    session.channelId = channel.id;
    session.requestedBy = requestedBy;
    try {
      session.player.stop(true);
    } catch {
      // Ignore: starting fresh below.
    }
  }

  const subscription = connection.subscribe(session.player);
  if (!subscription) {
    throw new Error('Failed to subscribe the audio player to the voice connection.');
  }
  return session;
}

export function leaveGuildVoiceChannel(guildId) {
  stopGameSession(guildId);
  const connection = getVoiceConnection(guildId);
  if (!connection) return false;
  connection.destroy();
  return true;
}

async function resolveVoiceChannel(guild, channelId) {
  if (!channelId) throw new Error('Voice job is missing channel_id.');
  const channel =
    guild.channels.cache.get(channelId) ??
    (await guild.channels.fetch(channelId).catch(() => null));
  if (!channel) throw new Error(`Voice channel ${channelId} was not found.`);
  const isVoice =
    typeof channel.isVoiceBased === 'function'
      ? channel.isVoiceBased()
      : [ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type);
  if (!isVoice) throw new Error(`Channel ${channelId} is not a voice channel.`);
  return channel;
}

/**
 * Execute one queued voice job (written by the Vercel serverless handler
 * into Turso). Throws on failure so the polling loop can mark it 'failed'.
 */
export async function executeVoiceJob(client, job) {
  const guildId = String(job.guild_id);
  const action = String(job.action);

  const guild =
    client.guilds.cache.get(guildId) ??
    (await client.guilds.fetch(guildId).catch(() => null));
  if (!guild) throw new Error(`Guild ${guildId} was not found.`);

  switch (action) {
    case 'connect': {
      const channel = await resolveVoiceChannel(guild, job.channel_id);
      if (!botCanJoinChannel(channel)) {
        throw new Error(`Bot lacks Connect/Speak permission in channel ${channel.id}.`);
      }
      joinGuildVoiceChannel(channel);
      break;
    }
    case 'disconnect':
      leaveGuildVoiceChannel(guildId);
      break;
    case 'game_start': {
      const channel = await resolveVoiceChannel(guild, job.channel_id);
      if (!botCanJoinChannel(channel)) {
        throw new Error(`Bot lacks Connect/Speak permission in channel ${channel.id}.`);
      }
      startGameSession(guildId, channel, job.requested_by ?? null);
      break;
    }
    case 'game_stop':
      stopGameSession(guildId);
      break;
    default:
      throw new Error(`Unknown voice job action: ${action}`);
  }
}
