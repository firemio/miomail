import { useCallback, useEffect, useRef, useState } from 'react'
import { PenLine } from 'lucide-react'
import { listen as tauriListen } from '@tauri-apps/api/event'
import type { DemoMailEvent, NewMailEvent } from './types'
import { ComposePanel } from './components/compose/ComposePanel'
import { AccountSetup } from './components/account/AccountSetup'
import { ImportDialog } from './components/import/ImportDialog'
import { JobProgressBar } from './components/layout/JobProgressBar'
import { CourierWelcome } from './components/layout/CourierWelcome'
import { CompanionOverlay } from './components/layout/CompanionOverlay'
import { CourierDeliveryOverlay, type SentDeliveryHandoff } from './components/layout/CourierDeliveryOverlay'
import { EvolutionCelebrationOverlay } from './components/layout/EvolutionCelebrationOverlay'
import { MessageList } from './components/layout/MessageList'
import { MessageView } from './components/layout/MessageView'
import { Sidebar } from './components/layout/Sidebar'
import { TitleBar } from './components/layout/TitleBar'
import { UpdateBanner } from './components/layout/UpdateBanner'
import { SettingsModal } from './components/settings/SettingsModal'
import { useMailStore } from './stores/mailStore'
import { useMascotStore } from './stores/mascotStore'
import { useCharacterStore } from './stores/characterStore'
import { useUIStore } from './stores/uiStore'

import { bridgeListen, isBridgeRuntime, onBridgeConnection, refreshStoredSettings } from './lib/bridge'
import { isTauriRuntime } from './lib/ipc'
import { markRecoveryStep, useRecoveryProgress } from './lib/recoveryProgress'
import { useIsNarrowLayout } from './lib/useNarrowLayout'
import { ConnectionBanner } from './components/layout/ConnectionBanner'

/** 繋がらない間、つなぎ直しを試す間隔。 */
const RECONNECT_INTERVAL_MS = 10_000

/**
 * Web ブリッジで繋がらなくなってから、静かに待つ長さ。この間は細かく試し、案内は
 * 「起動しています」と進み具合だけにする(ボタンは出さない)。
 *
 * v2.1.27 までは最初から「繋がりません」と「もう一度試す」を出し、試すのは10秒おきだった。
 * Muse のスペースでは、開いたときに止まっていれば中継が起動する。起動は2秒ほどで済むのに
 * 画面が戻るまで十数秒かかり、ボタンを押さないと戻らないように見えた。
 */
const QUIET_WAIT_MS = 60_000
const QUIET_RECONNECT_INTERVAL_MS = 2_000

/** イベントの受け口。デスクトップ版は Tauri、Web ブリッジは SSE。 */
const listen = isBridgeRuntime
  ? (bridgeListen as unknown as typeof tauriListen)
  : tauriListen
import { t, useLanguage } from './lib/i18n'

