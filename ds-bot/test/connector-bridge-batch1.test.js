import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../index.js'
import { createBridgeHost, createEndpointAdapters, installForkOnlyToolRows } from '../src/host/connectors-bridge.js'
import { fakeContext } from './fake-ctx.js'

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  bots: { m1: { id: 'm1', sessionId: 'm1', name: 'Chief', role: 'Chief', instructions: '', createdAt: 1 } },
  rooms: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

const view = rows => ({ connectors: rows, mail: { accounts: [], google: false } })

test('Neon create and delete instance adapters keep ids monotonic and clear the instance state', async () => {
  const calls = []
  const rt = {
    state: {
      connectors: { neon: { level: 'read' } },
      connectorInstances: { neon: { next: 3 } },
    },
    save: async () => {},
    diagnostics: { record: () => {} },
  }
  const upstream = {
    view: () => view([]),
    endpoint: async (endpoint, body) => {
      calls.push([endpoint, body])
      if (endpoint === 'connector-disconnect') delete rt.state.connectors[body.id]
      return view([])
    },
    internals: { statuses: new Map() },
  }
  const adapters = createEndpointAdapters({ rt, upstream, aliasHost: { sync: async () => {} } })
  const created = await adapters['connector-create-instance']('connector-create-instance', { base: 'neon' })
  assert.deepEqual(created, view([]))
  assert.ok(rt.state.connectors['neon-3'])
  assert.equal(rt.state.connectors['neon-3'].level, 'read')
  assert.deepEqual(rt.state.connectorInstances.neon, { next: 4 })
  const removed = await adapters['connector-delete-instance']('connector-delete-instance', { id: 'neon-3' })
  assert.deepEqual(removed, view([]))
  assert.equal(rt.state.connectors['neon-3'], undefined)
  assert.deepEqual(calls[0], ['connector-disconnect', { id: 'neon-3' }])
  await assert.rejects(adapters['connector-delete-instance']('connector-delete-instance', { id: 'neon' }), /at least 1 instance/)
  await assert.rejects(adapters['connector-create-instance']('connector-create-instance', { base: 'github' }), /does not support more than one instance/)
})

test('a new Gmail connection is ready before the mail shim looks at it', async () => {
  const accounts = {}
  const rt = { state: { connectors: { mail: { accounts } } }, save: async () => {} }
  const upstream = {
    view: () => view([]),
    endpoint: async (endpoint, body) => {
      if (endpoint !== 'mail-account-add') return view([])
      const account = { id: 'gmail-1', address: body.address, provider: 'gmail', status: 'pending' }
      accounts['gmail-1'] = account
      return { accounts: [account] }
    },
  }
  const adapters = createEndpointAdapters({ rt, upstream, aliasHost: { sync: async () => {} } })
  await adapters['connector-connect']('connector-connect', { id: 'gmail', values: { GMAIL_ADDRESS: 'me@gmail.com', GMAIL_APP_PASSWORD: 'secret' } })
  assert.equal(accounts['gmail-1'].status, 'ready')
  assert.equal(accounts['gmail-1'].compat, 'mail-shim')
  assert.equal(accounts['gmail-1'].legacyLevel, 'read')
})

test('bridge rows carry the fields the connector pages read', () => {
  const rt = {
    state: {
      connectors: {
        neon: { level: 'write', settings: { projectId: 'p1', roleName: 'owner' } },
        'neon-2': { level: 'read', settings: { projectId: 'p2', label: 'Two' } },
      },
    },
  }
  const legacy = {
    ids: ['telegram', 'ima', 'weread'],
    view: () => [
      { id: 'telegram', name: 'Telegram', state: 'ready', level: 'read', levels: ['read'], inputs: [{ name: 'TELEGRAM_BOT_TOKEN' }], card: { about: 'Send notifications through a Telegram bot.' } },
      { id: 'ima', name: 'ima', state: 'off', level: 'read', levels: ['read', 'write'], inputs: [{ name: 'IMA_CLIENT_ID' }], card: { about: 'Read notes and knowledge bases.' } },
      { id: 'weread', name: 'WeRead', state: 'off', level: 'read', levels: ['read'], inputs: [{ name: 'WEREAD_API_KEY' }], card: { about: 'Shelf, notes and highlights.' } },
    ],
    endpoint: () => undefined,
  }
  const upstream = {
    view: () => view([
      { id: 'github', name: 'GitHub', category: 'dev', about: 'Repositories', auth: { kind: 'oauth' }, readOnly: true },
      { id: 'neon', name: 'Neon', category: 'data', about: 'Postgres databases and branches', auth: { kind: 'oauth' }, readOnly: false },
      { id: 'neon-2', name: 'Two', category: 'data', about: 'Postgres databases and branches', auth: { kind: 'oauth' }, readOnly: false },
    ]),
    endpoint: () => undefined,
  }
  const rows = createBridgeHost(rt, { upstream, legacy }).connectorsView().connectors
  const byId = Object.fromEntries(rows.map(row => [row.id, row]))
  assert.equal(byId.telegram.category, 'work')
  assert.equal(byId.telegram.about, 'Send notifications through a Telegram bot.')
  assert.deepEqual(byId.telegram.auth, { kind: 'key' })
  assert.equal(byId.ima.category, 'docs')
  assert.equal(byId.ima.auth.kind, 'key')
  assert.equal(byId.weread.category, 'docs')
  assert.equal(byId.github.level, 'read')
  assert.deepEqual(byId.github.levels, ['read', 'write'])
  assert.deepEqual(byId.neon.instance, { base: 'neon', id: 'neon', label: 'Neon', max: 8 })
  assert.ok(byId.neon.settings.some(setting => setting.name === 'projectId' && setting.value === 'p1'))
  assert.deepEqual(byId['neon-2'].instance, { base: 'neon', id: 'neon-2', label: 'Two', max: 8 })
})

