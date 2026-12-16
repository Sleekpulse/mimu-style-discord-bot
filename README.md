# Mimu-Style Discord Bot

A minimal, production-ready Discord bot built with **discord.js v14** and **better-sqlite3**:

- **Welcome / leave system** with Mimu-style embeds, `{embed:...}` attachments and variables
- **Moderation** commands: `/warn` (with 3-warning auto-quarantine), `/kick`, `/ban`, `/timeout`
- No web dashboard, no extra abstractions — plain CommonJS-free ES Modules

## Setup

### 1. Prerequisites

- Node.js **18+** (`node -v`)
- A Discord application / bot created in the [Discord Developer Portal](https://discord.com/developers/applications)

### 2. Create the bot in the Developer Portal

1. Open your application → **Bot** page → reset/copy the bot **token**.
2. Under **Bot → Privileged Gateway Intents**, enable:
   - **Server Members Intent** (`GuildMembers`) — this is the only privileged toggle the bot needs; the `GuildModeration` intent the code requests is a standard intent with no portal toggle.
3. Copy your **Application ID** (this is `CLIENT_ID`) and your test server's ID (`GUILD_ID`, enable Developer Mode in Discord → right-click the server → Copy Server ID).
4. Invite the bot to your server. The invite URL needs at least these scopes/permissions:
   `bot`, `applications.commands` with permissions **Manage Server, Kick Members, Ban Members, Moderate Members, Manage Roles, View Channel, Send Messages**.

### 3. Configure environment

```bash
cp .env.example .env
```

Fill in `.env`:

```dotenv
DISCORD_TOKEN=your_bot_token_here
CLIENT_ID=your_application_client_id_here
GUILD_ID=your_test_guild_id_here
```

> `GUILD_ID` is optional for production (leave it empty to deploy commands globally), but setting it makes test deploys appear instantly in that one server.

### 4. Install dependencies

```bash
npm install
```

### 5. Deploy slash commands

```bash
npm run deploy
```

With `GUILD_ID` set, commands are registered to that guild instantly. Without it, they are registered globally (Discord can take up to 1 hour to show global commands).

### 6. Start the bot

```bash
npm start
```

The SQLite database is created automatically at `data/bot.db` on first run.

## Usage

### Welcome / leave

```
/embed create name:welcome
/embed edit title embed:welcome title:Welcome {user}!
/embed edit description embed:welcome description:Hi {user_name}, welcome to {server_name}!{newline}We now have {server_membercount} members.
/embed edit color embed:welcome color:#5865F2
/embed edit thumbnail embed:welcome image:{user_avatar}
/embed edit image embed:welcome image:{server_icon}
/embed edit author embed:welcome text:Welcome to {server_name} icon:{server_icon}
/embed edit footer embed:welcome text:{server_name} icon:{server_icon}
/embed show name:welcome
/embed list
/embed delete name:welcome

/set greet channel channel:#welcome
/set greet message message:Hey {user}! {embed:welcome}
/set leave channel channel:#goodbye
/set leave message message:{user_name} left. {embed:goodbye}

/test greet
/test leave
```

### Moderation

```
/warn add user:@someone reason:Spamming
/warn list user:@someone
/warn clear user:@someone
/kick user:@someone reason:Repeated rule breaking
/ban user:@someone reason:Nuking channels delete_days:7
/timeout user:@someone duration:10m reason:Cool down
```

`/warn add` durations for `/timeout`: `10m`, `1h`, `1d`, `7d` (also `30s`, `2h30m`, …), max **28 days**.

### Auto-quarantine (3 warnings)

1. Set the quarantine role: `/set quarantine role role:@Quarantine`
2. When a member reaches **3 warnings**, the bot automatically assigns that role and notes it in the `/warn` reply.
3. Make sure the bot's role is **above** the quarantine role in Server Settings → Roles, and that the bot has the **Manage Roles** permission.

## Variables

Usable in welcome/leave messages and every embed field (title, description, author, footer, thumbnail, image):

| Variable | Replaced with |
| --- | --- |
| `{user}` | Mention `<@id>` |
| `{user_name}` | Username |
| `{user_tag}` | Global display name or username |
| `{user_avatar}` | User avatar URL |
| `{server_name}` | Server name |
| `{server_membercount}` | Current member count |
| `{server_icon}` | Server icon URL |
| `{newline}` | Line break (`\n`) — handy inside slash commands |
| `{embed:embed_name}` | Attaches the named saved embed; the tag is stripped from the plain text |

Colour validation accepts `#5865F2`, `5865F2` and `#RGB` shorthand. Passing `clear` as an embed thumbnail/image removes it.

## Permissions & safety

- `/embed`, `/set`, `/test` require **Manage Server**.
- `/warn` & `/timeout` require **Moderate Members**, `/kick` requires **Kick Members**, `/ban` requires **Ban Members**.
- Punitive actions cannot target yourself, the bot, the server owner, or a member with an equal/higher role than you or the bot.
- Confirmation replies for config and moderation commands are ephemeral.

## Intents

The bot requests exactly: `Guilds`, `GuildMembers`, `GuildModeration`. Of these, only `GuildMembers` (Server Members) is privileged and must be enabled in the Developer Portal (step 2).

## Project structure

```
.
├── .env.example
├── deploy-commands.js          # Registers all slash commands
├── package.json
├── src/
│   ├── index.js                # Entry point, command/event loaders
│   ├── database.js             # SQLite schema + helpers
│   ├── commands/               # embed.js set.js test.js warn.js ban.js kick.js timeout.js
│   ├── events/                 # guildMemberAdd.js guildMemberRemove.js interactionCreate.js
│   └── utils/
│       ├── variables.js        # Mimu-style variable / embed parser
│       └── moderation.js       # Hierarchy + permission checks
└── data/
    └── bot.db                  # Created automatically (git-ignored)
```

## Vercel (serverless) deployment — optional

The gateway bot in `src/index.js` is the process that must stay running for welcome/leave member events. `api/discord.js` is an additional **serverless slash-command endpoint** for Vercel:

- Storage: Turso (libSQL) via the Vercel Marketplace — same tables as the local SQLite DB.
- Required Vercel environment variables: `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` (added automatically by the Turso integration), `DISCORD_TOKEN`, and `DISCORD_PUBLIC_KEY` (Developer Portal → General Information → Public Key).
- Set the app's **Interactions Endpoint URL** to `https://<your-domain>/api/discord`. Discord delivers each interaction to *either* the gateway *or* the endpoint, not both — so with the endpoint set, slash commands are answered by Vercel and the gateway process only handles member join/leave events (with its own local database).

`public/index.html` is a small landing page served at `/`.

## Troubleshooting

- **`DISCORD_TOKEN is not set`** — copy `.env.example` to `.env` and fill it in, then restart.
- **Commands don't appear** — re-run `npm run deploy`; prefer a guild deploy (`GUILD_ID`) while testing since global commands can take up to an hour.
- **`used disallowed intents`** — enable the **Server Members Intent** on the Bot page of the Developer Portal, then restart the bot.
- **Welcome/leave messages not posting** — check the channel is still set (`/set greet channel`), the message is set, and the bot can View/Send in that channel.
- **Auto-quarantine didn't assign the role** — move the bot's role above the quarantine role and grant it **Manage Roles**.
