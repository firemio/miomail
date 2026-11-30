// Muse のスペースの代わりをする試験台(手元で、スペースと同じ形を作って確かめるためのもの)。
// スペースに組み込むコードそのもの(site/public/muse-kit/ の miomail-host.ts と miomail-relay.ts)を
// 動かす。試験台が書くのは、Muse が書く「つなぐ所」(部品の URL の表・サーバーアクションの呼び方)だけ。
//   - MioMail の HTML を「置いた写し」として持ち、200,000 バイト以下の部品に切って配る
//     (開くたびに MioMail へ取りに行かない)
//   - MioMail を入れる枠を sandbox(allow-scripts だけ)にする。スペースと同じく、枠の中の画面には
//     自分のオリジンが無い(本物では親ページごと sandbox の中にある。ここでは枠だけ。内蔵ブラウザーは
//     オリジンの無いページからの fetch を止めるので、親ページは普通のページにしてある)
//   - 枠からの cmd を、このプロセスが miomail-relay で MioMail の /__miomail/invoke へ渡す
// 再現しないもの: スペースのトンネル、スマホの環境、Muse の束の作り方。
//
// 使い方:
//   1. npm run tauri -- build --no-bundle
//   2. MIOMAIL_DB=<一時ファイル> で  miomail --serve --port 7412 --single-file --no-token
//      (アカウントは足さない。Windows では資格情報が本物の保存先へ入る)
//   3. node scripts/space-harness.mjs 7411 7412
//      中継に起動も試させるときは MIOMAIL_START_SCRIPT=<起動する sh> を付ける
//   4. curl -X POST http://127.0.0.1:7411/take-snapshot   … いまの HTML を写しとして取り、部品に切る
//   5. http://127.0.0.1:7411/ を開く。ページで window.__log(中継の記録)、window.__status()
//      (起動中の表示)、await window.probe()(枠の中のテーマ・言語・案内・相棒の位置)が読める。
//      枠の中は外から触れないので、操作も probe 経由: probe({ click: '文字' }) でその文字を含むボタンを押し、
//      probe({ buttons: 1 }) でいま出ているボタンの名前が返る
//        /?csp=1            親ページに nonce 付きの CSP を掛ける(PC の Muse と同じ。無しがスマホと同じ)
//        /?fail=part-01.bin&times=2   その部品を、初めの2回だけ失敗させる(times=99 で失敗し続ける)
//        /pair              画面を2つ並べて開く。window.a.probe() / window.b.probe() で左右を読める
// 表示されていないブラウザーの枠では描画が止まり、resize や media query の変化が届かない。
// 状態を読む前にスクリーンショットを1枚撮ると進む。
import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { transformSync } from 'esbuild'

const [harnessPort, miomailPort] = process.argv.slice(2).map(Number)
const MIOMAIL = `http://127.0.0.1:${miomailPort}`
const KIT = join(dirname(fileURLToPath(import.meta.url)), '..', 'site', 'public', 'muse-kit')
const PART_BYTES = 200_000

// 中継は、スペースのサーバーアクションと同じく Node の中で動かす
process.env.MIOMAIL_PORT = String(miomailPort)
const relayJs = transformSync(readFileSync(join(KIT, 'miomail-relay.ts'), 'utf8'), { loader: 'ts', format: 'esm' }).code
const relayFile = join(mkdtempSync(join(tmpdir(), 'miomail-harness-')), 'miomail-relay.mjs')
writeFileSync(relayFile, relayJs)
const { miomailInvoke } = await import(pathToFileURL(relayFile).href)

// 親ページのコードは、束に入った形(1本のスクリプト)にして差し込む
const hostJs = transformSync(readFileSync(join(KIT, 'miomail-host.ts'), 'utf8'), {
  loader: 'ts',
  format: 'iife',
  globalName: 'MioMailKit',
}).code

let parts = [] // { name, bytes: Buffer }
let manifest = null
let snapshotTakenAt = null
const failures = new Map() // 部品の名前 → あと何回失敗させるか

