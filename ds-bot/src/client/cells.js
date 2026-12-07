import { createElement as h, Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MarkdownText, writeClipboard } from './dsh-primitives.js'
import { syncHostAncestors } from './chat-room.js'
import { deferContent } from './progressive-content.js'
import { inkText } from './inks.js'
import { linkMentions, normalizeFileLinks, mentionTarget, dayLabel, contentText, stripHeader, stripToolCallTags, isHiddenTurn, isRelayContext, relaysBefore, relayPart, commRunOf, toolName, toolArgs, reminderPrompts, elapsedLabel, clockLabel, messageClock } from './text.js'
import { metaToolTextName } from '../shared/meta-tools.js'
import { splitQuote, QuoteCard } from './quote.js'
import { SmileIcon, ReplyIcon, DotsIcon, CheckIcon, DownloadIcon, CopyIcon, GoalIcon, MemoryIcon } from './icons.js'
import { ChangesCard } from './changes-card.js'
import { goalEventText } from './goal.js'
import { colorOf, toolState, BotMark, RoomAvatar } from './mark.js'
import { CellEmpty } from './cell-empty.js'
import { AskUserCell, SettledQuestion } from './questions.js'
import { MailToolCell } from './connectors.js'
import { AnsweredReply, ClosedView, WidgetCell } from './widget-cell.js'
import { SecretToolCell } from './secret-card.js'
import { HandoffCall } from './handoff-card.js'
import { AppAccessCall, ComputerCallRow, ComputerHandoffCall } from './computer.js'
import { mdLabels, t } from './i18n.js'
import { call } from './api.js'
import { failureLabel, extractProviderReason, failureLabelWithStatus, shouldShowProviderReason } from './diagnostics.js'
import { failureFacts } from './turn-error.js'
import { turnReasoning, turnActivity, thinkingStep, opensReply, stepLiveActivity } from './turn-reasoning.js'
import { compressedRelayPreview, parseReplies, presentedFiles, relayRange, stackReplies } from '../shared/group-replies.js'
import { messageAnchor } from './message-jump.js'
import { safeRenderCard } from './error-boundary.js'
import { FOLD_AT, FOLD_HUGE, stripLongNote, useFold } from './fold.js'
import { ReplyGuide } from './reading.js'
import { noHover, useViewport, viewBottom } from './motion.js'
import { placeToolbar, rectOf, registerOpenToolbar, closeOtherToolbars } from './message-toolbar.js'
import { createHoverLinger, HOVER_LINGER_MS } from './hover-linger.js'
import { BtwCardView } from './btw.js'
import { partIndexOf, withBtwRows } from './btw-model.js'
import { ViaTag, EarlierUserAttachments, PresentedFiles } from './user-message.js'
import { botReactionIdentity, firstPendingLegacyKey, postReactionIdentity, readReactionsFor } from './reaction-key.js'
import { layoutOf, thinkingShown } from './themes.js'

export { clockLabel }

export const TOOL_ROSTER_FIELDS = ['bots', 'byId', 'rooms', 'roomsById', 'exchangeTurns', 'prefs', 'closedCards', 'questions', 'views', 'secrets', 'secretRequests', 'connectors', 'connectorRequests', 'mailRequests', 'browser', 'computer']

// -------------------------------------------------------------------------
// Chat cells


const useNullUi = () => null

// `lead` (a sender avatar in group chats) sits beside the last bubble, in the same
// row, so it lines up with the bubble whether or not reactions hang below it.
// `fold`: past what a bubble folds (fold.js); `whole`: the last text is only the start
// of its message (see useFold). `time` marks the bubbles' message below them; a caller
// whose own head already shows one (the flat speaker line, the group name row) leaves it unset.
export function Bubbles({ texts, roster, selfId, actions, streaming, sessionId, msgKey, legacyMsgKeys, useUi, lead, mentions, fold = FOLD_AT, whole, time, mentionTime = time, mentionTimesByText, mentionRefsByText, textInteractionSource }) {
  const onClick = (event) => {
    const target = mentionTarget(event)
    if (target === null) return
    event.preventDefault()
    event.stopPropagation()
    actions.openSession(target)
  }
  const cleaned = texts.map((text, sourceIndex) => ({ text: stripToolCallTags(text), sourceIndex })).filter(({ text }) => text.trim() !== '')
  const useReadUi = useUi ?? useNullUi
  const ownReactions = useReadUi(state => (msgKey ? state?.reactions?.[msgKey] ?? null : null))
  const firstLegacyKey = useReadUi(state => (msgKey ? firstPendingLegacyKey(state?.reactions, msgKey, legacyMsgKeys) : null))
  const allReactions = useReadUi(state => (firstLegacyKey ? state?.reactions ?? null : null))
  const reactions = useMemo(
    () => (firstLegacyKey ? readReactionsFor(allReactions, msgKey, legacyMsgKeys) : ownReactions),
    [firstLegacyKey, allReactions, ownReactions, msgKey, legacyMsgKeys],
  )
  useEffect(() => {
    if (firstLegacyKey && msgKey) actions?.migrateReactions?.(msgKey, legacyMsgKeys)
  }, [firstLegacyKey, msgKey, legacyMsgKeys, actions])
  return h('div', { className: 'bt-astack', 'data-lead': lead ? '' : undefined, onClickCapture: onClick },
    cleaned.map(({ text, sourceIndex }, index) => {
      const last = index === cleaned.length - 1
      return h(Bubble, {
        key: index, text, index, roster, selfId, actions, sessionId, msgKey, legacyMsgKeys, mentions, fold, textInteractionSource,
        mentionTime: mentionTimesByText === undefined ? mentionTime : mentionTimesByText[sourceIndex],
        mentionRefs: mentionRefsByText?.[sourceIndex],
        picked: msgKey ? reactions?.[index] ?? [] : [],
        live: streaming && last,
        lead: lead && last ? lead : null,
        whole: last ? whole : undefined,
      })
    }),
    Number.isFinite(time) ? h('div', { className: 'bt-utime', title: clockLabel(time) }, messageClock(time)) : null)
}

// A folded message's last code block shows only its start; DS Bot draws its own
// copy control for it, bound to the whole block. DSH's and the app's copy
// buttons live in the block's banner and their markup differs, so none of
// theirs is intercepted or cloned.
function FoldCodeCopy({ code, actions }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      if (typeof code === 'function' && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        // Safari needs the clipboard write inside the click, before the attachment loads.
        const text = Promise.resolve().then(code).then(value => new Blob([value], { type: 'text/plain' }))
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })])
      } else {
        const text = typeof code === 'function' ? await code() : code
        if (!await writeClipboard(text)) throw new Error('Could not copy the code block')
      }
      setCopied(true); setTimeout(() => setCopied(false), 1000)
    } catch (error) { actions?.reportError?.(error, 'copy') }
  }
  return h('button', { type: 'button', className: 'bt-tool bt-fold-copy', 'aria-label': copied ? t('Copied') : t('Copy'), title: copied ? t('Copied') : t('Copy'), onClick: copy }, copied ? h(CheckIcon) : h(CopyIcon))
}

// A folded message's last code block shows only its start. The start is not
// given to the host's Markdown — its block would carry a copy bound to the
// part shown — so DS Bot draws the part itself, with a copy bound to the
// whole block. `body` renders the markdown before the block.
const foldArea = (body, code, codeHead, actions) => (code === undefined ? body
  : h('div', { className: 'bt-fold-code' },
    body,
    h('pre', { className: 'bt-fold-pre' }, h('code', null, codeHead)),
    h(FoldCodeCopy, { code, actions })))

function Bubble({ text, index, roster, selfId, actions, sessionId, msgKey, legacyMsgKeys, mentions, fold, picked, live, lead, whole, mentionTime, mentionRefs, textInteractionSource }) {
  const { shown, folded, control, code, codeHead, shownMentionRefs } = useFold(text, { limit: fold, whole, live, mentionRefs })
  const key = msgKey ? `${msgKey}:${index}` : undefined
  const body = shown === '' ? null : deferContent(h(MarkdownText, { text: linkMentions(normalizeFileLinks(shown), roster.bots, selfId, mentionTime, shownMentionRefs), streaming: live, labels: mdLabels(), variant: 'compact', fileMentions: mentions }), { text: shown, live })
  const row = useRef(null)
  const bubble = useRef(null)
  const toolsId = useRef(Symbol('message-tools'))
  // Touch has no hover: a tap on the bubble opens its tools, a tap elsewhere
  // closes them. Interactive targets keep their own meaning.
  const [toolsOpen, setToolsOpen] = useState(false)
  const [toolsHover, setToolsHover] = useState(false)
  // The strip floats 6px beside the bubble: its hover has to survive the gap.
  const linger = useRef(null)
  if (linger.current === null) linger.current = createHoverLinger(value => setToolsHover(value), { ms: HOVER_LINGER_MS })
  useEffect(() => () => linger.current?.dispose(), [])
  const holdTools = () => linger.current?.hold()
  const releaseTools = () => linger.current?.release()
  useDismiss(toolsOpen, () => setToolsOpen(false), [row])
  useEffect(() => {
    if (!toolsOpen) return undefined
    return registerOpenToolbar(toolsId.current, () => setToolsOpen(false))
  }, [toolsOpen])
  const tapTools = (event) => {
    if (!noHover() || event.target instanceof Element && event.target.closest('a,button,input,textarea,select,pre,code,[role=button],[role=link]')) return
    if (toolsOpen) { setToolsOpen(false); return }
    closeOtherToolbars(toolsId.current)
    setToolsOpen(true)
  }
  // A pointer hovers; the strip is placed by the same clamp as a tap so a narrow window
  // cannot grow a horizontal scrollbar either.
  const hoverTools = () => { if (!noHover()) holdTools() }
  const leaveTools = () => { if (!noHover()) releaseTools() }
  // Keyboard focus reaches the same strip and keeps it while focus stays in the row.
  const focusTools = () => holdTools()
  const blurTools = (event) => {
    const next = event.relatedTarget
    if (next instanceof Node && event.currentTarget.contains(next)) return
    releaseTools()
  }
  const area = foldArea(body, code, codeHead, actions)
  return h('div', { ref: row, className: 'bt-msg', onClick: tapTools, onMouseEnter: hoverTools, onMouseLeave: leaveTools, onFocus: focusTools, onBlur: blurTools },
    h('div', { className: 'bt-msg-line' },
      lead,
      h('div', { ref: bubble, className: 'bt-bubble', 'data-folded': folded || undefined, 'data-text-interaction-source': textInteractionSource ? '' : undefined },
        control ? h('div', { className: 'bt-fold-body' }, area) : area,
        control),
      h(ReplyGuide, { box: bubble, active: !live && !folded }),
      live ? null : h(MessageTools, { text: folded ? text : shown, name: roster.byId[selfId]?.name ?? t('Bot'), bot: roster.byId[selfId], sessionId, react: key ? emoji => actions.toggleReaction(msgKey, index, emoji, legacyMsgKeys) : undefined, actions, open: toolsOpen, hovered: toolsHover, hold: holdTools, release: releaseTools, bubbleRef: bubble })),
    picked.length ? h('div', { className: 'bt-reacts' }, picked.map(emoji => h('button', {
      key: emoji, type: 'button', className: 'bt-react', 'aria-label': t('Remove reaction {emoji}', { emoji }), onClick: () => actions.toggleReaction(msgKey, index, emoji, legacyMsgKeys),
    }, emoji))) : null)
}

const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']
// Half the reaction strip: six 32px buttons at 2px gaps plus its own padding and
// the 8px margin it keeps from the screen edge.
const STRIP_HALF = (REACTIONS.length * 34 + 10) / 2 + 8

// Closes a popover on a press outside the given elements or on Escape.
function useDismiss(open, close, refs) {
  useEffect(() => {
    if (!open) return undefined
    const onDown = (event) => {
      if (refs.some(ref => ref.current?.contains(event.target))) return
      close()
    }
    const onKey = (event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('touchstart', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('touchstart', onDown); window.removeEventListener('keydown', onKey, true) }
  }, [open])
}

const clampValue = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high))

// Every visible line of text in the transcript except the message the strip belongs to,
// as boxes: a strip placed in a margin may not sit on a time, sender or neighbour's words.
const textBoxesNear = (root, exclude) => {
  const boxes = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node !== null) {
    if (node.nodeValue?.trim() && !exclude.contains(node)) {
      const range = document.createRange()
      range.selectNodeContents(node)
      for (const rect of range.getClientRects()) {
        if (rect.width > 0 && rect.height > 0) boxes.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })
      }
    }
    node = walker.nextNode()
  }
  return boxes
}

const hitsText = (rect, boxes) => boxes.some(box => rect.left < box.right && box.left < rect.right && rect.top < box.bottom && box.top < rect.bottom)

