// The bridge between the fork connector host and the upstream catalog+gateway host.
//
// `legacy` keeps the fork host as the only host, as production runs it. `bridge` mounts the
// upstream host for the six connectors the upstream catalog covers, keeps the fork host
// only for Telegram/ima/WeRead, and mounts the old tool names as aliases over the upstream
// gateway or the mail shim. There is one `connectorsView`/`connectorEndpoint` pair: the
// legacy API stays at `rt.connectorCompat`, never beside it under the same name.
import { createApprovalDesk } from './connector-approval.js'
import { createAliasHost, NEON_ID } from './connectors-alias.js'
import { CONNECTOR_ID, externalConnectors } from './connectors/registry.js'
import { FORK_ONLY, createLegacyHost } from './connectors-legacy-host.js'
import { migrateConnectors } from './connectors-migration.js'
import * as upstreamHost from './connectors/index.js'

const rowsOf = view => {
  if (Array.isArray(view)) return { connectors: view, mail: undefined }
  return { connectors: view?.connectors ?? [], mail: view?.mail }
}

const MAIL_IDS = new Set(['gmail', 'qqmail'])
const SIX = new Set(['github', 'vercel', 'cloudflare', 'neon', 'gmail', 'qqmail'])
const MUTATING = new Set(['connector-connect', 'connector-disconnect', 'connector-set', 'connector-set-level', 'connector-set-settings', 'connector-oauth-start', 'connector-retry', 'connector-cancel', 'connector-create-instance', 'connector-delete-instance'])

const LEGACY_CATEGORY = { telegram: 'work', ima: 'docs', weread: 'docs' }
const BRIDGE_LEVELS = ['read', 'write']

const legacyRowForBridge = row => {
  const category = LEGACY_CATEGORY[row.id]
  if (category === undefined) return row
  return {
    ...row,
    ...(row.category === undefined ? { category } : {}),
    ...(row.about === undefined && typeof row.card?.about === 'string' ? { about: row.card.about } : {}),
    ...(row.auth === undefined
      ? { auth: row.oauth === true ? { kind: 'oauth' } : Array.isArray(row.inputs) && row.inputs.length > 0 ? { kind: 'key' } : { kind: 'none' } }
      : {}),
  }
}

const upstreamRowForBridge = row => {
  if (!SIX.has(row.id) && !NEON_ID.test(row.id)) return row
  return {
    ...row,
    ...(row.level === undefined ? { level: row.readOnly === false ? 'write' : 'read' } : {}),
    ...(row.levels === undefined ? { levels: [...BRIDGE_LEVELS] } : {}),
  }
}