// 枠の中を外から読むための、試験専用の口。MioMail 自身の nonce を付けて差し込む
// (HTML のほかの部分は変えない)。本番のスペースには無い。
const PROBE = `
// つなぎ直しの案内の移り変わり: [ms, phase, いま待っている段階, 済んだ段階の数, 字] を、変わるたびに控える
// (案内は数秒で消えるので、あとから probe で読めるようにしておく。消えたら [ms, 'gone'])
var bannerTrail = []
var bannerLast = ''
new MutationObserver(function () {
  var b = document.querySelector('[data-testid="connection-banner"]')
  if (!b && bannerTrail.length === 0) return
  var now = b ? [b.dataset.phase || '', b.dataset.step || '', b.dataset.stepsDone || '', b.innerText.replace(/\\s+/g, ' ').slice(0, 90)] : ['gone']
  var key = now.join('|')
  if (key === bannerLast) return
  bannerLast = key
  bannerTrail.push([Math.round(performance.now())].concat(now))
}).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-phase', 'data-step', 'data-steps-done'] })
addEventListener('message', function (event) {
  var d = event.data
  if (!d || d.probe !== 1) return
  var banner = document.querySelector('[data-testid="connection-banner"]')
  var companion = document.querySelector('[data-testid="companion-overlay"]')
  var scene = document.querySelector('.courier-scene')
  var walker = document.querySelector('.courier-walker')
  var dialog = document.querySelector('[role="dialog"]')
  var aside = document.querySelector('aside')
  var storage = 'ok'
  try { void localStorage.length } catch (e) { storage = e.name }
  // 試験のための操作: probe({ click: '文字' }) で、その文字を含むボタンを押す。
  // probe({ buttons: 1 }) で、いま出ているボタンの名前を返す
  var labelOf = function (e) {
    return [e.getAttribute('aria-label') || '', e.getAttribute('title') || '', e.innerText || ''].join(' ').trim()
  }
  var controls = Array.prototype.slice.call(document.querySelectorAll('button, [role="button"]'))
  var clicked = null
  if (typeof d.click === 'string') {
    clicked = false
    for (var i = 0; i < controls.length; i++) {
      if (labelOf(controls[i]).indexOf(d.click) >= 0) { controls[i].click(); clicked = true; break }
    }
  }
  parent.postMessage({
    probe: 1,
    id: d.id,
    clicked: clicked,
    buttons: d.buttons ? controls.map(labelOf).filter(Boolean).slice(0, 120) : null,
    theme: document.documentElement.dataset.theme || null,
    lang: document.documentElement.lang || null,
    banner: banner ? banner.innerText.replace(/\\s+/g, ' ').slice(0, 400) : null,
    bannerPhase: banner ? (banner.dataset.phase || null) : null,
    bannerProgress: banner && banner.querySelector('[role="progressbar"]') ? Number(banner.querySelector('[role="progressbar"]').getAttribute('aria-valuenow')) : null,
    bannerButtons: banner ? banner.querySelectorAll('button').length : null,
    bannerTrail: d.trail ? bannerTrail : bannerTrail.length,
    companion: companion ? [companion.style.left, companion.style.top, companion.dataset.mascot] : null,
    // 相棒のまわりに出ている字(なかよし度の数字など)
    companionText: companion ? companion.innerText.replace(/\\s+/g, ' ').trim().slice(0, 80) : null,
    // 相棒がいま見えている場所(歩いている途中は、行き先ではなく途中の場所)と、歩いているか
    companionAt: companion ? [Math.round(companion.getBoundingClientRect().left), Math.round(companion.getBoundingClientRect().top)] : null,
    companionWandering: companion ? (companion.dataset.wandering || null) : null,
    // 配達の演出が出ているか: [送信か受信か, 配達員, 配達員のいま見えている場所]
    delivery: scene ? [scene.dataset.deliveryKind, scene.dataset.courierMascot, walker ? Math.round(walker.getBoundingClientRect().left) : null, walker ? Math.round(walker.getBoundingClientRect().top) : null] : null,
    // 受信で配達員が立つ場所(相棒の左隣に切り替えたときだけ値が入る。空なら右隣)
    deliveryMeetX: scene ? (scene.style.getPropertyValue('--courier-meet-x') || '') : null,
    // 相棒が何で描かれているか("egg" はたまご。MOD が読めていないと、育っていてもたまごになる)
    companionRenderer: companion && companion.querySelector('[data-character-renderer]') ? companion.querySelector('[data-character-renderer]').dataset.characterRenderer : null,
    companionMod: companion && companion.querySelector('[data-character-mod]') ? companion.querySelector('[data-character-mod]').dataset.characterMod : null,
    dialog: dialog ? (dialog.getAttribute('aria-label') || dialog.innerText.slice(0, 60)) : null,
    sidebar: aside ? aside.innerText.replace(/\\s+/g, ' ').slice(0, 200) : null,
    bodyText: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 300),
    width: innerWidth,
    origin: self.origin,
    storage: storage,
    overflowing: Array.prototype.filter.call(document.querySelectorAll('body *'), function (e) {
      var r = e.getBoundingClientRect(); return r.width > 0 && r.right > innerWidth + 1
    }).length,
  }, '*')
})
`