// The hover toolbar beside a reply bubble: Add reaction, Reply, More. `open` is
// the touch fallback: a tap on the bubble toggles it (see Bubble).
function MessageTools({ text, name, bot, sessionId, react, actions, open: tapped, hovered = false, hold, release, bubbleRef = null }) {
  const [panel, setPanel] = useState(null)
  // A panel that is already open keeps the strip placed, even after the pointer left
  // the row to reach into the panel.
  const active = tapped || hovered || panel !== null
  // The anchor element is kept, not its rect: the visible viewport can move
  // (on-screen keyboard) while the popover is open.
  const [copied, setCopied] = useState(false)
  const tools = useRef(null)
  const pop = useRef(null)
  const tick = useViewport(active || panel !== null)
  // A tap puts the strip outside the bubble: beside it when the column has room, on a
  // line above or below it when it does not. Measured before paint, so it never covers
  // the words waiting for a layout pass.
  const [placed, setPlaced] = useState(null)
  useLayoutEffect(() => {
    if (!active) { setPlaced(null); return undefined }
    let frame = 0
    const measure = () => {
      frame = 0
      const strip = tools.current
      const anchor = bubbleRef?.current
      const line = strip?.parentElement
      if (strip === null || strip === undefined || anchor === null || anchor === undefined || line === null || line === undefined) return
      const bubble = rectOf(anchor)
      if (bubble === null) return
      const buttons = [...strip.querySelectorAll('.bt-tool')]
      const toolbar = rectOf(strip)
      const buttonWidth = buttons.length === 0 ? toolbar?.width ?? 44 : Math.max(...buttons.map(button => button.offsetWidth))
      const buttonHeight = buttons.length === 0 ? toolbar?.height ?? 44 : Math.max(...buttons.map(button => button.offsetHeight))
      // A row of 44px tools needs more room than a phone leaves beside a wide bubble; as a
      // column it is one button wide and fits that margin without taking a neighbour's line.
      const row = { width: buttons.reduce((sum, button) => sum + button.offsetWidth, 0) + 2 * Math.max(0, buttons.length - 1) + 4, height: buttonHeight + 4 }
      const stack = { width: buttonWidth, height: buttons.reduce((sum, button) => sum + button.offsetHeight, 0) + 2 * Math.max(0, buttons.length - 1) }
      const viewport = { width: window.innerWidth, height: viewBottom() }
      const boxes = textBoxesNear(line.closest('[data-conversation-scroll]') ?? document.body, anchor.closest('.bt-msg') ?? anchor)
      const candidates = []
      const consider = (spot, stacked) => {
        if (spot === null || spot === undefined) return
        const size = stacked ? stack : row
        if (hitsText({ left: spot.left, top: spot.top, right: spot.left + size.width, bottom: spot.top + size.height }, boxes)) return
        candidates.push({ spot, stacked })
      }
      for (const stacked of [false, true]) consider(placeToolbar({ bubble, toolbar: stacked ? stack : row, viewport }), stacked)
      // Pin to the viewport's margin when the gap beside the bubble is taken by a label.
      for (const stacked of [true, false]) {
        const size = stacked ? stack : row
        const top = clampValue(bubble.top + (bubble.height - size.height) / 2, 8, viewport.height - size.height - 8)
        if (viewport.width - size.width - 8 >= bubble.right + 2) consider({ side: 'right', left: viewport.width - size.width - 8, top }, stacked)
        if (8 + size.width <= bubble.left - 2) consider({ side: 'left', left: 8, top }, stacked)
      }
      const picked = candidates[0] ?? { spot: placeToolbar({ bubble, toolbar: stack, viewport }), stacked: true }
      const origin = line.getBoundingClientRect()
      // The bridge that carries a hover across to the strip has to span the gap this
      // placement leaves: 6px beside the bubble, more when the strip was pinned to the margin.
      const size = picked.stacked ? stack : row
      const bridge = picked.spot.side === 'right' ? Math.max(0, picked.spot.left - bubble.right)
        : picked.spot.side === 'left' ? Math.max(0, bubble.left - picked.spot.left - size.width)
          : null
      setPlaced({ side: picked.spot.side, left: picked.spot.left - origin.left, top: picked.spot.top - origin.top, stack: picked.stacked, bridge })
    }
    const schedule = () => { if (frame === 0) frame = requestAnimationFrame(measure) }
    measure()
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    return () => {
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
      if (frame !== 0) cancelAnimationFrame(frame)
    }
  }, [active, tick, bubbleRef])
  const close = () => setPanel(null)
  useDismiss(panel !== null, close, [tools, pop])
  const open = (kind, event) => { if (panel?.kind === kind) { close(); return } setPanel({ kind, node: event.currentTarget }) }
  const place = useMemo(() => {
    if (!panel) return null
    const rect = panel.node.getBoundingClientRect()
    const below = rect.bottom + 220 < viewBottom()
    return panel.kind === 'react'
      // The strip hangs off its center anchor: clamp the center so the strip
      // itself stays inside the viewport.
      ? { left: Math.min(Math.max(rect.left + rect.width / 2, STRIP_HALF), window.innerWidth - STRIP_HALF), top: rect.top - 6, '--bt-origin': 'bottom center' }
      : { left: Math.min(rect.left, window.innerWidth - 208), ...(below ? { top: rect.bottom + 4 } : { bottom: viewBottom() - rect.top + 4, '--bt-origin': 'bottom left' }) }
  }, [panel, tick])
  const copy = async () => {
    try {
      if (!await writeClipboard(text)) throw new Error(t('Could not copy the message'))
      setCopied(true)
      setTimeout(() => setCopied(false), 1000)
    } catch (error) {
      actions?.reportError?.(error, 'copy')
    }
  }
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }))
    const link = Object.assign(document.createElement('a'), { href: url, download: `${name}-message.md` })
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const item = (label, Icon, run) => h('button', { key: label, type: 'button', role: 'menuitem', onClick: () => { close(); run() } }, h(Icon), label)
  return h('div', {
    ref: tools, className: 'bt-tools',
    'data-open': panel !== null || tapped || undefined,
    'data-hover': hovered || undefined,
    'data-side': active && placed !== null ? placed.side : undefined,
    'data-stack': active && placed?.stack === true ? '' : undefined,
    // The pointer is on its way from the bubble to a tool, or is working one: never
    // hide under it. A press holds the strip until the click has run.
    onMouseEnter: () => hold?.(),
    onMouseLeave: () => release?.(),
    onPointerDown: () => hold?.(),
    onFocus: () => hold?.(),
    // The measured spot already carries the gap: the stylesheet's own margin would add
    // a second one, and the hover bridge below only spans the single gap.
    style: active && placed !== null ? { left: `${placed.left}px`, top: `${placed.top}px`, transform: 'none', marginLeft: '0px', ...(placed.bridge === null ? {} : { '--bt-bridge-w': `${placed.bridge}px` }) } : undefined,
  },
    react ? h('button', { type: 'button', className: 'bt-tool', 'aria-label': t('Add reaction'), title: t('Add reaction'), 'aria-expanded': panel?.kind === 'react', onClick: event => open('react', event) }, h(SmileIcon)) : null,
    sessionId ? h('button', {
      type: 'button', className: 'bt-tool', 'aria-label': t('Reply'), title: t('Reply'),
      onClick: (event) => {
        const line = event?.currentTarget?.closest?.('.bt-msg-line')
        const target = line?.querySelector('.bt-bubble') ?? line ?? bubbleRef?.current ?? null
        actions.quote(sessionId, text, bot, target)
      },
    }, h(ReplyIcon)) : null,
    h('button', { type: 'button', className: 'bt-tool', 'aria-label': t('More message actions'), title: t('More'), 'aria-haspopup': 'menu', 'aria-expanded': panel?.kind === 'more', onClick: event => open('more', event) }, copied ? h(CheckIcon) : h(DotsIcon)),
    panel?.kind === 'react' ? createPortal(h('div', { ref: pop, className: 'bt-react-strip', role: 'menu', 'aria-label': t('Reactions'), style: place },
      REACTIONS.map(emoji => h('button', { key: emoji, type: 'button', role: 'menuitem', 'aria-label': emoji, onClick: () => { close(); react(emoji) } }, emoji))), document.body) : null,
    panel?.kind === 'more' ? createPortal(h('div', { ref: pop, className: 'bt-menu', role: 'menu', 'aria-label': t('Message actions'), style: place },
      item(t('Copy'), CopyIcon, copy), item(t('Download'), DownloadIcon, download)), document.body) : null)
}

// A Turn's settled thinking time, fetched per count of settled steps: while a turn
// runs each new settled step refetches; scrolling back to a loaded turn reuses it.
const thinkingTimes = new Map()
function useThinkingMs({ sessionId, turn, settledSteps, skip }) {
  const key = `${sessionId}:${turn}:${settledSteps}`
  const [ms, setMs] = useState(() => thinkingTimes.get(key))
  useEffect(() => {
    if (skip || thinkingTimes.has(key)) { setMs(thinkingTimes.get(key)); return undefined }
    const control = new AbortController()
    call('thinking', { sessionId, turn }, control.signal)
      .then(value => { thinkingTimes.set(key, value?.ms); setMs(value?.ms) })
      .catch(() => {})
    return () => control.abort()
  }, [key, skip])
  return ms
}

