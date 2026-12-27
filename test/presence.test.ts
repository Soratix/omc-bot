import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Collection } from 'discord.js';

process.env.DISCORD_TOKEN ??= 'test';
process.env.GUILD_ID ??= '1';
process.env.DATABASE_URL ??= 'postgres://test:test@127.0.0.1:1/test';
const { allSettings } = await import('../src/config/settings.ts');
const { roleSettingKey } = await import('../src/config/keys.ts');
const { staffStatus } = await import('../src/core/presence.ts');

test('statut : effectif EMS sans les bots', () => {
  const settings = allSettings() as Map<string, string>;
  settings.clear();
  const members = new Collection([['1', { user: { bot: false } }], ['2', { user: { bot: false } }], ['3', { user: { bot: true } }]]);
  const guild = { roles: { cache: new Collection([['12', { members }]]) } } as never;
  assert.equal(staffStatus(guild), null); // rôle non configuré
  settings.set(roleSettingKey('personnel'), '12');
  assert.equal(staffStatus(guild), '🩺 Effectif EMS : 2');
});