const savedValue = (saved, name) => {
  const value = saved?.settings?.[name] ?? saved?.[name] ?? saved?.legacy?.[name]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

const neonSettingsFor = (state, id) => {
  const saved = state?.connectors?.[id] ?? {}
  return ['label', 'projectId', 'roleName'].map((name) => {
    const value = savedValue(saved, name)
    return { name, label: { label: 'Card name', projectId: 'Project ID', roleName: 'SQL role' }[name], ...(value === undefined ? {} : { value }) }
  })
}

const neonInstanceFor = row => ({
  base: 'neon',
  id: row.id,
  label: row.name,
  max: externalConnectors.neon?.instances?.max ?? 8,
})

const rowForBridge = (state, row, legacy) => {
  const decorated = legacy ? legacyRowForBridge(row) : upstreamRowForBridge(row)
  return NEON_ID.test(row.id)
    ? { ...decorated, instance: neonInstanceFor(row), settings: neonSettingsFor(state, row.id) }
    : decorated
}

// Neon's first instance is the catalog entry; each saved extra instance is one more card.
// An overlay entry replaces the catalog entry with the same id, so the base instance keeps
// its pinned project/role too. Old state is read only, never rewritten.
export function neonCatalogOverlay(state) {
  const rows = []
  for (const [id, saved] of Object.entries(state?.connectors ?? {})) {
    if (!NEON_ID.test(id) || saved === null || typeof saved !== 'object') continue
    const legacy = saved.legacy ?? {}
    const projectId = saved.projectId ?? legacy.projectId
    const roleName = saved.roleName ?? saved.role ?? legacy.roleName ?? legacy.role
    const url = new URL('https://mcp.neon.tech/mcp')
    if (typeof projectId === 'string' && projectId !== '') url.searchParams.set('projectId', projectId)
    if (typeof roleName === 'string' && roleName !== '') url.searchParams.set('roleName', roleName)
    const label = [saved.label, legacy.label, saved.projectName, legacy.projectName].find(value => typeof value === 'string' && value.trim() !== '')
    rows.push({
      id,
      name: label?.trim() ?? (id === 'neon' ? 'Neon' : `Neon ${id.slice('neon-'.length)}`),
      category: 'data',
      about: 'Postgres databases and branches',
      remote: { url: url.href },
      auth: { kind: 'oauth' },
    })
  }
  if (rows.length > 0 && !rows.some(row => row.id === 'neon')) {
    rows.unshift({
      id: 'neon', name: 'Neon', category: 'data', about: 'Postgres databases and branches',
      remote: { url: 'https://mcp.neon.tech/mcp' }, auth: { kind: 'oauth' },
    })
  }
  return rows
}

export function createBridgeHost(rt, { upstream, legacy, adapters } = {}) {
  const legacyIds = new Set(legacy?.ids ?? [])
  const viewOf = host => rowsOf(host?.view?.())

  const connectorsView = () => {
    const upstreamView = upstream === undefined ? undefined : viewOf(upstream)
    const legacyView = viewOf(legacy)
    const rows = (upstreamView?.connectors ?? []).map(row => rowForBridge(rt.state, row, false))
    for (const row of legacyView.connectors) {
      if (!rows.some(item => item.id === row.id)) rows.push(rowForBridge(rt.state, row, true))
    }
    const mail = upstreamView?.mail ?? legacyView.mail ?? rt.mailView?.() ?? { accounts: [], google: false }
    const saved = rt.state?.connectors?.mail?.accounts ?? {}
    return {
      connectors: rows,
      mail: {
        ...mail,
        accounts: (mail.accounts ?? []).map((account) => {
          const own = saved[account.id] ?? {}
          return {
            ...account,
            ...(own.compat === undefined ? {} : { compat: own.compat }),
            ...(own.status === 'needs-reconnect' ? { state: 'error', error: 'Sign in again' } : {}),
          }
        }),
      },
    }
  }

  const connectorEndpoint = async (endpoint, body, meta) => {
    const id = body?.id === undefined ? undefined : String(body.id)
    if (id !== undefined && legacyIds.has(id)) return legacy.endpoint(endpoint, body, meta)
    if (adapters?.[endpoint] !== undefined) return adapters[endpoint](endpoint, body, meta)
    if (upstream !== undefined) return upstream.endpoint(endpoint, body, meta)
    return legacy.endpoint(endpoint, body, meta)
  }

  return { connectorsView, connectorEndpoint }
}

// The old endpoint names, mapped onto the upstream host or the mail account model. Only
// endpoints with a real mapping appear here; everything else goes straight upstream.
export function createEndpointAdapters({ rt, upstream, aliasHost }) {
  const saveState = async (id, patch) => {
    rt.state.connectors = { ...(rt.state.connectors ?? {}), [id]: { ...rt.state.connectors?.[id], ...patch } }
    await rt.save?.()
  }
  const mailAccountOf = (id) => {
    const accounts = Object.values(rt.state.connectors?.mail?.accounts ?? {})
    const exact = accounts.find(item => item.id === id)
    if (exact !== undefined) return exact
    const provider = id === 'gmail' ? 'gmail' : 'qq'
    return accounts.find(item => item.compat === 'mail-shim' && (item.provider === provider || (provider === 'qq' && item.provider === 'qqmail')))
  }
  const setLevel = async (id, level) => {
    if (level !== 'read' && level !== 'write') throw new Error(`${id} has no ${String(level)} access level`)
    const prior = rt.state.connectors?.[id] ?? {}
    await saveState(id, { level, ...(prior.legacy === undefined ? {} : { legacy: { ...prior.legacy, level } }) })
    if (MAIL_IDS.has(id)) {
      const account = mailAccountOf(id)
      if (account !== undefined) account.legacyLevel = level
      await rt.save?.()
      await aliasHost?.sync({ force: true })
      return upstream.view()
    }
    return upstream.endpoint('connector-set', { id, readOnly: level !== 'write' })
  }
  const mailCredentials = (id, body) => {
    const values = body?.values !== null && typeof body?.values === 'object' ? body.values : {}
    let address = values.GMAIL_ADDRESS ?? values.QQMAIL_ADDRESS ?? body?.address
    let password = values.GMAIL_APP_PASSWORD ?? values.QQMAIL_AUTH_CODE ?? body?.password
    if (password === undefined && typeof body?.token === 'string' && body.token.includes(':')) {
      const at = body.token.indexOf(':')
      address = body.token.slice(0, at).trim()
      password = body.token.slice(at + 1).trim()
    }
    if (typeof address !== 'string' || address.trim() === '') throw new Error('Enter the mailbox address')
    if (typeof password !== 'string' || password.trim() === '') throw new Error('Enter the app password or authorization code')
    return { address: address.trim().toLowerCase(), password: password.trim() }
  }
  const definitionOf = base => externalConnectors[base]
  const instanceIdsOf = (base) => {
    const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`^${escaped}-\\d+$`)
    const ids = Object.keys(rt.state.connectors ?? {}).filter(id => id === base || pattern.test(id))
    if (!ids.includes(base)) ids.unshift(base)
    return ids
  }
  const allocateInstanceId = (base, existing) => {
    const definition = definitionOf(base)
    const used = new Set([...Object.keys(rt.state.connectors ?? {}), ...existing])
    const suffixes = existing.map(id => id.startsWith(`${base}-`) ? Number(id.slice(base.length + 1)) : NaN).filter(Number.isInteger)
    const stored = rt.state.connectorInstances?.[base]?.next
    let next = Math.max(2, suffixes.length === 0 ? 0 : Math.max(...suffixes) + 1, Number.isInteger(stored) && stored > 1 ? stored : 2)
    for (;; next += 1) {
      const id = `${base}-${next}`
      if (!CONNECTOR_ID.test(id)) throw new Error(`${definition.displayName ?? base} cannot add another instance: the instance id would be too long`)
      if (!used.has(id)) return { id, next: next + 1 }
    }
  }

  return {
    async 'connector-connect'(endpoint, body, meta) {
      const id = String(body?.id ?? '')
      if (!MAIL_IDS.has(id)) return upstream.endpoint(endpoint, body, meta)
      const { address, password } = mailCredentials(id, body)
      const view = await upstream.endpoint('mail-account-add', { address, password }, meta)
      const account = Object.values(rt.state.connectors?.mail?.accounts ?? {}).find(item => item.address === address)
      if (account !== undefined) {
        account.compat = 'mail-shim'
        account.status = 'ready'
        delete account.error
        account.legacyLevel = rt.state.connectors?.[id]?.level === 'write' ? 'write' : 'read'
        await rt.save?.()
      }
      return view
    },
    async 'connector-disconnect'(endpoint, body, meta) {
      const id = String(body?.id ?? '')
      if (!MAIL_IDS.has(id)) return upstream.endpoint(endpoint, body, meta)
      const account = mailAccountOf(id)
      if (account === undefined) return upstream.view()
      return upstream.endpoint('mail-account-remove', { id: account.id }, meta)
    },
    async 'connector-set-level'(endpoint, body) {
      const id = String(body?.id ?? '')
      if (!SIX.has(id) && !NEON_ID.test(id)) return upstream.endpoint(endpoint, body)
      const result = await setLevel(id, body?.level)
      await aliasHost?.sync({ force: true })
      return result
    },
    async 'connector-oauth-start'(endpoint, body, meta) {
      const id = String(body?.id ?? '')
      if (!SIX.has(id) && !NEON_ID.test(id)) return upstream.endpoint(endpoint, body, meta)
      const level = body?.level === 'write' ? 'write' : 'read'
      await saveState(id, { level, readOnly: level !== 'write' })
      return upstream.endpoint('connector-connect', { id }, meta)
    },
    async 'connector-set-settings'(endpoint, body, meta) {
      const id = String(body?.id ?? '')
      if (!NEON_ID.test(id)) return upstream.endpoint(endpoint, body, meta)
      const values = body?.values !== null && typeof body?.values === 'object' ? body.values : {}
      const prior = rt.state.connectors?.[id] ?? {}
      const legacy = { ...(prior.legacy ?? {}) }
      for (const key of ['projectId', 'roleName', 'label']) {
        if (typeof values[key] !== 'string') continue
        if (values[key].trim() === '') delete legacy[key]
        else legacy[key] = values[key].trim()
      }
      await saveState(id, { legacy, ...(typeof values.projectId === 'string' ? { projectId: values.projectId.trim() } : {}) })
      return upstream.view()
    },
    async 'connector-create-instance'(endpoint, body) {
      const base = typeof body?.base === 'string' ? body.base : ''
      const definition = definitionOf(base)
      if (definition === undefined) throw new Error('No such connector')
      if (definition.instances === undefined) throw new Error(`${definition.displayName ?? base} does not support more than one instance`)
      if (rt.config?.[base] === false) throw new Error(`${definition.displayName ?? base} is turned off in the profile`)
      const existing = instanceIdsOf(base)
      if (existing.length >= definition.instances.max) {
        throw new Error(`${definition.displayName ?? base} supports at most ${definition.instances.max} instances (${existing.length} already exist); remove one before adding another`)
      }
      const { id, next } = allocateInstanceId(base, existing)
      if (rt.config?.[id] === false) throw new Error(`${id} is turned off in the profile`)
      const keepBase = existing.includes(base) && rt.state.connectors?.[base] === undefined
        ? { [base]: { level: 'read', legacy: { level: 'read' }, settings: {} } }
        : {}
      rt.state.connectors = {
        ...rt.state.connectors,
        ...keepBase,
        [id]: { level: 'read', legacy: { level: 'read' }, settings: {} },
      }
      rt.state.connectorInstances = { ...rt.state.connectorInstances, [base]: { next } }
      await rt.save?.()
      rt.diagnostics?.record?.({
        source: 'connector-created',
        text: `${definition.displayName ?? base} instance ${id} added`,
      })
      return upstream.view()
    },
    async 'connector-delete-instance'(endpoint, body, meta) {
      const id = typeof body?.id === 'string' ? body.id : ''
      const match = /^(.+?)-\d+$/.exec(id)
      const base = match === null ? id : match[1]
      const definition = definitionOf(base)
      if (definition === undefined) throw new Error('No such connector')
      if (definition.instances === undefined) throw new Error(`${definition.displayName ?? base} has a single instance and cannot be removed`)
      if (instanceIdsOf(base).length <= definition.instances.min) {
        throw new Error(`${definition.displayName ?? base} keeps at least ${definition.instances.min} instance${definition.instances.min === 1 ? '' : 's'}`)
      }
      await upstream.endpoint('connector-disconnect', { id }, meta)
      if (rt.state.connectors?.[id] !== undefined) delete rt.state.connectors[id]
      rt.connectorsInternals?.statuses?.delete?.(id)
      await rt.save?.()
      rt.diagnostics?.record?.({
        source: 'connector-deleted',
        text: `${definition.displayName ?? base} instance ${id} removed`,
      })
      return upstream.view()
    },
  }
}