// The row starts closed. Few readers go through a whole chain of thought, so when opened
// it shows the last lines and the box scrolls for the rest. It stays at the end as later
// steps add reasoning, unless the reader has scrolled up. While a step of the turn is
// thinking the row shows immediately and ticks (`at` backs the live clock so it counts
// the settled steps too); settled, it shows the turn's exact thinking time if known.
// A live turn's row moves to the step that reasons now, so whether the reader opened it
// and where they scrolled is kept per turn (`viewKey`), not per row.
// Extracts the first visible line of the latest reasoning paragraph for the collapsed summary preview.
export function thinkingPreviewLine(text) {
  if (typeof text !== 'string' || text.trim() === '') return ''
  const paragraphs = text.split(/\r?\n[ \t]*\r?\n/).map(part => part.trim()).filter(Boolean)
  const latest = paragraphs.at(-1) ?? ''
  const firstLine = latest.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? ''
  return firstLine
    .replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const rowViews = new Map()
export function ThinkingRow({ text, live, at, ms, viewKey, textInteractionSource }) {
  const box = useRef(null)
  const view = useRef(rowViews.get(viewKey))
  const atEnd = useRef(view.current?.atEnd ?? true)
  const [open, setOpen] = useState(view.current?.open ?? false)
  const [fade, setFade] = useState(undefined)
  const remember = patch => { if (viewKey !== undefined) rowViews.set(viewKey, { ...rowViews.get(viewKey), ...patch }) }
  const measure = () => {
    const el = box.current
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 2
    remember({ atEnd: atEnd.current, top: el.scrollTop })
    const above = el.scrollTop > 0
    setFade(above && !atEnd.current ? 'both' : above ? 'top' : !atEnd.current ? 'bottom' : undefined)
  }
  const toggle = event => {
    const next = event.currentTarget.open
    if (next) atEnd.current = true
    remember({ open: next })
    setOpen(next)
  }
  useLayoutEffect(() => {
    if (!open) return
    const el = box.current
    const restore = view.current
    view.current = undefined
    if (atEnd.current) el.scrollTop = el.scrollHeight
    else if (restore?.top !== undefined) el.scrollTop = restore.top
    measure()
  }, [text, open])
  const title = live ? t('Thinking') : t('Thought it through')
  const preview = useMemo(() => (open ? '' : thinkingPreviewLine(text)), [open, text])
  const safeText = typeof text === 'string' ? text : ''
  return h('details', { className: 'bt-think', open, onToggle: toggle },
    h('summary', null, title,
      live && at !== undefined ? h(Elapsed, { at, className: 'bt-think-time' }) : null,
      !live && ms !== undefined ? h('span', { className: 'bt-think-time' }, `· ${elapsedLabel(Math.max(1000, ms))}`) : null,
      !open && preview !== '' ? h('span', { className: 'bt-think-preview', title: preview }, preview) : null),
    h('div', { ref: box, className: 'bt-think-text', role: 'region', 'aria-label': title, tabIndex: 0, 'data-fade': fade, 'data-text-interaction-source': textInteractionSource && !live ? '' : undefined, onScroll: measure },
      open && safeText !== '' ? h(MarkdownText, { text: safeText, streaming: live, labels: mdLabels(), variant: 'compact' }) : null))
}

// The aggregated action lines of a Turn draw as one collapsed disclosure row:
// the count in the summary, the lines hidden inside until it opens.
export function AgentActivityRow({ lines, viewKey }) {
  const box = useRef(null)
  const view = useRef(rowViews.get(viewKey))
  const atEnd = useRef(view.current?.atEnd ?? true)
  const [open, setOpen] = useState(view.current?.open ?? false)
  const [fade, setFade] = useState(undefined)
  const remember = patch => { if (viewKey !== undefined) rowViews.set(viewKey, { ...rowViews.get(viewKey), ...patch }) }
  const measure = () => {
    const el = box.current
    if (!el) return
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 2
    remember({ atEnd: atEnd.current, top: el.scrollTop })
    const above = el.scrollTop > 0
    setFade(above && !atEnd.current ? 'both' : above ? 'top' : !atEnd.current ? 'bottom' : undefined)
  }
  const toggle = event => {
    const next = event.currentTarget.open
    if (next) atEnd.current = true
    remember({ open: next })
    setOpen(next)
  }
  const signature = lines.join('\n')
  useLayoutEffect(() => {
    if (!open) return
    const el = box.current
    if (!el) return
    const restore = view.current
    view.current = undefined
    if (atEnd.current) el.scrollTop = el.scrollHeight
    else if (restore?.top !== undefined) el.scrollTop = restore.top
    measure()
  }, [signature, open])
  const title = lines.length === 1 ? t('1 action') : t('{count} actions', { count: lines.length })
  return h('details', { className: 'bt-think bt-agent-acts', open, onToggle: toggle },
    h('summary', null, title),
    h('div', { ref: box, className: 'bt-think-text bt-agent-activity', role: 'region', 'aria-label': title, tabIndex: 0, 'data-fade': fade, onScroll: measure },
      lines.map((line, index) => h('div', { key: index, className: 'bt-agent-act', title: line },
        h('span', { className: 'bt-agent-act-mark', 'aria-hidden': true }),
        h('span', { className: 'bt-agent-act-text' }, activityParts(line))))))
}

// The files a finished turn changed or delivered, linked from inline code in its
// reply as in DSH's own chat. DSH resolves them for the step that closes the turn.
function useFileMentions({ node, openFile, fileMentions, useTurnData }) {
  const tail = useTurnData?.('turn-tail')
  const location = node.location
  const turn = location?.kind === 'turn' || location?.kind === 'step' ? location.turn : undefined
  const seq = node.data.finalNode?.seq
  return useMemo(() => {
    if (typeof fileMentions !== 'function' || turn?.status !== 'closed' || seq === undefined) return undefined
    return tail?.closing?.finalNode.seq === seq ? fileMentions({ turn, seq, openFile }) : undefined
  }, [fileMentions, openFile, seq, tail, turn])
}

export function AssistantCell({ node, groupPart, sessionId, openFile, fileMentions, useTurnData, useRoster, useUi, useTurnSteps, useTurnContext, actions }) {
  const roster = useRoster(value => value)
  const data = node.data
  const steps = useTurnSteps(String(data.turn))
  const contexts = useTurnContext(String(data.turn))
  const mentions = useFileMentions({ node, openFile, fileMentions, useTurnData })
  const hidden = Boolean(roster.roomsById[sessionId]) || isHiddenTurn(roster, sessionId, data.turn)
  const texts = groupPart === 'reasoning' ? [] : data.blocks
    .filter(block => block.kind === 'text')
    .map(block => stripToolCallTags(block.text))
    .filter(text => text.trim() !== '')
  const running = data.status === 'running'
  const textInteractionSource = data.status === 'settled' && data.finalNode?.messageId !== undefined
  const members = steps.length ? steps : [data]
  const shown = thinkingShown(roster.prefs)
  const reasoning = groupPart === 'response' || !shown ? '' : turnReasoning(steps, data)
  const activity = groupPart === 'response' || !shown ? [] : turnActivity(steps, data)
  const liveActivity = groupPart === 'response' || !running ? undefined : stepLiveActivity(data)
  // A live step of the same Turn keeps the row ticking even when it sits on an
  // earlier step's cell.
  const thinking = groupPart === 'response' || !shown ? undefined : thinkingStep(members)
  const ms = useThinkingMs({ sessionId, turn: data.turn, settledSteps: members.filter(step => step.status !== 'running').length, skip: hidden || reasoning === '' })
  // A streaming reply stands in for the activity row; an in-flight local-agent
  // action feeds it a quiet status phrase while the transcript stays clean.
  const hasSubagent = running && data.blocks.some(block => block.kind === 'reasoning' && String(block.text ?? '').includes('▸ Subagent'))
  const textLen = hasSubagent ? texts.reduce((sum, text) => sum + text.length, 0) : 0
  useLiveNote(actions, sessionId, `text:${node.key ?? data.seq}`, !hidden && running && texts.length > 0 ? (hasSubagent ? { text: true, len: textLen } : { text: true }) : null)
  useLiveNote(actions, sessionId, `agent:${node.key ?? data.seq}`, !hidden && liveActivity !== undefined ? localActivityNote(liveActivity) : null)
  if (hidden) return h(CellEmpty)
  // A relay spliced mid-turn is a 'context' node, hidden from the chat flow on
  // DSH 0.2; the step that answers it shows the event line where it was read,
  // once, in the step's first cell.
  const relays = relayPart(data, groupPart) ? relaysBefore(contexts, steps, data) : []
  if (texts.length === 0 && !reasoning && relays.length === 0 && activity.length === 0) return h(CellEmpty)
  const selfId = roster.byId[sessionId]?.id ?? sessionId
  // The flat layout heads a reply with who speaks, once per Turn: in the step that opens
  // it, in that step's reasoning part when the reasoning or collapsed actions show there.
  const speaker = layoutOf(roster.prefs) === 'flat' ? roster.byId[sessionId] : undefined
  const hasLeadingThought = shown && (turnReasoning(steps, data) !== '' || turnActivity(steps, data).length > 0)
  const head = speaker !== undefined && opensReply(steps, data, shown)
    && (reasoning !== '' || activity.length > 0 || (texts.length > 0 && !(groupPart === 'response' && hasLeadingThought)))
  return h(Fragment, null,
    relays.map(relay => {
      const source = relay.source
      const sender = roster.byId[source.senderSessionId] ?? { id: source.senderSessionId, name: source.senderName ?? t('a Bot'), color: 'gray' }
      return h(EventLine, {
        key: relay.seq,
        prefix: source.role === 'stopped' ? t('Stopped by') : source.role === 'reply' ? t('Reply from') : t('Message from'),
        bots: [sender],
        onOpen: () => { if (sender.id) actions.openExchange(selfId, sender.id, source.exchangeId) },
        whole: true,
      })
    }),
    head ? h(SpeakerHead, { bot: speaker, time: data.time }) : null,
    activity.length ? h(AgentActivityRow, { lines: activity, viewKey: `act:${sessionId}:${data.turn}` }) : null,
    reasoning ? h(ThinkingRow, {
      text: reasoning, live: thinking !== undefined, viewKey: `${sessionId}:${data.turn}`, textInteractionSource,
      // The live clock counts the settled steps too: backing `at` by the settled
      // time makes one Elapsed show settled + running.
      ...(thinking !== undefined ? { at: typeof thinking.time === 'number' ? thinking.time - (ms ?? 0) : undefined } : { ms }),
    }) : null,
    texts.length ? (() => {
      const eventSeq = data.finalNode?.seq ?? data.seq
      const reactionId = running
        ? null
        : botReactionIdentity({
          partSessionId: sessionId,
          sessionId,
          roster,
          seq: eventSeq,
          turn: data.turn,
          step: data.step,
          time: data.time,
          nodeKey: node.key,
        })
      return h(Bubbles, {
        texts, roster, selfId, actions, streaming: running, sessionId,
        msgKey: reactionId?.key, legacyMsgKeys: reactionId?.legacy,
        useUi, mentions, fold: FOLD_HUGE, time: speaker === undefined ? data.time : undefined, textInteractionSource,
      })
    })() : null)
}

// `code` in an activity line is the command or path the agent works on.
const activityParts = line => line.split('`').map((part, index) => (index % 2 === 1 ? h('code', { key: index }, part) : part))

function EventLine({ prefix, bots, joiner = t('and'), onOpen, whole = false }) {
  if (whole && bots.length === 1) {
    return h('div', { className: 'bt-event' },
      h('button', { type: 'button', className: 'bt-event-whole', title: bots[0].name, onClick: () => onOpen?.(bots[0]) },
        h('span', null, prefix), h(BotMark, { bot: bots[0], size: 16 }), h('span', { className: 'bt-event-name' }, bots[0].name)))
  }
  const parts = []
  parts.push(h('span', { key: 'p' }, prefix))
  bots.forEach((bot, index) => {
    if (index > 0) parts.push(h('span', { key: `j${index}` }, joiner))
    parts.push(h('button', { key: bot.id ?? index, type: 'button', onClick: () => onOpen?.(bot) },
      h(BotMark, { bot, size: 16 }), bot.name))
  })
  return h('div', { className: 'bt-event' }, parts)
}

// The flat layout's head over a Bot's reply in its own chat: avatar, name, time.
function SpeakerHead({ bot, time }) {
  return h('div', { className: 'bt-group-name' },
    h('span', { className: 'bt-lead' }, h(BotMark, { bot, size: 22 })), bot.name,
    Number.isFinite(time) ? h('span', { className: 'bt-group-time', title: clockLabel(time) }, messageClock(time)) : null)
}

const CHAIN_BREAK_SEL = '.bt-group-msg, .bt-umsg, .bt-urow, [data-chat-flow-kind=user], [data-chat-flow-kind=command-input], [data-bt-flow-kind=user], [data-bt-flow-kind=command-input], .bt-q-inline, .bt-event, .bt-time-sep, .bt-new-sep, .bt-part-line, .bt-btw-card, .bt-learn-card'
export function syncGroupChains(flow) {
  const items = [...flow.querySelectorAll(CHAIN_BREAK_SEL)]
  for (let i = 0; i < items.length; i += 1) {
    const curr = items[i]
    if (!curr.classList.contains('bt-group-msg')) continue
    const prev = items[i - 1]
    const next = items[i + 1]
    const botId = curr.dataset.botId
    const chainPrev = Boolean(botId && prev?.classList.contains('bt-group-msg') && prev.dataset.botId === botId)
    const chainNext = Boolean(botId && next?.classList.contains('bt-group-msg') && next.dataset.botId === botId)
    if (chainPrev) curr.dataset.chainPrev = ''; else delete curr.dataset.chainPrev
    if (chainNext) curr.dataset.chainNext = ''; else delete curr.dataset.chainNext
    const turn = curr.closest('[data-bt-group-key]') ?? curr.closest('[data-chat-group-key]')
    if (turn) {
      if (chainPrev) turn.dataset.btChainPrev = ''; else delete turn.dataset.btChainPrev
      if (chainNext) turn.dataset.btChainNext = ''; else delete turn.dataset.btChainNext
    }
  }
}

const pendingFlows = new WeakSet()
function scheduleGroupChains(flow) {
  if (!flow || pendingFlows.has(flow)) return
  pendingFlows.add(flow)
  queueMicrotask(() => {
    pendingFlows.delete(flow)
    if (flow.isConnected !== false) syncGroupChains(flow)
  })
}

// One Bot message inside a group chat: avatar, name (with its group role), when it ran
// and how long it took, bubble. The flat layout moves the avatar from beside the last
// bubble to the head of the name row, so the text below runs the whole width.
// The host's checks on a final reply, as lines under it. A marker only tells the
// reader; it never asks the Bot to do anything again.
export function claimLines(claims) {
  if (claims === undefined || claims === null) return []
  const lines = []
  if (claims.inProgress === true) {
    lines.push({
      kind: 'inProgress',
      text: t('No background work detected'),
      detail: t('DS Bot has no recorded tool call or active background task for this reply.'),
    })
  }
  for (const path of claims.missingFiles ?? []) lines.push({ kind: 'file', text: t('File not found: {path}', { path }) })
  return lines
}

export function GroupMessage({ bot, text, texts = [text], files = [], openFile, room, sessionId, roster, actions, msgKey, legacyMsgKeys, useUi, whole, time, duration, claims, changes, mentionRefsByText, mentionTimesByText, anchorSessionId, turn, messageId, messageIds }) {
  const safeBot = bot && typeof bot === 'object' ? bot : { id: '', name: t('a Bot'), color: 'gray' }
  const ref = useRef(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el?.closest) return undefined
    syncHostAncestors(el)
    const flow = el.closest('[data-bt-flow]') ?? el.closest('[data-chat-flow]')
    if (!flow) return undefined
    scheduleGroupChains(flow)
    return () => scheduleGroupChains(flow)
  }, [safeBot.id])
  const lead = h('button', { type: 'button', className: 'bt-lead', 'aria-label': t("Open {name}'s chat", { name: safeBot.name }), onClick: () => safeBot.id && actions.openSession(safeBot.id) },
    h(BotMark, { bot: safeBot, size: 22 }))
  const flat = layoutOf(roster.prefs) === 'flat'
  const took = Number.isFinite(duration) && duration >= 1000 ? elapsedLabel(duration) : undefined
  // The Reply tool quotes into the composer of the chat on screen: a group that has split
  // its public chat keeps going in a new Session, while its room id stays the same.
  const quoteSession = sessionId ?? room?.sessionId ?? room?.id
  const visibleTexts = (Array.isArray(texts) ? texts : []).filter(entry => typeof entry === 'string' && entry !== '')
  const safeFiles = Array.isArray(files) ? files.filter(file => file !== null && typeof file === 'object') : []
  const fileList = presentedFiles(safeFiles)
  const filesOnly = visibleTexts.length === 0 && fileList.length > 0
  const fileCards = fileList.length > 0 ? h(PresentedFiles, { files: fileList, openFile, actions }) : null
  return h('div', { ref, className: 'bt-group-msg', 'data-bot-id': safeBot.id, ...messageAnchor(anchorSessionId, turn, 'response', messageId, messageIds) },
    h('span', { className: 'bt-group-name', style: flat ? undefined : { color: inkText(colorOf(safeBot)) } }, flat ? lead : null, safeBot.name,
      room?.admin === safeBot.id ? h('span', { className: 'bt-group-role' }, t('Admin')) : null,
      Number.isFinite(time) ? h('span', { className: 'bt-group-time', title: clockLabel(time) }, messageClock(time)) : null,
      took ? h('span', { className: 'bt-group-took', title: t('Ran for {duration}', { duration: took }) }, took) : null),
    filesOnly
      ? (flat ? fileCards : h('div', { className: 'bt-pfiles-row' }, lead, fileCards))
      : h(Fragment, null,
        h(Bubbles, { texts: visibleTexts, roster, selfId: safeBot.id, actions, sessionId: quoteSession, msgKey, legacyMsgKeys, useUi, lead: flat ? null : lead, whole, mentionTime: time, mentionTimesByText, mentionRefsByText, textInteractionSource: true }),
        fileCards),
    changes === undefined ? null : h(ChangesCard, { changes, actions }),
    claimLines(claims).map(line => h('div', { key: line.kind + line.text, className: `bt-claim bt-claim-${line.kind}`, role: 'status', title: line.detail ?? undefined }, line.text)))
}

