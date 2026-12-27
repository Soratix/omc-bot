/**
 * /config — réservé aux administrateurs du serveur (permission Administrateur).
 * La commande est aussi masquée dans Discord pour les autres membres.
 *   /config grade ajouter : déclarer un rôle comme grade (préfixe du pseudo, accès direction)
 *   /config grade retirer : ne plus traiter un rôle comme grade
 *   /config service       : déclarer ou retirer un service externe (LSPD, PBPD…), attribuable avec /service
 *   /config role          : associer un rôle technique (Citoyen, Non vérifié, Absent)
 *   /config salon         : associer un salon à une fonction (#vérification, #absences, logs, staff)
 *   /config voir          : afficher la configuration et les problèmes détectés
 *   /config publier       : (re)publier un message fixe avec ses boutons
 */
import {
  ChannelType,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Guild,
  type Role,
  type MessageCreateOptions,
} from 'discord.js';
import { absencesPanel } from '../absences/panel.js';
import { publishPanel } from '../core/panels.js';
import { gestionPanel } from '../dossiers/gestion.js';
import { ticketsPanel } from '../tickets/panel.js';
import type { Command } from '../core/types.js';
import { missingBotPerms } from '../lib/channels.js';
import { isAdmin } from '../lib/members.js';
import { MAX_SERVICE_TAG_LENGTH } from '../lib/names.js';
import { LogColor, sendLog } from '../logs/index.js';
import { verificationPanel } from '../verification/panel.js';
import { MAX_PREFIX_LENGTH, allGrades, gradeRoleIds, removeGrade, upsertGrade } from './grades.js';
import { AUTO_TRIGGERS, CHANNEL_KEYS, CHANNEL_KINDS, ROLE_KEYS, autoRoleSettingKey, channelSettingKey, roleSettingKey } from './keys.js';
import { autoRoleIds, channelId, deleteSetting, roleId, setSetting } from './settings.js';
import { guildServices, isServiceRole, serviceTag } from './services.js';
import { addService, delService } from '../services/config.js';

type PanelPayload = Pick<MessageCreateOptions, 'embeds' | 'components'>;
const PANELS: Record<string, { label: string; channelKey: string; build: (guild: Guild) => PanelPayload | Promise<PanelPayload> }> = {
  verification: { label: 'Vérification (Créer ma fiche)', channelKey: 'verification', build: verificationPanel },
  absences: { label: 'Absences (Déclarer une absence)', channelKey: 'absences', build: absencesPanel },
  gestion: { label: 'Gestion (Avertissement / Sanction)', channelKey: 'gestion', build: gestionPanel },
  tickets: { label: 'Tickets (menu d’ouverture)', channelKey: 'tickets', build: ticketsPanel },
};

const choices = (rec: Record<string, string>) => Object.entries(rec).map(([value, name]) => ({ name, value }));

