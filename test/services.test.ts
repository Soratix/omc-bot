import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Collection, PermissionFlagsBits, PermissionsBitField } from 'discord.js';

// Valeurs factices : aucune connexion n'est ouverte par ces tests.
process.env.DISCORD_TOKEN ??= 'test';
process.env.GUILD_ID ??= '1';
process.env.DATABASE_URL ??= 'postgres://test:test@127.0.0.1:1/test';
const { db } = await import('../src/db/index.ts');
const { allSettings } = await import('../src/config/settings.ts');
const { pruneServiceDirectors } = await import('../src/config/services.ts');
const { channelSettingKey, roleSettingKey, serviceDirectorKey, serviceSettingKey, serviceTagKey } = await import('../src/config/keys.ts');
const { serviceCommand } = await import('../src/services/command.ts');
const { addService, delService } = await import('../src/services/config.ts');
const { expectedNickname } = await import('../src/verification/fiches.ts');
const { defaultServiceTag } = await import('../src/lib/names.ts');
const { commands } = await import('../src/core/interactions.ts');

// Écriture des paramètres simulée : seul le cache mémoire est utilisé.
Object.assign(db, {
  insert: () => ({ values: () => ({ onConflictDoUpdate: async () => {} }) }),
  delete: () => ({ where: async () => {} }),
  select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }), // aucune fiche RP
});
const settings = allSettings() as Map<string, string>;

const role = (id: string, name: string, position: number, perms: bigint = 0n) => ({
  id,
  name,
  position,
  managed: false,
  permissions: new PermissionsBitField(perms),
  comparePositionTo: (o: { position: number }) => position - o.position,
  toString: () => `<@&${id}>`,
});
type FakeRole = ReturnType<typeof role>;
const LSPD = role('10', 'LSPD', 5);
const PBPD = role('11', 'PBPD', 6);
const EMS = role('12', 'EMS', 4);
const DIRECTION = role('30', 'Direction', 20);
const BOT = role('99', 'Bot', 50);
const byId = (roles: FakeRole[]) => new Collection(roles.map((r) => [r.id, r]));
const isDir = (r: FakeRole, userId: string) => settings.has(serviceDirectorKey(r.id, userId));

function setup() {
  settings.clear();
  settings.set(roleSettingKey('direction'), DIRECTION.id);
  settings.set(channelSettingKey('services_categorie'), '300');
  settings.set(serviceSettingKey(LSPD.id), '100');
  settings.set(serviceSettingKey(PBPD.id), '101');
  return {
    id: '1',
    roles: { cache: byId([LSPD, PBPD, EMS, DIRECTION, BOT]) },
    channels: { cache: new Collection<string, unknown>([['100', {}], ['101', {}], ['300', {}]]), create: async (_: unknown): Promise<unknown> => null },
    members: {
      cache: new Collection<string, unknown>(),
      me: { permissions: new PermissionsBitField(PermissionFlagsBits.ManageRoles), roles: { highest: BOT } },
    },
  };
}

interface Case {
  sub: string;
  service?: FakeRole;
  /** 'direction' (administrateur), 'directeur' (du LSPD) ou 'membre' (du LSPD). */
  by: 'direction' | 'directeur' | 'membre';
  has?: FakeRole[];
  targetIsDirector?: boolean;
  directeur?: boolean;
}

/** Lance /service avec de faux objets Discord. Auteur : id 1, cible : id 2. */
async function run({ sub, service = LSPD, by, has = [], targetIsDirector = false, directeur }: Case) {
  const guild = setup();
  if (by === 'directeur') settings.set(serviceDirectorKey(LSPD.id, '1'), '1');
  if (targetIsDirector) settings.set(serviceDirectorKey(LSPD.id, '2'), '1');
  const changes: string[] = [];
  const replies: string[] = [];
  const suggestions: string[] = [];
  const target = {
    id: '2',
    guild,
    user: { bot: false, tag: 'cible', id: '2' },
    roles: {
      cache: byId(has),
      add: async (r: FakeRole) => void changes.push(`+${r.name}`),
      remove: async (r: FakeRole) => void changes.push(`-${r.name}`),
    },
    toString: () => '<@2>',
  };
  const say = async (p: string | { content: string }) => void replies.push(typeof p === 'string' ? p : p.content);
  const interaction = {
    inCachedGuild: () => true,
    guild,
    user: { tag: 'auteur', id: '1' },
    member: {
      id: '1',
      permissions: new PermissionsBitField(by === 'direction' ? PermissionFlagsBits.Administrator : 0n),
      roles: { cache: byId(by === 'direction' ? [] : [LSPD]) },
    },
    options: {
      getSubcommand: () => sub,
      getMember: () => target,
      getString: (n: string) => (n === 'service' ? service.id : null),
      getBoolean: () => directeur ?? null,
      getFocused: () => '',
    },
    respond: async (c: { name: string }[]) => void suggestions.push(...c.map((x) => x.name)),
    reply: say,
    editReply: say,
    deferReply: async () => {},
  };
  await serviceCommand.autocomplete!(interaction as never);
  await serviceCommand.execute(interaction as never);
  return { changes, suggestions, reply: replies.join('\n'), director: isDir(LSPD, '2') };
}

