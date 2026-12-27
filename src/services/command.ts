/**
 * /service — membres des services externes (LSPD, PBPD…), déclarés par les administrateurs avec /config service.
 * Direction (tous les services) et directeurs de service (le leur uniquement) :
 *   /service attribuer membre service directeur? motif? : faire entrer un membre dans le service
 *   /service retirer   membre service motif?            : l'en faire sortir
 *   /service membres   service                          : directeurs et membres du service
 *   /service liste                                      : services que l'on peut gérer
 *
 * L'option « directeur » (direction uniquement) nomme ou retire un directeur, y compris pour un membre déjà
 * dans le service. C'est un statut du bot, pas un rôle Discord. Un directeur ne peut pas exclure un directeur.
 * Un service n'est pas un grade : ni rôle EMS, ni dossier. Le tag du pseudo (« [LSPD] Prénom Nom ») suit le rôle
 * automatiquement (verification/events.ts) ; un grade EMS garde la priorité.
 */
import {
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildMember,
  type SlashCommandStringOption,
} from 'discord.js';
import { canManageService, guildServices, isServiceDirector, setServiceDirector, type Service } from '../config/services.js';
import type { Command } from '../core/types.js';
import { changeRoleById, isDirection } from '../lib/members.js';
import { LogColor, sendLog } from '../logs/index.js';
import { getFiche } from '../verification/fiches.js';
import { forbiddenPermission } from './config.js';

const serviceOption = (o: SlashCommandStringOption) =>
  o.setName('service').setDescription('Service concerné').setRequired(true).setAutocomplete(true);
const reasonOption = (o: SlashCommandStringOption) => o.setName('motif').setDescription('Motif (inscrit dans les logs)').setMaxLength(300);

export const serviceCommand: Command = {
  data: new SlashCommandBuilder()
    .setName('service')
    .setDescription('Services externes (LSPD, PBPD…) : gérer les membres (direction et directeurs de service)')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) =>
      s
        .setName('attribuer')
        .setDescription('Faire entrer un membre dans un service, ou changer son statut de directeur')
        .addUserOption((o) => o.setName('membre').setDescription('Membre').setRequired(true))
        .addStringOption(serviceOption)
        .addBooleanOption((o) => o.setName('directeur').setDescription('Directeur du service ? Il gère les membres de son service (direction uniquement)'))
        .addStringOption(reasonOption),
    )
    .addSubcommand((s) =>
      s
        .setName('retirer')
        .setDescription('Faire sortir un membre d’un service')
        .addUserOption((o) => o.setName('membre').setDescription('Membre').setRequired(true))
        .addStringOption(serviceOption)
        .addStringOption(reasonOption),
    )
    .addSubcommand((s) => s.setName('membres').setDescription('Directeurs et membres d’un service').addStringOption(serviceOption))
    .addSubcommand((s) => s.setName('liste').setDescription('Services que tu peux gérer')),

  async autocomplete(interaction) {
    if (!interaction.inCachedGuild()) return interaction.respond([]);
    const query = interaction.options.getFocused().toLowerCase();
    await interaction.respond(
      guildServices(interaction.guild)
        .filter((s) => canManageService(interaction.member, s) && s.role.name.toLowerCase().includes(query))
        .slice(0, 25)
        .map((s) => ({ name: s.role.name, value: s.role.id })),
    );
  },

  async execute(interaction) {
    if (!interaction.inCachedGuild()) return;
    const services = guildServices(interaction.guild).filter((s) => canManageService(interaction.member, s));
    if (!services.length && !isDirection(interaction.member)) {
      await answer(interaction, '⛔ Cette commande est réservée à la direction et aux directeurs de service.');
      return;
    }
    const sub = interaction.options.getSubcommand();
    if (sub === 'liste') {
      const lines = services.map((s) => `• ${s.role} · salon : <#${s.channelId}>`);
      await answer(interaction, lines.join('\n') || 'ℹ️ Aucun service déclaré : un administrateur peut en ajouter avec `/config service ajouter`.');
      return;
    }
    // La valeur peut être tapée à la main : seuls les services que l'auteur peut gérer sont acceptés.
    const id = interaction.options.getString('service', true);
    const service = services.find((s) => s.role.id === id);
    if (!service) {
      await answer(interaction, '❌ Service inconnu, ou que tu ne peux pas gérer : choisis-le dans la liste proposée.');
      return;
    }
    if (sub === 'membres') return listMembers(interaction, service);

    const target = interaction.options.getMember('membre');
    if (!target || target.user.bot) {
      await answer(interaction, target ? '❌ On ne gère pas les services d’un bot.' : '❌ Ce membre n’est pas sur le serveur.');
      return;
    }
    return sub === 'attribuer' ? assign(interaction, service, target) : remove(interaction, service, target);
  },
};

