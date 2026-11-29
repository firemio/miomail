// MIOMAIL_KIT host 2
//
// Muse のスペースの画面(親ページ)に入れるコード。束(バンドル)の中から呼ぶ。
// 置いてある部品を集めて MioMail の画面を枠に入れ、枠からの頼みをサーバーアクションへ渡す。
//
// 使い方:
//   import { mountMioMail } from './miomail-host'
//   import { manifest, partUrls } from './screen-parts'   // muse-install.sh が作る index.ts
//   mountMioMail({
//     manifest,
//     partUrls,
//     invoke: (cmd, args) => /* miomail-relay の miomailInvoke を呼ぶサーバーアクション */,
//   })
//
// このファイルの動きは変えないでください(型検査の都合で注釈を直すのは構いません)。
// どれも、スマホの実機で止まった所を経て決めた形です。
//   - 部品は1個ずつ取り、バイト列のまま全部つないでから1回だけ UTF-8 で読む
//   - 時間切れは自前で付ける(スペースの fetch は AbortSignal を見ないことがある)
//   - 枠に入れる前に、MioMail の nonce を親ページの nonce に書き写す。親ページに nonce が
//     無ければ何もしない(枠の文書は親ページの CSP を引き継ぐので、合わないと1行も動かない)
//   - 枠には srcdoc で入れる(blob: の URL は、スマホで読み込みが始まらなかった)。sandbox は付けない
//   - 相手は event.source で確かめる(枠の origin は "null" なので、origin では照合できない)
//   - 起動したかどうかは MioMail からの合図(hello)だけで判断する(load は当てにならない)
//   - MioMail に聞く前に画面を出す。止まっていても画面は出て、MioMail 自身が待ちの表示をする

export type MioMailManifest = {
  totalBytes: number
  parts: { name: string; bytes: number }[]
  version?: string
  sha256?: string
}

export type MioMailRelayResult = { reply: unknown } | { error: string }

export type MioMailRelayEntry = {
  cmd: string
  /** かかった時間(ミリ秒) */
  ms: number
  /** 中継できなかった理由。中継できたときは null(MioMail がエラーを返した場合も null) */
  error: string | null
}

export type MioMailHostOptions = {
  manifest: MioMailManifest
  /** 部品の名前 → 置いたアセットの URL。screen-parts/index.ts の partUrls をそのまま渡す。 */
  partUrls?: Record<string, string>
  /** 部品を自分で取りたいときだけ渡す(partUrls があれば要らない)。 */
  loadPart?: (name: string) => Promise<ArrayBuffer | Uint8Array>
  /** サーバーアクション越しに MioMail へ頼む。 */
  invoke: (cmd: string, args: unknown) => Promise<MioMailRelayResult>
  /** 画面を入れる場所。省くと、画面いっぱいの入れ物を body に足す。 */
  container?: HTMLElement
  /** 中継を1件終えるたびに呼ばれる(調べるときに使う)。 */
  onRelay?: (entry: MioMailRelayEntry) => void
}

export type MioMailHost = { dispose: () => void }

const PART_TIMEOUT_MS = 15_000
const PART_TRIES = 3
/** サーバーアクションの待ち。中継の側の待ち(170 秒)より少し長くする。 */
const INVOKE_TIMEOUT_MS = 175_000
/** srcdoc を入れてから、この時間 hello が来なければ blob: で1回だけ入れ直す。 */
const HELLO_WAIT_MS = 20_000

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`時間切れ(${ms / 1000}秒): ${what}`)), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