test('bridge tools list and request the fork-only connectors', async () => {
  const rt = {
    state: { connectors: {} },
    teamTools: [
      { name: 'list_connectors', async execute() { return 'Connectors:\n- GitHub (github) — Repositories — connected' } },
      { name: 'request_connector', async execute({ id }) { return `No connector named ${id}.` } },
    ],
  }
  const legacy = {
    ids: ['telegram', 'ima', 'weread'],
    view: () => [
      { id: 'telegram', name: 'Telegram', state: 'ready', card: { about: 'Send notifications through a Telegram bot.' } },
      { id: 'ima', name: 'ima', state: 'off', card: { about: 'Read notes and knowledge bases.' } },
      { id: 'weread', name: 'WeRead', state: 'off', card: { about: 'Shelf, notes and highlights.' } },
    ],
  }
  installForkOnlyToolRows(rt, legacy)
  const list = rt.teamTools.find(tool => tool.name === 'list_connectors')
  const text = await list.execute({}, { agent: { id: 'm1' } })
  assert.match(text, /Telegram \(telegram\)/)
  assert.match(text, /ima \(ima\)/)
  assert.match(text, /WeRead \(weread\)/)
  const request = rt.teamTools.find(tool => tool.name === 'request_connector')
  assert.equal(
    await request.execute({ id: 'telegram', purpose: 'Notify me' }, { agent: { id: 'm1' } }),
    'Ask the user to connect Telegram under Settings → Connectors.',
  )
})

test('the bridge runtime creates and removes a Neon instance through the real endpoint', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsb-bridge-neon-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify({ ...TEAM, connectors: { neon: { level: 'read' } } }))
  const ctx = fakeContext()
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = route => { ctx.route = route; return register(route) }
  const rt = apply(ctx, { home, connectorFramework: 'bridge' })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  await new Promise(resolve => setTimeout(resolve, 100))
  const call = async (endpoint, payload) => {
    const response = await ctx.route.fetch(new Request('http://localhost/api/bot', {
      method: 'POST', body: JSON.stringify({ endpoint, payload }),
    }))
    return response.json()
  }
  const created = await call('connector-create-instance', { base: 'neon' })
  assert.equal(created.ok, true, JSON.stringify(created))
  assert.ok(rt.state.connectors['neon-2'])
  assert.deepEqual(rt.state.connectorInstances.neon, { next: 3 })
  const removed = await call('connector-delete-instance', { id: 'neon-2' })
  assert.equal(removed.ok, true, JSON.stringify(removed))
  assert.equal(rt.state.connectors['neon-2'], undefined)
  assert.deepEqual(rt.state.connectorInstances.neon, { next: 3 })
  const list = rt.teamTools.find(tool => tool.name === 'list_connectors')
  const text = await list.execute({}, { agent: { id: 'm1' } })
  assert.match(text, /Telegram \(telegram\)/)
  assert.match(text, /ima \(ima\)/)
  assert.match(text, /WeRead \(weread\)/)
  const request = rt.teamTools.find(tool => tool.name === 'request_connector')
  assert.equal(await request.execute({ id: 'weread', purpose: 'Read my shelf' }, { agent: { id: 'm1' } }), 'Ask the user to connect WeRead under Settings → Connectors.')
})
