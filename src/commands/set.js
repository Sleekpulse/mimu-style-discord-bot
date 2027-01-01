import {
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import {
  setDmGreetMessage,
  setBoostChannel,
  setBoostMessage,
  setBoosterRole,
  setGreetChannel,
  setGreetMessage,
  setLeaveChannel,
  setLeaveMessage,
  setLogChannel,
  setQuarantineRole,
} from '../database.js';
import { LOG_COLORS, sendLogEmbed, truncateField, userText } from '../utils/logger.js';

const TEXT_CHANNEL_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

function channelOption(builder, description) {
  return builder.addChannelOption((option) =>
    option
      .setName('channel')
      .setDescription(description)
      .setRequired(true)
      .addChannelTypes(...TEXT_CHANNEL_TYPES),
  );
}

function messageOption(builder, description) {
  return builder.addStringOption((option) =>
    option
      .setName('message')
      .setDescription(description)
      .setRequired(true)
      .setMaxLength(4000),
  );
}

export const data = new SlashCommandBuilder()
  .setName('set')
  .setDescription('Configure welcome, leave, boost, quarantine and log settings')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setDMPermission(false)
  .addSubcommandGroup((group) =>
    group
      .setName('greet')
      .setDescription('Configure the welcome (greet) message')
      .addSubcommand((sub) =>
        channelOption(
          sub.setName('channel').setDescription('Channel for welcome messages'),
          'Channel to send welcome messages in',
        ),
      )
      .addSubcommand((sub) =>
        messageOption(
          sub.setName('message').setDescription('Set the welcome message text'),
          'Welcome text; supports variables and {embed:name}',
        ),
      ),
  )
  .addSubcommandGroup((group) =>
    group
      .setName('leave')
      .setDescription('Configure the leave message')
      .addSubcommand((sub) =>
        channelOption(
          sub.setName('channel').setDescription('Channel for leave messages'),
          'Channel to send leave messages in',
        ),
      )
      .addSubcommand((sub) =>
        messageOption(
          sub.setName('message').setDescription('Set the leave message text'),
          'Leave text; supports variables and {embed:name}',
        ),
      ),
  )
  .addSubcommandGroup((group) =>
    group
      .setName('boost')
      .setDescription('Configure the server boost announcement')
      .addSubcommand((sub) =>
        channelOption(
          sub.setName('channel').setDescription('Channel for boost announcements'),
          'Channel to send boost announcements in',
        ),
      )
      .addSubcommand((sub) =>
        messageOption(
          sub.setName('message').setDescription('Set the boost announcement text'),
          'Boost text; supports variables and {embed:name}',
        ),
      ),
  )
  .addSubcommandGroup((group) =>
    group
      .setName('booster')
      .setDescription('Configure the custom booster auto-role')
      .addSubcommand((sub) =>
        sub
          .setName('role')
          .setDescription('Set the auto booster role')
          .addRoleOption((option) =>
            option
              .setName('role')
              .setDescription('Role given automatically to members who boost')
              .setRequired(true),
          ),
      ),
  )
  .addSubcommandGroup((group) =>
    group
      .setName('quarantine')
      .setDescription('Configure the auto-quarantine role (3 warnings)')
      .addSubcommand((sub) =>
        sub
          .setName('role')
          .setDescription('Set the quarantine role')
          .addRoleOption((option) =>
            option
              .setName('role')
              .setDescription('Role given to members who reach 3 warnings')
              .setRequired(true),
          ),
      ),
  )
  .addSubcommandGroup((group) =>
    group
      .setName('log')
      .setDescription('Configure the bot action log channel')
      .addSubcommand((sub) =>
        channelOption(
          sub.setName('channel').setDescription('Channel for bot action logs'),
          'Channel to send bot action log embeds in',
        ),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('dm-greet')
      .setDescription('Set the DM welcome message sent to new members')
      .addStringOption((option) =>
        option
          .setName('message')
          .setDescription("DM welcome message (supports variables and {embed:name}). Use 'disable' or 'off' to clear.")
          .setRequired(true)
          .setMaxLength(4000),
      ),
  );

function logConfigChange(interaction, setting, value) {
  void sendLogEmbed(interaction.guild, {
    title: '⚙️ Config Change',
    color: LOG_COLORS.blue,
    fields: [
      { name: 'Action Type', value: 'Config Change', inline: true },
      { name: 'Triggered By', value: userText(interaction.user), inline: true },
      { name: 'Setting', value: setting, inline: true },
      { name: 'New Value', value: truncateField(value) },
    ],
  });
}

export async function execute(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({
      content: 'You need the **Manage Server** permission to use this command.',
      ephemeral: true,
    });
    return;
  }

  const guildId = interaction.guildId;
  const group = interaction.options.getSubcommandGroup();
  const sub = interaction.options.getSubcommand();

  if (group === 'greet' && sub === 'channel') {
    const channel = interaction.options.getChannel('channel');
    setGreetChannel(guildId, channel.id);
    await interaction.reply({
      content: `✅ Welcome messages will now be sent in ${channel}.`,
      ephemeral: true,
    });
    logConfigChange(interaction, 'greet channel', `<#${channel.id}>`);
    return;
  }

  if (group === 'greet' && sub === 'message') {
    const message = interaction.options.getString('message');
    setGreetMessage(guildId, message);
    await interaction.reply({
      content: '✅ Welcome message updated. Test it with `/test greet`.',
      ephemeral: true,
    });
    logConfigChange(interaction, 'greet message', message);
    return;
  }

  if (group === 'leave' && sub === 'channel') {
    const channel = interaction.options.getChannel('channel');
    setLeaveChannel(guildId, channel.id);
    await interaction.reply({
      content: `✅ Leave messages will now be sent in ${channel}.`,
      ephemeral: true,
    });
    logConfigChange(interaction, 'leave channel', `<#${channel.id}>`);
    return;
  }

  if (group === 'leave' && sub === 'message') {
    const message = interaction.options.getString('message');
    setLeaveMessage(guildId, message);
    await interaction.reply({
      content: '✅ Leave message updated. Test it with `/test leave`.',
      ephemeral: true,
    });
    logConfigChange(interaction, 'leave message', message);
    return;
  }

  if (group === 'boost' && sub === 'channel') {
    const channel = interaction.options.getChannel('channel');
    const me = interaction.guild.members.me
      ?? (await interaction.guild.members.fetch(interaction.client.user.id).catch(() => null));
    const botPerms = me ? channel.permissionsFor(me) : null;
    if (
      !botPerms?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ])
    ) {
      await interaction.reply({
        content: `I need the **View Channel**, **Send Messages**, and **Embed Links** permissions in ${channel} to send boost announcements there. The boost channel was not changed.`,
        ephemeral: true,
      });
      return;
    }
    setBoostChannel(guildId, channel.id);
    await interaction.reply({
      content: `✅ Boost announcements will now be sent in ${channel}.`,
      ephemeral: true,
    });
    logConfigChange(interaction, 'boost channel', `<#${channel.id}>`);
    return;
  }

  if (group === 'boost' && sub === 'message') {
    const message = interaction.options.getString('message');
    setBoostMessage(guildId, message);
    await interaction.reply({
      content: '✅ Boost announcement message updated. Test it with `/test boost`.',
      ephemeral: true,
    });
    logConfigChange(interaction, 'boost message', message);
    return;
  }

  if (group === 'booster' && sub === 'role') {
    const role = interaction.options.getRole('role');
    if (!role || role.id === interaction.guild.roles.everyone.id) {
      await interaction.reply({
        content: 'Please choose a real role (not @everyone) as the booster role.',
        ephemeral: true,
      });
      return;
    }
    if (role.managed) {
      await interaction.reply({
        content: `${role} is a managed/integration role (such as the native Nitro Booster role) and cannot be assigned manually by the bot. Please choose a regular role.`,
        ephemeral: true,
      });
      return;
    }
    const me = interaction.guild.members.me
      ?? (await interaction.guild.members.fetch(interaction.client.user.id).catch(() => null));
    if (!me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
      await interaction.reply({
        content: `I do not have the **Manage Roles** permission, so I cannot assign ${role} automatically. The booster role was not changed.`,
        ephemeral: true,
      });
      return;
    }
    if (role.position >= me.roles.highest.position) {
      await interaction.reply({
        content: `${role} is above (or equal to) my highest role, so I cannot assign it. Move my role above it in Server Settings → Roles. The booster role was not changed.`,
        ephemeral: true,
      });
      return;
    }
    setBoosterRole(guildId, role.id);
    await interaction.reply({
      content: `✅ ${role} will now be assigned automatically to members who boost this server.`,
      ephemeral: true,
    });
    logConfigChange(interaction, 'booster role', `<@&${role.id}>`);
    return;
  }

  if (group === 'quarantine' && sub === 'role') {
    const role = interaction.options.getRole('role');
    if (!role || role.id === interaction.guild.roles.everyone.id) {
      await interaction.reply({
        content: 'Please choose a real role (not @everyone) as the quarantine role.',
        ephemeral: true,
      });
      return;
    }
    setQuarantineRole(guildId, role.id);
    await interaction.reply({
      content:
        `✅ ${role} will now be assigned automatically to members who reach **3 warnings**.` +
        '\nMake sure my role is above it in Role settings and that I have the **Manage Roles** permission.',
      ephemeral: true,
    });
    logConfigChange(interaction, 'quarantine role', `<@&${role.id}>`);
    return;
  }

  if (group === 'log' && sub === 'channel') {
    const channel = interaction.options.getChannel('channel');
    const me = interaction.guild.members.me
      ?? (await interaction.guild.members.fetch(interaction.client.user.id).catch(() => null));
    const botPerms = me ? channel.permissionsFor(me) : null;
    if (
      !botPerms?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ])
    ) {
      await interaction.reply({
        content: `I need the **View Channel**, **Send Messages**, and **Embed Links** permissions in ${channel} to send action logs there. The log channel was not changed.`,
        ephemeral: true,
      });
      return;
    }
    setLogChannel(guildId, channel.id);
    await interaction.reply({
      content: `✅ Bot action logs will now be sent in ${channel}.`,
      ephemeral: true,
    });
    // Confirmation embed in the newly configured log channel.
    logConfigChange(interaction, 'log channel', `<#${channel.id}>`);
    return;
  }

  if (!group && sub === 'dm-greet') {
    const rawMessage = interaction.options.getString('message') ?? '';
    if (/^(disable|off)$/i.test(rawMessage.trim())) {
      setDmGreetMessage(guildId, null);
      await interaction.reply({
        content: '✅ DM welcoming is disabled. New members will no longer receive a DM welcome message.',
        ephemeral: true,
      });
      logConfigChange(interaction, 'dm-greet message', 'disabled');
      return;
    }
    setDmGreetMessage(guildId, rawMessage);
    await interaction.reply({
      content: '✅ DM welcome message updated. Test it with `/test dm-greet`.',
      ephemeral: true,
    });
    logConfigChange(interaction, 'dm-greet message', rawMessage);
    return;
  }

  await interaction.reply({ content: 'Unknown subcommand.', ephemeral: true });
}