// The upstream tool registrations only know the catalog; the bridge adds the fork-only
// rows to the two Bot-facing tools without registering a second copy of either tool.
export function installForkOnlyToolRows(rt, legacy) {
  const tools = Array.isArray(rt.teamTools) ? rt.teamTools : []
  const rows = () => {
    const value = legacy?.view?.()
    return Array.isArray(value) ? value : value?.connectors ?? []
  }
  const statusOf = (row) => {
    if (row.state === 'ready') return 'connected'
    if (row.state === 'connecting') return 'connecting'
    if (row.state === 'needs-sign-in') return 'needs sign-in'
    if (row.state === 'error') return 'error'
    return 'not connected'
  }
  const lineFor = (row, exec) => {
    const about = row.about ?? row.card?.about ?? ''
    const bot = rt.botOf?.(rt.selfOf?.(exec?.agent?.id))
    const off = bot === undefined ? false : (rt.state?.connectors?.[row.id]?.offFor ?? []).includes(bot.id)
    return `- ${row.name} (${row.id})${about ? ` — ${about}` : ''} — ${statusOf(row)}${off ? '; turned off for you' : ''}`
  }

  const list = tools.find(tool => tool.name === 'list_connectors')
  if (list !== undefined && typeof list.execute === 'function') {
    const execute = list.execute
    list.execute = async (args, exec) => {
      const text = await execute.call(list, args, exec)
      if (typeof text !== 'string' || (!text.startsWith('Connectors:') && text !== 'No connectors are set up.')) return text
      const lines = rows().filter(row => !text.includes(`(${row.id})`)).map(row => lineFor(row, exec))
      if (lines.length === 0) return text
      return text === 'No connectors are set up.' ? ['Connectors:', ...lines].join('\n') : `${text}\n${lines.join('\n')}`
    }
  }

  const request = tools.find(tool => tool.name === 'request_connector')
  if (request !== undefined && typeof request.execute === 'function') {
    const execute = request.execute
    request.execute = async (args, exec) => {
      const result = await execute.call(request, args, exec)
      const id = String(args?.id ?? '').trim()
      const row = rows().find(item => item.id === id)
      if (row !== undefined && result === `No connector named ${id}.`) {
        return `Ask the user to connect ${row.name} under Settings → Connectors.`
      }
      return result
    }
  }
}

