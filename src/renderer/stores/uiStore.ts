import { create } from 'zustand'
import { type ThemeId } from '../data/themes'
import { loadThemeId, persistThemeId, THEME_STORAGE_KEY } from '../lib/theme'
import { keepStorageKeyPerScreen, onStorageHydrated, safeStorage } from '../lib/safeStorage'

export type ComposeMode = 'new' | 'reply' | 'forward'
/** 狭い画面で表示しているペイン(フォルダ → 一覧 → 本文 の順に進む)。 */
export type NarrowPane = 'folders' | 'list' | 'message'
export type ComposeLayout = 'docked' | 'floating'

export interface ComposeSourceAttachment {
  id: number
  filename: string
  size: number
  is_inline: number
}

export interface ComposeSourceSnapshot {
  id: number
  message_id: string
  subject: string
  from_address: string
  to_addresses: string
  cc_addresses: string
  date: string
  text_body: string
  attachments?: ComposeSourceAttachment[]
}

/** An attachment added to a draft: a picked local file (path) or an
 *  attachment carried over from the forwarded message (attachmentId). */
export interface ComposeAttachment {
  id: string
  name: string
  size: number
  path?: string
  attachmentId?: number
}

export interface ComposeDraft {
  id: string
  mode: ComposeMode
  layout: ComposeLayout
  from: string
  to: string
  cc: string
  subject: string
  body: string
  /**
   * 本文に差し込んである署名の本体。差出人を切り替えたときに、この文字列を
   * 探して新しい署名へ入れ替える(手で書いた本文は触らない)。
   */
  signature: string
  attachments: ComposeAttachment[]
  showCc: boolean
  isDirty: boolean
  position: { x: number; y: number }
  zIndex: number
  source?: ComposeSourceSnapshot
}

const COMPOSE_DRAFTS_STORAGE_KEY = 'miomail.compose-drafts.v1'

// 書きかけのメールは、開いている間は画面ごと。ほかの画面で書いている文面で、こちらの
// 書きかけを差し替えない(開いたときは、最後に預けた書きかけから始まる)
keepStorageKeyPerScreen(COMPOSE_DRAFTS_STORAGE_KEY)

interface PersistedComposeState {
  drafts: ComposeDraft[]
  activeDockedComposeId: string | null
}

function loadComposeState(): PersistedComposeState {
  if (typeof window === 'undefined') return { drafts: [], activeDockedComposeId: null }

  try {
    const raw = safeStorage.getItem(COMPOSE_DRAFTS_STORAGE_KEY)
    if (!raw) return { drafts: [], activeDockedComposeId: null }

    const saved = JSON.parse(raw) as Partial<PersistedComposeState>
    const drafts = Array.isArray(saved.drafts)
      ? saved.drafts
          .filter(
            (draft): draft is ComposeDraft =>
              Boolean(draft) &&
              typeof draft.id === 'string' &&
              typeof draft.subject === 'string' &&
              typeof draft.body === 'string'
          )
          // Drafts saved before attachment / signature support lack the fields
          .map((draft) => ({
            ...draft,
            attachments: Array.isArray(draft.attachments) ? draft.attachments : [],
            signature: typeof draft.signature === 'string' ? draft.signature : '',
          }))
      : []
    const activeDockedComposeId = drafts.some(
      (draft) => draft.id === saved.activeDockedComposeId && draft.layout === 'docked'
    )
      ? saved.activeDockedComposeId ?? null
      : drafts.find((draft) => draft.layout === 'docked')?.id ?? null

    return { drafts, activeDockedComposeId }
  } catch {
    return { drafts: [], activeDockedComposeId: null }
  }
}

