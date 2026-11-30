import { t } from '../../lib/i18n'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, Heart, Settings2, Sparkles } from 'lucide-react'
import { getMascotMeta } from '../../data/mascots'
import { MASCOT_IDLE_MOTION_DURATIONS } from '../../data/mascotIdleMotions'
import {
  getMascotCondition,
  getMascotConditionLabel,
  getMascotPhase,
  getMascotPhaseLabel,
  getMascotProgress,
  tendMascot,
  useMascotStore,
} from '../../stores/mascotStore'
import { useUIStore } from '../../stores/uiStore'
import { blocksSmallControl, clampCompanionPosition, findFreeCompanionPosition, getCompanionTravelRule, isCompanionPositionKey, loadCompanionPosition, NARROW_COMPANION_SIZE, nearbyCompanionPosition, randomCompanionPosition, saveCompanionPosition, type CompanionPosition } from '../../lib/companionPosition'
import { RECEIVED_DELIVERY_MS, type SentDeliveryHandoff } from './CourierDeliveryOverlay'
import { MascotRenderer } from '../characters/MascotRenderer'
import { useIsNarrowLayout } from '../../lib/useNarrowLayout'
import { onStorageHydrated } from '../../lib/safeStorage'
import { storedSettingsAreFresh } from '../../lib/bridge'

/**
 * 待機中のうろうろ。歩き終えてから次に歩き出すまで、この間だけ休む(その間にしぐさも出る)。
 *
 * v2.1.30 までは「20〜40秒おきに、1割の確率で歩く」で、ならすと5分に1回ほどしか
 * 歩かなかった。待っている間は止まっているように見えた。
 */
const WANDER_REST_MIN_MS = 4_000
const WANDER_REST_MAX_MS = 10_000
/**
 * 1カラム表示(スマホ幅)での休み。スマホでは開いている時間が短いことが多いので、
 * 広い画面より頻繁に歩く(利用者の希望。2026-11-30)。
 */
const NARROW_WANDER_REST_MIN_MS = 2_000
const NARROW_WANDER_REST_MAX_MS = 5_000
/** 1カラム表示で、相棒が画面に出てから最初に歩き出すまで。開いてすぐに歩く所を見せる。 */
const NARROW_FIRST_WANDER_MS = 1_200
/** 歩き出せなかったとき(しぐさの途中・詳細を開いている間など)に、次に試すまでの間。 */
const WANDER_RETRY_MS = 1_500
/** うろうろのうち、近くではなく画面のどこかまで遠出する割合。 */
const LONG_WALK_CHANCE = 0.25

function wanderRestMs(narrow: boolean): number {
  const min = narrow ? NARROW_WANDER_REST_MIN_MS : WANDER_REST_MIN_MS
  const max = narrow ? NARROW_WANDER_REST_MAX_MS : WANDER_REST_MAX_MS
  return min + Math.random() * (max - min)
}

interface CompanionOverlayProps {
  sentDelivery: SentDeliveryHandoff | null
  onSentDeliveryHandoffComplete: (key: number) => void
}

