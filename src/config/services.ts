/**
 * Services externes (LSPD, PBPD…) déclarés avec /config service, stockés dans les paramètres.
 * Un service = un rôle Discord et un salon privé.
 * « Directeur » n'est pas un rôle Discord : c'est un statut enregistré ici, valable tant que le membre a le rôle du service.
 */
import type { Guild, GuildMember, Role } from 'discord.js';
import { isDirection } from '../lib/members.js';
import { defaultServiceTag } from '../lib/names.js';
import { SERVICE_DIRECTOR_PREFIX, SERVICE_PREFIX, serviceDirectorKey, serviceSettingKey, serviceTagKey } from './keys.js';
import { allSettings, deleteSetting, getSetting, setSetting } from './settings.js';

export interface Service {
  /** Rôle des membres du service. */
  role: Role;
  /** Salon réservé au service et à la direction. */
  channelId: string;
}

const keysWith = (prefix: string) => [...allSettings().keys()].filter((k) => k.startsWith(prefix));

export const isServiceRole = (roleId: string) => getSetting(serviceSettingKey(roleId)) !== undefined;
export const serviceChannelId = (roleId: string) => getSetting(serviceSettingKey(roleId));

export async function saveService(roleId: string, channelId: string, by: string): Promise<void> {
  await setSetting(serviceSettingKey(roleId), channelId, by);
}

/** Oublie le service et ses directeurs (les rôles et le salon Discord ne sont pas modifiés). */
export async function removeService(roleId: string): Promise<void> {
  await deleteSetting(serviceSettingKey(roleId));
  await deleteSetting(serviceTagKey(roleId));
  for (const key of keysWith(serviceDirectorKey(roleId, ''))) await deleteSetting(key);
}

/** Services dont le rôle existe encore sur le serveur, par ordre alphabétique. */
export function guildServices(guild: Guild): Service[] {
  return keysWith(SERVICE_PREFIX)
    .flatMap((key) => {
      const role = guild.roles.cache.get(key.slice(SERVICE_PREFIX.length));
      return role ? [{ role, channelId: getSetting(key)! }] : [];
    })
    .sort((a, b) => a.role.name.localeCompare(b.role.name, 'fr'));
}

export async function setServiceTag(roleId: string, tag: string, by: string): Promise<void> {
  await setSetting(serviceTagKey(roleId), tag, by);
}

/** Tag du service avec ses crochets (« [LSPD] ») : celui choisi dans /config service, sinon tiré du nom du rôle. */
export function serviceTag(role: Role): string | null {
  const tag = getSetting(serviceTagKey(role.id)) ?? defaultServiceTag(role.name);
  return tag ? `[${tag}]` : null;
}

/** Tag « [LSPD] » du membre : celui de son service dont le rôle est le plus haut, ou null. */
export function memberServiceTag(member: GuildMember): string | null {
  const [top] = guildServices(member.guild)
    .filter((s) => member.roles.cache.has(s.role.id))
    .sort((a, b) => b.role.position - a.role.position);
  return top ? serviceTag(top.role) : null;
}

/** Directeur = statut enregistré ET rôle du service toujours présent. */
export function isServiceDirector(member: GuildMember, roleId: string): boolean {
  return member.roles.cache.has(roleId) && getSetting(serviceDirectorKey(roleId, member.id)) !== undefined;
}

export async function setServiceDirector(roleId: string, userId: string, director: boolean, by: string): Promise<void> {
  const key = serviceDirectorKey(roleId, userId);
  if (director) await setSetting(key, '1', by);
  else if (getSetting(key) !== undefined) await deleteSetting(key);
}

/** La direction gère tous les services ; un directeur de service, seulement le sien. */
export function canManageService(member: GuildMember, service: Service): boolean {
  return isDirection(member) || isServiceDirector(member, service.role.id);
}

/**
 * Efface le statut de directeur des membres qui n'ont plus le rôle du service (retrait à la main, départ du serveur),
 * pour qu'ils ne le retrouvent pas en revenant dans le service. `userId` : limiter à ce membre.
 */
export async function pruneServiceDirectors(guild: Guild, userId?: string): Promise<void> {
  for (const key of keysWith(SERVICE_DIRECTOR_PREFIX)) {
    const [roleId = '', id = ''] = key.slice(SERVICE_DIRECTOR_PREFIX.length).split('_');
    if (userId && id !== userId) continue;
    if (!guild.members.cache.get(id)?.roles.cache.has(roleId)) await deleteSetting(key);
  }
}
