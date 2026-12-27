/**
 * /config service ajouter | retirer — déclaration des services externes (administrateurs, contrôle fait par /config).
 * Ajouter un service crée son salon privé.
 */
import { ChannelType, MessageFlags, PermissionFlagsBits, type ChatInputCommandInteraction, type Guild, type Role } from 'discord.js';
import { gradeRoleIds } from '../config/grades.js';
import { AUTO_TRIGGERS, ROLE_KEYS } from '../config/keys.js';
import { isServiceRole, removeService, saveService, serviceChannelId, serviceTag, setServiceTag } from '../config/services.js';
import { autoRoleIds, channelId, roleId } from '../config/settings.js';
import { describeApiError } from '../lib/members.js';
import { MAX_SERVICE_TAG_LENGTH, isValidServiceTag } from '../lib/names.js';
import { LogColor, sendLog } from '../logs/index.js';

/** Permissions trop larges pour un rôle distribué par des membres extérieurs à la direction. */
const FORBIDDEN_PERMS: [bigint, string][] = [
  [PermissionFlagsBits.Administrator, 'Administrateur'],
  [PermissionFlagsBits.ManageGuild, 'Gérer le serveur'],
  [PermissionFlagsBits.ManageRoles, 'Gérer les rôles'],
  [PermissionFlagsBits.ManageChannels, 'Gérer les salons'],
];

/** Permission qui interdit de donner ce rôle comme service, ou null. */
export function forbiddenPermission(role: Role): string | null {
  // checkAdmin = false : on teste les permissions réellement cochées.
  return FORBIDDEN_PERMS.find(([p]) => role.permissions.has(p, false))?.[1] ?? null;
}

function whyNotServiceRole(guild: Guild, role: Role): string | null {
  if (role.managed || role.id === guild.id) return `${role} ne peut pas être utilisé (rôle d’intégration ou @everyone).`;
  const perm = forbiddenPermission(role);
  if (perm) return `${role} a la permission « ${perm} » : trop large pour un service.`;
  const usedByBot =
    gradeRoleIds().includes(role.id) ||
    Object.keys(ROLE_KEYS).some((k) => roleId(k) === role.id) ||
    Object.keys(AUTO_TRIGGERS).some((t) => autoRoleIds(t).includes(role.id));
  if (usedByBot) return `${role} est déjà utilisé par le bot (grade, rôle technique ou rôle automatique) : voir \`/config voir\`.`;
  const me = guild.members.me;
  if (!me || role.comparePositionTo(me.roles.highest) >= 0) return `${role} est au-dessus du rôle du bot : place-le plus bas dans la liste des rôles.`;
  return null;
}

export async function addService(interaction: ChatInputCommandInteraction<'cached'>) {
  const { guild } = interaction;
  const role = interaction.options.getRole('role', true);
  const categoryId = channelId('services_categorie');
  const directionId = roleId('direction');
  const existing = serviceChannelId(role.id);
  const tag = interaction.options.getString('tag')?.trim() || null;

  let problem = whyNotServiceRole(guild, role);
  if (tag && !isValidServiceTag(tag)) {
    problem ??= `Le tag doit faire ${MAX_SERVICE_TAG_LENGTH} caractères maximum, lettres et chiffres uniquement (les crochets sont ajoutés par le bot).`;
  }
  // Service déjà en place : la commande sert seulement à changer le tag.
  if (!problem && tag && existing && guild.channels.cache.has(existing)) {
    await setServiceTag(role.id, tag, interaction.user.id);
    await interaction.reply({
      content: `✅ Tag de ${role} : **${serviceTag(role)}**\nPour l’appliquer aux membres actuels : \`/fiche resynchroniser\`.`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
    await sendLog(guild, { title: '⚙️ Tag de service modifié', description: `${role} → **${serviceTag(role)}**`, color: LogColor.neutral, actor: interaction.user });
    return;
  }
  if (!directionId || !guild.roles.cache.has(directionId)) {
    problem ??= 'Le rôle Direction n’est pas configuré : `/config role cle:Direction role:@…` d’abord.';
  }
  if (!categoryId || !guild.channels.cache.has(categoryId)) {
    problem ??= 'La catégorie des services n’est pas configurée (ou a été supprimée) : `/config salon cle:Catégorie des salons de service salon:…` d’abord.';
  }
  // Relancer la commande ne recrée le salon que s'il a été supprimé.
  if (existing && guild.channels.cache.has(existing)) problem ??= `${role} est déjà un service, avec le salon <#${existing}>. Pour changer son tag, ajoute l’option \`tag\`.`;
  if (problem) {
    await interaction.reply({ content: `❌ ${problem}`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const access = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ReadMessageHistory,
    PermissionFlagsBits.AttachFiles,
    PermissionFlagsBits.EmbedLinks,
  ];
  let channel;
  try {
    channel = await guild.channels.create({
      name: role.name, // Discord le met en forme (minuscules, tirets)
      type: ChannelType.GuildText,
      parent: categoryId,
      topic: `Salon privé du service ${role.name}`,
      permissionOverwrites: [
        { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
        ...[role.id, directionId!, interaction.client.user.id].map((id) => ({ id, allow: access })),
      ],
      reason: `Service ${role.name} (par ${interaction.user.tag})`,
    });
  } catch (err) {
    await interaction.editReply(`❌ ${describeApiError(err, 'créer le salon du service')} Le service n’a pas été enregistré.`);
    return;
  }
  await saveService(role.id, channel.id, interaction.user.id);
  if (tag) await setServiceTag(role.id, tag, interaction.user.id);
  await interaction.editReply({
    content: [
      `✅ Service ${role} enregistré, salon créé : ${channel}`,
      `🔒 Seuls ${role} et <@&${directionId}> y ont accès (les administrateurs voient toujours tout).`,
      'Pour nommer un directeur : `/service attribuer membre:@… service:… directeur:True`.',
      `Tag des pseudos : **${serviceTag(role) ?? 'aucun'}**. Si des membres ont déjà ce rôle : \`/fiche resynchroniser\`.`,
    ].join('\n'),
    allowedMentions: { parse: [] },
  });
  await sendLog(guild, {
    title: '⚙️ Service externe ajouté',
    description: `${role} → **${serviceTag(role) ?? 'sans tag'}** · salon : ${channel}`,
    color: LogColor.neutral,
    actor: interaction.user,
  });
}

export async function delService(interaction: ChatInputCommandInteraction<'cached'>) {
  const role = interaction.options.getRole('role', true);
  const removed = isServiceRole(role.id);
  const channel = serviceChannelId(role.id);
  if (removed) await removeService(role.id);
  await interaction.reply({
    content: removed
      ? `✅ ${role} n’est plus un service externe et n’a plus de directeur. Les membres gardent le rôle, et <#${channel}> reste en place (supprime-le à la main si besoin). Pour enlever le tag des pseudos : \`/fiche resynchroniser\`.`
      : `ℹ️ ${role} n’était pas un service externe.`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
  if (removed) {
    await sendLog(interaction.guild, { title: '⚙️ Service externe retiré', description: `${role}`, color: LogColor.neutral, actor: interaction.user });
  }
}
