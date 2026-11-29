// localStorage に触れない場所でも画面が止まらないようにする包み。
//
// Muse のスペースのように、自分のオリジンを持たない枠(`allow-same-origin` の
// 無い sandbox された iframe)では、`window.localStorage` は**読むだけで**
// SecurityError が飛ぶ。囲って握りつぶすだけだと、テーマもキャラクターも
// 書きかけのメールも開き直すたびに消えてしまうので、そういう場所では
// MioMail のデータベース側へ預け直す。
//
// 画面はこの値を同期的に読む(モジュールの読み込み中に読むものもある)ので、
// 最初の一式はサーバーが HTML へ埋め込んでくる。書くときだけ非同期に預ける。

interface Backing {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  keys(): string[]
}

interface BridgeMarker {
  settings?: Record<string, string>
}

/** サーバーへ預ける手。`lib/bridge.ts` が読み込まれたときに差し込む。 */
type PersistHook = (key: string, value: string | null) => void

let persistHook: PersistHook | null = null

export function setStoragePersistHook(hook: PersistHook): void {
  persistHook = hook
}

function nativeBacking(): Backing | null {
  try {
    const store = globalThis.localStorage
    // 読めるだけでなく書けることまで確かめる(プライベートモード対策)
    const probe = '__miomail_probe__'
    store.setItem(probe, '1')
    store.removeItem(probe)
    return {
      getItem: (key) => store.getItem(key),
      setItem: (key, value) => store.setItem(key, value),
      removeItem: (key) => store.removeItem(key),
      keys: () => Object.keys(store),
    }
  } catch {
    return null
  }
}

/** localStorage に触れない場所で使う、手元の入れ物。 */
const memory = new Map<string, string>()

function memoryBacking(): Backing {
  const map = memory
  // サーバーが HTML へ埋め込んでくれた値で始める。HTML をスペース側に置いて使う場合
  // (Muse)、これは「置いた時点の写し」なので古いことがある。起動のあと
  // hydrateStorage() が、サーバーから取り直した値で入れ替える。
  const marker = (globalThis as unknown as Record<string, unknown>).__MIOMAIL_BRIDGE__ as
    | BridgeMarker
    | undefined
  for (const [key, value] of Object.entries(marker?.settings ?? {})) {
    map.set(key, value)
  }
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
    keys: () => Array.from(map.keys()),
  }
}

let backing: Backing | null = null
let native = true

function store(): Backing {
  if (!backing) {
    const found = nativeBacking()
    native = found !== null
    backing = found ?? memoryBacking()
  }
  return backing
}

/** ブラウザー自身が覚えていてくれるか。false のときはサーバーへ預けている。 */
export function storageIsNative(): boolean {
  store()
  return native
}

/**
 * サーバーへ預けてよいか。
 *
 * 置いた写しの画面は、古い設定を持って始まる。その状態から起動時に走る自動の保存
 * (相棒の状態の更新など)をそのまま預けると、サーバーにある新しい設定を古い値で
 * 上書きしてしまう。だから、サーバーから設定を取り直せるまでは預けない。
 * `lib/bridge.ts` が切り替える。
 */
let persistAllowed = true

export function setStoragePersistAllowed(allowed: boolean): void {
  persistAllowed = allowed
}

/** 変わったキーの名前が渡る。自分のキーが入っていなければ、読み直さなくてよい。 */
type HydrateListener = (changed: ReadonlySet<string>) => void

const hydrateListeners = new Set<HydrateListener>()

/**
 * 手元の値がサーバーの値で入れ替わったときに呼ばれる。
 * 各ストアは作られた時点の値を持っているので、ここで読み直す。
 */
export function onStorageHydrated(listener: HydrateListener): () => void {
  hydrateListeners.add(listener)
  return () => {
    hydrateListeners.delete(listener)
  }
}

/**
 * 開いている間は、画面ごとに持つキー(相棒の居場所、書きかけのメール)。
 * 起動のときはサーバーの値で始めるが、開いている間に、ほかの画面の値では入れ替えない
 * (相棒が急に飛んだり、書いている最中の文面が差し替わったりしないように)。
 */
const perScreenKeys = new Set<string>()

export function keepStorageKeyPerScreen(key: string): void {
  perScreenKeys.add(key)
}

export function storageKeyIsPerScreen(key: string): boolean {
  return perScreenKeys.has(key)
}

/**
 * サーバーの値を手元へ取り込む。`keep` が true を返すキーは手元のままにする。
 * サーバーに無いキーは手元からも消す。1つでも変わったら、変わったキーを聞き手に渡す。
 */
function applyServerValues(
  values: Record<string, string>,
  keep: (key: string) => boolean
): boolean {
  const incoming = new Map<string, string>()
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === 'string') incoming.set(key, value)
  }

  const changed = new Set<string>()
  for (const key of Array.from(memory.keys())) {
    if (incoming.has(key) || keep(key)) continue
    memory.delete(key)
    changed.add(key)
  }
  for (const [key, value] of incoming) {
    if (memory.get(key) === value || keep(key)) continue
    memory.set(key, value)
    changed.add(key)
  }
  if (changed.size === 0) return false

  for (const listener of hydrateListeners) {
    try {
      listener(changed)
    } catch {
      // 1つのストアが読み直せなくても、ほかは続ける
    }
  }
  return true
}

/**
 * サーバーから取り直した設定で、手元の値をまるごと入れ替える(サーバーの値が正)。
 * 起動のときに使う。localStorage が使える場所では何もしない。中身が変わったときだけ true を返す。
 */
export function hydrateStorage(values: Record<string, string>): boolean {
  if (storageIsNative()) return false
  return applyServerValues(values, () => false)
}

/**
 * 開いている間に、ほかの画面が預けた値を取り込む。
 * 画面ごとに持つキーと、`keep` が true を返すキー(まだ預けている途中の値など、手元の方が
 * 新しいもの)は、手元のままにする。中身が変わったときだけ true を返す。
 */
export function adoptStoredValues(
  values: Record<string, string>,
  keep: (key: string) => boolean
): boolean {
  if (storageIsNative()) return false
  return applyServerValues(values, (key) => perScreenKeys.has(key) || keep(key))
}

function remember(key: string, value: string | null) {
  if (storageIsNative() || !persistHook || !persistAllowed) return
  try {
    persistHook(key, value)
  } catch {
    // 預けられなくても、この画面を開いている間は値が残る
  }
}

export const safeStorage = {
  getItem(key: string): string | null {
    try {
      return store().getItem(key)
    } catch {
      return null
    }
  },
  setItem(key: string, value: string): void {
    try {
      const backing = store()
      if (native) {
        backing.setItem(key, value)
        return
      }
      // 変わっていない値は、サーバーへ預け直さない。
      // 相棒の状態は1分おきに保存し直される(手元に持っている状態を丸ごと)。v2.1.30 までは
      // それを毎回預けていたので、開いたままの別の画面が、こちらで育てた分を1分以内に
      // 古い状態で上書きしていた。
      const before = backing.getItem(key)
      backing.setItem(key, value)
      if (before !== value) remember(key, value)
    } catch {
      // 容量いっぱいなどは諦める。画面は動き続ける。
    }
  },
  removeItem(key: string): void {
    try {
      const backing = store()
      if (native) {
        backing.removeItem(key)
        return
      }
      const before = backing.getItem(key)
      backing.removeItem(key)
      if (before !== null) remember(key, null)
    } catch {
      // 同上
    }
  },
  keys(): string[] {
    try {
      return store().keys()
    } catch {
      return []
    }
  },
}
