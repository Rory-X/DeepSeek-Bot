import { createElement as h, Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FolderColorPicker } from './bot-folders.js'
import { isMuted, toggleMuted } from './notifications.js'
import { isMainOf } from './sources.js'
import { HEADER, currentPart, stripHeader } from './text.js'
import { GearIcon, PinIcon, UnreadIcon, PencilIcon, StarLineIcon, CopyIcon, HideIcon, TrashIcon, DuplicateIcon, CheckIcon, SignOutIcon } from './icons.js'
import { ESCAPE_PRIORITY, useEscape } from './overlay-hooks.js'
import { stepMenuFocus, useViewport, viewBottom } from './motion.js'
import { t } from './i18n.js'

const useNullWork = () => 'null'
const useNullSessions = () => null

function transcriptOf(list, id, name, hiddenTurns = []) {
  const outline = list?.projectionsBySession?.[id]?.values?.turnOutline ?? list?.byId?.[id]?.projectionValues?.turnOutline
  if (!Array.isArray(outline)) return ''
  const lines = []
  for (const entry of outline) {
    if (hiddenTurns.includes(entry.turn)) continue
    if (entry.prompt && !HEADER.test(entry.prompt)) lines.push(`**${t('You')}:** ${entry.prompt.trim()}`)
    if (entry.response) lines.push(`**${name}:** ${stripHeader(entry.response).trim()}`)
  }
  return lines.join('\n\n')
}

