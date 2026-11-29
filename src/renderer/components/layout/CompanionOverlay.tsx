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
import { blocksSmallControl, clampCompanionPosition, findFreeCompanionPosition, getCompanionTravelRule, isCompanionPositionKey, loadCompanionPosition, NARROW_COMPANION_SIZE, randomCompanionPosition, saveCompanionPosition, type CompanionPosition } from '../../lib/companionPosition'
import type { SentDeliveryHandoff } from './CourierDeliveryOverlay'
import { MascotRenderer } from '../characters/MascotRenderer'
import { useIsNarrowLayout } from '../../lib/useNarrowLayout'
import { onStorageHydrated } from '../../lib/safeStorage'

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

  /** いまの居場所から `next` まで歩く。`hurry` は、どくときの小走り。 */
  const walkTo = useCallback((next: CompanionPosition, hurry = false) => {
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
  }, [reducedMotion, selectedMascotId])

  useEffect(() => {
    if (reducedMotion) {
      cancelWander()
      return
    }

    const wander = () => {
      if (open || dragRef.current || onDelivery || wanderingRef.current || poseActiveRef.current) return
      // 1カラム表示(スマホ幅)でも歩く。行き先は、小さな押す所を隠さない場所から選ぶ
      const next = narrow
        ? findFreeCompanionPosition(panelRef.current) ?? randomCompanionPosition()
        : randomCompanionPosition()
      walkTo(next)
    }

    let timer: number
    const scheduleWanderCheck = () => {
      const nextCheckMs = 20_000 + Math.random() * 20_000
      timer = window.setTimeout(() => {
        if (Math.random() < 0.1) wander()
        scheduleWanderCheck()
      }, nextCheckMs)
    }

    scheduleWanderCheck()
    return () => {
      window.clearTimeout(timer)
      cancelWander()
    }
  }, [cancelWander, narrow, onDelivery, open, reducedMotion, walkTo])

  // 1カラム表示では画面が狭く、相棒がボタンの上に乗ると押せなくなる。
  // 乗っていたら、近くの空いた場所へ自分でどく(画面が切り替わって、足元にボタンが
  // 来たときも同じ)。利用者がつかんでボタンの上に置いたときも、1秒ほどでどく。
  useEffect(() => {
    if (!narrow || open || onDelivery) return
    const stepAside = () => {
      if (document.hidden || dragRef.current || wanderingRef.current) return
      const self = panelRef.current
      if (!blocksSmallControl(positionRef.current, self)) return
      const free = findFreeCompanionPosition(self, positionRef.current)
      if (free) walkTo(free, true)
    }
    const timer = window.setInterval(stepAside, 1000)
    return () => window.clearInterval(timer)
  }, [narrow, onDelivery, open, walkTo])

  useEffect(() => {
    if (reducedMotion) {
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
  }, [onDelivery, open, reducedMotion, selectedMascotId])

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
    saveCompanionPosition(positionRef.current)
  }

  const cancelDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    saveCompanionPosition(positionRef.current)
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
          <MascotRenderer mascotId={selectedMascotId} bond={bond} care={care} size={narrow ? NARROW_COMPANION_SIZE - 6 : 88} pose={pose} spinSignal={spinSignal} />
        </div>
        <span className={`absolute flex items-center justify-center rounded-full border-2 border-white bg-sumi-accent font-bold text-white ${
          narrow ? '-left-1 -top-1 h-6 min-w-6 px-1 text-[10px]' : '-left-2 -top-2 h-7 min-w-7 px-1.5 text-[10px]'
        }`}><Heart size={narrow ? 9 : 10} className="mr-0.5" />{bond}</span>
        {summonEvent && <span className={`absolute animate-pulse rounded-full border-2 border-white bg-sumi-unread ${narrow ? 'right-0 top-0 h-3 w-3' : '-right-1 -top-1 h-4 w-4'}`} />}
      </button>
    </div>
  )
}