// A centered event line that names a group chat and opens it.
function GroupEvent({ prefix, room, name, roster, actions }) {
  return h('div', { className: 'bt-event' },
    h('span', null, prefix),
    room ? h('button', { type: 'button', onClick: () => actions.openSession(room.id) }, h(RoomAvatar, { room, roster, size: 16 }), room.name)
      : name ? h('span', null, name) : null)
}

// The results a memory write answers with when it changed the memory, and the
// one that says the entry was there already.
const MEMORY_SAVED = /^(Saved to|Updated in|Removed from) /
const MEMORY_ALREADY = /^Already in /

// The words the memory tools take for a scope.
const MEMORY_TEAM = /^(team|团队|共享)$/i
const MEMORY_OWN = /^(own|me|mine|self|yours?|自己|我)$/i
const MEMORY_GROUP = /^(group|this group|群|本群|群聊)$/i

// Why a memory write changed nothing, in the interface language. The host's own
// words stay in the tool record: they can name the entries that were asked
// about, and the notice does not repeat them.
function memoryFailure(code) {
  if (!code) return undefined
  switch (code) {
    case 'memory/empty': return t('Write something to save')
    case 'memory/no-match': return t('No saved entry matched')
    case 'memory/refused':
    case 'memory/denied': return t('The memory refused this change')
    // A write that broke, and any failure this interface does not know.
    default: return t('The memory could not be changed')
  }
}

// A change remember or forget made, which opens the memory it changed. A
// refusal and a write that failed changed nothing, and say so, with the way
// into the memory panel.
function MemoryEvent({ sessionId, scope, tool, result, failed, code, roster, actions, findBot }) {
  const self = roster.byId[sessionId]
  const room = roster.roomsById[sessionId]
  const named = String(scope ?? '').trim()
  const team = MEMORY_TEAM.test(named)
  const other = team || named === '' ? undefined : findBot(named)
  const target = other && other.id !== self?.id ? other : self
  // The panel that shows the memory: the Bot's own, the group's in a group chat,
  // or none when the scope names a Bot that is not there.
  const panel = team ? self?.id
    : MEMORY_OWN.test(named) ? self?.id
      : MEMORY_GROUP.test(named) ? room?.id
        : named === '' ? (room?.id ?? self?.id)
          : other?.id
  if (!failed && MEMORY_ALREADY.test(result)) {
    // The entry was there already: a quiet line, and the panel shows it.
    return h('div', { className: 'bt-event' },
      panel === undefined ? h('span', null, h(MemoryIcon), t('Already saved')) : h('button', { type: 'button', onClick: () => actions.openMemory(panel) }, h(MemoryIcon), t('Already saved')))
  }
  if (!failed && MEMORY_SAVED.test(result)) {
    if (!target) return h(CellEmpty)
    const label = team ? t('Team memory updated') : target === self ? t('Memory updated') : t("Updated {name}'s memory", { name: target.name })
    return h('div', { className: 'bt-event' },
      h('button', { type: 'button', title: result, onClick: () => actions.openMemory(target.id) }, h(MemoryIcon), label))
  }
  // Nothing was saved. The reason is a short line of our own; what the host
  // said stays in the tool record.
  const reason = memoryFailure(code)
  const label = failed
    ? ((tool === 'forget' || tool === 'bot_forget') ? t("Couldn't remove from memory") : t("Couldn't save to memory"))
    : t('Memory not changed')
  return h('div', { className: 'bt-event bt-event-error', role: 'status', title: code },
    h('span', null, h(MemoryIcon), label),
    reason ? h('span', null, ` · ${reason}`) : null,
    panel === undefined ? null : h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => actions.openMemory(panel) }, t('Manage')))
}

export function PartLine({ time }) {
  return h('div', { className: 'bt-part-line', role: 'separator' }, Number.isFinite(time) ? h('span', null, dayLabel(time)) : null)
}

const scrollParent = (node) => {
  for (let at = node.parentElement; at; at = at.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(at).overflowY)) return at
  }
  return null
}

function EarlierUser({ row, sessionId, roster, actions, renderUserAttachments }) {
  const quoted = splitQuote(row.text)
  const { shown, folded, control, code, codeHead } = useFold(quoted ? quoted.body : row.text ?? '')
  const body = (quoted ? quoted.body : row.text) ? h(MarkdownText, { text: shown, labels: mdLabels(), variant: 'compact' }) : null
  const area = foldArea(body, code, codeHead, actions)
  const attachments = typeof renderUserAttachments === 'function'
    ? renderUserAttachments({ ...row, sessionId: row.sessionId ?? sessionId })
    : null
  return h('div', { className: 'bt-urow' }, attachments, h('div', { className: 'bt-ububble', 'data-folded': folded || undefined, 'data-text-interaction-source': body || code !== undefined ? '' : undefined },
    quoted ? h(QuoteCard, { quote: quoted.quote, roster }) : null,
    control ? h('div', { className: 'bt-fold-body' }, area) : area,
    control,
    row.images ? h('span', { className: 'bt-uimages', 'data-text-interaction-exclude': '' }, row.images === 1 ? t('1 image') : t('{count} images', { count: row.images })) : null),
    row.via ? h('div', { className: 'bt-utime' }, h(ViaTag, { via: row.via }), Number.isFinite(row.time) ? messageClock(row.time) : null) : null)
}

// Pure helpers for EarlierParts: merging skipped/multi-page earlier responses,
// keeping the closed-card reload key stable across later part switches, and trimming
// orphan part dividers.
export function earlierClosedKey(botParts, sessionId, closedCards) {
  const parts = Array.isArray(botParts) ? botParts : []
  const earlierParts = parts.includes(sessionId) ? parts.slice(0, parts.indexOf(sessionId)) : parts
  return JSON.stringify(earlierParts.map(part => [part, closedCards?.[part] ?? null]).filter(([, value]) => value !== null))
}

export function mergeEarlierPage(pages, page, fallbackPartIndex) {
  const incoming = Array.isArray(page.items) ? page.items : []
  const actualPartIndex = Number.isInteger(page.partIndex) ? page.partIndex : fallbackPartIndex
  const next = pages.slice()
  const at = next.findIndex(entry => entry.partIndex === actualPartIndex)
  // The host sends a part's aside cards on every page of that part.
  const btw = Array.isArray(page.btw) ? page.btw : (at >= 0 ? next[at].btw : [])
  if (at >= 0) next[at] = { partIndex: actualPartIndex, items: [...incoming, ...next[at].items], btw }
  else next.push({ partIndex: actualPartIndex, items: incoming, btw })
  next.sort((a, b) => a.partIndex - b.partIndex)
  return next
}

export function earlierItems(pages, { cursor, loading } = {}) {
  const items = []
  for (const page of pages) items.push(...withBtwRows(page.items, page.btw))
  // Drop trailing dividers from empty earlier parts right above the current part's own
  // divider, and drop leading dividers once all earlier history is loaded with nothing above.
  while (items.at(-1)?.kind === 'divider') items.pop()
  if (!cursor && !loading) {
    while (items[0]?.kind === 'divider') items.shift()
  }
  return { items, hasContent: items.some(item => item.kind !== 'divider') }
}

// The earlier parts of a Bot's own chat, above its current part as one conversation.
// Pages load from the host as the user scrolls up; a thin line marks where each
// part begins, the last one where the current part begins.
export function EarlierParts({ sessionId, roster, actions, useUi, openFile, renderUserAttachments }) {
  const [view, setView] = useState({ pages: [], cursor: undefined, loading: true, failed: false, startedAt: null })
  const top = useRef(null)
  const busy = useRef(false)
  const generation = useRef(0)
  const restore = useRef(null)
  const load = (cursor) => {
    if (busy.current) return
    const mine = generation.current
    // The host numbers a page by the same part index: cursor.part, or the part
    // before this one. A group's own Session chains `room.ownParts` + `sessionId`.
    const room = roster.roomsById[sessionId]
    const owner = roster.byId[sessionId] ?? (room === undefined ? undefined : { parts: room.ownParts, sessionId: room.sessionId })
    const partIndex = partIndexOf(owner, sessionId, cursor)
    busy.current = true
    setView(current => ({ ...current, loading: true, failed: false }))
    actions.earlier(sessionId, cursor).then((page) => {
      if (mine !== generation.current) return
      busy.current = false
      // The chat's scroller does not anchor content prepended above the viewport,
      // so the page keeps its distance from the end by hand.
      const scroller = top.current && scrollParent(top.current)
      if (scroller) restore.current = { scroller, fromEnd: scroller.scrollHeight - scroller.scrollTop }
      setView(current => ({
        pages: mergeEarlierPage(current.pages, page, partIndex),
        cursor: page.cursor, loading: false, failed: false, startedAt: page.startedAt ?? current.startedAt,
      }))
    }, () => {
      if (mine !== generation.current) return
      busy.current = false
      setView(current => ({ ...current, loading: false, failed: true }))
    })
  }
  const closedEarlier = earlierClosedKey(roster.byId[sessionId]?.parts, sessionId, roster.closedCards)
  useEffect(() => {
    generation.current += 1
    busy.current = false
    setView({ pages: [], cursor: undefined, loading: true, failed: false, startedAt: null })
    load(undefined)
    return () => { generation.current += 1 }
  }, [sessionId, closedEarlier])
  useLayoutEffect(() => {
    const pending = restore.current
    restore.current = null
    if (pending) pending.scroller.scrollTop = pending.scroller.scrollHeight - pending.fromEnd
  }, [view.pages])
  useEffect(() => {
    const node = top.current
    if (!node || view.loading || view.failed || !view.cursor || typeof IntersectionObserver !== 'function') return undefined
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(entry => entry.isIntersecting)) load(view.cursor)
    }, { root: scrollParent(node), rootMargin: '600px 0px 0px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [view.cursor, view.loading, view.failed])
  const removeBtw = cardId => setView(current => ({
    ...current,
    pages: current.pages.map(page => ({ ...page, btw: page.btw.filter(card => card?.id !== cardId) })),
  }))
  const { items } = earlierItems(view.pages, { cursor: view.cursor, loading: view.loading })
  const drawUserAttachments = renderUserAttachments ?? (row => h(EarlierUserAttachments, { row, sessionId: row.sessionId ?? sessionId }))
  return h('div', { className: 'bt-earlier', role: 'feed', 'aria-label': t('Earlier messages'), 'aria-busy': view.loading },
    h('div', { ref: top, className: 'bt-earlier-top' },
      view.loading ? h(Shimmer, null, t('Loading earlier messages…'))
        : view.failed ? h('button', { type: 'button', className: 'bt-soft', onClick: () => load(view.cursor) }, t('Couldn’t load earlier messages · Retry'))
          : view.cursor ? h('button', { type: 'button', className: 'bt-soft', onClick: () => load(view.cursor) }, t('Load earlier')) : null),
    h(ChatRows, { items, sessionId, roster, actions, useUi, onBtwDelete: removeBtw, openFile, renderUserAttachments: drawUserAttachments }),
    h(PartLine, { time: view.startedAt }))
}

// A Bot chat's entries as the host lists them (the `earlier` and `chat` endpoints): the
// Bot's messages in a row are one block, and a thin line marks where a part begins.
// `clock` adds the time separators: one above the first entry, and one after each pause.
export function ChatRows({ items, sessionId, roster, actions, useUi, clock = false, onBtwDelete, openFile, renderUserAttachments }) {
  const selfId = roster.byId[sessionId]?.id
  const rows = useMemo(() => mergeChatRows(items), [items])
  const claimedPostKeys = useMemo(() => {
    const claimed = new Set()
    for (const row of rows) {
      if (row.kind !== 'post') continue
      const owner = row.sessionId ?? sessionId
      if (!owner) continue
      if (row.seq !== undefined && row.seq !== null && row.seq !== '') claimed.add(`${owner}:post:${row.seq}`)
      if (Number.isFinite(row.time)) claimed.add(`${owner}:post:${row.time}`)
    }
    return claimed
  }, [rows, sessionId])
  let before
  return rows.flatMap((row, index) => {
    // Pages are prepended, so a row keeps its distance from the end.
    const key = rows.length - index
    const shown = safeRenderCard(
      () => chatRow(row, key, { sessionId, selfId, roster, actions, useUi, onBtwDelete, claimedPostKeys, openFile, renderUserAttachments }),
      { key, name: row.kind === 'post' ? 'post' : row.kind, resetKey: `${sessionId}:${key}`, actions },
    )
    // A part's first entry shows its time under the part's line, as a chat's first one does.
    if (row.kind === 'divider') {
      before = undefined
      return [shown]
    }
    const pause = clock && Number.isFinite(row.time) && (before === undefined || row.time - before >= SEPARATOR_GAP_MS)
    if (Number.isFinite(row.end ?? row.time)) before = row.end ?? row.time
    return pause ? [h('div', { key: `${key}:clock`, className: 'bt-time-sep', role: 'separator' }, clockLabel(row.time)), shown] : [shown]
  })
}

const countBubbleTexts = texts => texts.map(stripToolCallTags).filter(text => text.trim() !== '').length

// One row per assistant message: consecutive blocks with the same seq stay one
// bubble stack, while a new seq starts a new row. When a pre-upgrade view merged a
// whole run, `legacyRun` carries the old flat bubble offsets so old reactions can be
// distributed across the split rows.
function mergeChatRows(items) {
  const out = []
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (!item || typeof item !== 'object') continue
    const last = out.at(-1)
    if (item.kind === 'divider' && last?.kind === 'divider') {
      out[out.length - 1] = item
      continue
    }
    if (item.kind !== 'bot') {
      out.push(item)
      continue
    }
    const partKey = item.sessionId ?? null
    const spanStartTime = item.time
    const splitRuns = []
    let j = i
    while (j < items.length && items[j]?.kind === 'bot' && (items[j].sessionId ?? null) === partKey) {
      const head = items[j]
      const texts = [head.text]
      let end = head.time
      while (
        j + 1 < items.length
        && items[j + 1]?.kind === 'bot'
        && (items[j + 1].sessionId ?? null) === partKey
        && (head.seq !== undefined || items[j + 1].seq !== undefined ? items[j + 1].seq === head.seq : true)
      ) {
        j += 1
        texts.push(items[j].text)
        end = items[j].time
      }
      splitRuns.push({ head, texts, end, bubbleCount: countBubbleTexts(texts) })
      j += 1
    }
    i = j - 1
    let sharedSegments = null
    let offsets = null
    if (splitRuns.length > 1 && Number.isFinite(spanStartTime)) {
      offsets = []
      let cursor = 0
      sharedSegments = splitRuns.map((run) => {
        const offset = cursor
        offsets.push(offset)
        cursor += run.bubbleCount
        return {
          ...(run.head.seq !== undefined ? { seq: run.head.seq } : {}),
          ...(run.head.time !== undefined ? { time: run.head.time } : {}),
          offset,
          count: run.bubbleCount,
        }
      })
    }
    for (let r = 0; r < splitRuns.length; r += 1) {
      const { head, texts, end } = splitRuns[r]
      out.push({
        ...(head.sessionId !== undefined ? { sessionId: head.sessionId } : {}),
        ...(head.id !== undefined ? { id: head.id } : {}),
        ...(head.turn !== undefined ? { turn: head.turn } : {}),
        ...(head.seq !== undefined ? { seq: head.seq } : {}),
        ...(head.step !== undefined ? { step: head.step } : {}),
        ...(sharedSegments ? { legacyRun: { time: spanStartTime, offset: offsets[r], count: splitRuns[r].bubbleCount, segments: sharedSegments } } : {}),
        kind: 'bot',
        texts,
        time: head.time,
        end,
      })
    }
  }
  return out
}