export function ContextMenu({ menu, roster, actions, useWork, useSessions, leaving = false }) {
  useEscape(() => actions.closeMenu(), !leaving, { priority: ESCAPE_PRIORITY.MENU })
  const ref = useRef(null)
  const trigger = useRef(typeof document === 'undefined' ? null : document.activeElement)
  const [armedDelete, setArmedDelete] = useState(false)
  useEffect(() => {
    const onDown = (event) => { if (!(event.target instanceof Element) || !event.target.closest('.bt-menu')) actions.closeMenu() }
    const onKey = (event) => { stepMenuFocus(ref.current, event, trigger.current) }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey, true) }
  }, [])
  const [place, setPlace] = useState({ left: menu.x, top: menu.y })
  const tick = useViewport()
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect()
    if (!box) return
    setPlace({ left: Math.max(8, Math.min(menu.align === 'end' ? menu.x - box.width : menu.x, window.innerWidth - box.width - 8)), top: Math.max(8, Math.min(menu.y, viewBottom() - box.height - 8)) })
  }, [menu.x, menu.y, tick])
  const isSpecial = menu.kind === 'agent' || menu.kind === 'agent-session' || menu.kind === 'bot-folder'
  const bot = isSpecial ? undefined : roster.byId[menu.id]
  const room = isSpecial ? undefined : roster.roomsById[menu.id]
  // Only a Bot that is waiting on a hand-off offers to give one up. Keep hook order unconditional.
  const useReadWork = useWork ?? useNullWork
  const waitsRaw = useReadWork(work => JSON.stringify(bot ? (work.waiting?.[bot.id] ?? null) : null))
  const waits = useMemo(() => JSON.parse(waitsRaw), [waitsRaw])
  const sessionsRef = useRef(null)
  const useReadSessions = useSessions ?? useNullSessions
  useReadSessions((list) => { sessionsRef.current = list; return null })
  if (menu.kind === 'agent' || menu.kind === 'agent-session') return h(AgentMenu, { menu, roster, actions, leaving })
  if (menu.kind === 'bot-folder') {
    const folder = (roster.botFolders ?? []).find(item => item.id === menu.id)
    if (!folder) return null
    const entries = [
      [folder.pinned ? t('Unpin folder') : t('Pin folder'), PinIcon, () => actions.pinBotFolder({ id: folder.id, version: folder.version, pinned: !folder.pinned }), false, Boolean(roster.readOnly)],
      [t('Manage folder'), GearIcon, () => actions.openBotFolders({ folderId: folder.id })],
      [t('Dissolve folder'), TrashIcon, () => actions.dissolveBotFolder({ id: folder.id, version: folder.version }), true, Boolean(roster.readOnly)],
    ].filter(Boolean)
    return h('div', { ref, className: 'bt-menu', role: 'menu', 'aria-label': t('Folder {name} actions', { name: folder.name }), style: place, 'data-leaving': leaving || undefined },
      entries.map(([label, Icon, run, danger, disabled]) => h('button', {
        key: label, type: 'button', role: 'menuitem', disabled, className: danger ? 'bt-danger' : undefined,
        onClick: () => { actions.closeMenu(); void Promise.resolve(run()).catch(error => actions.reportError(error, 'folder-menu')) },
      }, h(Icon), label)),
      h('div', { className: 'bt-menu-sep', role: 'separator' }),
      h(FolderColorPicker, { color: folder.color, disabled: Boolean(roster.readOnly), onChange: color => {
        actions.closeMenu()
        void Promise.resolve(actions.colorBotFolder({ id: folder.id, version: folder.version, color })).catch(error => actions.reportError(error, 'folder-color'))
      } }))
  }
  const entry = bot ?? room
  if (entry === undefined) return null
  const isMainBot = isMainOf(roster, menu.id)
  const isTile = roster.mainBotId === menu.id
  const mainCount = (roster.mainBotIds ?? []).length
  const isPrivate = bot?.private === true
  const deleteLabel = armedDelete
    ? t('Click again to delete')
    : (room ? t('Delete group') : t('Delete'))
  const groups = [
    [
      isTile ? null : [entry.pinned ? t('Unpin') : t('Pin'), PinIcon, () => actions.setFlags(menu.id, { pinned: !entry.pinned })],
      [t('Mark as Unread'), UnreadIcon, () => actions.markUnread(menu.id)],
      [isMuted(entry.id) ? t('Unmute notifications') : t('Mute notifications'), UnreadIcon, () => toggleMuted(entry.id)],
    ],
    [
      bot ? [t('Rename Bot'), PencilIcon, () => actions.renameBot(bot.id)] : null,
      bot ? [t('Edit Bot'), GearIcon, () => actions.openSettings('bots', bot.id)] : null,
      bot && !isTile ? [t('Move to folder…'), GearIcon, () => actions.openBotFolders({ botId: bot.id })] : null,
      bot && (roster.botFolders ?? []).some(folder => folder.botIds.includes(bot.id)) ? [t('Remove from folder'), HideIcon, () => actions.ungroupBot(bot.id)] : null,
      room ? [t('Group settings'), GearIcon, () => actions.openSettings('groups', room.id)] : null,
      room ? [t('Rename group'), PencilIcon, () => actions.renameBot(room.id)] : null,
      bot && !isPrivate ? [t('Duplicate'), DuplicateIcon, async () => { const copy = await actions.duplicateBot(bot.id); actions.openSession(copy.id) }] : null,
      bot && !isMainBot && !isPrivate ? [t('Make Main Bot'), StarLineIcon, () => actions.setMain(bot.id, true)] : null,
      bot && isMainBot && mainCount > 1 ? [t('Remove Main Bot role'), StarLineIcon, () => actions.setMain(bot.id, false)] : null,
    ],
    [
      [t('Copy conversation as Markdown'), CopyIcon, () => {
        const part = bot ? currentPart(bot) : menu.id
        const transcript = transcriptOf(sessionsRef.current, part, bot?.name ?? room?.name ?? t('Bot'), roster.exchangeTurns?.[part])
        if (transcript) return navigator.clipboard?.writeText(transcript)
      }],
      [t('Copy conversation ID'), CopyIcon, () => navigator.clipboard?.writeText(bot ? currentPart(bot) : menu.id)],
    ],
    bot ? (waits?.waits ?? []).map(item => [t('Give up waiting for {name}', { name: item.name ?? t('a Bot') }), SignOutIcon, () => actions.abandonWork(item.id)]) : [],
    [
      isMainBot ? null : [t('Hide from sidebar'), HideIcon, () => actions.setFlags(menu.id, { hidden: true })],
      isMainBot ? null : [deleteLabel, TrashIcon, () => (bot ? actions.deleteBot(bot.id) : actions.deleteRoom(menu.id)), true, false, true],
    ],
  ].map(group => group.filter(Boolean)).filter(group => group.length > 0)
  return h('div', { ref, className: 'bt-menu', role: 'menu', 'aria-label': t('{name} actions', { name: bot?.name ?? room.name }), style: place, 'data-leaving': leaving || undefined },
    groups.map((group, index) => h(Fragment, { key: index },
      index > 0 ? h('div', { className: 'bt-menu-sep', role: 'separator' }) : null,
      group.map(([label, Icon, run, danger, checked, confirm]) => h('button', {
        key: confirm ? 'delete' : label, type: 'button', role: 'menuitem', className: danger ? 'bt-danger' : undefined,
        'data-confirm': confirm && armedDelete ? '' : undefined,
        onClick: () => {
          if (confirm && !armedDelete) { setArmedDelete(true); return }
          actions.closeMenu()
          void Promise.resolve(run()).catch(error => actions.reportError(error, 'menu'))
        },
      }, h(Icon), h('span', { className: 'bt-menu-label' }, label), checked ? h('span', { className: 'bt-menu-check' }, h(CheckIcon)) : null)))))
}