function withProbe(html) {
  const found = html.match(/'nonce-([a-f0-9]{32})'/)
  if (!found) return html
  // </body> という文字列は画面のスクリプトの中にも出てくる。文書の本当の終わり(最後の1つ)に入れる
  const at = html.lastIndexOf('</body>')
  if (at < 0) return html
  return html.slice(0, at) + `<script nonce="${found[1]}">${PROBE}</script>` + html.slice(at)
}

// Muse が書く「つなぐ所」に当たる部分。部品の取り方と、サーバーアクションの呼び方だけ
const GLUE = `
// 試験台だけの細工: miomail-host が作る枠に sandbox を付ける(本物では、親ページごと sandbox の中にある)
const realCreate = document.createElement.bind(document)
document.createElement = (tag, ...rest) => {
  const element = realCreate(tag, ...rest)
  if (String(tag).toLowerCase() === 'iframe') element.setAttribute('sandbox', 'allow-scripts')
  return element
}
window.__log = []        // [ms, cmd, 'ok' | 'err:...']
window.__t0 = performance.now()
const stamp = () => Math.round(performance.now() - window.__t0)
window.__status = () => { const s = document.querySelector('[role="status"]'); return s ? s.textContent : null }
let probeId = 0
const probes = new Map()
window.probe = (extra) => new Promise((resolve) => {
  const frame = document.querySelector('iframe')
  if (!frame) { resolve({ noFrame: true }); return }
  const id = ++probeId
  probes.set(id, resolve)
  frame.contentWindow.postMessage({ ...(extra || {}), probe: 1, id }, '*')
  setTimeout(() => { if (probes.delete(id)) resolve({ timeout: true }) }, 3000)
})
addEventListener('message', (event) => {
  const d = event.data
  if (d && d.probe === 1) { const r = probes.get(d.id); if (r) { probes.delete(d.id); r(d) } }
})
;(async () => {
  const manifest = await (await fetch('/manifest.json')).json()
  window.__host = MioMailKit.mountMioMail({
    manifest,
    partUrls: Object.fromEntries(manifest.parts.map((part) => [part.name, '/parts/' + part.name])),
    invoke: async (cmd, args) => (await fetch('/invoke', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cmd, args }) })).json(),
    onRelay: (entry) => window.__log.push([stamp(), entry.cmd, entry.error === null ? 'ok' : 'err:' + entry.error, entry.ms]),
  })
})()
`