// A member's message in a group's earlier part, as the live row shows it.
function GroupPostRow({ row, sessionId, roster, actions, useUi, onBtwDelete, claimedPostKeys, openFile }) {
  const poster = roster.byId[row.botId] ?? { id: row.botId, name: row.name ?? t('a Bot'), color: row.color ?? 'gray' }
  const partSessionId = row.sessionId ?? sessionId
  const reactionId = useUi
    ? postReactionIdentity({
      partSessionId,
      sessionId,
      roster,
      seq: row.seq,
      callId: row.callId,
      index: row.relayIndex,
      messageId: row.messageId,
      time: row.time,
      claimedKeys: claimedPostKeys,
    })
    : null
  return h(GroupMessage, {
    bot: poster, text: row.file ? stripLongNote(row.text) : row.text, texts: row.texts, files: row.files ?? row.presented, openFile, room: roster.roomsById[sessionId], sessionId, roster, actions,
    msgKey: reactionId?.key, legacyMsgKeys: reactionId?.legacy, time: row.time, duration: row.duration, claims: row.claims, changes: row.changes, useUi, onBtwDelete,
    whole: row.file ? { length: row.length, load: () => actions.fileText(row.file) } : undefined,
  })
}

// `useUi` gives a block its reactions and its Reply tool.
function chatRow(row, key, { sessionId, selfId, roster, actions, useUi, onBtwDelete, claimedPostKeys, openFile, renderUserAttachments }) {
  switch (row.kind) {
    case 'divider': return h(PartLine, { key, time: row.time })
    case 'user': return h(EarlierUser, { key, row, sessionId, roster, actions, renderUserAttachments })
    case 'answer': return h(AnsweredReply, { key, node: { data: row } })
    // A question or view card closed without an answer on it.
    case 'closed': return row.view === undefined
      ? h('div', { key, className: 'bt-q-inline' }, h(SettledQuestion, { question: row.question, closed: row.closed }))
      : h(ClosedView, { key, title: row.title, view: row.view, closed: row.closed })
    // A display-only view replays from the blueprint the host kept on the call.
    case 'view': return deferContent(h(WidgetCell, { key, sessionId, callId: row.callId, args: { text: name => name === 'title' ? row.title : undefined, value: name => name === 'view' ? row.view : undefined }, done: true, isError: false, roster, actions }), { key })
    case 'bot': {
      const partSessionId = row.sessionId ?? sessionId
      const reactionId = useUi
        ? botReactionIdentity({
          partSessionId,
          sessionId,
          roster,
          seq: row.seq,
          turn: row.turn,
          step: row.step,
          time: row.time,
          legacyRun: row.legacyRun,
        })
        : null
      const bubbles = h(Bubbles, { key, texts: row.texts, roster, selfId, actions, sessionId: useUi ? sessionId : undefined, msgKey: reactionId?.key, legacyMsgKeys: reactionId?.legacy, useUi, fold: FOLD_HUGE, textInteractionSource: true })
      const speaker = layoutOf(roster.prefs) === 'flat' ? roster.byId[selfId] : undefined
      return speaker ? h(Fragment, { key }, h(SpeakerHead, { bot: speaker, time: row.time }), bubbles) : bubbles
    }
    case 'btw': return h(BtwCardView, { key, card: row.card, sessionId, actions, onDeleted: onBtwDelete })
    case 'post': return h(GroupPostRow, { key, row, sessionId, roster, actions, useUi, onBtwDelete, claimedPostKeys, openFile })
    case 'relay': {
      // A round notice from a group_relay result on an earlier part, the row the
      // live chat draws for it.
      const reply = row.reply
      if (!reply || typeof reply !== 'object') return null
      const speaker = roster.byId[reply.botId] ?? { id: reply.botId, name: reply.name ?? t('a Bot'), color: reply.color ?? 'gray' }
      return h(RelayEvent, { key, reply, bot: speaker, sessionId, actions })
    }
    case 'event': {
      if (row.role === 'report') return h(GroupEvent, { key, prefix: t('Replies from'), room: roster.roomsById[row.roomId], name: t('a group chat'), roster, actions })
      const other = roster.byId[row.botId] ?? { id: row.botId, name: row.name ?? t('a Bot'), color: 'gray' }
      const prefix = { stopped: t('Stopped by'), reply: t('Reply from') }[row.role] ?? t('Message from')
      return h(EventLine, { key, prefix, bots: [other], onOpen: () => { if (selfId && other.id) actions.openExchange(selfId, other.id, row.id) }, whole: true })
    }
    default: return null
  }
}

export function TriggerCell({ node, sessionId, openFile, useRoster, useSessions, useTurnClock, useUi, actions }) {
  const roster = useRoster(value => value)
  const data = node.data
  const source = data.source !== null && typeof data.source === 'object' ? data.source : {}
  // Team state (exchanges) is keyed by the Bot id; Session state by the part shown.
  const selfId = roster.byId[sessionId]?.id ?? sessionId
  // A resumed handoff keeps the relayed message's source, but it opens a part, not a run.
  // A deferred request was already shown where the Bot read it mid-turn; the turn
  // that answers it adds no second line.
  const deferred = source.kind === 'bot' && source.deferred === true
  const relayed = isRelayContext(data)
  const turn = node.location?.turn?.turn ?? data.turn
  // Noted before paint so a folded line never flashes in before its run's first line.
  useLayoutEffect(() => {
    if (relayed) actions.noteTurnPeer(sessionId, turn, source.senderSessionId)
  }, [relayed, sessionId, turn, source.senderSessionId])
  const order = useSessions((list) => {
    const outline = list.projectionsBySession?.[sessionId]?.values?.turnOutline ?? list.byId[sessionId]?.projectionValues?.turnOutline
    return Array.isArray(outline) ? outline.map(entry => entry.turn).join(',') : ''
  })
  const peers = useTurnClock((state) => {
    if (!relayed) return ''
    const turns = state[sessionId] ?? {}
    return Object.keys(turns).filter(key => turns[key].peer !== undefined).map(key => `${key}:${turns[key].peer}`).join(',')
  })
  // A conversation opened for the first time since it began starts under the
  // unread divider, with its opening time below it.
  const visit = useUi(state => state.visits?.[sessionId])
  const hiddenTurns = roster.exchangeTurns[sessionId]
  const unreadOpening = useTurnClock((state) => {
    const first = openingTurn(state[sessionId], order, hiddenTurns)
    return first !== null && first.turn === turn && unseenSince(visit, first.start) ? clockLabel(first.start) : ''
  })
  const body = triggerBody()
  return unreadOpening
    ? h(Fragment, null, h('div', { className: 'bt-open-new' }, h(NewDivider), h('div', { className: 'bt-time-sep', role: 'separator' }, unreadOpening)), body)
    : (body ?? h(CellEmpty))

  function triggerBody() {
    if (source.kind === 'bot') {
      // A part opens with its handoff package, so the earlier parts go right above it.
      if (source.handoff === true) return h(EarlierParts, { sessionId, roster, actions, useUi })
      // Group turns belong to the group chat; the member's own chat stays one-to-one.
      // Background task handoff notices and computer handback notices are model-only context.
      if (source.role === 'kickoff' || source.role === 'room' || source.role === 'goal' || source.role === 'task-handoff' || source.role === 'handback') return null
      // The secret card itself shows what the user did; the note to the Bot stays out.
      if (source.role === 'secret') return null
      // A request the Bot read mid-turn is answered in this turn: the request line was drawn
      // where it was read, so this turn names who it answers instead of repeating the text.
      if (deferred) {
        const asker = roster.byId[source.senderSessionId] ?? { id: source.senderSessionId, name: source.senderName ?? t('a Bot'), color: 'gray' }
        return h(EventLine, { prefix: t('Answered'), bots: [asker], onOpen: bot => bot.id && actions.openExchange(selfId, bot.id, source.exchangeId), whole: true })
      }
      // A profile notice is the user's edit landing in the Bot's chat, not a peer
      // message: show it as an event, with no exchange to open.
if (source.role === 'update') return h('div', { className: 'bt-event' }, t('Profile updated'))
      if (source.role === 'post') {
        // A post logged into a running round already shows there, not again as a trigger.
        if (source.logged !== undefined) return null
        // A member's late failure, its work picked up after a restart, its work the user
        // stopped, or the end of its work shows as an event of the round it opens.
        if (source.failed !== undefined || source.resumed === true || source.stopped === true || source.done === true) return null
        const room = roster.roomsById[sessionId]
        const poster = roster.byId[source.senderSessionId] ?? { id: source.senderSessionId, name: source.senderName ?? t('a Bot'), color: 'gray' }
        // A post past what a message holds came as a file, with its start only.
        const file = source.length === undefined ? undefined : (data.content ?? []).find(block => block?.type === 'file')?.attachment
        const text = stripHeader(contentText(data.content))
        const postMessageId = typeof source.exchangeId === 'string' && source.exchangeId !== '' ? `post:${source.exchangeId}` : undefined
        const reactionId = postReactionIdentity({
          partSessionId: sessionId,
          sessionId,
          roster,
          seq: data.seq ?? node.key,
          messageId: postMessageId,
          time: data.time,
        })
        // A trigger's data carries no turn; its event seq is the one durable name of this post.
        return h(GroupMessage, {
          bot: poster, text: file ? stripLongNote(text) : text, files: presentedFiles(source.presented), openFile, room, sessionId, roster, actions, msgKey: reactionId?.key, legacyMsgKeys: reactionId?.legacy, useUi, time: data.time,
          claims: source.claims,
          changes: source.changes,
          whole: file ? { length: source.length, load: () => actions.fileText(file) } : undefined,
        })
      }
      if (source.role === 'report') {
        return h(GroupEvent, { prefix: t('Replies from'), room: roster.roomsById[source.roomId], name: t('a group chat'), roster, actions })
      }
      // A request carried on keeps its role, but its message line was shown already.
      if (source.role === 'resume' || source.resumed === true) return h('div', { className: 'bt-event' }, t('Picked up its work after a restart'))
      if (source.role === 'retry' || source.retried === true) return h('div', { className: 'bt-event' }, t('Asked to make the tool call it wrote as text'))
      // The repair card's Retry: the user's message is not sent again, nor is the note to the Bot.
      if (source.role === 'continue') return h('div', { className: 'bt-event' }, t('Went on after the failed turn'))
      const run = relayed ? commRunOf(
        order.split(',').filter(Boolean).map(Number),
        Object.fromEntries(peers.split(',').filter(Boolean).map(pair => [Number(pair.slice(0, pair.indexOf(':'))), pair.slice(pair.indexOf(':') + 1)])),
        turn,
        hiddenTurns,
      ) : null
      if (run === 'folded') return null
      const sender = roster.byId[source.senderSessionId] ?? { id: source.senderSessionId, name: source.senderName ?? t('a Bot'), color: 'gray' }
      const count = run?.count ?? (isHiddenTurn(roster, sessionId, turn) ? 2 : 1)
      // Peers may be named by any part of their chat, so they are matched by Bot.
      const bots = [sender]
      for (const peer of (run?.peerIds ?? []).map(id => roster.byId[id]).filter(Boolean)) {
        if (!bots.some(bot => bot.id === peer.id)) bots.push(peer)
      }
      return h(EventLine, {
        prefix: source.role === 'stopped' ? t('Stopped by') : count > 1 ? t('{count} messages with', { count }) : t('Message from'),
        bots,
        onOpen: bot => actions.openExchange(selfId, bot.id, source.exchangeId),
        whole: true,
      })
    }
    if (source.kind === 'schedule') {
      const prompts = reminderPrompts(contentText(data.content))
      return h('div', { className: 'bt-event' }, prompts.length > 0 ? t('Scheduled task: {text}', { text: prompts.join(' · ').slice(0, 80) }) : t('Routine started'))
    }
    if (source.kind === 'user-question-reply' || source.kind === 'goal') return null
    return h('div', { className: 'bt-event' }, contentText(data.content).slice(0, 80) || t('Update'))
  }
}