export function install(rt) {
  // The migration is additive and safe to run on every bridge start; a failure leaves the
  // fork state and secrets untouched and only warns.
  const migration = rt.config?.connectorMigration === false
    ? Promise.resolve()
    : Promise.resolve(rt.load?.()).then(() => migrateConnectors(rt))
      .then(result => result.changed ? rt.save?.() : undefined)
      .catch(error => rt.warn?.('ds-bot: connector migration failed: %s', error))

  // The upstream host reads this before every entries()/entryFor() call, so Neon's extra
  // instances appear as ordinary catalog rows with their own grant and project settings.
  rt.connectorCatalogOverlay = () => neonCatalogOverlay(rt.state)

  const upstreamApi = upstreamHost.install(rt)
  const upstream = {
    view: upstreamApi.connectorsView,
    endpoint: upstreamApi.connectorEndpoint,
    internals: rt.connectorsInternals,
  }
  const upstreamOffFor = upstreamApi.connectorOffFor
  const upstreamSecretsChanged = upstreamApi.secretsChanged
  const upstreamPublishDsBotIssue = upstreamApi.publishDsBotIssue

  const legacy = createLegacyHost(rt, { ids: FORK_ONLY })
  installForkOnlyToolRows(rt, legacy)
  const approval = createApprovalDesk({ rt })
  const aliasHost = createAliasHost(rt, { approval })
  const adapters = createEndpointAdapters({ rt, upstream, aliasHost })
  const host = createBridgeHost(rt, { upstream, legacy, adapters })

  const nativePrefixes = () => {
    const ids = ['github', 'vercel', 'cloudflare', ...Object.keys(rt.state.connectors ?? {}).filter(id => NEON_ID.test(id))]
    return [...new Set(ids)].map(id => `mcp__${id}__`)
  }

  // The old view stays reachable for compatibility endpoints only, under its own name.
  rt.connectorCompat = {
    view: legacy.view,
    endpoint: legacy.endpoint,
    ...legacy.approvals,
    secretsChanged: legacy.secretsChanged,
  }
  const api = {
    connectorsView: host.connectorsView,
    connectorEndpoint: async (endpoint, body, meta) => {
      const result = await host.connectorEndpoint(endpoint, body, meta)
      if (MUTATING.has(endpoint) || endpoint.startsWith('mail-')) await aliasHost.sync({ force: true })
      // Mail endpoints answer with the mail view; the bridge always answers one shape.
      return result !== null && typeof result === 'object' && Array.isArray(result.accounts) && !Array.isArray(result.connectors)
        ? host.connectorsView()
        : result
    },
    answerConnectorApproval: async (sessionId, questionId, body) => {
      const own = await approval.answer(sessionId, questionId, body)
      return own !== 'stale' ? own : legacy.approvals.answer?.(sessionId, questionId, body)
    },
    dismissConnectorApproval: async (sessionId, questionId) => {
      const own = await approval.dismiss(sessionId, questionId)
      return own !== 'stale' ? own : legacy.approvals.dismiss?.(sessionId, questionId)
    },
    cancelConnectorApprovals: async (sessionId, outcome) => {
      await approval.cancel(sessionId, outcome)
      return legacy.approvals.cancel?.(sessionId, outcome)
    },
    // The upstream host mounts every catalog connector as mcp__<id>__*; the bridge offers
    // the old names for the six instead, so their native twins stay out of Bot sessions.
    connectorOffFor: botId => [...(upstreamOffFor?.(botId) ?? []), ...nativePrefixes()],
    publishDsBotIssue: async (botId, draft) => {
      const saved = rt.state?.connectors?.github ?? {}
      if ((Array.isArray(saved.offFor) && saved.offFor.includes(botId)) || saved.readOnly === true) return undefined
      if (rt.connectorsInternals?.statuses?.get?.('github')?.state === 'needs-sign-in') return undefined
      return upstreamPublishDsBotIssue?.(botId, draft)
    },
    secretsChanged: () => {
      void upstreamSecretsChanged?.()
      aliasHost.invalidate()
      void aliasHost.sync({ force: true })
    },
  }

  void migration.then(() => aliasHost.sync({ force: true }))
    .catch(error => rt.warn?.('ds-bot: bridge alias startup failed: %s', error))
  return api
}
