import { Check, Loader2, RefreshCw, WifiOff } from 'lucide-react'
import { t } from '../../lib/i18n'
import { isBridgeRuntime, isStandaloneFrame } from '../../lib/bridge'
import { RECOVERY_STEPS, useRecoveryProgress, type RecoveryStep } from '../../lib/recoveryProgress'

interface ConnectionBannerProps {
  /** 読み込めなかった理由(サーバーや中継が返した文面そのまま)。繋がったあとは空。 */
  error: string
  /** まだ静かに待っている間か。この間は進み具合だけを出し、ボタンも理由も出さない。 */
  quiet: boolean
  retrying: boolean
  onRetry: () => void
}

/**
 * アカウントを読み込めないときの案内。
 *
 * 「読めない」と「アカウントが0件」を見分けるためにある。v2.1.26 までは、Muse の
 * 仮想マシンが入れ替わって MioMail のサーバーが止まっただけで、画面には
 * 「アカウントを追加してください」とだけ出ていた。アカウントが消えたように見える。
 *
 * 止まっている間は画面が自分でつなぎ直す。はじめの間(quiet)は、済んだ段階の数で進む棒を
 * 出す(lib/recoveryProgress.ts)。全部済んだら、端まで埋めてから消える。1分待っても
 * 戻らなかったら、理由と「もう一度試す」を出す。
 */
export function ConnectionBanner({ error, quiet, retrying, onRetry }: ConnectionBannerProps) {
  return quiet
    ? <WaitingBanner />
    : <FailedBanner error={error} retrying={retrying} onRetry={onRetry} />
}

/** いま待っている段階の説明。`starting` は、中継が起動を頼んだとき。 */
function stepLabel(step: RecoveryStep | null, starting: boolean): string {
  switch (step) {
    case 'asked':
    case 'server':
      return starting ? t("サーバーが動き出すのを待っています") : t("サーバーの返事を待っています")
    case 'settings':
      return t("設定を読み直しています")
    case 'mods':
      return t("相棒を読み込んでいます")
    case 'folders':
      return t("フォルダーを読み込んでいます")
    default:
      return t("準備ができました")
  }
}

function WaitingBanner() {
  const starting = useRecoveryProgress((state) => state.starting)
  const done = useRecoveryProgress((state) => state.done)
  const total = RECOVERY_STEPS.length
  const doneCount = RECOVERY_STEPS.filter((step) => done.has(step)).length
  const current = RECOVERY_STEPS.find((step) => !done.has(step)) ?? null
  const finished = current === null

  // Muse のスペースの中継は、MioMail に繋がらないと起動を頼み、「起動し直しています」で始まる
  // error を返す(site/src/museSetup.tsx の手順4)。それ以外(ブラウザーで直接開いている、など)は、
  // 誰も起動しないので「起動しています」とは言わない。
  const title = starting ? t("MioMail を起動しています") : t("MioMail につなぎ直しています")

  return (
    <div
      role="status"
      data-testid="connection-banner"
      data-phase="waiting"
      data-step={current ?? 'done'}
      data-steps-done={doneCount}
      className="mx-3 mb-2 shrink-0 rounded-[20px] border border-sumi-border/70 bg-white/90 px-4 py-3 shadow-[0_12px_30px_rgba(82,52,60,0.12)] max-[899px]:mx-1.5"
    >
      <div className="flex items-start gap-3">
        {finished
          ? <Check size={18} className="mt-0.5 shrink-0 text-sumi-accent" />
          : <Loader2 size={18} className="mt-0.5 shrink-0 animate-spin text-sumi-accent" />}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-sumi-text">{title}</p>
          <p className="mt-1 text-xs leading-5 text-sumi-text-muted">
            <span className="mr-1.5 font-semibold tabular-nums text-sumi-text">{doneCount} / {total}</span>
            {stepLabel(current, starting)}
          </p>
          {!finished && (
            <p className="text-xs leading-5 text-sumi-text-muted">
              {t("そのままお待ちください。アカウントもメールも消えていません。")}
            </p>
          )}
        </div>
      </div>
      {/* 段階ごとに1ます。済んだ分だけ埋まる */}
      <div
        role="progressbar"
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={doneCount}
        className="mt-2.5 flex w-full gap-1"
      >
        {RECOVERY_STEPS.map((step) => (
          <div
            key={step}
            className={`h-1.5 flex-1 rounded-full transition-colors duration-300 ${
              done.has(step) ? 'bg-sumi-accent' : 'bg-sumi-border/50'
            }`}
          />
        ))}
      </div>
    </div>
  )
}

function FailedBanner({ error, retrying, onRetry }: Pick<ConnectionBannerProps, 'error' | 'retrying' | 'onRetry'>) {
  return (
    <div
      role="alert"
      data-testid="connection-banner"
      data-phase="failed"
      className="mx-3 mb-2 shrink-0 rounded-[20px] border border-sumi-unread/30 bg-white/90 px-4 py-3 shadow-[0_12px_30px_rgba(82,52,60,0.12)] max-[899px]:mx-1.5"
    >
      <div className="flex items-start gap-3 max-[899px]:flex-col max-[899px]:gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <WifiOff size={18} className="mt-0.5 shrink-0 text-sumi-unread" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-sumi-text">
              {isBridgeRuntime ? t("MioMail のサーバーに繋がりません") : t("アカウントを読み込めませんでした")}
            </p>
            {isBridgeRuntime && (
              <p className="mt-1 text-xs leading-5 text-sumi-text-muted">
                {t("アカウントもメールも消えていません。サーバーが動き出すと、自動でつなぎ直します。")}
              </p>
            )}
            {isStandaloneFrame && (
              <p className="mt-1 text-xs leading-5 text-sumi-text-muted">
                {t("Muse のスペースで使っている場合は、Muse に「sh ~/miomail-start.sh を実行して」と頼んでください。")}
              </p>
            )}
            {/* サーバーや中継が返した文面。翻訳せず、切らずに折り返して最後まで出す */}
            <p className="mt-1 break-words text-[11px] leading-5 text-sumi-text-muted/80">{error}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="flex h-10 shrink-0 items-center justify-center gap-2 rounded-full border border-sumi-border bg-white/80 px-4 text-xs font-semibold text-sumi-text transition hover:border-sumi-accent/40 disabled:opacity-60"
        >
          <RefreshCw size={14} className={retrying ? 'animate-spin' : ''} />
          {t("もう一度試す")}
        </button>
      </div>
    </div>
  )
}
