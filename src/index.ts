/**
 * Point d'entrée du bot de l'Ocean Medical Center.
 */
import { Client, Events, GatewayIntentBits, OAuth2Scopes, PermissionFlagsBits } from 'discord.js';
import type { Cron } from 'croner';
import { startAbsenceScheduler } from './absences/scheduler.js';
import { loadGrades } from './config/grades.js';
import { loadSettings } from './config/settings.js';
import { pruneServiceDirectors } from './config/services.js';
import { commands, handleInteraction } from './core/interactions.js';
import { schedulePresenceUpdate, startPresence } from './core/presence.js';
import { closeDatabase, initDatabase } from './db/index.js';
import { env } from './env.js';
import { logger } from './logger.js';
import { onChannelDelete } from './tickets/events.js';
import { onMemberJoin, onMemberLeave, onMemberUpdate } from './verification/events.js';

/** Permissions minimales demandées à l'invitation (phase 1). */
export const BOT_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.ManageNicknames,
  PermissionFlagsBits.ManageRoles,
  // Forum des dossiers du personnel : écrire dans les posts, les archiver et les verrouiller.
  PermissionFlagsBits.SendMessagesInThreads,
  PermissionFlagsBits.ManageThreads,
  // Tickets : créer/supprimer les salons de tickets, joindre le transcript.
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.AttachFiles,
];

const client = new Client({
  // GuildMembers et MessageContent sont des intents privilégiés : à activer dans le Developer Portal.
  // MessageContent sert uniquement à lire les messages des tickets pour le transcript.
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.MessageContent],
});

let jobs: Cron[] = [];

client.once(Events.ClientReady, async (c) => {
  logger.info(`Connecté en tant que ${c.user.tag}.`);
  const guild = c.guilds.cache.get(env.GUILD_ID);
  if (!guild) {
    const invite = c.generateInvite({ scopes: [OAuth2Scopes.Bot, OAuth2Scopes.ApplicationsCommands], permissions: BOT_PERMISSIONS });
    logger.error(`Le bot n’est pas sur le serveur ${env.GUILD_ID}. Lien d’invitation : ${invite}`);
    return;
  }
  // Commandes enregistrées sur le serveur uniquement (disponibles immédiatement).
  await guild.commands.set(commands.map((cmd) => cmd.data.toJSON()));
  logger.info(`${commands.length} commandes slash enregistrées sur « ${guild.name} ».`);
  // Met tous les membres en cache pour suivre de façon fiable les changements de rôles.
  await guild.members.fetch();
  // Rattrape les départs et retraits de rôle survenus pendant l’arrêt du bot.
  await pruneServiceDirectors(guild);
  startPresence(c);
  jobs = startAbsenceScheduler(c);
});

client.on(Events.InteractionCreate, (interaction) => void handleInteraction(interaction));
client.on(Events.GuildMemberAdd, (member) => void onMemberJoin(member).catch((err) => logger.error('guildMemberAdd', err)));
client.on(Events.GuildMemberRemove, (member) => void onMemberLeave(member).catch((err) => logger.error('guildMemberRemove', err)));
client.on(Events.GuildMemberUpdate, (oldM, newM) => void onMemberUpdate(oldM, newM).catch((err) => logger.error('guildMemberUpdate', err)));
// Effectif EMS affiché dans le statut du bot.
client.on(Events.GuildMemberRemove, () => schedulePresenceUpdate(client));
client.on(Events.GuildMemberUpdate, () => schedulePresenceUpdate(client));
client.on(Events.ChannelDelete, (channel) => void onChannelDelete(channel).catch((err) => logger.error('channelDelete', err)));
client.on(Events.Error, (err) => logger.error('Erreur du client Discord', err));
client.on(Events.Warn, (msg) => logger.warn(msg));

process.on('unhandledRejection', (err) => logger.error('Promesse rejetée non gérée', err));

async function shutdown(signal: string) {
  logger.info(`${signal} reçu, arrêt du bot…`);
  for (const job of jobs) job.stop();
  await client.destroy();
  await closeDatabase();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await initDatabase();
await loadSettings();
await loadGrades();
try {
  await client.login(env.DISCORD_TOKEN);
} catch (err) {
  const { code, message = '' } = err as { code?: string | number; message?: string };
  let fatal = true;
  if (code === 'TokenInvalid' || /invalid token|authentication failed/i.test(message)) {
    logger.error('Token Discord invalide : vérifie DISCORD_TOKEN dans le fichier .env.');
  } else if (code === 'DisallowedIntents' || code === 4014 || /disallowed intents/i.test(message)) {
    logger.error('Intent privilégié non activé : Developer Portal > Bot > Privileged Gateway Intents > SERVER MEMBERS INTENT et MESSAGE CONTENT INTENT.');
  } else {
    fatal = false;
    logger.error('Connexion à Discord impossible', err);
  }
  await closeDatabase();
  // Erreur de configuration : on attend avant de quitter pour ne pas épuiser
  // le quota quotidien de connexions Discord à cause des redémarrages automatiques.
  if (fatal) {
    logger.error('Nouvel essai dans 60 secondes (corrige la configuration, le bot redémarrera tout seul).');
    await new Promise((r) => setTimeout(r, 60_000));
  }
  process.exit(1);
}
