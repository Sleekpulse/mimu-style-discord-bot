import {
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import {
  setGreetChannel,
  setGreetMessage,
  setLeaveChannel,
  setLeaveMessage,
  setQuarantineRole,
} from '../database.js';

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
  .setDescription('Configure welcome, leave and quarantine settings')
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
  );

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
    return;
  }

  if (group === 'greet' && sub === 'message') {
    const message = interaction.options.getString('message');
    setGreetMessage(guildId, message);
    await interaction.reply({
      content: '✅ Welcome message updated. Test it with `/test greet`.',
      ephemeral: true,
    });
    return;
  }

  if (group === 'leave' && sub === 'channel') {
    const channel = interaction.options.getChannel('channel');
    setLeaveChannel(guildId, channel.id);
    await interaction.reply({
      content: `✅ Leave messages will now be sent in ${channel}.`,
      ephemeral: true,
    });
    return;
  }

  if (group === 'leave' && sub === 'message') {
    const message = interaction.options.getString('message');
    setLeaveMessage(guildId, message);
    await interaction.reply({
      content: '✅ Leave message updated. Test it with `/test leave`.',
      ephemeral: true,
    });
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
    return;
  }

  await interaction.reply({ content: 'Unknown subcommand.', ephemeral: true });
}