function outer(nonce) {
  const attr = nonce ? ` nonce="${nonce}"` : ''
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>MioMail 試験台</title>
</head><body>
<script${attr}>${hostJs}</script>
<script${attr}>${GLUE}</script>
</body></html>`
}

// 画面を2つ並べて開くページ。同じ MioMail を見ている画面が2つあるとき(スペースが2つ、スマホと PC)
// の動きを確かめる。外側のページから window.a.probe() / window.b.probe() で左右それぞれを読める。
// 2つとも表に出ているので、どちらも知らせ(__events_poll)を取りに行く(裏のタブは取りに行かない)。
const PAIR = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><title>MioMail 試験台(2画面)</title>
<style>html,body{margin:0;height:100%}body{display:flex}iframe{flex:1;min-width:0;height:100%;border:0;border-right:2px solid #888}</style>
</head><body>
<iframe id="a" src="/"></iframe><iframe id="b" src="/"></iframe>
<script>window.a = document.getElementById('a').contentWindow; window.b = document.getElementById('b').contentWindow</script>
</body></html>`

function readBody(request) {
  return new Promise((resolve) => {
    const chunks = []
    request.on('data', (c) => chunks.push(c))
    request.on('end', () => resolve(Buffer.concat(chunks)))
  })
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store' }

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (request.method === 'OPTIONS') {
      response.writeHead(204, CORS)
      response.end()
    } else if (request.method === 'GET' && url.pathname === '/') {
      const nonce = url.searchParams.get('csp') ? randomBytes(16).toString('hex') : ''
      failures.clear()
      if (url.searchParams.get('fail')) failures.set(url.searchParams.get('fail'), Number(url.searchParams.get('times') || 1))
      const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
      // 枠の文書は親ページの CSP を引き継ぐ。nonce が合わないスクリプトは1行も動かない
      if (nonce) headers['Content-Security-Policy'] = `script-src 'nonce-${nonce}'`
      response.writeHead(200, headers)
      response.end(outer(nonce))
    } else if (request.method === 'GET' && url.pathname === '/pair') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      response.end(PAIR)
    } else if (request.method === 'GET' && url.pathname === '/manifest.json') {
      if (!manifest) { response.writeHead(503, CORS); response.end('no snapshot'); return }
      response.writeHead(200, { ...CORS, 'Content-Type': 'application/json' })
      response.end(JSON.stringify(manifest))
    } else if (request.method === 'GET' && url.pathname.startsWith('/parts/')) {
      const name = url.pathname.slice('/parts/'.length)
      const part = parts.find((p) => p.name === name)
      const left = failures.get(name) || 0
      if (left > 0) {
        failures.set(name, left - 1)
        response.writeHead(500, CORS)
        response.end('試験台がわざと失敗させた')
      } else if (!part) {
        response.writeHead(404, CORS)
        response.end('not found')
      } else {
        response.writeHead(200, { ...CORS, 'Content-Type': 'application/octet-stream' })
        response.end(part.bytes)
      }
    } else if (request.method === 'POST' && url.pathname === '/take-snapshot') {
      const r = await fetch(MIOMAIL + '/')
      const html = Buffer.from(withProbe(Buffer.from(await r.arrayBuffer()).toString('utf8')), 'utf8')
      parts = []
      for (let at = 0; at < html.length; at += PART_BYTES) {
        parts.push({ name: `part-${String(parts.length).padStart(2, '0')}.bin`, bytes: html.subarray(at, at + PART_BYTES) })
      }
      manifest = { totalBytes: html.length, parts: parts.map((p) => ({ name: p.name, bytes: p.bytes.length })) }
      snapshotTakenAt = new Date().toISOString()
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ bytes: html.length, parts: parts.length, takenAt: snapshotTakenAt }))
    } else if (request.method === 'POST' && url.pathname === '/invoke') {
      const { cmd, args } = JSON.parse((await readBody(request)).toString('utf8'))
      const result = await miomailInvoke(cmd, args)
      response.writeHead(200, { ...CORS, 'Content-Type': 'application/json' })
      response.end(JSON.stringify(result))
    } else {
      response.writeHead(404, CORS)
      response.end('not found')
    }
  } catch (error) {
    response.writeHead(500, CORS)
    response.end(String(error))
  }
})
server.listen(harnessPort, '127.0.0.1', () => console.log('harness on http://127.0.0.1:' + harnessPort + ' -> ' + MIOMAIL))