export function mountMioMail(options: MioMailHostOptions): MioMailHost {
  const startedAt = Date.now()
  const manifest = options.manifest
  let disposed = false
  let frame: HTMLIFrameElement | null = null
  let helloAt = 0
  let method = ''
  let nonceNote = '未確認'
  let partsDone = 0
  let bytesDone = 0
  let failure = ''
  let helloTimer = 0
  let tick = 0

  let container = options.container
  let ownContainer: HTMLElement | null = null
  if (!container) {
    ownContainer = document.createElement('div')
    // 上下左右を 0 にして画面いっぱいにする(100vh はスマホでアドレスバーの分だけはみ出す)
    ownContainer.style.position = 'fixed'
    ownContainer.style.top = '0'
    ownContainer.style.right = '0'
    ownContainer.style.bottom = '0'
    ownContainer.style.left = '0'
    document.body.style.margin = '0'
    document.body.appendChild(ownContainer)
    container = ownContainer
  } else if (getComputedStyle(container).position === 'static') {
    container.style.position = 'relative'
  }
  const root: HTMLElement = container

  // 進み具合の表示。部品を集めている間は全面に、枠を入れたあとは下の細い帯にする
  // (枠の中の MioMail が自分で出す案内を隠さないため)。hello が届いたら消す。
  const status = document.createElement('div')
  status.setAttribute('role', 'status')
  status.style.position = 'absolute'
  status.style.left = '0'
  status.style.right = '0'
  status.style.zIndex = '2'
  status.style.boxSizing = 'border-box'
  status.style.font = '13px/1.7 system-ui, sans-serif'
  status.style.color = '#5b3a33'
  status.style.background = '#fff6f1'
  status.style.whiteSpace = 'pre-wrap'
  status.style.overflowWrap = 'anywhere'
  status.style.overflowY = 'auto'
  root.appendChild(status)

  function render(): void {
    if (disposed || helloAt) return
    const seconds = Math.round((Date.now() - startedAt) / 1000)
    const lines: string[] = []
    lines.push(failure ? 'MioMail を開けませんでした' : 'MioMail を開いています')
    lines.push(`画面の部品: ${partsDone}/${manifest.parts.length} 個(${bytesDone} / ${manifest.totalBytes} バイト)`)
    lines.push(`親ページの nonce: ${nonceNote}`)
    lines.push(`枠への入れ方: ${method || 'まだ入れていません'}`)
    lines.push('MioMail からの合図(hello): まだ届いていません')
    lines.push(`経過: ${seconds} 秒`)
    if (failure) {
      lines.push('')
      lines.push(failure)
      lines.push(`端末: ${navigator.userAgent}`)
    }
    // 枠を入れたあとは、枠の上にかぶせない(枠の中に MioMail 自身の案内が出ていることがある)
    const framed = frame !== null
    status.style.top = framed ? 'auto' : '0'
    status.style.bottom = '0'
    status.style.maxHeight = framed ? (failure ? '50%' : '30%') : '100%'
    status.style.padding = framed && !failure ? '6px 12px' : '16px'
    status.style.opacity = framed ? '0.94' : '1'
    status.textContent =
      framed && !failure
        ? `MioMail の起動を待っています(${seconds} 秒。枠への入れ方: ${method})`
        : lines.join('\n')
  }

  function fail(reason: string): void {
    failure = reason
    render()
    // 止まったときの表示は、そのまま残す(経過の秒数も、止まった時点のまま)
    clearInterval(tick)
  }

  async function fetchPart(name: string): Promise<ArrayBuffer | Uint8Array> {
    if (options.loadPart) return options.loadPart(name)
    const url = options.partUrls ? options.partUrls[name] : undefined
    if (!url) throw new Error('この部品がスペースに置かれていません(partUrls に名前がありません)')
    const response = await fetch(url)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.arrayBuffer()
  }

  async function loadScreen(): Promise<string> {
    const chunks: Uint8Array[] = []
    for (let index = 0; index < manifest.parts.length; index++) {
      const part = manifest.parts[index]
      if (!part) continue
      let bytes: Uint8Array | null = null
      let lastError = ''
      let tries = 0
      while (!bytes && tries < PART_TRIES) {
        tries++
        try {
          const raw = await withTimeout(fetchPart(part.name), PART_TIMEOUT_MS, part.name)
          const got = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
          if (got.byteLength !== part.bytes) {
            throw new Error(`大きさが違います(受け取り ${got.byteLength} バイト / 正しくは ${part.bytes} バイト)`)
          }
          bytes = got
        } catch (error) {
          lastError = messageOf(error)
        }
      }
      if (!bytes) {
        throw new Error(
          `画面の部品 ${part.name}(${index + 1}/${manifest.parts.length} 個目)を取れませんでした。\n` +
            `理由: ${lastError}\n試した回数: ${tries}\nここまでに受け取れた量: ${bytesDone} バイト`
        )
      }
      chunks.push(bytes)
      partsDone++
      bytesDone += bytes.byteLength
      render()
    }
    if (bytesDone !== manifest.totalBytes) {
      throw new Error(`部品をつないだ大きさが合いません(${bytesDone} バイト / 正しくは ${manifest.totalBytes} バイト)`)
    }
    const all = new Uint8Array(bytesDone)
    let offset = 0
    for (let index = 0; index < chunks.length; index++) {
      const chunk = chunks[index]
      if (!chunk) continue
      all.set(chunk, offset)
      offset += chunk.byteLength
    }
    return new TextDecoder('utf-8').decode(all)
  }

  /** MioMail の nonce を、親ページの nonce に書き写す。親ページに nonce が無ければそのまま。 */
  function alignNonce(html: string): string {
    const own = document.querySelector('script[nonce]')
    const mine = own instanceof HTMLScriptElement ? own.nonce : ''
    const found = html.match(/'nonce-([a-f0-9]{32})'/)
    const theirs = found && found[1] ? found[1] : ''
    if (!mine) {
      nonceNote = '無し(書き写さずに入れます)'
      return html
    }
    if (!theirs) {
      nonceNote = 'あり(MioMail の側に nonce が見つからないので、そのまま入れます)'
      return html
    }
    nonceNote = 'あり(書き写しました)'
    return html.split(theirs).join(mine)
  }

  function insertFrame(html: string, how: 'srcdoc' | 'blob'): void {
    if (frame) frame.remove()
    const next = document.createElement('iframe')
    next.title = 'MioMail'
    next.style.position = 'absolute'
    next.style.top = '0'
    next.style.left = '0'
    next.style.width = '100%'
    next.style.height = '100%'
    next.style.border = '0'
    next.style.display = 'block'
    if (how === 'srcdoc') {
      next.srcdoc = html
    } else {
      next.src = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
    }
    frame = next
    method = how === 'srcdoc' ? 'srcdoc' : 'blob:(srcdoc で合図が来なかったので入れ直しました)'
    root.insertBefore(next, status)
    render()
  }

  function send(message: Record<string, unknown>): void {
    const target = frame ? frame.contentWindow : null
    // 枠の origin は "null"。宛先は "*" にする
    if (target) target.postMessage(message, '*')
  }

  async function relay(id: unknown, cmd: string, args: unknown): Promise<void> {
    const began = Date.now()
    let result: MioMailRelayResult
    try {
      result = await withTimeout(options.invoke(cmd, args), INVOKE_TIMEOUT_MS, `サーバーアクション(${cmd})`)
      if (!isRecord(result) || (!('reply' in result) && typeof result.error !== 'string')) {
        result = { error: 'サーバーアクションの返事の形が違います(reply も error もありません)' }
      }
    } catch (error) {
      result = { error: `サーバーアクションを呼べませんでした: ${messageOf(error)}` }
    }
    if (disposed) return
    if ('reply' in result) {
      send({ miomail: 1, id, reply: result.reply })
    } else {
      send({ miomail: 1, id, error: result.error })
    }
    if (options.onRelay) {
      options.onRelay({ cmd, ms: Date.now() - began, error: 'reply' in result ? null : result.error })
    }
  }

  function onMessage(event: MessageEvent): void {
    if (!frame || event.source !== frame.contentWindow) return
    const data: unknown = event.data
    if (!isRecord(data) || data.miomail !== 1) return
    if (data.hello) {
      send({ miomail: 1, ready: 1 })
      if (!helloAt) {
        helloAt = Date.now()
        clearTimeout(helloTimer)
        clearInterval(tick)
        status.remove()
      }
      return
    }
    if (typeof data.cmd === 'string') void relay(data.id, data.cmd, data.args)
  }

  window.addEventListener('message', onMessage)
  tick = window.setInterval(render, 500)
  render()

  void (async () => {
    let html: string
    try {
      html = alignNonce(await loadScreen())
    } catch (error) {
      fail(messageOf(error))
      return
    }
    if (disposed) return
    insertFrame(html, 'srcdoc')
    // load は当てにしない。入れた時刻から数える
    helloTimer = window.setTimeout(() => {
      if (disposed || helloAt) return
      insertFrame(html, 'blob')
      helloTimer = window.setTimeout(() => {
        if (disposed || helloAt) return
        fail(
          'MioMail の画面を枠に入れましたが、起動の合図が届きません。\n' +
            `srcdoc と blob: の両方で ${HELLO_WAIT_MS / 1000} 秒ずつ待ちました。`
        )
      }, HELLO_WAIT_MS)
    }, HELLO_WAIT_MS)
  })()

  return {
    dispose: () => {
      disposed = true
      window.removeEventListener('message', onMessage)
      clearTimeout(helloTimer)
      clearInterval(tick)
      status.remove()
      if (frame) frame.remove()
      if (ownContainer) ownContainer.remove()
    },
  }
}