// The header's new-message pills look for the divider every frame; a query for it
// walks the whole transcript whenever there is none, so the dividers register here.
const newDividers = new Set()

export function newDividerIn(scroller) {
  let first = null
  for (const node of newDividers) {
    if (!scroller.contains(node)) continue
    if (first === null || first.compareDocumentPosition(node) & first.DOCUMENT_POSITION_PRECEDING) first = node
  }
  return first
}

export function NewDivider() {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const node = ref.current
    newDividers.add(node)
    return () => { newDividers.delete(node) }
  }, [])
  return h('div', { ref, className: 'bt-new-sep', role: 'separator', 'aria-label': t('New messages') }, h('span', null, t('New')))
}

export function TurnProcessCell({ node, sessionId, turnProcess, useRoster, useUi, useTurnClock, actions }) {
  const open = turnProcess === undefined || !turnProcess.foldable || turnProcess.open
  useEffect(() => {
    if (!open) turnProcess.setOpen(true)
  }, [open, turnProcess])
  const turn = node?.location?.turn?.turn ?? node?.data?.turn
  const start = node?.location?.turn?.start?.time
  const hidden = useRoster(roster => isHiddenTurn(roster, sessionId, turn))
  // Exchange turns hide their replies but still show their trigger chip, so their start
  // counts for separators too.
  useEffect(() => {
    actions.noteTurnTime(sessionId, turn, 'first', start)
  }, [sessionId, turn, start])
  // The reply to a turn the user saw begin arrived while the user was away.
  const visit = useUi(state => state.visits?.[sessionId])
  const fresh = useTurnClock((state) => {
    const own = state[sessionId]?.[turn]
    return !hidden && typeof visit?.seen === 'number' && own?.first !== undefined && own.first <= visit.seen
      && own.end !== undefined && own.end > visit.seen && own.end <= visit.entered
  })
  return fresh ? h(NewDivider) : h(CellEmpty)
}

export function Nothing() { return null }

export { CellEmpty }

// A pause longer than this splits the transcript with a time separator.
const SEPARATOR_GAP_MS = 30 * 60 * 1000
function nextTurnStart(turns, turn) {
  let next
  for (const key in turns) {
    const candidate = Number(key)
    if (candidate > turn && turns[key].first !== undefined && (next === undefined || candidate < next)) next = candidate
  }
  return next === undefined ? undefined : turns[next].first
}
// The first turn the transcript shows: the earliest rendered start, with only hidden
// exchange turns before it. `firstTurns` lists the outline's first turns.
export function openingTurn(turns, firstTurns, hiddenTurns) {
  if (!turns || !firstTurns) return null
  const start = nextTurnStart(turns, -Infinity)
  if (start === undefined) return null
  const turn = Number(Object.keys(turns).filter(key => turns[key].first === start)[0])
  const listed = firstTurns.split(',').map(Number)
  const earlier = listed.filter(entry => entry < turn)
  return listed.includes(turn) && earlier.every(entry => hiddenTurns?.includes(entry)) ? { turn, start } : null
}
// Began after the user last left the conversation and before this visit opened it.
export const unseenSince = (visit, time) => typeof visit?.seen === 'number' && time > visit.seen && time <= visit.entered

// An entry in DSH's own turn tail, after what other plugins put there (the cards of
// the files a turn delivered). The tail sits right before the next turn's first row,
// so the separator for a pause between turns renders here.
export function TurnTailCell({ turn: location, sessionId, useTurnClock, useUi, actions }) {
  const turn = location.turn
  // DSH builds the tail from the turn's end, so it is there.
  const time = location.end.time
  useEffect(() => { actions.noteTurnTime(sessionId, turn, 'end', time) }, [sessionId, turn, time])
  const label = useTurnClock((state) => {
    const start = nextTurnStart(state[sessionId] ?? {}, turn)
    return start !== undefined && start - time >= SEPARATOR_GAP_MS ? clockLabel(start) : ''
  })
  // The unread divider sits before the first turn that began after the last visit;
  // turns that begin while the conversation is open were watched live.
  const visit = useUi(state => state.visits?.[sessionId])
  const fresh = useTurnClock((state) => {
    if (typeof visit?.seen !== 'number' || time > visit.seen) return false
    const start = nextTurnStart(state[sessionId] ?? {}, turn)
    return start !== undefined && start > visit.seen && start <= visit.entered
  })
  if (!label && !fresh) return null
  return h(Fragment, null,
    label ? h('div', { className: 'bt-time-sep', role: 'separator' }, label) : null,
    fresh ? h(NewDivider) : null)
}

export function Shimmer({ children }) {
  return h('span', { className: 'bt-shimmer' }, children)
}

// The time since `at`, from 1s. It ticks on its own whole seconds, so its parent does
// not render again each second.
export function Elapsed({ at, className }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let timer = 0
    const tick = () => {
      const time = Date.now()
      setNow(time)
      timer = setTimeout(tick, 1000 - (((time - at) % 1000) + 1000) % 1000)
    }
    tick()
    return () => clearTimeout(timer)
  }, [at])
  return h('span', { className }, `· ${elapsedLabel(Math.max(1000, now - at))}`)
}

// Status phrases. A running tool names what it does; otherwise one
// phrase is drawn from the pool each time the activity changes.
export const PHRASES = {
  thinking: ['Thinking about it', 'Weighing the options', 'Working out a plan', 'Sorting out the details'],
  working: ['On it', 'Busy with it', 'Moving ahead', 'Taking care of it', 'Making headway'],
}
const TOOL_PHRASES = [
  [/^cua(_driver_native__|$)|^computer_/, 'Using the computer'],
  [/web_?search|search_?web/i, 'Searching online'],
  [/fetch|browse|browser|web/i, 'Reading a page'],
  [/shell|bash|pwsh|powershell|exec|command|terminal/i, 'Running shell commands'],
  [/^(read|view|cat)\b|read_/i, 'Opening a file'],
  [/grep|glob|list_dir|^ls$|find|search/i, 'Looking through files'],
  [/write|edit|patch|apply|replace/i, 'Writing changes'],
  [/image|photo|draw/i, 'Working on an image'],
]
const GROUP_PHRASES = { create_group: 'Creating a group', update_group: 'Updating the group', delete_group: 'Deleting the group', post_to_group: 'Posting in the group' }
function toolActivity(name, arg, findBot, self) {
  switch (name) {
    case 'ask_user': return null
    case 'request_secret': return null
    case 'list_secrets': return { label: t('Checking the keys'), state: 'searching' }
    case 'ask_user_question': return { label: t('Waiting for your answer'), state: 'alert' }
    case 'group_relay': return { relay: true, state: 'orbit' }
    case 'message_bot': {
      const target = findBot(arg('to'))
      return { label: target ? t('Delegating to {name}', { name: target.name }) : t('Delegating to another Bot'), state: 'sending' }
    }
    case 'stop_bot': {
      const target = findBot(arg('bot'))
      return { label: target ? t('Stopping {name}', { name: target.name }) : t('Stopping another Bot'), state: 'sending' }
    }
    case 'create_bot': return { label: t('Creating {name}', { name: arg('name') ?? t('a Bot') }), state: 'sending' }
    case 'update_bot': {
      const target = findBot(arg('name')) ?? findBot(arg('bot')) ?? (arg('bot') ? undefined : self)
      return { label: t('Updating {name}', { name: target?.name ?? t('a Bot') }), state: 'sending' }
    }
    case 'list_bots': return { label: t('Checking the team'), state: 'searching' }
    case 'read_group_chat': return { label: t('Reading {name}', { name: arg('group') ?? t('a group chat') }), state: 'searching' }
    case 'read_own_chat': return { label: t('Looking back through the chat'), state: 'searching' }
    case 'bot_remember':
    case 'remember': return { label: t('Saving to memory'), state: 'working' }
    case 'bot_forget':
    case 'forget': return { label: t('Updating memory'), state: 'working' }
    case 'bot_recall':
    case 'recall': return { label: t('Checking memory'), state: 'searching' }
    default:
      if (GROUP_PHRASES[name]) return { label: t(GROUP_PHRASES[name]), state: 'sending' }
      const phrase = TOOL_PHRASES.find(([pattern]) => pattern.test(name))?.[1]
      return { label: phrase ? t(phrase) : null, state: toolState(name) }
  }
}

// What a Bot busy elsewhere is doing: what it said in the step it is on, its running
// call's own description, else the kind of tool and what it works on. `doing` is a work
// entry, or just a tool name.
export function workPhrase(doing) {
  const { tool, said, note, target, switching, folder } = typeof doing === 'string' ? { tool: doing } : doing ?? {}
  if (switching) return folder === true ? t('Switching working folder') : t('Moving to a fresh conversation')
  const safeNote = typeof note === 'string' && metaToolTextName(note.trim()) !== undefined ? undefined : note
  const own = (said || safeNote)?.replace(/[\s.。…]+$/u, '')
  if (own) return own
  if (!tool) return t('Thinking about it')
  const label = toolActivity(tool, () => undefined, () => undefined)?.label ?? t('On it')
  return target ? `${label} · ${target}` : label
}

// Transcript rows report what is in flight to the one activity row at the tail.
function useLiveNote(actions, sessionId, id, entry) {
  const key = entry ? JSON.stringify(entry) : ''
  useEffect(() => {
    if (!key) return undefined
    actions.noteLive(sessionId, id, JSON.parse(key))
    return () => actions.noteLive(sessionId, id, null)
  }, [sessionId, id, key])
}

function helperFailureReason(reply) {
  let why
  switch (reply.stopReason) {
    case 'max-tokens': why = t('Reached the output limit'); break
    case 'aborted': why = t('Stopped before finishing'); break
    case 'refusal': why = t('Declined the task'); break
    case 'error': why = t('Run failed'); break
    default: why = reply.stopReason ? `${t('Run failed')} (${reply.stopReason})` : (reply.text || t('Run failed')); break
  }
  return reply.helper ? `${reply.helper} (${why})` : why
}