export const configCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('Configuration du bot (direction)')
    .setContexts(InteractionContextType.Guild)
    // Masquée pour les membres sans la permission Administrateur (contrôle aussi fait côté bot).
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommandGroup((g) =>
      g
        .setName('grade')
        .setDescription('Grades de l’hôpital (préfixe du pseudo)')
        .addSubcommand((s) =>
          s
            .setName('ajouter')
            .setDescription('Déclarer un rôle comme grade (ou modifier son préfixe)')
            .addRoleOption((o) => o.setName('role').setDescription('Rôle du grade').setRequired(true))
            .addStringOption((o) =>
              o
                .setName('prefixe')
                .setDescription(`Préfixe du pseudo, ${MAX_PREFIX_LENGTH} caractères max (ex. [Dir.])`)
                .setRequired(true)
                .setMaxLength(MAX_PREFIX_LENGTH),
            )
            .addBooleanOption((o) =>
              o.setName('direction').setDescription('Ce grade a-t-il accès aux commandes de direction ? (non par défaut)'),
            ),
        )
        .addSubcommand((s) =>
          s
            .setName('retirer')
            .setDescription('Ne plus traiter ce rôle comme un grade')
            .addRoleOption((o) => o.setName('role').setDescription('Rôle du grade').setRequired(true)),
        ),
    )
    .addSubcommandGroup((g) =>
      g
        .setName('auto')
        .setDescription('Rôles supplémentaires donnés automatiquement')
        .addSubcommand((s) =>
          s
            .setName('ajouter')
            .setDescription('Donner automatiquement un rôle (arrivée, EMS ou Direction)')
            .addStringOption((o) =>
              o
                .setName('declencheur')
                .setDescription('Quand donner ce rôle')
                .setRequired(true)
                .addChoices(...choices(AUTO_TRIGGERS)),
            )
            .addRoleOption((o) => o.setName('role').setDescription('Rôle à donner').setRequired(true)),
        )
        .addSubcommand((s) =>
          s
            .setName('retirer')
            .setDescription('Ne plus donner ce rôle automatiquement')
            .addRoleOption((o) => o.setName('role').setDescription('Rôle').setRequired(true)),
        ),
    )
    .addSubcommandGroup((g) =>
      g
        .setName('service')
        .setDescription('Services externes (LSPD, PBPD…) attribuables avec /service')
        .addSubcommand((s) =>
          s
            .setName('ajouter')
            .setDescription('Déclarer un rôle comme service externe et créer son salon privé (ou changer son tag)')
            .addRoleOption((o) => o.setName('role').setDescription('Rôle du service (ex. LSPD)').setRequired(true))
            .addStringOption((o) =>
              o
                .setName('tag')
                .setDescription(`Tag du pseudo, ${MAX_SERVICE_TAG_LENGTH} caractères max, sans crochets (défaut : début du nom du rôle)`)
                .setMaxLength(MAX_SERVICE_TAG_LENGTH),
            ),
        )
        .addSubcommand((s) =>
          s
            .setName('retirer')
            .setDescription('Ne plus traiter ce rôle comme un service externe')
            .addRoleOption((o) => o.setName('role').setDescription('Rôle du service').setRequired(true)),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('role')
        .setDescription('Associer un rôle du serveur à un rôle technique du bot')
        .addStringOption((o) => o.setName('cle').setDescription('Rôle du bot').setRequired(true).addChoices(...choices(ROLE_KEYS)))
        .addRoleOption((o) => o.setName('role').setDescription('Rôle Discord correspondant').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('salon')
        .setDescription('Associer un salon à une fonction du bot')
        .addStringOption((o) => o.setName('cle').setDescription('Fonction').setRequired(true).addChoices(...choices(CHANNEL_KEYS)))
        .addChannelOption((o) =>
          o
            .setName('salon')
            .setDescription('Salon textuel (forum pour les dossiers, catégorie pour tickets et services)')
            .setRequired(true)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildForum, ChannelType.GuildCategory),
        ),
    )
    .addSubcommand((s) => s.setName('voir').setDescription('Afficher la configuration actuelle et les problèmes détectés'))
    .addSubcommand((s) =>
      s
        .setName('publier')
        .setDescription('Publier (ou mettre à jour) un message fixe avec ses boutons')
        .addStringOption((o) =>
          o
            .setName('panneau')
            .setDescription('Message à publier')
            .setRequired(true)
            .addChoices(...Object.entries(PANELS).map(([value, p]) => ({ name: p.label, value }))),
        ),
    ),

  async execute(interaction) {
    if (!interaction.inCachedGuild()) return;
    if (!isAdmin(interaction.member)) {
      await interaction.reply({ content: '⛔ Cette commande est réservée aux administrateurs du serveur.', flags: MessageFlags.Ephemeral });
      return;
    }
    const group = interaction.options.getSubcommandGroup();
    const sub = interaction.options.getSubcommand();
    if (group === 'grade') return sub === 'ajouter' ? addGrade(interaction) : delGrade(interaction);
    if (group === 'auto') return sub === 'ajouter' ? addAutoRole(interaction) : delAutoRole(interaction);
    if (group === 'service') return sub === 'ajouter' ? addService(interaction) : delService(interaction);
    if (sub === 'role') return setRole(interaction);
    if (sub === 'salon') return setChannel(interaction);
    if (sub === 'voir') return show(interaction);
    if (sub === 'publier') return publish(interaction);
  },
};

function roleAboveBotWarning(guild: Guild, roleIdToCheck: string, action: string): string {
  const me = guild.members.me;
  const role = guild.roles.cache.get(roleIdToCheck);
  return me && role && role.comparePositionTo(me.roles.highest) >= 0
    ? `\n⚠️ Ce rôle est au-dessus du rôle du bot : le bot ne pourra pas ${action}. Monte le rôle du bot dans la liste des rôles.`
    : '';
}

