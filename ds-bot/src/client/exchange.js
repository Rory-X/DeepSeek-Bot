import { createElement as h, Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { inkText } from './inks.js'
import { dayLabel } from './text.js'
import { colorOf, BotMark } from './mark.js'
import { Bubbles } from './cells.js'
import { stripLongNote } from './fold.js'
import { useCloseLayer, useEscape } from './overlay-hooks.js'
import { layoutOf } from './themes.js'
import { WorkPauseCard } from './work-pause-card.js'
import { t } from './i18n.js'
import { ArrowDownIcon } from './icons.js'
import { reducedMotion } from './activity-row.js'

const SHEET_EXIT_MS = 220
// How close to the bottom still counts as reading the newest line.
const STICK_PX = 24
const EMPTY = []
const useNullWork = () => EMPTY

const roleTagOf = (role) => {
  switch (role) {
    case 'note': return t('Silent note')
    case 'ask_back': return t('Question')
    case 'answer': return t('Answer')
    case 'reply': return t('Completed')
    default: return null
  }
}

export function ExchangeDialog({ pair, paneLeft, roster, actions, at, useWork }) {
  const [entries, setEntries] = useState(null)
  const [leaving, setLeaving] = useState(false)
  const [offBottom, setOffBottom] = useState(false)
  const [hit, setHit] = useState(null)
  const useReadWork = useWork ?? useNullWork
  const pausedAll = useReadWork(state => state.paused ?? EMPTY)
  const pausedHere = pausedAll.filter(item =>
    (item.from === pair[0] && item.to === pair[1]) || (item.from === pair[1] && item.to === pair[0]))
  const log = useRef(null)
  const stick = useRef(true)
  const first = useRef(true)
  // The line the reader tapped: the dialog opens on it instead of on the newest line.
  const aimed = useRef(at ?? null)
  // The newest line is what the reader opened the transcript for, and the polling keeps it
  // there while the reader stays at the bottom; a reader who scrolled up keeps their place.
  const measure = () => {
    const node = log.current
    if (node === null) return
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight
    stick.current = distance <= STICK_PX
    setOffBottom(!stick.current)
  }
  useLayoutEffect(() => {
    if (entries === null) return
    const node = log.current
    if (node === null) return
    if (first.current) {
      first.current = false
      // The line the reader tapped, centered with room above and below; without one the
      // transcript opens at the bottom instead of sliding down from the top.
      const target = aimed.current === null ? null : [...node.querySelectorAll('[data-exchange-id]')]
        .find(row => row.dataset.exchangeId === aimed.current)
      if (target === null || target === undefined) {
        node.scrollTop = node.scrollHeight
      } else {
        const box = target.getBoundingClientRect()
        const logBox = node.getBoundingClientRect()
        const centered = node.scrollTop + (box.top - logBox.top) - Math.max(12, (node.clientHeight - box.height) / 2)
        node.scrollTop = Math.max(0, Math.min(centered, node.scrollHeight - node.clientHeight))
        setHit(aimed.current)
      }
    } else if (stick.current) {
      node.scrollTop = node.scrollHeight
    }
    measure()
  }, [entries, pausedHere.length])
  // The tapped line flashes once; the animation, or a still tint under reduced motion, is
  // carried by the class and the state drops it again.
  useEffect(() => {
    if (hit === null) return undefined
    const timer = setTimeout(() => setHit(null), 1200)
    return () => clearTimeout(timer)
  }, [hit])
  const toLatest = () => {
    const node = log.current
    if (node === null) return
    node.scrollTo({ top: node.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' })
  }
  // The sheet slides back down before it unmounts.
  const close = () => {
    if (leaving) return
    setLeaving(true)
    setTimeout(() => actions.closeOverlay(), SHEET_EXIT_MS)
  }
  useEscape(close)
  useCloseLayer(close)
  useEffect(() => {
    let stop = false
    let timer
    let seen = null
    stick.current = true
    first.current = true
    aimed.current = at ?? null
    setEntries(null)
    const load = async () => {
      const result = await actions.exchange(pair[0], pair[1])
      if (stop) return
      const key = JSON.stringify(result ?? [])
      if (key !== seen) { seen = key; setEntries(result ?? []) }
      timer = setTimeout(load, document.hidden ? 8000 : 2000)
    }
    void load()
    return () => { stop = true; clearTimeout(timer) }
  }, [pair[0], pair[1]])
  const left = roster.byId[pair[0]]
  const right = roster.byId[pair[1]]
  const flat = layoutOf(roster.prefs) === 'flat'
  let lastDay = 0
  return h('div', { className: 'bt-pane bt-exchange', style: { left: paneLeft }, 'data-leaving': leaving || undefined },
    h('div', { className: 'bt-dialog', role: 'dialog', 'aria-label': t('Bot exchange') },
      h('div', { className: 'bt-head' }, h('span', { className: 'bt-pill', style: { cursor: 'default' } },
        left ? h(BotMark, { bot: left, size: 22 }) : null, left?.name ?? '?',
        h('span', { className: 'bt-swap' }, '⇄'),
        right ? h(BotMark, { bot: right, size: 22 }) : null, right?.name ?? '?')),
      h('div', { ref: log, onScroll: measure, className: 'bt-dialog-log', role: 'log', 'aria-label': t('Bot exchange transcript') },
        entries === null ? h('div', { className: 'bt-hint' }, t('Loading…'))
          : entries.length === 0 && pausedHere.length === 0 ? h('div', { className: 'bt-hint' }, t('No messages yet'))
            : h(Fragment, null,
              entries.map((entry) => {
                const bot = roster.byId[entry.from] ?? { id: entry.from, name: t('You'), color: 'gray' }
                const showDay = entry.time - lastDay > 30 * 60 * 1000
                lastDay = entry.time
                if (entry.role === 'cancelled' || entry.role === 'stopped') {
                  const ref = entry.workRef ? ` #${entry.workRef}` : ''
                  const label = entry.role === 'cancelled'
                    ? t('{name} cancelled work{ref}: {reason}', { name: bot.name, ref, reason: stripLongNote(entry.text) })
                    : t('{name} stopped the turn: {reason}', { name: bot.name, reason: stripLongNote(entry.text) })
                  return h(Fragment, { key: entry.id },
                    showDay ? h('time', { className: 'bt-time' }, dayLabel(entry.time)) : null,
                    h('div', { className: 'bt-event' }, label))
                }
                // A long message comes with its start only; the rest is read on request.
                const whole = entry.length === undefined ? undefined : { length: entry.length, load: () => actions.exchangeText(entry.id, entry.from, entry.to) }
                const lead = h('span', { className: 'bt-lead' }, h(BotMark, { bot: bot, size: 22 }))
                const tag = roleTagOf(entry.role)
                const knownBot = roster.byId[entry.from]
                const exchangeSessionId = knownBot?.sessionId ?? knownBot?.id
                return h(Fragment, { key: entry.id },
                  showDay ? h('time', { className: 'bt-time' }, dayLabel(entry.time)) : null,
                  h('div', { className: `bt-group-msg${hit === entry.id ? ' bt-exchange-hit' : ''}`, 'data-exchange-id': entry.id },
                    h('span', { className: 'bt-group-name', style: flat ? undefined : { color: inkText(colorOf(bot)) } },
                      flat ? lead : null,
                      bot.name,
                      entry.workRef ? h('span', { className: 'bt-tag', style: { marginLeft: '6px' } }, `#${entry.workRef}`) : null,
                      tag ? h('span', { className: 'bt-tag', style: { marginLeft: '4px' } }, tag) : null),
                    h(Bubbles, { texts: [stripLongNote(entry.text)], roster, selfId: bot.id, actions, ...(exchangeSessionId ? { sessionId: exchangeSessionId } : {}), whole, lead: flat ? null : lead })))
              }),
              pausedHere.map(item => h(WorkPauseCard, { key: item.id, work: item, roster, actions, inline: true })))),
      h('div', { className: 'bt-dialog-foot' }, h('button', { type: 'button', className: 'bt-soft', onClick: close }, t('Close Chat'))),
      entries !== null && offBottom
        ? h('button', {
          type: 'button', className: 'bt-exchange-jump', 'aria-label': t('Jump to latest'), title: t('Jump to latest'),
          onClick: toLatest,
        }, h(ArrowDownIcon))
        : null))
}