function groupFailureHint(code) {
  switch (code) {
    case 'MISSING_CREDENTIAL':
    case 'INVALID_CREDENTIAL':
    case 'AUTH': return t('Check its model API key in Settings.')
    case 'ACCOUNT_SIGN_IN_REQUIRED':
    case 'ACCOUNT_SIGNED_OUT':
    case 'ACCOUNT_TOKEN_INVALID': return t('Sign in to the DeepSeek account again.')
    case 'QUOTA':
    case 'ACCOUNT_QUOTA':
    case 'LOCAL_AGENT_QUOTA': return t('Top up the account or switch its model.')
    case 'CONTEXT_WINDOW_EXCEEDED': return t('Switch to a larger-context model or start a new part.')
    case 'REQUEST_TOO_LARGE': return t('Send less content or switch its model.')
    case 'TOOL_HISTORY_INVALID':
    case 'INVALID_REPLAY_STATE': return t('Start a new part for this Bot to continue.')
    case 'INPUT_CONTENT_BLOCKED':
    case 'CONTENT_POLICY':
    case 'CONTENT_REFUSED': return t('Edit the input or start a clean part.')
    case 'UNKNOWN_MODEL':
    case 'MODEL_UNSUPPORTED':
    case 'NO_ADAPTER':
    case 'UNSUPPORTED_CONTENT':
    case 'UNSUPPORTED_OPTION':
    case 'UNSUPPORTED_REASONING_EFFORT':
    case 'INVALID_CONFIG':
    case 'LOCAL_AGENT_MODEL': return t('Switch its model in Bot settings.')
    case 'RATE_LIMIT':
    case 'LOCAL_AGENT_BUSY': return t('Wait a moment, then ask it to go on.')
    case 'TIMEOUT':
    case 'TRANSPORT':
    case 'SERVER':
    case 'STREAM_CLOSED':
    case 'EMPTY_RESPONSE':
    case 'MALFORMED_RESPONSE':
    case 'INTERRUPTED':
    case 'LOCAL_AGENT_EXIT':
    case 'LOCAL_AGENT_ERROR': return t('Ask it to go on, or switch its model.')
    case 'LOCAL_AGENT_MISSING':
    case 'LOCAL_AGENT_SIGNIN':
    case 'LOCAL_AGENT_MODE': return t('Check its local agent settings or switch its model.')
    case 'CLIENT_UPGRADE_REQUIRED': return t('Update DS Bot to use this model service.')
    default: return t('Switch its model or ask it to go on.')
  }
}

function GroupFailureEvent({ reply, bot }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const reason = failureLabelWithStatus(reply.code, reply.status, reply.text)
  const hint = groupFailureHint(reply.code)
  const extracted = shouldShowProviderReason(reply.code, reply.status) ? extractProviderReason(reply.text, reply.code, reply.status) : ''
  const detail = extracted !== '' && extracted !== reason ? extracted : ''
  const facts = failureFacts({ code: reply.code, status: reply.status, requestId: reply.requestId, message: reply.text })
  const title = [reply.code, reply.status, [code => /^(AUTH|INVALID_CREDENTIAL|MISSING_CREDENTIAL)$/.test(code)][0](reply.code) ? '' : reply.text].filter(Boolean).join(' · ') || undefined
  const copy = () => {
    const text = facts.map(([name, , value]) => `${name}: ${value}`).join('\n')
    const write = navigator.clipboard?.writeText ? () => navigator.clipboard.writeText(text) : () => Promise.resolve(writeClipboard(text))
    void Promise.resolve(write()).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1000) }).catch(() => {})
  }
  return h('div', { className: 'bt-event bt-event-error bt-fail-row', role: 'status', title },
    h('div', { className: 'bt-fail-row-head' },
      h('span', { className: 'bt-fail-row-dot', 'aria-hidden': true }),
      h('span', { className: 'bt-fail-row-text' }, t('{name} stopped: {reason}. {hint}', { name: bot.name, reason, hint })),
      facts.length > 0 ? h('button', { type: 'button', className: 'bt-fail-row-toggle', 'aria-expanded': open, onClick: () => setOpen(value => !value) }, open ? t('Hide details') : t('Details')) : null),
    detail && !open ? h('div', { className: 'bt-fail-row-reason', 'data-provider-reason': '' }, detail) : null,
    open && facts.length > 0 ? h('div', { className: 'bt-fail-row-details' },
      h('dl', null, facts.map(([name, label, value]) => [h('dt', { key: `${name}:t` }, label), h('dd', { key: `${name}:d` }, value)])),
      h('button', { type: 'button', className: 'bt-fail-copy', onClick: copy }, copied ? h(CheckIcon) : h(CopyIcon), copied ? t('Copied') : t('Copy'))) : null)
}

// One non-message row of a group round: the same event line the live view draws
// for a reply that is not a member's message or the user's own line. `bot` is the
// resolved member the reply names.
function RelayEvent({ reply, bot, sessionId, actions }) {
  if (reply.kind === 'failed') {
    return h(GroupFailureEvent, { reply, bot })
  }
  if (reply.kind === 'helper-failed') {
    return h('div', { className: 'bt-event bt-event-error', role: 'status', title: reply.text || undefined },
      t("{name}'s background helper did not finish: {reason}. Ask it to go on if it still matters.", { name: bot.name, reason: helperFailureReason(reply) }))
  }
  if (reply.kind === 'lookup') {
    return h('div', { className: 'bt-event' },
      reply.text ? t('{name} looked up its own chat for “{text}”', { name: bot.name, text: reply.text }) : t('{name} looked up its own chat', { name: bot.name }))
  }
  if (reply.kind === 'missed') {
    return h('div', { className: 'bt-event' }, t("{name} didn't answer in time", { name: bot.name }))
  }
  if (reply.kind === 'admin-passed') {
    return h('div', { className: 'bt-event' },
      t('{name} did not answer or delegate to anyone. The user can address a member with @Name.', { name: bot.name }))
  }
  // Bots that went back and forth without progress. LEGACY: rounds from when groups
  // paused at a relay limit.
  if (reply.kind === 'paused') {
    return h('div', { className: 'bt-event' }, reply.idle
      ? t('{names} went back and forth {count} times without progress and paused. Write here to go on', { count: reply.count, names: [bot.name, ...(reply.names ?? [])].join(t(' and ')) })
      : t('Paused after {count} Bot relays. Waiting: {names}', { count: reply.count, names: (reply.names ?? []).join(t(' and ')) }))
  }
  if (reply.kind === 'resumed') {
    return h('div', { className: 'bt-event' }, t('{name} was cut off by a restart and picked its work back up', { name: bot.name }))
  }
  if (reply.kind === 'cut') {
    return h('div', { className: 'bt-event' }, t('{name} was cut off by a restart again and stopped', { name: bot.name }))
  }
  if (reply.kind === 'approval' || reply.kind === 'working') {
    return h('div', { className: 'bt-event' },
      h('button', { type: 'button', className: 'bt-event-whole', onClick: () => actions.showDetails(sessionId) },
        h(BotMark, { bot, size: 16 }), h('span', { className: 'bt-event-name' }, t(reply.kind === 'working' ? '{name} started on it' : '{name} paused for your approval', { name: bot.name }))))
  }
  if (reply.kind === 'folder') {
    return h('div', { className: 'bt-event' }, reply.text)
  }
  if (reply.kind === 'schedule') {
    return h('div', { className: 'bt-event' }, reply.text ? t('Scheduled task: {text}', { text: reply.text.slice(0, 80) }) : t('Routine started'))
  }
  if (reply.kind === 'stopped') {
    return h('div', { className: 'bt-event' }, t("You stopped {name}'s work", { name: bot.name }))
  }
  if (reply.kind === 'done') {
    const line = h('div', { className: 'bt-event' }, t('{name} finished its work', { name: bot.name }))
    return reply.changes === undefined ? line : h(Fragment, null, line, h(ChangesCard, { changes: reply.changes, actions }))
  }
  return null
}

// Rows a later call closed do not change: each is read from the group's book once per page.
const settledRows = new Map()

function GroupReplies({ sessionId, callId, done, content, roster, actions, useUi, useWork, openFile }) {
  const [live, setLive] = useState({ replies: [], speaking: [] })
  useEffect(() => {
    if (done) return undefined
    let stop = false
    let timer
    let seen = ''
    const tick = async () => {
      const result = await actions.roomProgress(sessionId)
      if (stop) return
      const entry = (result ?? []).find(item => item.callId === callId) ?? (result ?? [])[0]
      const key = entry ? JSON.stringify([entry.replies, entry.speaking]) : ''
      if (entry && key !== seen) { seen = key; setLive({ replies: entry.replies ?? [], speaking: [entry.speaking ?? []].flat() }) }
      timer = setTimeout(tick, document.hidden ? 5000 : 1000)
    }
    void tick()
    return () => { stop = true; clearTimeout(timer) }
  }, [done, sessionId, callId])
  // A settled round names where its rows are in the group's book; one from before
  // the ledger carries them in its result.
  const resultText = done ? contentText(content) : ''
  const range = done ? relayRange(resultText) : undefined
  const preview = compressedRelayPreview(resultText)
  const [recovered, setRecovered] = useState(null)
  useEffect(() => {
    if (preview === undefined) return undefined
    let stop = false
    void actions.groupRelayReplies(sessionId, preview).then(replies => {
      if (!stop) setRecovered({ sessionId, preview, replies })
    })
    return () => { stop = true }
  }, [sessionId, preview])
  const rowsKey = range === undefined ? undefined : `${sessionId}:${range.from}:${range.to ?? ''}:${range.anchor ?? ''}`
  const [view, setView] = useState(() => (rowsKey === undefined ? null : settledRows.get(rowsKey) ?? null))
  // An open cell that is quiet is read again when the team changes, not on a clock.
  const quietKey = view?.open === true && view.active !== true ? roster.revision : undefined
  useEffect(() => {
    if (rowsKey === undefined) return undefined
    const known = settledRows.get(rowsKey)
    if (known !== undefined) { setView(known); return undefined }
    // The newest call's rows grow while the group works: they are read every second then,
    // and once when the group is quiet, until the next call closes them.
    let stop = false
    let timer
    let seen = ''
    const tick = async () => {
      const next = await actions.groupRows(sessionId, range.from, range.to, range.anchor)
      if (stop) return
      if (next !== null && Array.isArray(next?.rows)) {
        if (!next.open) settledRows.set(rowsKey, next)
        const key = JSON.stringify(next)
        if (key !== seen) { seen = key; setView(next) }
        if (!next.open || next.active !== true) return
      }
      timer = setTimeout(tick, document.hidden ? 5000 : 1000)
    }
    void tick()
    return () => { stop = true; clearTimeout(timer) }
  }, [rowsKey, quietKey])
  let replies = live.replies
  let broken = false
  if (range !== undefined) {
    replies = view?.rows ?? live.replies
  } else if (done) {
    const restored = recovered?.sessionId === sessionId && recovered.preview === preview ? recovered.replies : null
    if (Array.isArray(restored)) replies = restored
    else {
      const parsed = parseReplies(resultText)
      replies = parsed.replies.length ? parsed.replies : live.replies
      broken = parsed.broken
    }
  }
  // Every member answering in the round is typing; what each is doing comes as text,
  // so the cell redraws only when that changes.
  const pending = range !== undefined ? (view?.open ? view.speaking ?? [] : []) : done ? [] : live.speaking
  const doing = JSON.parse(useWork?.(work => JSON.stringify(pending.map((id) => {
    const tool = work.bots?.[id]?.tool
    return tool ? [tool, workPhrase(work.bots[id])] : []
  }))) ?? '[]')
  if (replies.length === 0 && pending.length === 0) {
    // A pruned tool result left nothing to draw; keep a marker row instead of an
    // empty turn, which reads as a blank gap on a narrow first paint.
    return broken ? h('div', { className: 'bt-group-replies' }, h('div', { className: 'bt-event' }, t('The group replies could not be shown'))) : h(CellEmpty)
  }
  const room = roster.roomsById[sessionId]
  return h('div', { className: 'bt-group-replies' },
    stackReplies(replies).map(({ reply, index, texts, files, time, duration, claims, changes, mentionRefsByText, mentionTimesByText }) => {
      const bot = roster.byId[reply.botId] ?? { id: reply.botId, name: reply.name, color: reply.color ?? 'gray' }
      if (reply.kind === 'user') {
        return h('div', { key: `user-${index}`, className: 'bt-urow' },
          h('div', { className: 'bt-ububble', 'data-text-interaction-source': '' }, h(MarkdownText, { text: reply.text, labels: mdLabels(), variant: 'compact' })),
          (reply.via !== undefined || Number.isFinite(time)) ? h('div', { className: 'bt-utime', title: clockLabel(time) }, ...(reply.via !== undefined ? [h(ViaTag, { key: 'via', via: reply.via })] : []), Number.isFinite(time) ? messageClock(time) : null) : null)
      }
      if (reply.kind === 'goal') {
        return h('div', { key: `goal-${index}`, className: 'bt-event', title: reply.text || undefined },
          h('span', { className: 'bt-event-ico', 'aria-hidden': true }, h(GoalIcon)), goalEventText(reply))
      }
      if (reply.kind !== undefined) {
        return h(RelayEvent, { key: `${reply.botId ?? reply.kind}-${index}`, reply, bot, sessionId, actions })
      }
      const postMessageId = Number.isInteger(reply.roomSeq) ? `line:${reply.roomSeq}` : undefined
      const reactionId = postReactionIdentity({
        partSessionId: sessionId,
        sessionId,
        roster,
        callId,
        index,
        messageId: postMessageId,
        time,
      })
      return h(GroupMessage, { key: `${reply.botId}-${index}`, bot, texts, files, openFile, room, sessionId, roster, actions, msgKey: reactionId?.key, legacyMsgKeys: reactionId?.legacy, useUi, time, duration, claims, changes, mentionRefsByText, mentionTimesByText })
    }),
    pending.map((id, at) => {
      const bot = roster.byId[id]
      if (!bot) return null
      const [tool, phrase] = doing[at] ?? []
      return h('div', { key: `pending-${id}`, className: 'bt-activity' },
        h(BotMark, { bot: bot, size: 22, state: tool ? toolState(tool) : 'thinking' }),
        h(Shimmer, null, phrase ? `${bot.name} · ${phrase}…` : t('{name} is typing…', { name: bot.name })))
    }))
}

