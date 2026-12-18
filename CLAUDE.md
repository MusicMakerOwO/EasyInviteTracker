# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

EasierInviteTracker (EIT) — a Discord bot (discord.js 14.16, better-sqlite3, CommonJS TypeScript) that tracks which invite a member used to join a guild and posts join / invite-create / invite-delete logs to a per-guild log channel.

## Commands

```sh
npm run check      # tsgo --noEmit, then eslint . — use this to verify changes
npm run build      # check + rm -rf build + tsgo -b (emits to build/)
npm start          # node build/index.js (requires a prior build)
npm run lint:fix
```

- The compiler is `tsgo` (`@typescript/native-preview`, TypeScript 7), not `tsc`.
- There are no tests and no CI: `npm test` prints a message and exits 0. Verifying a change means `npm run check`.
- There is no watch / dev runner. Running the bot means build then start, and it logs in with the real token from `.env`.
- The bot registers its slash commands itself: every start sends the command list to Discord, so a changed command (name, description, options) is live after the next start.
- **Do not run `npm run build` just to see whether the code compiles.** It deletes `build/`, which a running bot is started from. `npm run check` emits nothing; to look at the output use `npx tsgo -p tsconfig.json --outDir /tmp/somewhere`.

## Runtime files (all gitignored, resolved relative to the repo root from `build/`)

- `.env` — loaded by `src/config.ts`, which exits the process if `TOKEN` or `APP_ID` is missing or empty. `API_KEY` and `DEV_MODE` are optional. Everything else reads the typed `config` object, not `process.env`. Adding a key means updating `config` in that file and the tracked `.env.example`.
- `database.sqlite` — created on first run.
- `DB_SETUP.sql` (tracked) — executed in full on every startup by `src/Database.ts` using a hand-rolled statement splitter (`ParseQueries`), so every statement must be idempotent (`IF NOT EXISTS`). Its last statement, `DELETE FROM Invites`, is what empties the invite cache on each start. This is the only place schema lives; there are no migrations. Keep `src/Typings/DatabaseTypes.ts` in sync with it by hand.

## Architecture

`src/index.ts` is the entry point and holds all the wiring: it puts the handlers on the client, registers the slash commands, logs in, syncs every guild on `ready`, schedules the three recurring tasks (`RefreshServers` every hour, `RefreshStatus` every minute, `PushStats` every hour) and handles shutdown. The `client` and `Database` singletons are imported directly, there is no dependency injection.

### Registration via barrel files

`src/index.ts` iterates `Object.values()` of the `Commands`, `Buttons`, `Menus` and `Events` barrels and registers each default export on the shared `client` singleton (`src/Client.ts`). **A new handler does nothing until it is re-exported from its folder's `index.ts`.** Handler shapes are in `src/Typings/HandlerTypes.ts`; commands, buttons and menus end with `satisfies XHandler as XHandler`, events with `as EventHandler`. Keep those typings plain interfaces.

- Commands are keyed by `data.name` plus any `aliases`.
- Discord is told about the commands by `RegisterCommands(client)` (`src/Utils/RegisterCommands.ts`), which `index.ts` starts before logging in without awaiting it. It PUTs the list globally with `node:https` and only logs a failure. A command gets guild-only context unless it sets its own. Each command is sent once, under `data.name`: an alias is only a second key in `client.commands`, Discord never hears of it.
- `client.modals` exists and has a dispatcher, but nothing populates it yet — there is no `Modals` folder or loop. `context-interaction` is emitted but has no listener.
- Events are attached with `client.once` when the handler sets `once`, `client.on` otherwise.

### Interaction dispatch

`Events/Handlers/GlobalHandler.ts` is the single `interactionCreate` listener. It logs the interaction and re-emits it on the client as a custom event (`command-interaction`, `button-interaction`, `menu-interaction`, `modal-interaction`, `context-interaction`), each handled by a sibling file in `Events/Handlers/`. Those look the handler up, answer "not found" themselves, and otherwise call its `execute(interaction, client, args)`. An error thrown by a handler is caught there and only logged, the user gets no answer for it.

Component custom IDs follow `handler-id_arg1_arg2`: the router splits on `_`, looks up the first segment, and passes the rest as `args`. So handler IDs use hyphens (`invite-info`, `purge-invites`) and must never contain `_`.

**A handler answers the interaction itself**: `reply`, or `deferReply` / `deferUpdate` followed by `editReply`. Nothing answers on its behalf.

- Permissions are checked by hand at the top of `execute`: `if (!CheckPermissions(interaction, ['ManageGuild'])) return;`. `CheckPermissions` sends the refusal itself with `interaction.reply`, so it has to run before anything defers or replies.
- Handlers call each other through the client maps. The `/list-invites` and `/invite-info` commands and the `invite-info` menu each run the button of the same ID (`client.buttons.get('invite-info')!.execute(interaction as unknown as ButtonInteraction, client, [code])`). Those two buttons are therefore handed commands and menu interactions as well: they only defer when the interaction is neither deferred nor replied to, and `list-invites` picks `deferUpdate` or a hidden `deferReply` by testing `'deferUpdate' in interaction`.
- `invite-delete` is one handler for both steps: it asks for confirmation in a new hidden reply, and the `invite-delete_<code>_confirm` button on that reply comes back to it with `confirm` as the second argument.
- Autocomplete is routed to the command's `autocomplete`, which answers with `interaction.respond` itself. `/changelog` is the only command with one.

