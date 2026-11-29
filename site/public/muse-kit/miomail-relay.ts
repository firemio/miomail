// MIOMAIL_KIT relay 1
//
// Muse のスペースの「サーバーアクション」から呼ぶ中継。
// スペースの画面(利用者のブラウザーの中)は仮想マシンの 127.0.0.1 に届かないので、
// 画面からの頼みをサーバーアクションで受け、ここから MioMail(127.0.0.1:7272)へ渡す。
//
// 使い方(サーバーアクションの中で):
//   import { miomailInvoke } from './miomail-relay'
//   export async function miomail(cmd: string, args: unknown) { return miomailInvoke(cmd, args) }
//
// このファイルの動きは変えないでください(型検査の都合で注釈を直すのは構いません)。
//   - 生のソケットで話す。この環境はプロキシの設定(NODE_USE_ENV_PROXY / HTTP_PROXY)が
//     ループバック宛てにも効き、fetch や http.request はエラーも出さずに固まることがある
//   - MioMail に繋がらなければ ~/miomail-start.sh を後ろで走らせ、待たずに error を返す。
//     画面の側が2秒おきに試し直すので、ここでは待たない・試し直さない
//   - error の出だし(STARTING)は変えない。画面はこれを見て「MioMail を起動しています」と出す
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawn } from 'node:child_process'

export type MioMailRelayResult = { reply: unknown } | { error: string }

const HOST = '127.0.0.1'
const PORT = Number(process.env.MIOMAIL_PORT) || 7272
const START_SCRIPT = process.env.MIOMAIL_START_SCRIPT || path.join(os.homedir(), 'miomail-start.sh')
/** 繋がるまでの待ち。ループバックなので、繋がるなら一瞬で繋がる。 */
const CONNECT_TIMEOUT_MS = 5_000
/** 繋がったあとの応答の待ち。送信や同期は時間がかかる(画面の側の待ちは 180 秒)。 */
const RESPONSE_TIMEOUT_MS = 170_000
const STARTING = 'MioMail を起動し直しています。少し待つと自動でつながります。'

type PostResult = { ok: true; text: string } | { ok: false; connected: boolean; why: string }

/** 画面からの頼みを1つ MioMail へ渡す。同時に何本呼ばれてもよい。 */
export async function miomailInvoke(cmd: string, args?: unknown): Promise<MioMailRelayResult> {
  if (typeof cmd !== 'string' || cmd === '') return { error: 'cmd がありません' }
  const result = await post('/__miomail/invoke', JSON.stringify({ cmd, args: args ?? {} }))
  if (!result.ok) {
    if (result.connected) return { error: result.why }
    startMioMail()
    return { error: `${STARTING}(${result.why})` }
  }
  // JSON として読めたら、HTTP の状態コードにかかわらずそのまま返す
  try {
    return { reply: JSON.parse(result.text) as unknown }
  } catch {
    return { error: `MioMail の応答が JSON ではありません: ${result.text.slice(0, 120)}` }
  }
}

let lastStartAt = 0

/** 止まっている MioMail を起動する。終わるのは待たない。起動が重ならないようにするのは start.sh の仕事。 */
function startMioMail(): void {
  const now = Date.now()
  if (now - lastStartAt < 2_000) return
  lastStartAt = now
  try {
    const child = spawn('sh', [START_SCRIPT], { detached: true, stdio: 'ignore' })
    child.on('error', () => undefined)
    child.unref()
  } catch {
    // 起動できなくても、返す error は同じ(画面が理由を出す)
  }
}

function post(pathname: string, body: string): Promise<PostResult> {
  return new Promise<PostResult>((resolve) => {
    const chunks: Buffer[] = []
    let settled = false
    const socket = net.connect({ host: HOST, port: PORT })
    let timer = setTimeout(() => {
      finish({ ok: false, connected: false, why: `時間切れ: ${CONNECT_TIMEOUT_MS / 1000}秒たっても ${HOST}:${PORT} に繋がりません` })
    }, CONNECT_TIMEOUT_MS)

    function finish(result: PostResult): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(result)
    }

    socket.once('connect', () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        finish({ ok: false, connected: true, why: `時間切れ: MioMail には繋がりましたが、${RESPONSE_TIMEOUT_MS / 1000}秒たっても応答がありません` })
      }, RESPONSE_TIMEOUT_MS)
      const payload = Buffer.from(body, 'utf8')
      socket.write(
        `POST ${pathname} HTTP/1.1\r\nHost: ${HOST}:${PORT}\r\nContent-Type: application/json\r\n` +
          `Content-Length: ${payload.length}\r\nConnection: close\r\n\r\n`
      )
      socket.write(payload)
    })
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })
    socket.once('end', () => {
      const text = bodyOf(Buffer.concat(chunks))
      if (text === null) {
        // 応答の途中で切れた。MioMail が落ちたとみて、起動を頼む側に倒す
        finish({ ok: false, connected: false, why: '接続エラー: 応答の途中で切れました' })
      } else {
        finish({ ok: true, text })
      }
    })
    socket.once('error', (error: NodeJS.ErrnoException) => {
      finish({ ok: false, connected: false, why: `接続エラー: ${error.code || error.message} ${HOST}:${PORT}` })
    })
  })
}

/** HTTP の応答から本文を取り出す。ヘッダーが揃っていなければ null。 */
function bodyOf(raw: Buffer): string | null {
  const split = raw.indexOf('\r\n\r\n')
  if (split < 0) return null
  const head = raw.subarray(0, split).toString('latin1').toLowerCase()
  const rest = raw.subarray(split + 4)
  if (/\r\ntransfer-encoding:[^\r\n]*chunked/.test(head)) return unchunk(rest)
  const length = /\r\ncontent-length:\s*(\d+)/.exec(head)
  if (length && length[1] !== undefined) {
    const expected = Number(length[1])
    if (rest.length < expected) return null
    return rest.subarray(0, expected).toString('utf8')
  }
  return rest.toString('utf8')
}

function unchunk(raw: Buffer): string | null {
  const pieces: Buffer[] = []
  let at = 0
  for (;;) {
    const lineEnd = raw.indexOf('\r\n', at)
    if (lineEnd < 0) return null
    const size = parseInt(raw.subarray(at, lineEnd).toString('latin1'), 16)
    if (Number.isNaN(size)) return null
    if (size === 0) break
    const start = lineEnd + 2
    if (raw.length < start + size) return null
    pieces.push(raw.subarray(start, start + size))
    at = start + size + 2
  }
  return Buffer.concat(pieces).toString('utf8')
}