// The calls ToolCell draws. A PTC program (`run_code`) dispatches the real tools as
// its sub-calls, so a call draws by its own name wherever it sits in the tree.
const isComputerCall = name => name === 'cua' || name?.startsWith('cua_driver_native__') === true
const DRAWN = new Set(['message_bot', 'stop_bot', 'create_bot', 'update_bot', 'group_relay', 'create_group', 'update_group', 'delete_group', 'post_to_group', 'ask_user', 'request_secret', 'request_connector', 'mail_send', 'ask_user_question', 'show_view', 'browser_handoff', 'read_group_chat', 'bot_remember', 'bot_forget', 'remember', 'forget'])
export const isBotTool = name => DRAWN.has(name) || isComputerCall(name)
// Calls whose card a dock above the composer carries when the call is not drawn.
const CARDS = new Set(['ask_user', 'request_secret', 'show_view', 'browser_handoff', 'computer_handoff'])

// The root and its sub-calls in dispatch order, each call once.
export function callTree(root) {
  const calls = []
  const seen = new Set()
  const visit = (call) => {
    if (!call || typeof call !== 'object') return
    const id = call.callId ?? call
    if (seen.has(id)) return
    seen.add(id)
    calls.push(call)
    for (const child of call.subCalls ?? []) visit(child)
  }
  visit(root)
  return calls
}

// Tells the docks which card calls the transcript draws, so a card shows in one place.
// A layout effect: an untouched dock drops its copy before the first paint.
function useShownCards(actions, sessionId, callIds) {
  const key = JSON.stringify(callIds)
  useLayoutEffect(() => {
    const ids = JSON.parse(key)
    if (ids.length === 0 || !actions.noteCards) return undefined
    actions.noteCards(sessionId, ids, 1)
    return () => actions.noteCards(sessionId, ids, -1)
  }, [sessionId, key])
}

function renderCall(call, { sessionId, roster, actions, useUi, useWork, findBot, heldCards, hooks, openFile }) {
  const tool = toolName(call)
  const done = call.kind === 'tool-result'
  const { text: arg, value: argValue } = toolArgs(call)
  const self = roster.byId[sessionId]
  switch (tool) {
    case 'message_bot': {
      const target = findBot(arg('to')) ?? { name: arg('to') ?? '…', color: 'gray' }
      if (done && call.isError) return h('div', { className: 'bt-event' }, t("Couldn't message {name}", { name: target.name }))
      return h(EventLine, { prefix: t('Messaged'), bots: [target], onOpen: bot => bot.id && actions.openExchange(self?.id ?? sessionId, bot.id), whole: true })
    }
    case 'stop_bot': {
      const target = findBot(arg('bot')) ?? { name: arg('bot') ?? '…', color: 'gray' }
      if (done && call.isError) return h('div', { className: 'bt-event' }, t("Couldn't stop {name}", { name: target.name }))
      return h(EventLine, { prefix: t('Stopped'), bots: [target], onOpen: bot => bot.id && actions.openExchange(self?.id ?? sessionId, bot.id), whole: true })
    }
    case 'create_bot': {
      const created = findBot(arg('name'))
      if (!done || created === undefined) return h(CellEmpty)
      return h(EventLine, { prefix: t('Created'), bots: [created], onOpen: bot => actions.openSession(bot.id) })
    }
    case 'update_bot': {
      const refused = done && (call.isError || /^Could not update the Bot\b/i.test(contentText(call.content)))
      if (refused) return h('div', { className: 'bt-event', title: contentText(call.content) }, t("Couldn't update the Bot"))
      const target = findBot(arg('name')) ?? findBot(arg('bot')) ?? (arg('bot') ? undefined : self)
      return done && target ? h(EventLine, { prefix: t('Updated'), bots: [target], onOpen: bot => actions.openSession(bot.id) }) : h(CellEmpty)
    }
    case 'group_relay':
      return h(GroupReplies, { sessionId, callId: call.callId, done, content: call.content, roster, actions, useUi, useWork, openFile })
    case 'create_group':
    case 'update_group':
    case 'delete_group':
    case 'post_to_group': {
      const verbs = {
        create_group: ['Created group', "Couldn't create the group"],
        update_group: ['Updated group', "Couldn't update the group"],
        delete_group: ['Deleted group', "Couldn't delete the group"],
        post_to_group: ['Posted in', "Couldn't post in the group"],
      }[tool]
      if (!done) return h(CellEmpty)
      // Tool results quote the group's name; anything else is a refusal.
      const result = contentText(call.content)
      const named = /^(Created group|Updated|Nothing changed in|Deleted|Posted in) "([^"]+)"/.exec(result)
      if (call.isError || !named) return h('div', { className: 'bt-event', title: result }, t(verbs[1]))
      const name = named[2]
      const room = roster.rooms.find(entry => entry.name === name)
      return h(GroupEvent, { prefix: t(verbs[0]), room: tool === 'delete_group' ? undefined : room, name, roster, actions })
    }
    case 'ask_user':
      return h(AskUserCell, { sessionId, callId: call.callId, arg, argValue, roster, actions, heldCards })
    case 'show_view':
      return deferContent(h(WidgetCell, { sessionId, callId: call.callId, args: { text: arg, value: argValue }, done, isError: call.isError, roster, actions, heldCards }), { live: !done || Boolean(roster.views?.[sessionId]) })
    case 'request_secret':
      return h(SecretToolCell, { sessionId, callId: call.callId, name: arg('name'), done, content: call.content, roster, actions, heldCards })
    case 'mail_send':
      return h(MailToolCell, { sessionId, callId: call.callId, done, content: call.content, roster, actions, heldCards })
    case 'browser_handoff':
      return h(HandoffCall, { sessionId, callId: call.callId, roster, actions, heldCards, hooks })
    case 'computer_handoff':
      return h(ComputerHandoffCall, { sessionId, callId: call.callId, roster, actions, heldCards, hooks })
    case 'ask_user_question': {
      if (!done) return h(CellEmpty)
      let parsed = null
      try { parsed = JSON.parse(contentText(call.content)) } catch { parsed = null }
      const answer = parsed?.answers?.[0]
      const question = argValue('questions')?.[0]
      if (!answer) return h(CellEmpty)
      return h('div', { className: 'bt-q-inline' }, h(SettledQuestion, { question, answer }))
    }
    case 'read_group_chat': {
      if (!done) return h(CellEmpty)
      const room = roster.rooms.find(entry => entry.name === arg('group'))
      return room ? h(GroupEvent, { prefix: t('Read'), room, roster, actions }) : h(CellEmpty)
    }
    case 'bot_remember':
    case 'remember':
    case 'bot_forget':
    case 'forget':
      return done ? h(MemoryEvent, { sessionId, scope: arg('scope'), tool, result: contentText(call.content), failed: call.isError === true, code: call.error?.code, roster, actions, findBot }) : h(CellEmpty)
    default:
      if (isComputerCall(tool)) {
        return h(Fragment, null,
          h(ComputerCallRow, { sessionId, call, roster, actions, hooks }),
          h(AppAccessCall, { sessionId, callId: call.callId, roster, actions, heldCards, hooks }))
      }
      return h(CellEmpty)
  }
}

export function ToolCell({ node, sessionId, useRoster, useUi, useWork, useHeldCards, useBrowserHolds, useBrowserTabs, useBrowserPages, useComputer, actions, openFile }) {
  const roster = useRoster(value => value)
  const heldCards = useHeldCards?.(state => state[sessionId])
  const root = node.data?.root
  const turn = node.location?.turn?.turn ?? root?.turn
  const hidden = isHiddenTurn(roster, sessionId, turn)
  const findBot = nameOrId => roster.byId[nameOrId] ?? roster.bots.find(bot => bot.name.toLowerCase() === String(nameOrId ?? '').toLowerCase())
  const closed = roster.closedCards?.[sessionId]
  // Hidden Bot-to-Bot turns keep their own calls out of the chat, except a question
  // or view card the user dismissed or answered by message, which settles here.
  const calls = hidden
    ? callTree(root).filter(call => (toolName(call) === 'ask_user' || toolName(call) === 'show_view') && call.callId && closed?.[call.callId] !== undefined)
    : callTree(root)
  const drawn = calls.filter(call => DRAWN.has(toolName(call)) || isComputerCall(toolName(call)))
  // The newest call still running names the work, so a program reads as the tool it is in.
  const running = root?.kind === 'tool-result' ? undefined : calls.findLast(call => call.kind !== 'tool-result')
  const note = running ? toolActivity(toolName(running), toolArgs(running).text, findBot, roster.byId[sessionId]) : null
  // A running tool shows only as the activity row's phrase.
  useLiveNote(actions, sessionId, `tool:${root?.callId ?? node.key}`, note)
  useShownCards(actions, sessionId, drawn.filter(call => (CARDS.has(toolName(call)) || isComputerCall(toolName(call))) && call.callId).map(call => call.callId))
  if (drawn.length === 0) return h(CellEmpty)
  const env = { sessionId, roster, actions, useUi, useWork, findBot, heldCards, openFile, hooks: { useBrowserHolds, useBrowserTabs, useBrowserPages, useComputer } }
  return h(Fragment, null, drawn.map((call, index) => {
    const key = call.callId ?? index
    return h(Fragment, { key }, safeRenderCard(
      () => renderCall(call, env),
      { key, name: toolName(call), resetKey: `${sessionId}:${key}`, actions },
    ))
  }))
}

// Map a local CLI activity/status line onto the same quiet status phrases DSH tools use.
export function localActivityNote(raw, fallbackTool) {
  const line = String(raw ?? '').replace(/^\s*▸\s*/, '').replaceAll('`', '').replace(/\s+/g, ' ').trim()
  if (line === '') return fallbackTool ? { label: null, state: fallbackTool === 'read' ? 'searching' : 'working' } : null
  const head = line.split(/[\s:()\[\]]+/)[0] ?? ''
  if (metaToolTextName(line) !== undefined) return { label: null, state: 'working' }
  const waitMany = /^waiting on (\d+) subagents\b/i.exec(line)
  if (waitMany) return { label: t('Waiting on {count} subagents', { count: Number(waitMany[1]) }), state: 'waiting', waiting: true }
  const waitOne = /^waiting on subagent(?:\s*[·:]\s*(.+))?$/i.exec(line)
  if (waitOne) {
    const role = waitOne[1]?.trim()
    return { label: role ? t('Waiting on subagent · {role}', { role }) : t('Waiting on subagent'), state: 'waiting', waiting: true }
  }
  if (/^(?:subagent|invoke_subagent|subagent_fork|spawn_(?:sub)?agent|swarm)\b/i.test(head)
    || /^(?:run\s+)?invoke_subagent\b/i.test(line)) {
    const roleMatch = /^subagent\s*\((.+?)\)(?:\s*:|$)/i.exec(line)
    const role = roleMatch?.[1]?.split('·')[0]?.trim()
    return { label: role ? t('Running subagent · {role}', { role }) : t('Running subagent'), state: 'working' }
  }
  if (/^(?:web_?search|search_?web)$/i.test(head)) return { label: t('Searching online'), state: 'searching' }
  if (/^(?:fetch|web_?fetch|browse|browser)$/i.test(head)) return { label: t('Reading a page'), state: 'searching' }
  if (/^(?:run|shell|bash|pwsh|powershell|exec|command|terminal)$/i.test(head)) return { label: t('Running shell commands'), state: 'working' }
  if (/^(?:read|view|cat|open|notebookread)$/i.test(head)) return { label: t('Opening a file'), state: 'searching' }
  if (/^(?:search|grep|glob|list|ls|find|list_dir)$/i.test(head)) return { label: t('Looking through files'), state: 'searching' }
  if (/^(?:edit|write|patch|apply|replace|search_replace|delete|move|update)$/i.test(head)) return { label: t('Writing changes'), state: 'working' }
  return { label: null, state: fallbackTool === 'read' ? 'searching' : 'working' }
}
