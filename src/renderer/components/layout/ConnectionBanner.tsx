import { useEffect, useState } from 'react'
import { Loader2, RefreshCw, WifiOff } from 'lucide-react'
import { t } from '../../lib/i18n'
import { isBridgeRuntime, isStandaloneFrame } from '../../lib/bridge'

interface ConnectionBannerProps {
  /** 読み込めなかった理由(サーバーや中継が返した文面そのまま)。 */
  error: string
  /** 読み込めなくなった時刻(ms)。 */
  since: number
  /** まだ静かに待っている間か。この間は進み具合だけを出し、ボタンも理由も出さない。 */
  quiet: boolean
  /** 静かに待つ長さ(ms)。棒はこの長さで端まで届く。 */
  quietMs: number
  retrying: boolean
  onRetry: () => void
}

/**
 * 待った長さから、棒の長さ(%)を決める。本当の進み具合は分からないので、時間で伸ばす。
 * はじめは速く、だんだん遅く進み、静かに待つ長さの終わり(理由とボタンの表示へ切り替わる
 * とき)に端へ届く。ふつうは数秒で繋がるので、その前に帯ごと消える。
 */
function progressPercent(elapsedMs: number, totalMs: number): number {
  const filled = Math.sqrt(Math.min(1, Math.max(0, elapsedMs) / totalMs))
  return Math.max(4, filled * 100)
}

/**
 * アカウントを読み込めないときの案内。
 *
 * 「読めない」と「アカウントが0件」を見分けるためにある。v2.1.26 までは、Muse の
 * 仮想マシンが入れ替わって MioMail のサーバーが止まっただけで、画面には
 * 「アカウントを追加してください」とだけ出ていた。アカウントが消えたように見える。
 *
 * 止まっている間は画面が自分でつなぎ直すので、この帯は繋がれば消える。
 * はじめの間(quiet)は「起動しています」と進み具合の棒だけを出す。それでも戻らなかったら、
 * 理由と「もう一度試す」を出す。
 */
export function ConnectionBanner({ error, since, quiet, quietMs, retrying, onRetry }: ConnectionBannerProps) {
  return quiet
    ? <WaitingBanner error={error} since={since} quietMs={quietMs} />
    : <FailedBanner error={error} retrying={retrying} onRetry={onRetry} />
}

function WaitingBanner({ error, since, quietMs }: Pick<ConnectionBannerProps, 'error' | 'since' | 'quietMs'>) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [])
  const percent = progressPercent(now - since, quietMs)

  // Muse のスペースの中継は、MioMail に繋がらないと起動を頼み、この文面で始まる error を返す
  // (site/src/museSetup.tsx の手順4)。それ以外(ブラウザーで直接開いている、など)は、誰も起動
  // しないので「起動しています」とは言わない。
  const starting = error.includes('起動し直しています')
  const title = starting ? t("MioMail を起動しています") : t("MioMail につなぎ直しています")

  return (
    <div
      role="status"
      data-testid="connection-banner"
      data-phase="waiting"
      className="mx-3 mb-2 shrink-0 rounded-[20px] border border-sumi-border/70 bg-white/90 px-4 py-3 shadow-[0_12px_30px_rgba(82,52,60,0.12)] max-[899px]:mx-1.5"
    >
      <div className="flex items-start gap-3">
        <Loader2 size={18} className="mt-0.5 shrink-0 animate-spin text-sumi-accent" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-sumi-text">{title}</p>
          <p className="mt-1 text-xs leading-5 text-sumi-text-muted">
            {t("そのままお待ちください。アカウントもメールも消えていません。")}
          </p>
        </div>
      </div>
      <div
        role="progressbar"
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
        className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-sumi-border/50"
      >
        <div
          className="h-full rounded-full bg-sumi-accent transition-[width] duration-300 ease-linear"
          style={{ width: `${percent}%` }}
        />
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