test('direction : gère tous les services sans toucher aux autres rôles', async () => {
  const r = await run({ sub: 'attribuer', by: 'direction', has: [EMS, PBPD] });
  assert.deepEqual(r.changes, ['+LSPD']);
  assert.equal(r.director, false);
  assert.deepEqual(r.suggestions, ['LSPD', 'PBPD']);
  assert.deepEqual((await run({ sub: 'retirer', by: 'direction', has: [EMS, LSPD] })).changes, ['-LSPD']);
});

test('direction : option directeur, sans rôle Discord supplémentaire', async () => {
  const entree = await run({ sub: 'attribuer', by: 'direction', directeur: true });
  assert.deepEqual([entree.changes, entree.director], [['+LSPD'], true]);
  const promu = await run({ sub: 'attribuer', by: 'direction', directeur: true, has: [LSPD] });
  assert.deepEqual([promu.changes, promu.director], [[], true]);
  const retire = await run({ sub: 'attribuer', by: 'direction', directeur: false, has: [LSPD], targetIsDirector: true });
  assert.deepEqual([retire.changes, retire.director], [[], false]);
  const inchange = await run({ sub: 'attribuer', by: 'direction', has: [LSPD], targetIsDirector: true });
  assert.deepEqual([inchange.changes, inchange.director], [[], true]);
});

test('direction : exclure un directeur efface son statut', async () => {
  const r = await run({ sub: 'retirer', by: 'direction', has: [LSPD], targetIsDirector: true });
  assert.deepEqual([r.changes, r.director], [['-LSPD'], false]);
});

test('directeur de service : gère son service uniquement', async () => {
  const r = await run({ sub: 'attribuer', by: 'directeur' });
  assert.deepEqual(r.changes, ['+LSPD']);
  assert.deepEqual(r.suggestions, ['LSPD']);
  assert.deepEqual((await run({ sub: 'retirer', by: 'directeur', has: [LSPD] })).changes, ['-LSPD']);
  assert.deepEqual((await run({ sub: 'attribuer', by: 'directeur', service: PBPD })).changes, []);
  assert.deepEqual((await run({ sub: 'retirer', by: 'directeur', service: PBPD, has: [PBPD] })).changes, []);
});

test('directeur de service : ne peut ni nommer ni évincer un directeur', async () => {
  const nomme = await run({ sub: 'attribuer', by: 'directeur', directeur: true, has: [LSPD] });
  assert.equal(nomme.director, false);
  const entree = await run({ sub: 'attribuer', by: 'directeur', directeur: true });
  assert.deepEqual([entree.changes, entree.director], [[], false]);
  const destitue = await run({ sub: 'attribuer', by: 'directeur', directeur: false, has: [LSPD], targetIsDirector: true });
  assert.equal(destitue.director, true);
  const exclu = await run({ sub: 'retirer', by: 'directeur', has: [LSPD], targetIsDirector: true });
  assert.deepEqual([exclu.changes, exclu.director], [[], true]);
});

test('simple membre du service : aucun droit', async () => {
  const r = await run({ sub: 'attribuer', by: 'membre' });
  assert.deepEqual([r.changes, r.suggestions], [[], []]);
  assert.match(r.reply, /⛔/);
});

test('directeur qui perd le rôle ou quitte le serveur : statut effacé', async () => {
  const guild = setup();
  for (const id of ['2', '3', '4']) settings.set(serviceDirectorKey(LSPD.id, id), '1');
  guild.members.cache.set('2', { roles: { cache: byId([LSPD]) } }); // toujours dans le service
  guild.members.cache.set('3', { roles: { cache: byId([EMS]) } }); // rôle perdu ; « 4 » a quitté le serveur
  await pruneServiceDirectors(guild as never, '3');
  assert.deepEqual(['2', '3', '4'].map((id) => isDir(LSPD, id)), [true, false, true]);
  await pruneServiceDirectors(guild as never);
  assert.deepEqual(['2', '3', '4'].map((id) => isDir(LSPD, id)), [true, false, false]);
});

type Created = { parent?: string; permissionOverwrites: { id: string; allow?: bigint[]; deny?: bigint[] }[] };

