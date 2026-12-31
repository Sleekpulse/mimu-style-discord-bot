import {
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import {
  createEmbed,
  deleteEmbed,
  getEmbed,
  listEmbeds,
  updateEmbedField,
} from '../database.js';
import { parseEmbed } from '../utils/variables.js';
import { LOG_COLORS, sendLogEmbed, userText } from '../utils/logger.js';

const nameOption = (builder) =>
  builder
    .addStringOption((option) =>
      option
        .setName('embed')
        .setDescription('Name of the saved embed')
        .setRequired(true)
        .setMaxLength(100),
    );

export const data = new SlashCommandBuilder()
  .setName('embed')
  .setDescription('Create and manage Mimu-style embeds for welcomes/leaves')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setDMPermission(false)
  .addSubcommand((sub) =>
    sub
      .setName('create')
      .setDescription('Create a new named embed')
      .addStringOption((option) =>
        option
          .setName('name')
          .setDescription('Name for the new embed')
          .setRequired(true)
          .setMaxLength(100),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('show')
      .setDescription('Preview a saved embed with variables parsed')
      .addStringOption((option) =>
        option
          .setName('name')
          .setDescription('Name of the embed to preview')
          .setRequired(true)
          .setMaxLength(100),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('delete')
      .setDescription('Delete a saved embed')
      .addStringOption((option) =>
        option
          .setName('name')
          .setDescription('Name of the embed to delete')
          .setRequired(true)
          .setMaxLength(100),
      ),
  )
  .addSubcommand((sub) => sub.setName('list').setDescription('List all saved embeds'))
  .addSubcommandGroup((group) =>
    group
      .setName('edit')
      .setDescription('Edit a field of a saved embed')
      .addSubcommand((sub) =>
        nameOption(sub.setName('author').setDescription('Edit the embed author'))
          .addStringOption((option) =>
            option.setName('text').setDescription('Author text (supports variables)').setMaxLength(256),
          )
          .addStringOption((option) =>
            option
              .setName('icon')
              .setDescription('Author icon URL or {user_avatar}/{server_icon}')
              .setMaxLength(1000),
          ),
      )
      .addSubcommand((sub) =>
        nameOption(sub.setName('title').setDescription('Edit the embed title'))
          .addStringOption((option) =>
            option
              .setName('title')
              .setDescription('Title text (supports variables)')
              .setRequired(true)
              .setMaxLength(256),
          ),
      )
      .addSubcommand((sub) =>
        nameOption(sub.setName('description').setDescription('Edit the embed description'))
          .addStringOption((option) =>
            option
              .setName('description')
              .setDescription('Description text (supports variables, use {newline})')
              .setRequired(true)
              .setMaxLength(4000),
          ),
      )
      .addSubcommand((sub) =>
        nameOption(sub.setName('color').setDescription('Edit the embed colour'))
          .addStringOption((option) =>
            option
              .setName('color')
              .setDescription('Hex colour, e.g. #5865F2')
              .setRequired(true)
              .setMaxLength(7),
          ),
      )
      .addSubcommand((sub) =>
        nameOption(sub.setName('thumbnail').setDescription('Edit the embed thumbnail'))
          .addStringOption((option) =>
            option
              .setName('image')
              .setDescription('Image URL or variable, or "clear" to remove')
              .setRequired(true)
              .setMaxLength(1000),
          ),
      )
      .addSubcommand((sub) =>
        nameOption(sub.setName('image').setDescription('Edit the embed image'))
          .addStringOption((option) =>
            option
              .setName('image')
              .setDescription('Image URL or variable, or "clear" to remove')
              .setRequired(true)
              .setMaxLength(1000),
          ),
      )
      .addSubcommand((sub) =>
        nameOption(sub.setName('footer').setDescription('Edit the embed footer'))
          .addStringOption((option) =>
            option.setName('text').setDescription('Footer text (supports variables)').setMaxLength(2048),
          )
          .addStringOption((option) =>
            option
              .setName('icon')
              .setDescription('Footer icon URL or {user_avatar}/{server_icon}')
              .setMaxLength(1000),
          ),
      ),
  );

function normalizeHex(input) {
  const raw = String(input).trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw.split('').map((c) => c + c).join('').toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw)) return `#${raw.toUpperCase()}`;
  return null;
}

function isClear(value) {
  return /^(clear|none)$/i.test(String(value).trim());
}

async function replyEditSuccess(interaction, guildId, name, label) {
  const row = getEmbed(guildId, name);
  const embeds = row ? [parseEmbed(row, { user: interaction.user, guild: interaction.guild })] : [];
  await interaction.reply({
    content: `✅ Updated the **${label}** of embed \`${name}\`. Preview:`,
    embeds,
    ephemeral: true,
  });
  void sendLogEmbed(interaction.guild, {
    title: '📝 Embed Edited',
    color: LOG_COLORS.blue,
    fields: [
      { name: 'Action Type', value: 'Embed Edit', inline: true },
      { name: 'Triggered By', value: userText(interaction.user), inline: true },
      { name: 'Embed', value: `\`${name}\``, inline: true },
      { name: 'Field Modified', value: label },
    ],
  });
}

export async function execute(interaction) {
  const guildId = interaction.guildId;

  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({
      content: 'You need the **Manage Server** permission to use this command.',
      ephemeral: true,
    });
    return;
  }

  const sub = interaction.options.getSubcommand();
  const group = interaction.options.getSubcommandGroup();

  if (sub === 'create') {
    const name = interaction.options.getString('name').trim();
    if (!name) {
      await interaction.reply({ content: 'Please provide a non-empty embed name.', ephemeral: true });
      return;
    }
    if (!createEmbed(guildId, name)) {
      await interaction.reply({
        content: `An embed named \`${name}\` already exists. Use \`/embed edit\` to change it or \`/embed delete\` to remove it.`,
        ephemeral: true,
      });
      return;
    }
    await interaction.reply({
      content:
        `✅ Created embed \`${name}\`.\n` +
        'Add fields with e.g. `/embed edit title embed:' +
        name +
        ' title:Hello {user_name}`.',
      ephemeral: true,
    });
    void sendLogEmbed(interaction.guild, {
      title: '📝 Embed Created',
      color: LOG_COLORS.blue,
      fields: [
        { name: 'Action Type', value: 'Embed Create', inline: true },
        { name: 'Triggered By', value: userText(interaction.user), inline: true },
        { name: 'Embed', value: `\`${name}\``, inline: true },
      ],
    });
    return;
  }

  if (sub === 'show') {
    const name = interaction.options.getString('name').trim();
    const row = getEmbed(guildId, name);
    if (!row) {
      await interaction.reply({ content: `No embed named \`${name}\` exists in this server.`, ephemeral: true });
      return;
    }
    await interaction.reply({
      embeds: [parseEmbed(row, { user: interaction.user, guild: interaction.guild })],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'delete') {
    const name = interaction.options.getString('name').trim();
    if (!deleteEmbed(guildId, name)) {
      await interaction.reply({ content: `No embed named \`${name}\` exists in this server.`, ephemeral: true });
      return;
    }
    await interaction.reply({ content: `🗑️ Deleted embed \`${name}\`.`, ephemeral: true });
    void sendLogEmbed(interaction.guild, {
      title: '📝 Embed Deleted',
      color: LOG_COLORS.blue,
      fields: [
        { name: 'Action Type', value: 'Embed Delete', inline: true },
        { name: 'Triggered By', value: userText(interaction.user), inline: true },
        { name: 'Embed', value: `\`${name}\``, inline: true },
      ],
    });
    return;
  }

  if (sub === 'list') {
    const names = listEmbeds(guildId);
    if (names.length === 0) {
      await interaction.reply({
        content: 'This server has no saved embeds yet. Create one with `/embed create name:<name>`.',
        ephemeral: true,
      });
      return;
    }
    const embed = new EmbedBuilder()
      .setTitle('Saved embeds')
      .setDescription(names.map((n) => `\`${n}\``).join('\n'))
      .setColor(0x5865f2);
    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  if (group === 'edit') {
    const name = interaction.options.getString('embed').trim();
    if (!getEmbed(guildId, name)) {
      await interaction.reply({
        content: `No embed named \`${name}\` exists. Create it first with \`/embed create name:${name}\`.`,
        ephemeral: true,
      });
      return;
    }

    if (sub === 'author' || sub === 'footer') {
      const text = interaction.options.getString('text');
      const icon = interaction.options.getString('icon');
      if (text == null && icon == null) {
        await interaction.reply({
          content: `Provide at least a \`text\` or an \`icon\` to update the ${sub} of \`${name}\`.`,
          ephemeral: true,
        });
        return;
      }
      if (text != null) updateEmbedField(guildId, name, `${sub}_text`, text);
      if (icon != null) updateEmbedField(guildId, name, `${sub}_icon`, icon);
      await replyEditSuccess(interaction, guildId, name, sub);
      return;
    }

    if (sub === 'title' || sub === 'description') {
      const value = interaction.options.getString(sub);
      updateEmbedField(guildId, name, sub, value);
      await replyEditSuccess(interaction, guildId, name, sub);
      return;
    }

    if (sub === 'color') {
      const normalized = normalizeHex(interaction.options.getString('color'));
      if (!normalized) {
        await interaction.reply({
          content: 'Invalid colour. Use a hex code such as `#5865F2` or `5865F2`.',
          ephemeral: true,
        });
        return;
      }
      updateEmbedField(guildId, name, 'color', normalized);
      await replyEditSuccess(interaction, guildId, name, 'color');
      return;
    }

    if (sub === 'thumbnail' || sub === 'image') {
      const value = interaction.options.getString('image');
      updateEmbedField(guildId, name, sub, isClear(value) ? null : value);
      await replyEditSuccess(interaction, guildId, name, sub);
      return;
    }
  }

  await interaction.reply({ content: 'Unknown subcommand.', ephemeral: true });
}