async function addGrade(interaction: ChatInputCommandInteraction<'cached'>) {
  const role = interaction.options.getRole('role', true);
  const prefix = interaction.options.getString('prefixe', true).trim();
  const direction = interaction.options.getBoolean('direction') ?? false;
  if (role.managed || role.id === interaction.guild.id) {
    await interaction.reply({ content: '❌ Ce rôle ne peut pas être un grade (rôle d’intégration ou @everyone).', flags: MessageFlags.Ephemeral });
    return;
  }
  if (!prefix || prefix.length > MAX_PREFIX_LENGTH) {
    await interaction.reply({ content: `❌ Le préfixe doit faire entre 1 et ${MAX_PREFIX_LENGTH} caractères.`, flags: MessageFlags.Ephemeral });
    return;
  }
  if (await refuseService(interaction, role)) return;
  await upsertGrade(role.id, prefix, direction);
  await interaction.reply({
    content:
      `✅ Grade ${role} → préfixe **${prefix}**${direction ? ' · accès direction' : ''}` +
      roleAboveBotWarning(interaction.guild, role.id, 'renommer les membres qui ont ce grade') +
      '\nPour appliquer le préfixe (et les rôles EMS / Direction) aux membres qui ont déjà ce rôle : `/fiche resynchroniser`.',
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
  await sendLog(interaction.guild, {
    title: '⚙️ Grade configuré',
    description: `${role} → préfixe **${prefix}**${direction ? ' · accès direction' : ''}`,
    color: LogColor.neutral,
    actor: interaction.user,
  });
}

async function delGrade(interaction: ChatInputCommandInteraction<'cached'>) {
  const role = interaction.options.getRole('role', true);
  const removed = await removeGrade(role.id);
  await interaction.reply({
    content: removed ? `✅ ${role} n’est plus un grade.` : `ℹ️ ${role} n’était pas un grade.`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
  if (removed) {
    await sendLog(interaction.guild, { title: '⚙️ Grade retiré', description: `${role}`, color: LogColor.neutral, actor: interaction.user });
  }
}

async function addAutoRole(interaction: ChatInputCommandInteraction<'cached'>) {
  const trigger = interaction.options.getString('declencheur', true);
  const role = interaction.options.getRole('role', true);
  if (role.managed || role.id === interaction.guild.id || gradeRoleIds().includes(role.id)) {
    await interaction.reply({ content: '❌ Ce rôle ne peut pas être automatique (rôle d’intégration, @everyone ou grade).', flags: MessageFlags.Ephemeral });
    return;
  }
  if (await refuseService(interaction, role)) return;
  await setSetting(autoRoleSettingKey(trigger, role.id), '1', interaction.user.id);
  await interaction.reply({
    content:
      `✅ ${role} sera donné automatiquement : **${AUTO_TRIGGERS[trigger]}**.` +
      roleAboveBotWarning(interaction.guild, role.id, 'attribuer ce rôle') +
      (trigger === 'arrivee' ? '' : '\nPour l’appliquer aux membres actuels : `/fiche resynchroniser`.'),
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
  await sendLog(interaction.guild, { title: '⚙️ Rôle automatique ajouté', description: `${role} → ${AUTO_TRIGGERS[trigger]}`, color: LogColor.neutral, actor: interaction.user });
}

async function delAutoRole(interaction: ChatInputCommandInteraction<'cached'>) {
  const role = interaction.options.getRole('role', true);
  let removed = 0;
  for (const t of Object.keys(AUTO_TRIGGERS)) {
    if (autoRoleIds(t).includes(role.id)) {
      await deleteSetting(autoRoleSettingKey(t, role.id));
      removed++;
    }
  }
  await interaction.reply({
    content: removed ? `✅ ${role} n’est plus donné automatiquement (les membres qui l’ont le gardent).` : `ℹ️ ${role} n’était pas un rôle automatique.`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
  if (removed) await sendLog(interaction.guild, { title: '⚙️ Rôle automatique retiré', description: `${role}`, color: LogColor.neutral, actor: interaction.user });
}

/** Un rôle de service ne peut pas être aussi un grade, un rôle technique ou automatique. Répond et renvoie true en cas de refus. */
async function refuseService(interaction: ChatInputCommandInteraction<'cached'>, role: Role): Promise<boolean> {
  if (!isServiceRole(role.id)) return false;
  await interaction.reply({
    content: `❌ ${role} est utilisé par un service externe : retire d’abord le service avec \`/config service retirer\`.`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
  return true;
}

async function setRole(interaction: ChatInputCommandInteraction<'cached'>) {
  const key = interaction.options.getString('cle', true);
  const role = interaction.options.getRole('role', true);
  if (role.managed || role.id === interaction.guild.id) {
    await interaction.reply({ content: '❌ Ce rôle ne peut pas être utilisé (rôle géré par une intégration ou @everyone).', flags: MessageFlags.Ephemeral });
    return;
  }
  if ((key === 'personnel' || key === 'direction') && gradeRoleIds().includes(role.id)) {
    await interaction.reply({
      content: `❌ ${role} est déclaré comme grade : retire-le d’abord avec \`/config grade retirer\`.`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
    return;
  }
  if (await refuseService(interaction, role)) return;
  await setSetting(roleSettingKey(key), role.id, interaction.user.id);
  await interaction.reply({
    content: `✅ ${ROLE_KEYS[key]} → ${role}${roleAboveBotWarning(interaction.guild, role.id, 'attribuer ce rôle')}`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
  await sendLog(interaction.guild, {
    title: '⚙️ Configuration modifiée',
    description: `Rôle **${ROLE_KEYS[key]}** → ${role}`,
    color: LogColor.neutral,
    actor: interaction.user,
  });
}

async function setChannel(interaction: ChatInputCommandInteraction<'cached'>) {
  const key = interaction.options.getString('cle', true);
  const channel = interaction.options.getChannel('salon', true, [ChannelType.GuildText, ChannelType.GuildForum, ChannelType.GuildCategory]);
  const kind = CHANNEL_KINDS[key];
  const expected = kind === 'forum' ? ChannelType.GuildForum : kind === 'categorie' ? ChannelType.GuildCategory : ChannelType.GuildText;
  const wantsForum = kind === 'forum';
  if (channel.type !== expected) {
    await interaction.reply({
      content: `❌ Ce réglage attend ${kind === 'forum' ? 'un **salon forum**' : kind === 'categorie' ? 'une **catégorie**' : 'un **salon textuel**'}.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  await setSetting(channelSettingKey(key), channel.id, interaction.user.id);
  const me = interaction.guild.members.me;
  const perms = me ? channel.permissionsFor(me) : null;
  const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ReadMessageHistory];
  if (wantsForum) needed.push(PermissionFlagsBits.SendMessagesInThreads, PermissionFlagsBits.ManageThreads);
  if (kind === 'categorie') needed.push(PermissionFlagsBits.ManageChannels, PermissionFlagsBits.AttachFiles);
  const warning =
    perms && !perms.has(needed)
      ? `\n⚠️ Le bot n’a pas toutes les permissions dans ce salon (voir, écrire, intégrer des liens, lire l’historique${wantsForum ? ', écrire dans les fils, gérer les fils' : ''}).`
      : '';
  await interaction.reply({ content: `✅ ${CHANNEL_KEYS[key]} → ${channel}${warning}`, flags: MessageFlags.Ephemeral });
  await sendLog(interaction.guild, {
    title: '⚙️ Configuration modifiée',
    description: `Salon **${CHANNEL_KEYS[key]}** → ${channel}`,
    color: LogColor.neutral,
    actor: interaction.user,
  });
}

async function show(interaction: ChatInputCommandInteraction<'cached'>) {
  const guild = interaction.guild;
  const problems = diagnose(guild);
  const gradeLines = allGrades()
    .map((g) => ({ g, role: guild.roles.cache.get(g.roleId) }))
    .sort((a, b) => (b.role?.position ?? -1) - (a.role?.position ?? -1))
    .map(({ g, role }) => `${role ? `<@&${g.roleId}>` : '⚠️ rôle supprimé'} → **${g.prefix}**${g.direction ? ' · 👑 direction' : ''}`);
  const roles = Object.entries(ROLE_KEYS)
    .map(([k, label]) => {
      const id = roleId(k);
      return `**${label}** : ${id ? (guild.roles.cache.has(id) ? `<@&${id}>` : '⚠️ rôle supprimé') : '— non configuré'}`;
    })
    .join('\n');
  const channels = Object.entries(CHANNEL_KEYS)
    .map(([k, label]) => {
      const id = channelId(k);
      return `**${label}** : ${id ? (guild.channels.cache.has(id) ? `<#${id}>` : '⚠️ salon supprimé') : '— non configuré'}`;
    })
    .join('\n');
  const embed = new EmbedBuilder()
    .setTitle('⚙️ Configuration du bot')
    .setColor(problems.length ? LogColor.warning : LogColor.success)
    .addFields(
      { name: 'Grades (du plus haut au plus bas)', value: (gradeLines.join('\n') || '— aucun grade (`/config grade ajouter`)').slice(0, 1024) },
      { name: 'Rôles', value: roles },
      {
        name: 'Rôles automatiques',
        value:
          Object.entries(AUTO_TRIGGERS)
            .map(([t, label]) => `**${label}** : ${autoRoleIds(t).map((id) => (guild.roles.cache.has(id) ? `<@&${id}>` : `⚠️ ${id} (supprimé)`)).join(', ') || '—'}`)
            .join('\n'),
      },
      {
        name: 'Services externes',
        value: (
          guildServices(guild)
            .map((s) => `${s.role} → **${serviceTag(s.role) ?? 'sans tag'}** · salon : <#${s.channelId}>`)
            .join('\n') || '— aucun (`/config service ajouter`)'
        ).slice(0, 1024),
      },
      { name: 'Salons', value: channels },
      { name: problems.length ? 'Problèmes détectés' : 'Vérifications', value: problems.length ? problems.join('\n').slice(0, 1024) : '✅ Aucun problème détecté.' },
    );
  await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
}

/** Liste les problèmes de configuration (rôles manquants, hiérarchie, permissions). */
export function diagnose(guild: Guild): string[] {
  const out: string[] = [];
  const me = guild.members.me;
  if (!me) return ['Le bot n’est pas encore prêt.'];
  if (!me.permissions.has(PermissionFlagsBits.ManageNicknames)) out.push('❌ Permission « Gérer les pseudos » manquante.');
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) out.push('❌ Permission « Gérer les rôles » manquante.');
  if (!allGrades().length) out.push('⚠️ Aucun grade configuré.');
  for (const g of allGrades()) {
    const role = guild.roles.cache.get(g.roleId);
    if (!role) out.push(`❌ Un grade pointe vers un rôle supprimé (préfixe ${g.prefix}) : \`/config grade retirer\`.`);
    else if (role.comparePositionTo(me.roles.highest) >= 0) out.push(`❌ Le grade ${role} est au-dessus du rôle du bot : ses membres ne pourront pas être renommés.`);
  }
  for (const [k, label] of Object.entries(ROLE_KEYS)) {
    const id = roleId(k);
    const role = id ? guild.roles.cache.get(id) : undefined;
    if (!id) out.push(`⚠️ Rôle **${label}** non configuré.`);
    else if (!role) out.push(`❌ Le rôle configuré pour **${label}** n’existe plus.`);
    else if (role.comparePositionTo(me.roles.highest) >= 0) out.push(`❌ Le rôle ${role} est au-dessus du rôle du bot.`);
  }
  for (const t of Object.keys(AUTO_TRIGGERS)) {
    for (const id of autoRoleIds(t)) {
      const role = guild.roles.cache.get(id);
      if (!role) out.push(`❌ Rôle automatique ${id} supprimé : \`/config auto retirer\`.`);
      else if (role.comparePositionTo(me.roles.highest) >= 0) out.push(`❌ Le rôle automatique ${role} est au-dessus du rôle du bot.`);
    }
  }
  // Un service dont le rôle a été supprimé du serveur est ignoré : il n'est plus proposé nulle part.
  for (const s of guildServices(guild)) {
    if (s.role.comparePositionTo(me.roles.highest) >= 0) out.push(`❌ Le rôle de service ${s.role} est au-dessus du rôle du bot.`);
    if (!guild.channels.cache.has(s.channelId)) out.push(`❌ Service ${s.role} : salon supprimé, relance \`/config service ajouter\` pour le recréer.`);
  }
  for (const [k, label] of Object.entries(CHANNEL_KEYS)) {
    const id = channelId(k);
    if (!id) {
      out.push(`⚠️ Salon **${label}** non configuré.`);
      continue;
    }
    const channel = guild.channels.cache.get(id);
    if (!channel) continue;
    const missing = missingBotPerms(channel);
    if (missing.length) out.push(`❌ ${channel} : il manque au bot ${missing.join(', ')}.`);
  }
  return out;
}

async function publish(interaction: ChatInputCommandInteraction<'cached'>) {
  const key = interaction.options.getString('panneau', true);
  const panel = PANELS[key];
  if (!panel) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const result = await publishPanel(interaction.guild, key, panel.channelKey, await panel.build(interaction.guild), interaction.user.id);
  if (!result.ok) {
    await interaction.editReply(`❌ ${result.error}`);
    return;
  }
  await interaction.editReply(`✅ Message ${result.created ? 'publié' : 'mis à jour'} : ${result.url}`);
  await sendLog(interaction.guild, {
    title: '📌 Message fixe publié',
    description: `${panel.label} — ${result.url}`,
    color: LogColor.neutral,
    actor: interaction.user,
  });
}