// Menus for the DSH Agent row and its Sessions; none of the Bot entries apply.
function AgentMenu({ menu, roster, actions, leaving }) {
  const ref = useRef(null)
  const trigger = useRef(typeof document === 'undefined' ? null : document.activeElement)
  useEffect(() => {
    const onKey = (event) => { stepMenuFocus(ref.current, event, trigger.current) }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  const [place, setPlace] = useState({ left: menu.x, top: menu.y })
  const tick = useViewport()
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect()
    if (!box) return
    setPlace({ left: Math.max(8, Math.min(menu.x, window.innerWidth - box.width - 8)), top: Math.max(8, Math.min(menu.y, viewBottom() - box.height - 8)) })
  }, [menu.x, menu.y, tick])
  const agent = roster.agentsById[menu.kind === 'agent' ? menu.id : menu.agentId]
  if (agent === undefined) return null
  const groups = menu.kind === 'agent'
    ? [
        [
          [agent.pinned ? t('Unpin') : t('Pin'), PinIcon, () => actions.setFlags(agent.id, { pinned: !agent.pinned })],
        ],
        [
          [t('Remove DSH Agent'), TrashIcon, () => actions.removeAgent(agent.id), true],
        ],
      ].filter(group => group.length > 0)
    : [
        [
          [t('Rename'), PencilIcon, () => actions.beginAgentRename(menu.id)],
          typeof actions.forkSession === 'function'
            ? [t('Fork session'), DuplicateIcon, () => actions.forkSession(menu.id)]
            : null,
        ].filter(Boolean),
        [
          [t('Archive'), TrashIcon, () => actions.archiveAgentSession(agent.id, menu.id), true],
        ],
      ]
  return h('div', { ref, className: 'bt-menu', role: 'menu', 'aria-label': menu.kind === 'agent' ? 'DSH Agent' : t('Session actions'), style: place, 'data-leaving': leaving || undefined },
    groups.map((group, index) => h(Fragment, { key: index },
      index > 0 ? h('div', { className: 'bt-menu-sep', role: 'separator' }) : null,
      group.map(([label, Icon, run, danger, checked]) => h('button', {
        key: label, type: 'button', role: 'menuitem', className: danger ? 'bt-danger' : undefined,
        onClick: () => { actions.closeMenu(); void Promise.resolve(run()).catch(error => console.warn('[ds-bot]', error)) },
      }, h(Icon), h('span', { className: 'bt-menu-label' }, label), checked ? h('span', { className: 'bt-menu-check' }, h(CheckIcon)) : null)))))
}
