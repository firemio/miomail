// つなぎ直しの進み具合。待った時間ではなく、済んだ段階の数で数える。
//
// v2.1.30 までの棒は、待った秒数で伸ばしていた(60秒で端に届く)。ふつうは2秒ほどで
// 繋がるので、棒がほとんど進まないうちに帯ごと消え、途中で切れたように見えた。
// いまは、実際に済んだ段階を数え、全部済んだら端まで埋めてから消す。

import { create } from 'zustand'
import { isBridgeRuntime } from './bridge'

/**
 * つなぎ直しの段階。済む順に並べる(棒の横には、まだ済んでいない最初の段階の説明を出す)。
 * サーバーが応えたあとは、フォルダーの同期を待ち(App.tsx の connect は loadAccounts が返るまで
 * 進まない)、それから設定と相棒を数える。同期は IMAP に繋ぐので、ここが長いことがある。
 */
export const RECOVERY_STEPS = ['asked', 'server', 'folders', 'settings', 'mods'] as const
export type RecoveryStep = (typeof RECOVERY_STEPS)[number]

/** 全部済んでから帯を消すまでの長さ。端まで埋まった棒を見せる。 */
const FINISH_SHOW_MS = 900
/** サーバーが応えたあと、残りの段階を待つ上限。どれかが返らなくても、帯を出したままにしない。 */
const SETTLE_LIMIT_MS = 20_000

interface RecoveryState {
  /** つなぎ直している最中か(全部済んで、埋まった棒を見せている間も true)。 */
  active: boolean
  /** 中継が起動を頼んだか(頼んでいなければ、ただのつなぎ直し)。 */
  starting: boolean
  done: ReadonlySet<RecoveryStep>
}

export const useRecoveryProgress = create<RecoveryState>(() => ({
  active: false,
  starting: false,
  done: new Set(),
}))

let finishTimer: number | null = null
let settleTimer: number | null = null

function clearTimers() {
  if (finishTimer !== null) window.clearTimeout(finishTimer)
  if (settleTimer !== null) window.clearTimeout(settleTimer)
  finishTimer = null
  settleTimer = null
}

function finish() {
  clearTimers()
  useRecoveryProgress.setState({ done: new Set(RECOVERY_STEPS) })
  finishTimer = window.setTimeout(() => {
    finishTimer = null
    useRecoveryProgress.setState({ active: false, done: new Set() })
  }, FINISH_SHOW_MS)
}

/**
 * 繋がらなかったときに呼ぶ(試し直すたびに呼ばれてよい)。数え直して、1段目から始める。
 * 1段目(サーバーを呼んだ。Muse のスペースなら、中継が起動を頼んだ)は、返ってきた
 * エラーそのものが済んだ印なので、ここで済みにする。
 */
export function beginRecovery(error: string): void {
  if (!isBridgeRuntime) return
  clearTimers()
  useRecoveryProgress.setState((state) => ({
    active: true,
    // 一度でも「起動し直しています」と返ってきたら、起動中として見せ続ける
    starting: (state.active && state.starting) || error.includes('起動し直しています'),
    done: new Set<RecoveryStep>(['asked']),
  }))
}

/** 段階が1つ済んだ。つなぎ直しの最中でなければ何もしない。 */
export function markRecoveryStep(step: RecoveryStep): void {
  const state = useRecoveryProgress.getState()
  if (!state.active || finishTimer !== null || state.done.has(step)) return
  const done = new Set(state.done)
  done.add(step)
  if (RECOVERY_STEPS.every((item) => done.has(item))) {
    finish()
    return
  }
  useRecoveryProgress.setState({ done })
  if (step === 'server' && settleTimer === null) {
    settleTimer = window.setTimeout(finish, SETTLE_LIMIT_MS)
  }
}
