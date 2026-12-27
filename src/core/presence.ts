/**
 * Statut du bot, affiché sous son pseudo : « 🩺 Effectif EMS : 12 ».
 * Effectif = membres (hors bots) ayant le rôle du personnel (EMS).
 */
import { ActivityType, type Client, type Guild } from 'discord.js';
import { roleId } from '../config/settings.js';
import { env } from '../env.js';

const DEBOUNCE_MS = 5_000;
const REFRESH_MS = 10 * 60_000;

/** Texte du statut, ou null si le rôle du personnel n'est pas configuré. */
export function staffStatus(guild: Guild): string | null {
  const role = guild.roles.cache.get(roleId('personnel') ?? '');
  return role ? `🩺 Effectif EMS : ${role.members.filter((m) => !m.user.bot).size}` : null;
}

let timer: NodeJS.Timeout | undefined;
let shown: string | null = null;

function apply(client: Client<true>, force: boolean): void {
  const guild = client.guilds.cache.get(env.GUILD_ID);
  if (!guild) return;
  const text = staffStatus(guild);
  if (text === shown && !force) return;
  client.user.setPresence({ activities: text ? [{ name: 'Effectif EMS', state: text, type: ActivityType.Custom }] : [] });
  shown = text;
}

/** À appeler quand un membre change : regroupe les changements rapprochés (Discord limite les mises à jour du statut). */
export function schedulePresenceUpdate(client: Client): void {
  if (!client.isReady() || timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    if (client.isReady()) apply(client, false);
  }, DEBOUNCE_MS);
  timer.unref();
}

/** Affiche le statut, puis le renvoie régulièrement (il peut être perdu après une reconnexion à Discord). */
export function startPresence(client: Client<true>): void {
  apply(client, true);
  setInterval(() => apply(client, true), REFRESH_MS).unref();
}