function persistComposeState(state: PersistedComposeState) {
  if (typeof window === 'undefined') return

  try {
    safeStorage.setItem(COMPOSE_DRAFTS_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Storage failures must not interrupt composing or sending mail.
  }
}

interface OpenComposeOptions {
  mode?: ComposeMode
  source?: ComposeSourceSnapshot
  fromAddress?: string
  layout?: ComposeLayout
}

interface UIState {
  showSettings: boolean
  showAccountSetup: boolean
  showImport: boolean
  searchQuery: string
  themeId: ThemeId
  composeDrafts: ComposeDraft[]
  activeDockedComposeId: string | null
  narrowPane: NarrowPane
  /**
   * 1カラム表示で、書きかけのメールを残したまま作成画面を畳んでいるか。
   * 狭い画面では作成画面が全面を占めるので、畳めないと「下書きを消す」以外に
   * 一覧や他のメールへ戻る道が無くなる。
   */
  narrowComposeMinimized: boolean
  zCounter: number
  openSettings: () => void
  closeSettings: () => void
  setTheme: (themeId: ThemeId) => void
  openCompose: (options?: OpenComposeOptions) => string
  closeCompose: (draftId: string, force?: boolean) => boolean
  updateComposeDraft: (draftId: string, patch: Partial<ComposeDraft>) => void
  applySignature: (draftId: string, signature: string) => void
  setNarrowPane: (pane: NarrowPane) => void
  setNarrowComposeMinimized: (minimized: boolean) => void
  setActiveDockedCompose: (draftId: string) => void
  toggleComposeLayout: (draftId: string) => void
  moveCompose: (draftId: string, position: { x: number; y: number }) => void
  bringComposeToFront: (draftId: string) => void
  discardDraft: (draftId: string) => void
  openAccountSetup: () => void
  closeAccountSetup: () => void
  openImport: () => void
  closeImport: () => void
  setSearchQuery: (query: string) => void
}

function floatingPosition(index: number) {
  const width = typeof window !== 'undefined' ? window.innerWidth : 1600
  const column = index % 3
  const row = Math.floor(index / 3)
  return {
    x: Math.max(40, width - 560 - column * 560),
    y: 92 + row * 72 + column * 22,
  }
}

function makeReplyBody(source: ComposeSourceSnapshot) {
  const quoted = (source.text_body || '')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
  return `\n\n---\n${source.date} / ${source.from_address}\n${quoted}`
}

function makeForwardBody(source: ComposeSourceSnapshot) {
  return [
    '',
    '',
    '--- Forwarded message ---',
    `差出人: ${source.from_address}`,
    `宛先: ${source.to_addresses}`,
    source.cc_addresses ? `CC: ${source.cc_addresses}` : '',
    `日時: ${source.date}`,
    `件名: ${source.subject || '件名なし'}`,
    '',
    source.text_body || '',
  ]
    .filter(Boolean)
    .join('\n')
}

function normalizeSubject(prefix: 'Re:' | 'Fwd:', subject: string) {
  const base = (subject || '').replace(/^Re:\s*/i, '').replace(/^Fwd:\s*/i, '').trim()
  return `${prefix} ${base || '件名なし'}`
}

/**
 * 署名は本文の先頭(引用や転送ヘッダーより上)に入れる。日本語のメールでは
 * 返信の引用が末尾に来るため、末尾に付けると引用の下に埋もれてしまう。
 */
function insertSignature(body: string, signature: string) {
  const sig = signature.replace(/\s+$/, '')
  if (!sig) return body

  const rest = body.replace(/^\n+/, '')
  return rest ? `\n\n${sig}\n\n${rest}` : `\n\n${sig}`
}

/**
 * 差出人を切り替えたときに、本文中の旧署名だけを新しい署名へ差し替える。
 * 旧署名が見つからない(利用者が書き換え・削除した)ときは本文を触らない。
 */
function swapSignature(body: string, previous: string, next: string) {
  const prev = previous.replace(/\s+$/, '')
  const sig = next.replace(/\s+$/, '')
  if (!prev) return insertSignature(body, sig)
  if (!body.includes(prev)) return body
  if (sig) return body.replace(prev, sig)

  // 新しいアカウントに署名がないときは、差し込み時に付けた空行ごと取り除く
  return body.includes(`\n\n${prev}\n\n`)
    ? body.replace(`\n\n${prev}\n\n`, '\n\n')
    : body.replace(`\n\n${prev}`, '')
}

function createDraft(options: OpenComposeOptions, index: number, zIndex: number): ComposeDraft {
  const mode = options.mode ?? 'new'
  const source = options.source

  if (mode === 'reply' && source) {
    return {
      id: crypto.randomUUID(),
      mode,
      layout: options.layout ?? 'docked',
      from: options.fromAddress ?? '',
      to: source.from_address,
      cc: '',
      subject: normalizeSubject('Re:', source.subject),
      body: makeReplyBody(source),
      signature: '',
      attachments: [],
      showCc: false,
      isDirty: false,
      position: floatingPosition(index),
      zIndex,
      source,
    }
  }

  if (mode === 'forward' && source) {
    // Carry the original (non-inline) attachments over to the forward
    const forwardedAttachments: ComposeAttachment[] = (source.attachments ?? [])
      .filter((attachment) => !attachment.is_inline)
      .map((attachment) => ({
        id: crypto.randomUUID(),
        name: attachment.filename,
        size: attachment.size,
        attachmentId: attachment.id,
      }))

    return {
      id: crypto.randomUUID(),
      mode,
      layout: options.layout ?? 'docked',
      from: options.fromAddress ?? '',
      to: '',
      cc: '',
      subject: normalizeSubject('Fwd:', source.subject),
      body: makeForwardBody(source),
      signature: '',
      attachments: forwardedAttachments,
      showCc: false,
      isDirty: false,
      position: floatingPosition(index),
      zIndex,
      source,
    }
  }

  return {
    id: crypto.randomUUID(),
    mode,
    layout: options.layout ?? 'docked',
    from: options.fromAddress ?? '',
    to: '',
    cc: '',
    subject: '',
    body: '',
    signature: '',
    attachments: [],
    showCc: false,
    isDirty: false,
    position: floatingPosition(index),
    zIndex,
  }
}

const initialComposeState = loadComposeState()
const initialZCounter = Math.max(20, ...initialComposeState.drafts.map((draft) => draft.zIndex || 20))

export const useUIStore = create<UIState>((set, get) => ({
  showSettings: false,
  showAccountSetup: false,
  showImport: false,
  searchQuery: '',
  themeId: loadThemeId(),
  composeDrafts: initialComposeState.drafts,
  activeDockedComposeId: initialComposeState.activeDockedComposeId,
  narrowPane: 'list',
  // 前回の書きかけが残っていても、開いた直後は一覧を見せる(続きは下の帯から開ける)
  narrowComposeMinimized: initialComposeState.drafts.length > 0,
  zCounter: initialZCounter,

  openSettings: () => set({ showSettings: true }),
  closeSettings: () => set({ showSettings: false }),

  setTheme: (themeId) => {
    persistThemeId(themeId)
    set({ themeId })
  },

  openCompose: (options = {}) => {
    const { composeDrafts, zCounter } = get()
    const zIndex = zCounter + 1
    const draft = createDraft(options, composeDrafts.length, zIndex)
    set((state) => ({
      composeDrafts: [...state.composeDrafts, draft],
      activeDockedComposeId:
        draft.layout === 'docked' ? draft.id : state.activeDockedComposeId,
      // 新しく書き始めたら、畳んでいた作成画面を前に出す
      narrowComposeMinimized: false,
      zCounter: zIndex,
    }))
    return draft.id
  },

  closeCompose: (draftId, force = false) => {
    const draft = get().composeDrafts.find((item) => item.id === draftId)
    if (!draft) return true
    if (draft.isDirty && !force) {
      return false
    }

    set((state) => {
      const composeDrafts = state.composeDrafts.filter((item) => item.id !== draftId)
      const remainingDocked = composeDrafts.filter((item) => item.layout === 'docked')
      return {
        composeDrafts,
        activeDockedComposeId:
          state.activeDockedComposeId === draftId
            ? remainingDocked[remainingDocked.length - 1]?.id ?? null
            : state.activeDockedComposeId,
      }
    })
    return true
  },

  discardDraft: (draftId) => {
    get().closeCompose(draftId, true)
  },

  updateComposeDraft: (draftId, patch) =>
    set((state) => ({
      composeDrafts: state.composeDrafts.map((draft) =>
        draft.id === draftId
          ? {
              ...draft,
              ...patch,
              isDirty: patch.isDirty ?? true,
            }
          : draft
      ),
    })),

  /**
   * 差出人のアカウントの署名を本文へ反映する。下書きの編集済みフラグは
   * 立てない(自動で入った署名だけの下書きを閉じるときに確認を出さない)。
   */
  applySignature: (draftId, signature) =>
    set((state) => ({
      composeDrafts: state.composeDrafts.map((draft) =>
        draft.id === draftId && draft.signature !== signature
          ? {
              ...draft,
              body: swapSignature(draft.body, draft.signature, signature),
              signature,
            }
          : draft
      ),
    })),

  setNarrowPane: (pane) => set({ narrowPane: pane }),

  setNarrowComposeMinimized: (minimized) => set({ narrowComposeMinimized: minimized }),

  setActiveDockedCompose: (draftId) => set({ activeDockedComposeId: draftId }),

  toggleComposeLayout: (draftId) =>
    set((state) => {
      const zIndex = state.zCounter + 1
      let activeDockedComposeId = state.activeDockedComposeId

      const composeDrafts = state.composeDrafts.map((draft, index) => {
        if (draft.id !== draftId) return draft

        if (draft.layout === 'docked') {
          if (activeDockedComposeId === draftId) {
            const nextDocked = state.composeDrafts.find(
              (item) => item.id !== draftId && item.layout === 'docked'
            )
            activeDockedComposeId = nextDocked?.id ?? null
          }
          return {
            ...draft,
            layout: 'floating' as const,
            position: floatingPosition(index),
            zIndex,
          }
        }

        activeDockedComposeId = draftId
        return {
          ...draft,
          layout: 'docked' as const,
        }
      })

      return { composeDrafts, activeDockedComposeId, zCounter: zIndex }
    }),

  moveCompose: (draftId, position) =>
    set((state) => ({
      composeDrafts: state.composeDrafts.map((draft) =>
        draft.id === draftId ? { ...draft, position } : draft
      ),
    })),

  bringComposeToFront: (draftId) =>
    set((state) => {
      const zIndex = state.zCounter + 1
      return {
        composeDrafts: state.composeDrafts.map((draft) =>
          draft.id === draftId ? { ...draft, zIndex } : draft
        ),
        zCounter: zIndex,
      }
    }),

  openAccountSetup: () => set({ showAccountSetup: true }),
  closeAccountSetup: () => set({ showAccountSetup: false }),
  openImport: () => set({ showImport: true }),
  closeImport: () => set({ showImport: false }),
  setSearchQuery: (query) => set({ searchQuery: query }),
}))

let lastPersistedComposeState = JSON.stringify(initialComposeState)

useUIStore.subscribe((state) => {
  const composeState = {
    drafts: state.composeDrafts,
    activeDockedComposeId: state.activeDockedComposeId,
  }
  const serialized = JSON.stringify(composeState)
  if (serialized === lastPersistedComposeState) return

  lastPersistedComposeState = serialized
  persistComposeState(composeState)
})

// サーバーから設定を取り直したら、テーマと書きかけのメールも読み直す(変わった方だけ)。
// 読み直した中身をそのまま保存し直さないよう、「最後に保存した形」も合わせておく。
onStorageHydrated((changed) => {
  if (changed.has(THEME_STORAGE_KEY)) useUIStore.setState({ themeId: loadThemeId() })
  if (!changed.has(COMPOSE_DRAFTS_STORAGE_KEY)) return
  const composeState = loadComposeState()
  lastPersistedComposeState = JSON.stringify(composeState)
  useUIStore.setState((state) => ({
    composeDrafts: composeState.drafts,
    activeDockedComposeId: composeState.activeDockedComposeId,
    // 書きかけが戻ってきたら、開いた直後と同じく一覧を見せる(続きは下の帯から開ける)
    narrowComposeMinimized:
      composeState.drafts.length > 0 && state.composeDrafts.length === 0
        ? true
        : state.narrowComposeMinimized,
    zCounter: Math.max(state.zCounter, ...composeState.drafts.map((draft) => draft.zIndex || 20)),
  }))
})