### Invite tracking model

The `Invites` table is a cache of Discord's state, not a source of truth: `DB_SETUP.sql` empties it on every start, and on `ready` every guild is re-synced (`Utils/SyncInvites.ts`, `Utils/SyncMemers.ts`). The invites of each guild are then re-synced once a day in an hour slot derived from `guild id % 24`.

- **Join attribution** (`Events/MemberJoin.ts`): read the cached invites for the guild, fetch the live list from Discord, and the first invite whose `uses` differs is the one used. The live list is then written back with `ReplaceInvites`, so the next join is compared against current counts. No match falls back to the vanity code, then "unknown".
- `FetchInvites` (`Utils/Parsers/FetchInvites.ts`) returns the list, or `null` when the fetch failed. A failed fetch is not an empty guild: the sync keeps the cached rows and returns `false`, which `/sync` reports. A join during a failed fetch is not logged at all, only warned about in the console.
- Guilds with more than `MAX_INVITES_PER_GUILD` (300) invites have tracking disabled to avoid rate limits, and are offered a "Purge Invites" button instead. The count is tested in two places, the sync warning (`Utils/SyncInvites.ts`) and the join handler, both with `>`: keep them the same.
- **Guild lifecycle**: `Events/GuildCreate.ts` syncs a guild added after startup. There is no `guildDelete` handler, the rows of a guild the bot was removed from stay. `DiscardGuild` and `DiscardUser` exist in `CRUD/` but nothing calls them.
- **Delete attribution**: `client.invite_delete_ownership` (a small `FIFOCache`) records who pressed the bot's delete button, so `Events/InviteDelete.ts` can credit that user rather than trusting the audit log (which would show the bot). Otherwise the audit log is used, and an entry only counts if it names that invite code (`FindAuditLog` looks through the 5 latest invite deletions, and once more a second later if there is no match); anything else, including a failed fetch, logs an unknown deleter. `client.invite_purge_codes` holds codes a purge is deleting, which are not logged.
- `CRUD/*` each keep an in-memory set of IDs or codes whose fetch failed, forgotten after 10 minutes. `GetInvite` falls back DB → vanity code → Discord fetch; `GetGuild` falls back DB → client cache → Discord fetch. `GetUser` does not fall back: it returns `null` for an ID without a row in `Users`, and for a known ID it refreshes the row from the client cache or a Discord fetch.

DB access goes through `src/CRUD/*` and the `Simple*` row types, apart from one-off statements (`log_channel`, `last_sync`, `left_at`, counts) written where they are used; discord.js objects are converted with `Utils/Parsers.ts`. Timestamps are stored as Unix **seconds**. Vanity invites are never stored in `Invites` (`ParseInvite` throws on them) — they live in `Guilds.vanity_code`.

### Website stats

`Utils/PushStats.ts` posts the server, user and invite counts to `https://api.invitetracker.dev/stats` (the `~/Dev/EIT_API` project), with `API_KEY` from `.env` in the `key` header. It has to match `ACCESS_KEY` in the API's `.env`. Nothing is posted in `DEV_MODE` or when `API_KEY` is empty.

### Other conventions

- Recurring work goes through `Utils/TaskScheduler.ts`, not raw timers. A local ESLint rule (`local/require-unref-on-timers`, defined in `eslint.config.ts`) errors on any `setTimeout`/`setInterval` not directly chained with `.unref()`.
- `@typescript-eslint/no-floating-promises` is an error: fire-and-forget calls are written `void SomePromise()`.
- Other enforced lint rules: `for...of` instead of `.forEach`, and `node:` protocol on built-in imports.
- Log with `Log('INFO' | 'WARN' | 'ERROR' | 'DEBUG' | 'TRACE', ...)` from `Utils/Log.ts`.
- Message components and embeds are written as raw API objects (`type: 1`, `style: 4`, `custom_id`), not discord.js builders. Colours and emoji come from `Utils/Constants.ts`.
- The user-facing changelog and the bot's version are the `CHANGELOG` object in `src/Commands/Changelog.ts` (`/info` reads `LATEST_VERSION` from it). Releases add an entry there; `package.json` has no version field. A version key must be `major.minor.patch`: the keys are ordered with `CompareSemver`, which throws on anything else while the file loads.
- Indentation is tabs.
- Commit messages are a single line: a Conventional Commit prefix and a capitalised subject (`fix: Memory leak with each deleted invite`). No body and no `Co-Authored-By` or other trailers. Work is committed straight to `main`.
