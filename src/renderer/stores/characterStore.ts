import { create } from 'zustand'
import type {
  CharacterModInstallResult,
  CharacterModIssue,
  CharacterModPackage,
} from '../characters/types'
import { DEFAULT_MOD_ID_BY_MASCOT } from '../characters/types'
import { api } from '../lib/ipc'
import { isBridgeRuntime } from '../lib/bridge'
import { pruneCharacterModAssetCache } from '../lib/characterMods'
import { onStorageHydrated, safeStorage } from '../lib/safeStorage'

const STORAGE_KEY = 'miomail-character-source-v1'

// Web ブリッジ(Muse のスペースなど)では、サーバーに繋がらないまま画面が起動することがある
// (止まっている MioMail を中継が起動している間)。そのとき MOD の一覧は読めず、読めないままだと
// 相棒は育っていても「たまご」で描かれ続ける(v2.1.29 まで。一覧を起動時に1回しか読んでいなかった)。
// 読めるまで自分で試し直す。間隔は、つなぎ直し(App.tsx)と同じ: 最初の1分は2秒おき、そのあと10秒おき。
const RETRY_FAST_MS = 2_000
const RETRY_SLOW_MS = 10_000
const RETRY_FAST_TIMES = 30
let retryTimer: ReturnType<typeof setTimeout> | null = null
let failedTimes = 0

function clearRetry() {
  if (retryTimer !== null) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
}

function scheduleRetry(run: () => void) {
  if (retryTimer !== null) return
  retryTimer = setTimeout(() => {
    retryTimer = null
    run()
  }, failedTimes <= RETRY_FAST_TIMES ? RETRY_FAST_MS : RETRY_SLOW_MS)
}

interface PersistedCharacterSource {
  /** null = 選択中マスコットも既定の同梱MODで描く */
  selectedModId: string | null
}

interface CharacterStore extends PersistedCharacterSource {
  packages: CharacterModPackage[]
  issues: CharacterModIssue[]
  loading: boolean
  installing: boolean
  error: string | null
  selectMod: (modId: string | null) => void
  refreshMods: () => Promise<void>
  installArchive: () => Promise<CharacterModInstallResult | null>
  openModsFolder: () => Promise<void>
}

const fallback: PersistedCharacterSource = {
  selectedModId: null,
}

function loadSelection(): PersistedCharacterSource {
  if (typeof window === 'undefined') return fallback
  try {
    const parsed = JSON.parse(safeStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<PersistedCharacterSource>
    return {
      selectedModId: typeof parsed.selectedModId === 'string' && parsed.selectedModId
        ? parsed.selectedModId
        : null,
    }
  } catch {
    return fallback
  }
}

function persist(selection: PersistedCharacterSource) {
  if (typeof window === 'undefined') return
  try {
    safeStorage.setItem(STORAGE_KEY, JSON.stringify(selection))
  } catch {
    // 保存に失敗してもキャラクター表示は継続する
  }
}

// 既定4キャラの同梱MODは常に描画に使うため、キャッシュから追い出さない
function liveModIds(selectedModId: string | null) {
  const ids = Object.values(DEFAULT_MOD_ID_BY_MASCOT)
  if (selectedModId && !ids.includes(selectedModId)) ids.push(selectedModId)
  return ids
}

const initial = loadSelection()

export const useCharacterStore = create<CharacterStore>((set, get) => ({
  ...initial,
  packages: [],
  issues: [],
  loading: false,
  installing: false,
  error: null,

  selectMod: (selectedModId) => {
    const selection = { selectedModId }
    persist(selection)
    set(selection)
    pruneCharacterModAssetCache(get().packages, liveModIds(selectedModId))
  },

  refreshMods: async () => {
    if (get().loading) return
    set({ loading: true, error: null })
    try {
      const result = await api.characterMods.list()
      failedTimes = 0
      clearRetry()
      pruneCharacterModAssetCache(result.packages, liveModIds(get().selectedModId))
      set({ packages: result.packages, issues: result.issues, loading: false })
    } catch (error) {
      pruneCharacterModAssetCache([])
      failedTimes += 1
      // 試し直している最初の1分は、理由を出さない。繋がらないことは画面の上の案内が知らせていて、
      // ここに出すと MOD が壊れているように見える(設定の「読み込めなかったMOD」に並ぶ)
      const waitingQuietly = isBridgeRuntime && failedTimes <= RETRY_FAST_TIMES
      set({
        packages: [],
        issues: [],
        loading: false,
        error: waitingQuietly ? null : error instanceof Error ? error.message : String(error),
      })
      if (isBridgeRuntime) scheduleRetry(() => void get().refreshMods())
    }
  },

  installArchive: async () => {
    if (get().installing) return null
    set({ installing: true, error: null })
    try {
      const result = await api.characterMods.installArchive()
      if (!result) {
        set({ installing: false })
        return null
      }
      set({ packages: result.scan.packages, issues: result.scan.issues, installing: false })
      get().selectMod(result.installedId)
      return result
    } catch (error) {
      set({
        installing: false,
        error: error instanceof Error ? error.message : String(error),
      })
      return null
    }
  },

  openModsFolder: async () => {
    try {
      await api.characterMods.openFolder()
      set({ error: null })
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) })
    }
  },
}))

// サーバーから設定を取り直したら、選んでいる MOD も読み直す
onStorageHydrated((changed) => {
  if (!changed.has(STORAGE_KEY)) return
  useCharacterStore.setState(loadSelection())
})

export function getSelectedCharacterMod() {
  const { selectedModId, packages } = useCharacterStore.getState()
  return packages.find((item) => item.manifest.id === selectedModId) ?? null
}
