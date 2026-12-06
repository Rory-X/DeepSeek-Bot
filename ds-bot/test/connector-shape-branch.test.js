import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const DEEP_VIEW = {
  'deep-view/core': join(PLUGIN, 'vendor/deep-view/src/core/index.js'),
  'deep-view/react': join(PLUGIN, 'vendor/deep-view/src/react/index.js'),
}

// Settings → Connectors has two hosts with different view shapes: the legacy host sends
// an array of rows, the catalog host sends { connectors, mail }. These tests pin the branch
// so a legacy team does not lose every connector except Mailbox.
const bundle = await build({
  stdin: {
    contents: [
      "export { BotConnectors } from './src/client/connectors.js'",
      "export { ConnectorsPage } from './src/client/connectors-page.js'",
    ].join('\n'),
    resolveDir: dirname(dirname(fileURLToPath(import.meta.url))),
  },
  bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
  alias: DEEP_VIEW,
})
const module = { exports: {} }
let serial = 0
const react = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
  createContext: (initial) => {
    const ctx = { value: initial }
    ctx.Provider = ({ value, children }) => { ctx.value = value; return children }
    return ctx
  },
  useContext: ctx => ctx.value,
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  Fragment: 'fragment',
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useRef: current => ({ current }),
  useEffect: () => {},
  useLayoutEffect: () => {},
  useId: () => `id-${serial += 1}`,
  useMemo: make => make(),
  useCallback: fn => fn,
}
runInNewContext(bundle.outputFiles[0].text, {
  module, exports: module.exports,
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : {}),
  window: { matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }), open: () => null },
  document: { addEventListener: () => {}, removeEventListener: () => {}, querySelector: () => null },
  navigator: { clipboard: { writeText: async () => {} }, language: 'en' },
  localStorage: { getItem: () => null, setItem: () => {} },
})
const { BotConnectors, ConnectorsPage } = module.exports

function flat(node, depth = 0) {
  if (node === null || node === undefined || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return []
  if (Array.isArray(node)) return node.flatMap(child => flat(child, depth))
  if (depth > 24) return []
  if (typeof node.type === 'function') return flat(node.type(node.props), depth + 1)
  return [node, ...node.children.flatMap(child => flat(child, depth + 1))]
}
const allText = nodes => {
  const out = []
  const walk = node => {
    if (typeof node === 'string') out.push(node)
    else if (node && typeof node === 'object') {
      for (const child of node.children ?? []) walk(child)
      if (typeof node.props?.children === 'string') out.push(node.props.children)
    }
  }
  for (const node of nodes) walk(node)
  return out.join(' ')
}
const actions = new Proxy({}, { get: () => async () => {} })

const telegram = {
  id: 'telegram', name: 'Telegram', state: 'ready', mode: 'notify', chatId: '1234', canTest: true,
  autoPush: true, level: 'read', levels: ['read'], card: { glyph: 'telegram' },
}
const github = { id: 'github', name: 'GitHub', state: 'ready', level: 'read', levels: ['read'], card: { glyph: 'github' } }

test('legacy array roster draws the fork connector page, not the Mailbox-only catalog', () => {
  const nodes = flat(ConnectorsPage({ roster: { connectors: [telegram, github], bots: [] }, actions }))
  const text = allText(nodes)
  assert.ok(nodes.some(node => node.props?.className === 'bt-connector'), 'fork connector cards are drawn')
  assert.ok(text.includes('Telegram') && text.includes('GitHub'), 'the legacy rows are visible')
  assert.ok(text.includes('Test message'), 'the notification card keeps its Test action')
  assert.equal(nodes.some(node => node.props?.className === 'bt-app'), false, 'the catalog tile grid is not used')
})

test('object roster keeps the upstream catalog page', () => {
  const nodes = flat(ConnectorsPage({
    roster: {
      connectors: {
        connectors: [{ id: 'github', name: 'GitHub', category: 'dev', about: 'Repositories', state: 'off', auth: { kind: 'oauth', token: true, client: { id: 'cid' } } }],
        mail: { accounts: [] },
      },
      bots: [],
    },
    actions,
  }))
  assert.ok(nodes.some(node => node.props?.className === 'bt-app'), 'catalog tiles are drawn')
  assert.ok(allText(nodes).includes('Recommended'), 'the catalog sections are drawn')
})

test('BotConnectors reads a legacy array and lists its ready switches', () => {
  const nodes = flat(BotConnectors({
    bot: { id: 'b1' },
    roster: { connectors: [{ id: 'github', name: 'GitHub', state: 'ready' }, { id: 'vercel', name: 'Vercel', state: 'off' }] },
    actions,
    run: promise => promise,
  }))
  const switches = nodes.filter(node => node.props?.role === 'switch')
  assert.deepEqual(switches.map(node => node.props['aria-label']), ['GitHub'])
  assert.equal(switches[0].props['aria-checked'], true)
})

test('BotConnectors keeps the object mail row and off state', () => {
  const nodes = flat(BotConnectors({
    bot: { id: 'b1' },
    roster: { connectors: { connectors: [], mail: { accounts: [{ id: 'a1', address: 'me@example.com' }], offFor: ['b1'] } } },
    actions,
    run: promise => promise,
  }))
  const switches = nodes.filter(node => node.props?.role === 'switch')
  assert.deepEqual(switches.map(node => node.props['aria-label']), ['Mailbox'])
  assert.equal(switches[0].props['aria-checked'], false)
})

test('legacy Neon instances stay one grouped card', () => {
  const neon = (id, label) => ({
    id, name: id === 'neon' ? 'Neon' : `Neon · ${label}`, state: 'off', level: 'read', levels: ['read', 'write'],
    oauth: true, card: { glyph: 'neon' }, instance: { base: 'neon', id, label, max: 8 },
  })
  const nodes = flat(ConnectorsPage({ roster: { connectors: [neon('neon'), neon('neon-2', 'Bench')], bots: [] }, actions }))
  const groups = nodes.filter(node => node.props?.['data-group'] === 'neon')
  assert.equal(groups.length, 1, 'one card per Neon module')
  assert.ok(allText(groups).includes('Neon'), 'the grouped card names the module')
})