/** Lance /config service ajouter ou retirer. */
async function config(fn: typeof addService, r: FakeRole, opts: { fail?: boolean; channelDeleted?: boolean; noCategory?: boolean; tag?: string } = {}) {
  const guild = setup();
  settings.set(serviceDirectorKey(LSPD.id, '2'), '1');
  if (opts.channelDeleted) guild.channels.cache.delete('100');
  if (opts.noCategory) settings.delete(channelSettingKey('services_categorie'));
  const created: Created[] = [];
  guild.channels.create = async (o) => {
    if (opts.fail) throw new Error('refus');
    created.push(o as Created);
    return { id: '200', toString: () => '<#200>' };
  };
  const replies: string[] = [];
  const say = async (p: string | { content: string }) => void replies.push(typeof p === 'string' ? p : p.content);
  await fn({
    guild,
    client: { user: { id: 'bot' } },
    user: { tag: 'auteur', id: '1' },
    options: { getRole: () => r, getString: () => opts.tag ?? null },
    reply: say,
    editReply: say,
    deferReply: async () => {},
  } as never);
  return { created, reply: replies.join('\n'), saved: settings.get(serviceSettingKey(r.id)), tag: settings.get(serviceTagKey(r.id)) };
}

test('/config service ajouter : crée le salon réservé au service et à la direction', async () => {
  const { created, saved } = await config(addService, role('40', 'BCSO', 5));
  assert.equal(created.length, 1);
  assert.equal(created[0]!.parent, '300');
  assert.equal(saved, '200');
  const o = created[0]!.permissionOverwrites;
  assert.deepEqual(o.find((x) => x.id === '1')?.deny, [PermissionFlagsBits.ViewChannel]);
  assert.deepEqual(o.filter((x) => x.allow?.includes(PermissionFlagsBits.ViewChannel)).map((x) => x.id), ['40', DIRECTION.id, 'bot']);
});

test('/config service ajouter : ne recrée le salon que s’il a été supprimé', async () => {
  assert.equal((await config(addService, LSPD)).created.length, 0);
  const again = await config(addService, LSPD, { channelDeleted: true });
  assert.deepEqual([again.created.length, again.saved], [1, '200']);
});

test('/config service ajouter : option tag, à la création puis en modification', async () => {
  const cree = await config(addService, role('40', 'Sheriff', 5), { tag: 'BCSO' });
  assert.deepEqual([cree.created.length, cree.tag], [1, 'BCSO']);
  const modifie = await config(addService, LSPD, { tag: 'PD' });
  assert.deepEqual([modifie.created.length, modifie.saved, modifie.tag], [0, '100', 'PD']);
  for (const tag of ['[PD]', 'LSPDX', 'P D']) {
    const refuse = await config(addService, role('40', 'Sheriff', 5), { tag });
    assert.deepEqual([refuse.created.length, refuse.saved, refuse.tag], [0, undefined, undefined]);
  }
});

test('/config service ajouter : refus sans enregistrer', async () => {
  for (const r of [
    await config(addService, role('40', 'Danger', 5, PermissionFlagsBits.ManageRoles)),
    await config(addService, role('40', 'Trop haut', 60)),
    await config(addService, role('40', 'BCSO', 5), { fail: true }),
    await config(addService, role('40', 'BCSO', 5), { noCategory: true }),
  ]) {
    assert.deepEqual([r.created.length, r.saved], [0, undefined]);
    assert.match(r.reply, /❌/);
  }
});

test('/config service retirer : oublie le service et ses directeurs', async () => {
  const r = await config(delService, LSPD);
  assert.equal(r.saved, undefined);
  assert.equal(isDir(LSPD, '2'), false);
  assert.ok(settings.has(serviceSettingKey(PBPD.id)));
});

test('pseudo : tag du service le plus haut, seulement si le membre en fait partie', () => {
  const guild = setup();
  const nick = (roles: FakeRole[]) =>
    expectedNickname({ guild, roles: { cache: byId(roles) } } as never, { prenom: 'Jean', nom: 'Dupont' } as never);
  assert.equal(nick([LSPD]), '[LSPD] Jean Dupont');
  assert.equal(nick([LSPD, PBPD]), '[PBPD] Jean Dupont');
  assert.equal(nick([EMS]), 'Jean Dupont');
  settings.set(serviceTagKey(LSPD.id), 'POL');
  assert.equal(nick([LSPD]), '[POL] Jean Dupont');
  assert.equal(defaultServiceTag('🚓 LSPD'), 'LSPD');
  assert.equal(defaultServiceTag('Sheriff'), 'Sher');
});

test('définitions des commandes valides', () => {
  const names = commands.map((c) => c.data.toJSON().name);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.includes('service'));
});