export default function App() {
  const language = useLanguage((state) => state.language)
  useEffect(() => { document.documentElement.lang = language }, [language])
  const { loadAccounts, currentMessage, handleIncomingMail, allFolders } = useMailStore()
  const { pulseUnreadAttention, notifyIncomingMail, notifySentMail, gainBond } = useMascotStore()
  const {
    showAccountSetup,
    showImport,
    showSettings,
    openAccountSetup,
    composeDrafts,
    narrowPane,
    setNarrowPane,
    narrowComposeMinimized,
    setNarrowComposeMinimized,
    themeId,
  } = useUIStore()
  const hasComposeDraft = composeDrafts.length > 0
  const narrow = useIsNarrowLayout()
  // 狭い画面では作成パネルが画面を占有する(他のペインは隠す)。
  // ただし畳んでいる間は一覧や本文を見せ、下の帯から作成画面へ戻れるようにする。
  const narrowComposeTakesOver = narrow && hasComposeDraft && !narrowComposeMinimized
  const currentFolderId = useMailStore((state) => state.currentFolder?.id)
  const currentMessageId = currentMessage?.id
  const { refreshMods } = useCharacterStore()
  const connectionError = useMailStore((state) => state.connectionError)
  const connectionLostAt = useMailStore((state) => state.connectionLostAt)
  // 静かに待つ長さ(QUIET_WAIT_MS)を過ぎても戻らなかったか
  const [waitedLong, setWaitedLong] = useState(false)
  const waitingQuietly = isBridgeRuntime && connectionLostAt !== null && !waitedLong
  const recovering = useRecoveryProgress((state) => state.active)
  const [connecting, setConnecting] = useState(false)
  const connectingRef = useRef(false)
  const [sentDelivery, setSentDelivery] = useState<SentDeliveryHandoff | null>(null)
  const activeThemeId = themeId

  const completeSentDeliveryHandoff = useCallback((key: number) => {
    setSentDelivery((current) => current?.key === key ? null : current)
  }, [])

  useEffect(() => {
    void refreshMods()
  }, [refreshMods])

  useEffect(() => {
    document.documentElement.dataset.theme = activeThemeId
    document.body.dataset.theme = activeThemeId
  }, [activeThemeId])

  // アカウントを読み込む。読めたうえで0件なら、最初の設定画面を出す
  // (First run: account setup is the one required step)。
  // 読めなかったときは設定画面を出さない。0件なのではなく、サーバーに繋がっていないだけ
  // かもしれないため(connectionError が立ち、ConnectionBanner が知らせる)。
  const connect = useCallback(async () => {
    // 繰り返しの試行・繋がった知らせ・ボタンが重なっても、走らせるのは1本だけ
    if (connectingRef.current) return
    connectingRef.current = true
    setConnecting(true)
    try {
      // 置いた写しの画面は古い設定で始まる。繋がるたびに設定も取り直す
      // (待たない。アカウントの読み込みとは独立で、失敗しても false が返るだけ)
      const settingsReady = refreshStoredSettings()
      await loadAccounts()
      // 設定の段階は、サーバーが応えたあとで数える。もう取り直してあるとき(開いたまま止まったとき)は、
      // 繋がっていなくても true が返る。応える前に数えると、試し直すたびに棒が一瞬だけ進んで戻る。
      // 取り直せていなかったら、応えたいま、もう一度取りに行く
      void settingsReady
        .then((fresh) => fresh || refreshStoredSettings())
        .then((fresh) => {
          if (fresh) markRecoveryStep('settings')
        })
      // 繋がらないまま起動したときは、MOD の一覧も読めていない(読めないと相棒がたまごのままになる)。
      // 繋がったら、次の試し直しを待たずに読み直す
      if (useCharacterStore.getState().packages.length === 0) {
        void refreshMods().finally(() => {
          // ほかの読み込みが走っていて何もせずに返ったときは、それが終わるのを待つ
          if (!useCharacterStore.getState().loading) {
            markRecoveryStep('mods')
            return
          }
          const stop = useCharacterStore.subscribe((state) => {
            if (state.loading) return
            stop()
            markRecoveryStep('mods')
          })
        })
      } else {
        markRecoveryStep('mods')
      }
      if (useMailStore.getState().accounts.length === 0) {
        openAccountSetup()
      }
    } catch {
      // 理由は mailStore.connectionError に入っている
    } finally {
      connectingRef.current = false
      setConnecting(false)
    }
  }, [loadAccounts, openAccountSetup, refreshMods])

  useEffect(() => {
    void connect()
  }, [connect])

  useEffect(() => {
    setWaitedLong(false)
    if (connectionLostAt === null) return
    const timer = window.setTimeout(
      () => setWaitedLong(true),
      Math.max(0, connectionLostAt + QUIET_WAIT_MS - Date.now())
    )
    return () => window.clearTimeout(timer)
  }, [connectionLostAt])

  // 繋がらない間は、自分で試し続ける(静かに待つ間は2秒おき、そのあとは10秒おき)。
  // サーバーが動き出したら、何もしなくても元に戻る
  const disconnected = connectionLostAt !== null
  useEffect(() => {
    if (!disconnected) return
    const timer = window.setInterval(
      () => void connect(),
      waitingQuietly ? QUIET_RECONNECT_INTERVAL_MS : RECONNECT_INTERVAL_MS
    )
    return () => window.clearInterval(timer)
  }, [connect, disconnected, waitingQuietly])

  // 開いたままサーバーだけが止まったとき(仮想マシンの入れ替わりなど)も知らせる
  useEffect(() => {
    if (!isBridgeRuntime) return
    return onBridgeConnection(({ online, error }) => {
      if (online) {
        void connect()
      } else {
        useMailStore.getState().setConnectionError(error ?? 'MioMail のサーバーに繋がりませんでした。')
      }
    })
  }, [connect])

  useEffect(() => {
    if (!isTauriRuntime) {
      return
    }

    const unlistenPromises = [
      listen<NewMailEvent>('miomail://new-mail', async (event) => {
        notifyIncomingMail(event.payload.message.from_address, event.payload.message.subject)
        gainBond(1)
        await handleIncomingMail(event.payload.message.folder_id)
      }),
      // MCPサーバー(AIエージェント)経由の送信でも配達アニメーションを出す
      listen<{ to?: string; subject?: string }>('miomail://mcp-mail-sent', (event) => {
        notifySentMail(event.payload.to ?? '', event.payload.subject ?? '')
        gainBond(1)
      }),
    ]

    return () => {
      unlistenPromises.forEach(async (promise) => {
        const unlisten = await promise
        unlisten()
      })
    }
  }, [gainBond, handleIncomingMail, notifyIncomingMail, notifySentMail])

  useEffect(() => {
    const listener = async (event: Event) => {
      const payload = (event as CustomEvent<DemoMailEvent>).detail
      if (!payload) return

      // 本物のバックエンドでのデモ(folderId が null)は、演出だけを再生する。メールを作らず、
      // なかよし度も変えない(足すと、デモを1回押しただけでたまごがかえってしまう)
      const rehearsal = payload.folderId === null

      if (payload.type === 'received') {
        notifyIncomingMail(payload.message.from_address, payload.message.subject)
        if (!rehearsal) gainBond(1)
      }

      if (payload.type === 'sent') {
        notifySentMail(payload.message.to_addresses, payload.message.subject, rehearsal)
        if (!rehearsal) gainBond(1)
      }

      // デモのメールを足したとき(プレビュー用のモック)だけ、一覧を読み直す
      if (payload.folderId !== null) await handleIncomingMail(payload.folderId)
    }

    window.addEventListener('miomail:demo', listener as EventListener)
    return () => window.removeEventListener('miomail:demo', listener as EventListener)
  }, [gainBond, handleIncomingMail, notifyIncomingMail, notifySentMail])

  // 1カラム表示のとき、フォルダや本文を選んだらその先のペインへ進める。
  // 本文を閉じた(currentMessage が null になった)ときは一覧へ戻る。
  useEffect(() => {
    setNarrowPane(currentMessageId ? 'message' : 'list')
  }, [currentMessageId, setNarrowPane])

  useEffect(() => {
    if (currentFolderId) setNarrowPane('list')
  }, [currentFolderId, setNarrowPane])

  useEffect(() => {
    const unreadCount = Array.from(allFolders.values()).reduce(
      (sum, folders) => sum + folders.reduce((folderSum, folder) => folderSum + (folder.unread_count || 0), 0),
      0
    )
    pulseUnreadAttention(unreadCount)
  }, [allFolders, pulseUnreadAttention])

  return (
    // 高さは dvh を優先する。スマホのブラウザーでは 100vh がアドレスバーの分だけ
    // 画面より長く、下端(送信ボタンなど)が画面の外へ出てしまう。
    <div className="theme-app-shell relative h-screen h-dvh w-full overflow-hidden bg-sumi-bg">
      <div className="theme-app-backdrop pointer-events-none absolute inset-0" />
      <div className="theme-glow-a pointer-events-none absolute -left-20 top-20 h-56 w-56 rounded-full blur-3xl" />
      <div className="theme-glow-b pointer-events-none absolute bottom-0 right-0 h-72 w-72 rounded-full blur-3xl" />

      <div className="relative flex h-full flex-col overflow-hidden">
        <div className="theme-topline h-[4px] shrink-0" />

        <TitleBar />

        {/* 繋がったあとも、残りの段階(設定・相棒・フォルダー)が済むまでは進み具合を出しておく */}
        {(connectionError || recovering) && (
          <ConnectionBanner
            error={connectionError ?? ''}
            quiet={waitingQuietly || !connectionError}
            retrying={connecting}
            onRetry={() => void connect()}
          />
        )}

        <div className={`flex flex-1 overflow-hidden ${narrow ? 'px-1.5 pb-1.5' : 'px-3 pb-3'}`}>
          <div
            className={`theme-main-frame flex min-w-0 flex-1 overflow-hidden border ${
              // 1カラムでは枠の二重の余白と大きな角丸が、ただでさえ狭い横幅を食う
              narrow ? 'rounded-[22px] p-0.5' : 'gap-3 rounded-[32px] p-3'
            }`}
          >
            {narrow ? (
              // 1カラム: フォルダ / 一覧 / 本文 のうち1つだけ出す。
              // 作成中は作成パネルが画面を占有する。
              <div className="theme-content-frame flex min-w-0 flex-1 flex-col overflow-hidden rounded-[20px] border">
                <div className="flex min-h-0 flex-1 overflow-hidden">
                  {narrowComposeTakesOver ? (
                    <ComposePanel />
                  ) : narrowPane === 'folders' ? (
                    <Sidebar />
                  ) : narrowPane === 'message' && currentMessage ? (
                    <MessageView />
                  ) : (
                    <MessageList />
                  )}
                </div>
                {hasComposeDraft && narrowComposeMinimized && (
                  <button
                    type="button"
                    onClick={() => setNarrowComposeMinimized(false)}
                    data-testid="compose-resume"
                    className="flex min-h-12 shrink-0 items-center gap-2 border-t border-white/70 bg-sumi-accent/10 px-3 py-1.5 text-left"
                  >
                    <PenLine size={15} className="shrink-0 text-sumi-accent" />
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold text-sumi-text">
                      {t("書きかけのメールが{0}件あります", { "0": composeDrafts.length })}
                    </span>
                    <span className="shrink-0 rounded-full bg-sumi-accent px-3.5 py-2 text-xs font-semibold text-white">
                      {t("続きを書く")}
                    </span>
                  </button>
                )}
              </div>
            ) : (
              <>
                <Sidebar />

                <div className="theme-content-frame flex min-w-0 flex-1 overflow-hidden rounded-[28px] border">
                  <MessageList />
                  <div className="flex min-w-0 flex-1 overflow-hidden">
                    {hasComposeDraft ? (
                      currentMessage ? <MessageView /> : <div className="theme-message-empty flex-1" />
                    ) : currentMessage ? (
                      <MessageView />
                    ) : (
                      <CourierWelcome />
                    )}
                  </div>
                  <ComposePanel />
                </div>
              </>
            )}
          </div>
        </div>

        <JobProgressBar />

        <UpdateBanner />
        {showAccountSetup && <AccountSetup />}
        {showImport && <ImportDialog />}
        {showSettings && <SettingsModal />}
        {/* 1カラム表示(スマホ幅)では、全面を覆うダイアログの上を相棒が歩くと
            「保存」などのボタンに重なって押せなくなる。その間だけ引っ込める。 */}
        {!(narrow && (showAccountSetup || showImport || showSettings)) && (
          <CompanionOverlay
            sentDelivery={sentDelivery}
            onSentDeliveryHandoffComplete={completeSentDeliveryHandoff}
          />
        )}
        <CourierDeliveryOverlay onSentDeliveryChange={setSentDelivery} />
        <EvolutionCelebrationOverlay />
      </div>
    </div>
  )
}