async function answer(interaction: ChatInputCommandInteraction<'cached'>, content: string) {
  await interaction.reply({ content: content.slice(0, 2000), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
}

async function listMembers(interaction: ChatInputCommandInteraction<'cached'>, { role }: Service) {
  const rank = (m: GuildMember) => (isServiceDirector(m, role.id) ? 0 : 1);
  const members = [...role.members.values()].sort((a, b) => rank(a) - rank(b) || a.displayName.localeCompare(b.displayName, 'fr'));
  const lines = members.slice(0, 50).map((m) => `• ${m}${rank(m) === 0 ? ' — **directeur**' : ''}`);
  if (members.length > lines.length) lines.push(`… et ${members.length - lines.length} de plus.`);
  await answer(interaction, `**${role.name}** — ${members.length} membre(s)\n${lines.join('\n')}`);
}

async function assign(interaction: ChatInputCommandInteraction<'cached'>, { role }: Service, target: GuildMember) {
  /** null = option non renseignée : le statut actuel ne change pas. */
  const director = interaction.options.getBoolean('directeur');
  if (director !== null && !isDirection(interaction.member)) {
    return answer(interaction, '⛔ Seule la direction peut nommer ou retirer un directeur : relance la commande sans l’option `directeur`.');
  }
  // Le rôle a pu recevoir cette permission après avoir été déclaré.
  const perm = forbiddenPermission(role);
  if (perm) return answer(interaction, `❌ ${role} a la permission « ${perm} » : il ne peut pas être attribué comme service.`);

  const joining = !target.roles.cache.has(role.id);
  if (!joining && (director === null || director === isServiceDirector(target, role.id))) {
    return answer(interaction, `ℹ️ ${target} est déjà dans ${role}${isServiceDirector(target, role.id) ? ', comme directeur' : ''}.`);
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (joining) {
    const error = await changeRoleById(target, role.id, 'add', auditReason(interaction, 'Service attribué'));
    if (error) {
      await interaction.editReply(`❌ ${error}`);
      return;
    }
  }
  await setServiceDirector(role.id, target.id, director === true, interaction.user.id);
  const title = joining ? `Service attribué${director ? ' (directeur)' : ''}` : director ? 'Directeur de service nommé' : 'Directeur de service retiré';
  const note = joining && !(await getFiche(target.id)) ? '\nℹ️ Pas encore de fiche RP : le tag sera ajouté à son pseudo quand il l’aura créée.' : '';
  await done(interaction, title, role.name, target, joining || director === true, note);
}

async function remove(interaction: ChatInputCommandInteraction<'cached'>, { role }: Service, target: GuildMember) {
  if (!target.roles.cache.has(role.id)) return answer(interaction, `ℹ️ ${target} n’est pas dans ${role}.`);
  const wasDirector = isServiceDirector(target, role.id);
  if (wasDirector && !isDirection(interaction.member)) {
    return answer(interaction, `⛔ ${target} est directeur du service : seule la direction peut l’en retirer.`);
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const error = await changeRoleById(target, role.id, 'remove', auditReason(interaction, 'Service retiré'));
  if (error) {
    await interaction.editReply(`❌ ${error}`);
    return;
  }
  await setServiceDirector(role.id, target.id, false, interaction.user.id);
  await done(interaction, `Service retiré${wasDirector ? ' (était directeur)' : ''}`, role.name, target, false);
}

const getReason = (interaction: ChatInputCommandInteraction<'cached'>) => interaction.options.getString('motif')?.trim() || null;

function auditReason(interaction: ChatInputCommandInteraction<'cached'>, title: string): string {
  const reason = getReason(interaction);
  return `${title} par ${interaction.user.tag}${reason ? ` — ${reason}` : ''}`;
}

/** Confirmation à l'auteur + logs. */
async function done(interaction: ChatInputCommandInteraction<'cached'>, title: string, service: string, target: GuildMember, positive: boolean, note = '') {
  const reason = getReason(interaction);
  await interaction.editReply({ content: `✅ ${title} : ${target} · **${service}**${note}`, allowedMentions: { parse: [] } });
  await sendLog(interaction.guild, {
    title: `🚓 ${title}`,
    color: positive ? LogColor.info : LogColor.warning,
    target: target.user,
    actor: interaction.user,
    fields: [{ name: 'Service', value: service, inline: true }, ...(reason ? [{ name: 'Motif', value: reason }] : [])],
  });
}