export function CompanionOverlay({ sentDelivery, onSentDeliveryHandoffComplete }: CompanionOverlayProps) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<CompanionPosition>(loadCompanionPosition)
  const [wandering, setWandering] = useState(false)
  const [movementDurationMs, setMovementDurationMs] = useState(0)
  const [pose, setPose] = useState(0)
  const [spinSignal, setSpinSignal] = useState(0)
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const panelRef = useRef<HTMLDivElement>(null)
  const positionRef = useRef(position)
  const dragRef = useRef<{ startX: number; startY: number; origin: CompanionPosition } | null>(null)
  const didDragRef = useRef(false)
  const wanderingRef = useRef(false)
  const poseActiveRef = useRef(false)
  const wanderEndTimerRef = useRef<number | null>(null)
  /** この時刻までは、その場で待つ(配達員が届けに来ている間)。 */
  const holdUntilRef = useRef(0)
  const shownAtRef = useRef(Date.now())
  const { openSettings } = useUIStore()
  const narrow = useIsNarrowLayout()
  const {
    selectedMascotId,
    bondByMascot,
    careByMascot,
    streakDays,
    summonEvent,
    refreshMascotState,
  } = useMascotStore()

  const mascot = getMascotMeta(selectedMascotId)
  const bond = bondByMascot[selectedMascotId] ?? 0
  const care = careByMascot[selectedMascotId]
  const phase = getMascotPhase(bond)
  // たまごの姿で描かれている間は、しぐさが無い(MascotModView と同じ条件。ポスティは卵期もロボの姿)
  const drawnAsEgg = phase === 'egg' && selectedMascotId !== 'posty'
  const condition = getMascotCondition(care)
  const progress = getMascotProgress(bond)
  const onDelivery = sentDelivery !== null
  positionRef.current = position

  const cancelWander = useCallback(() => {
    if (wanderEndTimerRef.current) window.clearTimeout(wanderEndTimerRef.current)
    wanderEndTimerRef.current = null
    wanderingRef.current = false
    setWandering(false)
  }, [])

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const handleChange = (event: MediaQueryListEvent) => setReducedMotion(event.matches)
    preference.addEventListener('change', handleChange)
    return () => preference.removeEventListener('change', handleChange)
  }, [])

  useEffect(() => {
    refreshMascotState()
    // 1分おきの手入れは、ほかの画面が預けた状態を取り込んでから(tendMascot)
    const timer = window.setInterval(() => void tendMascot(), 60_000)
    return () => window.clearInterval(timer)
  }, [refreshMascotState])

  useEffect(() => {
    if (!open) return
    const closeOnOutside = (event: PointerEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', closeOnOutside)
    return () => window.removeEventListener('pointerdown', closeOnOutside)
  }, [open])

  useEffect(() => {
    if (sentDelivery) setOpen(false)
  }, [sentDelivery])

  useEffect(() => {
    // 居場所は、歩くたび・置くたびに覚えている(広い画面と1カラム表示で別々に)。
    // 大きさが変わったら、その表示での居場所を読み直す。まだ覚えていなければ、
    // いまの大きさでの既定の場所になる。
    // 前は、いまの位置を新しい範囲へ押し込むだけだった。枠が小さいうちに画面が始まり、
    // あとから広がると、相棒が左上の隅に取り残された(起動時の既定の場所が、小さい枠の
    // 大きさで決まってしまうため)。
    const handleResize = () => {
      if (dragRef.current) {
        setPosition((current) => clampCompanionPosition(current))
        return
      }
      const next = loadCompanionPosition()
      positionRef.current = next
      setMovementDurationMs(0)
      setPosition(next)
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  // サーバーから設定を取り直して居場所が変わったら、覚えていた居場所へ戻る
  // (つかんでいる最中は動かさない)。ほかの設定が変わっただけなら、歩いている途中で止めない
  useEffect(() => onStorageHydrated((changed) => {
    if (!Array.from(changed).some(isCompanionPositionKey)) return
    if (dragRef.current) return
    const saved = loadCompanionPosition()
    positionRef.current = saved
    setMovementDurationMs(0)
    setPosition(saved)
  }), [])

  /** いまの居場所から `next` まで歩く。`hurry` は、どくときの小走り。歩く時間(ミリ秒)を返す。 */
  const walkTo = useCallback((next: CompanionPosition, hurry = false): number => {
    const current = positionRef.current
    const distance = Math.hypot(next.x - current.x, next.y - current.y)
    const { maxPixelsPerSecond } = getCompanionTravelRule(selectedMascotId)
    const duration = reducedMotion
      ? 0
      : hurry
        ? Math.max(600, Math.ceil((distance / (maxPixelsPerSecond * 2.5)) * 1000))
        : Math.max(1800, Math.ceil((distance / maxPixelsPerSecond) * 1000))
    if (wanderEndTimerRef.current) window.clearTimeout(wanderEndTimerRef.current)
    wanderEndTimerRef.current = null
    wanderingRef.current = duration > 0
    setWandering(duration > 0)
    setMovementDurationMs(duration)
    positionRef.current = next
    setPosition(next)
    saveCompanionPosition(next)
    if (duration > 0) {
      wanderEndTimerRef.current = window.setTimeout(() => {
        wanderEndTimerRef.current = null
        wanderingRef.current = false
        setWandering(false)
      }, duration + 100)
    }
    return duration
  }, [reducedMotion, selectedMascotId])

  useEffect(() => {
    if (reducedMotion) {
      cancelWander()
      return
    }

    /** 歩き出せたら、歩く時間(ミリ秒)を返す。いまは歩けないなら 0。 */
    const wander = (): number => {
      if (
        document.hidden || open || dragRef.current || onDelivery ||
        wanderingRef.current || poseActiveRef.current || Date.now() < holdUntilRef.current
      ) return 0
      // 置いた写しの古い設定のままの間は歩かない。設定を取り直すと、覚えていた居場所へ
      // 入れ替わる。その前に歩き出すと、歩いている途中で相棒が飛ぶ
      if (!storedSettingsAreFresh()) return 0
      const self = panelRef.current
      // たいていは近くを行ったり来たりして、ときどき画面のどこかまで遠出する。
      // どちらの行き先も、小さな押す所を隠さない場所から選ぶ(1カラム表示でも歩く)
      const nearby = Math.random() < LONG_WALK_CHANCE
        ? null
        : nearbyCompanionPosition(positionRef.current, self)
      return walkTo(nearby ?? findFreeCompanionPosition(self) ?? randomCompanionPosition())
    }

    let timer: number
    const scheduleWander = (afterMs: number) => {
      timer = window.setTimeout(() => {
        const walkMs = wander()
        // 歩けたら、着いてからひと休みして次へ。しぐさの途中などで歩けなかったら、少し待って試し直す
        // (もう一度ひと休みぶん待つと、しぐさが続いたときに30秒近く止まったままになった)
        scheduleWander(walkMs > 0 ? walkMs + wanderRestMs(narrow) : WANDER_RETRY_MS)
      }, afterMs)
    }

    // 1カラム表示では、画面に出てすぐの1回目だけ早く歩き出す
    const sinceShown = Date.now() - shownAtRef.current
    scheduleWander(
      narrow && sinceShown < NARROW_FIRST_WANDER_MS
        ? NARROW_FIRST_WANDER_MS - sinceShown
        : wanderRestMs(narrow)
    )
    return () => {
      window.clearTimeout(timer)
      cancelWander()
    }
  }, [cancelWander, narrow, onDelivery, open, reducedMotion, walkTo])

  // 配達の演出は、相棒のいまの居場所から始まる(送信)・いまの居場所へ届く(受信)。
  // 歩いている途中で始まったら、その場で止まる。止まらないと、演出がまだ着いていない歩き先で
  // 始まって、相棒が飛んだり、配達員が誰もいない所へ届けたりする。
  // 受信のときは、届け終わるまでそこで待つ。
  // (CourierDeliveryOverlay が居場所を読むのは、このあとの useEffect。だから useLayoutEffect で先に止まる)
  useLayoutEffect(() => {
    if (!summonEvent || (summonEvent.reason !== 'sent' && summonEvent.reason !== 'new-mail')) return
    if (wanderingRef.current) {
      const rect = panelRef.current?.getBoundingClientRect()
      cancelWander()
      if (rect) {
        const here = clampCompanionPosition({ x: rect.left, y: rect.top })
        positionRef.current = here
        setMovementDurationMs(0)
        setPosition(here)
        saveCompanionPosition(here)
      }
    }
    if (summonEvent.reason === 'new-mail') holdUntilRef.current = summonEvent.at + RECEIVED_DELIVERY_MS
  }, [cancelWander, summonEvent])

  // 1カラム表示では画面が狭く、相棒がボタンの上に乗ると押せなくなる。
  // 乗っていたら、近くの空いた場所へ自分でどく(画面が切り替わって、足元にボタンが
  // 来たときも同じ)。利用者がつかんでボタンの上に置いたときも、1秒ほどでどく。
  useEffect(() => {
    if (!narrow || open || onDelivery) return
    const stepAside = () => {
      if (document.hidden || dragRef.current || wanderingRef.current || Date.now() < holdUntilRef.current) return
      const self = panelRef.current
      if (!blocksSmallControl(positionRef.current, self)) return
      const free = findFreeCompanionPosition(self, positionRef.current)
      if (free) walkTo(free, true)
    }
    const timer = window.setInterval(stepAside, 1000)
    return () => window.clearInterval(timer)
  }, [narrow, onDelivery, open, walkTo])

  useEffect(() => {
    // たまごにはしぐさが無い。出したつもりで待つと、何も動かないまま、その間の歩きまで止めてしまう
    if (reducedMotion || drawnAsEgg) {
      setPose(0)
      poseActiveRef.current = false
      return
    }

    let checkTimer: number
    let returnTimer: number | null = null
    const posePool = [1, 1, 2, 2, 3, 4, 5, 6, 7]

    const scheduleCheck = () => {
      const nextCheckMs = 6000 + Math.random() * 4000
      checkTimer = window.setTimeout(() => {
        const canPerform = !open && !onDelivery && !wanderingRef.current && !dragRef.current && !poseActiveRef.current
        if (canPerform && Math.random() < 0.45) {
          const nextPose = posePool[Math.floor(Math.random() * posePool.length)]
          poseActiveRef.current = true
          setPose(nextPose)
          returnTimer = window.setTimeout(() => {
            setPose(0)
            poseActiveRef.current = false
            returnTimer = null
          }, MASCOT_IDLE_MOTION_DURATIONS[nextPose])
        }
        scheduleCheck()
      }, nextCheckMs)
    }

    setPose(0)
    poseActiveRef.current = false
    scheduleCheck()
    return () => {
      window.clearTimeout(checkTimer)
      if (returnTimer) window.clearTimeout(returnTimer)
      poseActiveRef.current = false
    }
  }, [drawnAsEgg, onDelivery, open, reducedMotion, selectedMascotId])

  useLayoutEffect(() => {
    if (sentDelivery?.status !== 'arrived') return
    const destination = clampCompanionPosition(sentDelivery.destination)
    positionRef.current = destination
    setMovementDurationMs(0)
    setPosition(destination)
    saveCompanionPosition(destination)
    onSentDeliveryHandoffComplete(sentDelivery.key)
  }, [onSentDeliveryHandoffComplete, sentDelivery])

  const startDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (onDelivery) return
    cancelWander()
    didDragRef.current = false
    dragRef.current = { startX: event.clientX, startY: event.clientY, origin: position }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const moveDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current) return
    const dx = event.clientX - dragRef.current.startX
    const dy = event.clientY - dragRef.current.startY
    // 指は置いただけでも数ピクセル動く。タップ(詳細を開く)をドラッグと取り違えないよう、指のときは広めに見る
    if (Math.abs(dx) + Math.abs(dy) > (event.pointerType === 'touch' ? 10 : 5)) didDragRef.current = true
    setWandering(false)
    wanderingRef.current = false
    const next = clampCompanionPosition({ x: dragRef.current.origin.x + dx, y: dragRef.current.origin.y + dy })
    positionRef.current = next
    setPosition(next)
  }

  const endDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    // 利用者が置いた場所は、待たずに保存する
    saveCompanionPosition(positionRef.current, true)
  }

  const cancelDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    // 利用者が置いた場所は、待たずに保存する
    saveCompanionPosition(positionRef.current, true)
  }

  if (onDelivery) return null

  const movementClass = wandering
    ? 'transition-[left,top]'
    : ''
  const movementTiming = getCompanionTravelRule(selectedMascotId).easing

  return (
    <div
      ref={panelRef}
      className={`fixed z-[65] opacity-100 ${movementClass}`}
      style={{
        left: position.x,
        top: position.y,
        transitionDuration: wandering ? `${movementDurationMs}ms` : undefined,
        transitionTimingFunction: wandering ? movementTiming : undefined,
      }}
      data-testid="companion-overlay"
      data-mascot={selectedMascotId}
      data-event-reason={summonEvent?.reason ?? 'idle'}
      data-on-delivery="false"
      data-wandering={wandering ? 'true' : 'false'}
    >
      {open && (
        <section className={`glass-panel border border-white/80 bg-white/90 shadow-[0_28px_80px_rgba(82,52,60,0.28)] backdrop-blur-2xl ${
          narrow
            // 相棒の横に 320px のパネルを出すと画面の外へはみ出すので、下から出るシートにする
            ? 'fixed inset-x-2 bottom-2 max-h-[calc(100dvh-76px)] overflow-y-auto rounded-[26px] p-4'
            : `absolute w-[320px] rounded-[30px] p-5 ${position.x > window.innerWidth - 450 ? 'right-[108px]' : 'left-[108px]'} ${position.y > window.innerHeight - 520 ? 'bottom-0' : 'top-0'}`
        }`} role="dialog" aria-label={t("{0}の詳細", { "0": mascot.name })}>
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-[10px] font-semibold tracking-[0.2em] text-sumi-text-muted">COMPANION</p>
              <h2 className="mt-1 font-display text-2xl text-sumi-text">{mascot.name}</h2>
              <p className="mt-1 text-[11px] text-sumi-text-muted">{t(mascot.subtitle)}</p>
            </div>
            <button onClick={() => setOpen(false)} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/80 bg-white/80 text-sumi-text-muted" aria-label={t("相棒の詳細を閉じる")}><ChevronDown size={16} /></button>
          </div>

          {summonEvent && <div className="mt-4 rounded-[18px] border border-sumi-accent/20 bg-sumi-accent/10 px-4 py-3"><div className="flex items-center gap-2 text-[10px] font-semibold text-sumi-accent"><Sparkles size={12} />{t("お知らせ")}</div><p className="mt-1 text-[11px] leading-5 text-sumi-text">{summonEvent.message}</p></div>}

          <div className="mt-4 flex items-center gap-4 rounded-[22px] bg-sumi-surface/70 p-4">
            <MascotRenderer mascotId={selectedMascotId} bond={bond} care={care} size={94} pose={0} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap gap-1.5"><span className="rounded-full bg-white/80 px-2.5 py-1 text-[10px] text-sumi-text-muted">{getMascotPhaseLabel(phase)}</span><span className="rounded-full bg-white/80 px-2.5 py-1 text-[10px] text-sumi-text-muted">{getMascotConditionLabel(condition.status)}</span></div>
              <div className="mt-3 flex items-center justify-between text-[10px] text-sumi-text-muted"><span>{t("成長")}</span><span>{progress.current} / {progress.nextGoal}pt</span></div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-white/80"><div className="h-full rounded-full bg-sumi-accent" style={{ width: `${Math.max(8, progress.progress * 100)}%` }} /></div>
              <p className="mt-2 text-[10px] text-sumi-text-muted">{t("連続")}{streakDays}{t("日")}</p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2">
            {[
              [t("おなか"), care.fullness],
              [t("ごきげん"), care.mood],
              [t("げんき"), care.energy],
              [t("みだしなみ"), care.cleanliness],
            ].map(([label, value]) => <div key={String(label)} className="rounded-[16px] border border-white/80 bg-white/68 px-3 py-2.5"><div className="flex items-center justify-between text-[10px] text-sumi-text-muted"><span>{label}</span><span>{value}%</span></div><div className="mt-1.5 h-1.5 rounded-full bg-sumi-surface"><div className="h-full rounded-full" style={{ width: `${value}%`, backgroundColor: mascot.accent }} /></div></div>)}
          </div>

          <button onClick={() => { setOpen(false); openSettings() }} className="mt-4 flex w-full items-center justify-center gap-2 rounded-full border border-sumi-border bg-white/75 py-2.5 text-xs font-semibold text-sumi-text transition hover:border-sumi-accent/40"><Settings2 size={14} />{t("相棒・テーマ設定")}</button>
        </section>
      )}

      <button
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={cancelDrag}
        onLostPointerCapture={cancelDrag}
        onClick={() => {
          if (!didDragRef.current) {
            setSpinSignal((signal) => signal + 1)
            setOpen((current) => !current)
          }
        }}
        // 1カラム表示で詳細(下から出るシート)を開いている間は、歩いている相棒を隠す。
        // シートの中に相棒がいるので、外の相棒がシートの上に重なるのを防ぐ
        className={`group relative flex touch-none cursor-grab items-center justify-center active:cursor-grabbing ${
          narrow ? '' : 'h-[96px] w-[96px]'
        } ${narrow && open ? 'invisible' : ''}`}
        style={narrow ? { width: NARROW_COMPANION_SIZE, height: NARROW_COMPANION_SIZE } : undefined}
        aria-label={open ? t("{0}の詳細を閉じる", { "0": mascot.name }) : t("{0}の詳細を開く", { "0": mascot.name })}
      >
        <div className={wandering ? 'courier-walker-waddle' : ''}>
          <MascotRenderer mascotId={selectedMascotId} bond={bond} care={care} size={narrow ? NARROW_COMPANION_SIZE - 6 : 88} pose={pose} motion={wandering ? 'walk' : undefined} spinSignal={spinSignal} />
        </div>
        <span className={`absolute flex items-center justify-center rounded-full border-2 border-white bg-sumi-accent font-bold text-white ${
          narrow ? '-left-1 -top-1 h-6 min-w-6 px-1 text-[10px]' : '-left-2 -top-2 h-7 min-w-7 px-1.5 text-[10px]'
        }`}><Heart size={narrow ? 9 : 10} className="mr-0.5" />{bond}</span>
        {summonEvent && <span className={`absolute animate-pulse rounded-full border-2 border-white bg-sumi-unread ${narrow ? 'right-0 top-0 h-3 w-3' : '-right-1 -top-1 h-4 w-4'}`} />}
      </button>
    </div>
  )
}
