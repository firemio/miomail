import { AlertTriangle, ArrowLeft, Bot, Download, ShieldCheck, Smartphone, Sparkles, Terminal } from 'lucide-react'
import { DOWNLOAD_URL, LINUX_APPIMAGE_URL, LINUX_DEB_URL } from './links'
import { useLatestVersion } from './version'
import { MUSE_SETUP_PROMPT } from './museSetup'
import { CopyPromptButton } from './mcpSetup'
import logoImage from '../../src/renderer/assets/miomail-logo.png'

// ここの手順とスクリプトは、museSetup.tsx のプロンプトと同じ内容にしておくこと。
const INSTALL_APPIMAGE = `wget -O /tmp/MioMail.AppImage https://github.com/firemio/miomail/releases/latest/download/MioMail-x86_64.AppImage
chmod +x /tmp/MioMail.AppImage
cd "$HOME" && rm -rf squashfs-root miomail-appimage && /tmp/MioMail.AppImage --appimage-extract >/dev/null && mv squashfs-root miomail-appimage`

const COPY_EGL = `sudo apt-get update
sudo apt-get install -y libegl1
cp -L /usr/lib/x86_64-linux-gnu/libEGL.so.1 "$HOME/miomail-appimage/usr/lib/libEGL.so.1"`

const SERVE_CMD = `~/miomail-appimage/AppRun --serve --single-file --no-token`

const START_SCRIPT = `#!/bin/sh
# 動いていれば何もしない。止まっていれば起動する。同時に呼ばれても、動き続けるのは1つ。
APP="$HOME/miomail-appimage/AppRun"
exec 9>"$HOME/.miomail-start.lock"
if command -v flock >/dev/null 2>&1; then
  flock -n 9 || exit 0
fi
if curl --noproxy '*' -sf -o /dev/null http://127.0.0.1:7272/; then
  echo "MioMail は http://127.0.0.1:7272/ で動いています"
  exit 0
fi
if [ ! -x "$APP" ]; then
  echo "MioMail がありません。手順1(入れる)をやり直してください。" >&2
  exit 1
fi
nohup "$APP" --serve --port 7272 --single-file --no-token >>"$HOME/miomail-serve.log" 2>&1 9>&- &
sleep 3
if curl --noproxy '*' -sf -o /dev/null http://127.0.0.1:7272/; then
  echo "MioMail は http://127.0.0.1:7272/ で動いています"
else
  echo "起動できませんでした。$HOME/miomail-serve.log を見てください。" >&2
  exit 1
fi`

const MCP_TOOLS = `echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | ~/miomail-appimage/usr/bin/miomail-mcp`

const MCP_ACCOUNTS = `echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_accounts","arguments":{}}}' | ~/miomail-appimage/usr/bin/miomail-mcp`

const DIFFERENCES: [string, string][] = [
  ['メールの送受信(IMAP / SMTP)', '使える'],
  ['相棒キャラクター・キャラクターMOD・テーマ・8言語', '使える。アプリ本体と同じ画面がそのまま出る'],
  ['添付ファイル', '使える。選ぶのはブラウザのファイル選択、保存はブラウザのダウンロード'],
  ['MCPサーバー(AIエージェント連携)', '使える。Muse に登録すれば Muse からもメールを扱える'],
  ['ウィンドウの最小化・最大化・閉じる', 'ボタンを出さない。窓枠はブラウザが持っているため'],
  ['パスワードの保存', 'GNOMEキーリングがあればそこへ。無ければ暗号化したファイルへ退避する(仮想マシンが入れ替わっても残る)'],
  ['テーマ・相棒の選択・書きかけのメール', '残る。MioMail のデータベースへ保存し、スペースを開くたびに取り直す(v2.1.27 から。v2.1.26 までは、開き直すと元に戻る)'],
  ['自動更新', 'AppImage版をそのまま実行したときのみ。展開して使うMuseの入れ方と deb は、新しい版を入れ直す。スペースからは更新できない'],
  ['セマンティック検索(意味での検索)', '使えない。Windows ML が前提のため。言葉での検索はそのまま使える'],
  ['New Outlook からの取り込み', '使えない。取り出しスクリプトが Windows の COM を使うため'],
]

export function MuseGuide() {
  const version = useLatestVersion()

  return (
    <div className="site-docs">
      <header className="site-docs-header">
        <a href="./" aria-label="MioMail ホーム">
          <img className="site-brand__logo" src={logoImage} alt="MioMail" draggable={false} />
        </a>
        <nav>
          <a href="./">トップ</a>
          <a href="./mcp.html">MCPガイド</a>
          <a href="./mods.html">MODガイド</a>
          <a href={DOWNLOAD_URL}><Download size={13} /> ダウンロード</a>
        </nav>
      </header>

      <main>
        <h1>Museの仮想マシンでMioMailを使う</h1>
        <p className="site-docs-lead">
          Meta の <Bot size={14} /> <strong>Muse</strong> では、ユーザーひとりごとに
          Ubuntu Linux のクラウドPC(Muse Secure VM)が割り当てられ、スマホや web から操作します。
          MioMail には Linux 版があるので、この仮想マシンに入れて
          <strong>自分のメールをその中で読み書きする</strong>ことができます。
        </p>
        <div className="site-docs-note">
          <Smartphone size={18} />
          <span>
            <strong>アプリの画面が、そのままMuseのスペースに入ります。</strong>
            <code>miomail --serve</code> で起動すると、MioMailは
            <strong>デスクトップ版とまったく同じ画面</strong>を、仮想マシンの中だけで
            開けるページとして出します。幅900px未満では1カラム表示になるので、
            スマホからそのまま使えます。作り直した画面ではないので、
            相棒キャラクターもキャラクターMODもテーマもそのままです。
          </span>
        </div>

        <h2>2つの部品でできています</h2>
        <ul>
          <li>
            <strong>MioMail本体</strong> … 仮想マシンの中にメールを保管し、IMAP/SMTPでやりとりします。
            <code>--serve</code> を付けて起動すると、同じ画面をブラウザから開けるようにします。
            あなたが読み書きするのはここです。
          </li>
          <li>
            <strong>MCPサーバー</strong> … 同梱の <code>miomail-mcp</code> です。
            Muse に登録すると、Muse 自身があなたのメールを読んだり、下書きを作ったりできます。
          </li>
        </ul>

        <h2><Sparkles size={20} /> かんたん設定: Museに貼り付ける(おすすめ)</h2>
        <p>
          <strong>下の文章をコピーして、Museとの会話にそのまま貼り付けるだけ</strong>です。
          Museが仮想マシンの中で、インストール → 起動 → スマホから触れるスペースを作る →
          MCPサーバーの登録、まで進めてくれます。
          メールアカウントのパスワードは<strong>あなた自身がMioMailの画面に入力します</strong>
          (プロンプトにもそう書いてあります)。
        </p>
        <div className="site-docs-prompt">
          <pre className="site-docs-code">{MUSE_SETUP_PROMPT}</pre>
          <CopyPromptButton prompt={MUSE_SETUP_PROMPT} />
        </div>
        <ul>
          <li>Museは外向きの通信に承認を求めることがあります。メールサーバーへの接続(IMAP 993 / SMTP 465・587)を許可してください。</li>
          <li>
            Museが<strong>スペース</strong>を作ります。サイドバーのそのスペースを開くと、
            MioMailの画面がそのまま出ます。これがあなたの普段の入り口です。
          </li>
          <li>アカウントが未設定なら、最初に設定画面が出ます。パスワードはあなたが入力してください。</li>
          <li>
            <strong>MioMailが止まっていても、スペースを開けば起動します。</strong>
            Museの仮想マシンは不規則に入れ替わり、そのたびにMioMailが止まります。
            スペースを開くと、Museが書いた中継がMioMailを起動し直します。
            画面には「MioMail を起動しています」と進み具合の棒が出て、数秒でそのまま使えるようになります(v2.1.28 から。ボタンを押す必要はありません)。
            Museに頼む必要も、定期的に見回らせる必要もありません(2026-11-29 に実機のPCで確かめました。スマホでは v2.1.27 の画面で動くことを確かめましたが、v2.1.28 の表示は未確認です)。
          </li>
        </ul>
        <p>
          このプロンプトは 2026-11-29 に入れ方を変えました(deb版と30分ごとの見回り → AppImage版を展開して、開いたときに起動)。
          前のプロンプトで入れてあって、入れ替わりのたびに待たされる場合は、いまのプロンプトをMuseに渡して
          「この内容に入れ直して。30分ごとの定期タスクは止めて」と頼んでください。
        </p>

        <h2>スペースに本物のMioMailが入ります</h2>
        <p>
          Museのスペースは、仮想マシンのポートに繋がった<strong>枠</strong>です。
          その枠には<strong>自分のアドレスが無い</strong>ため、ふつうのWebページのように
          別ファイルを読みに行ったり、ブラウザに設定を覚えさせたりできません。
          MioMailは、この枠のために
        </p>
        <ul>
          <li><strong>画面を1枚のファイルにまとめて返します</strong>(<code>--single-file</code>)。文字も絵もキャラクターも、ぜんぶその中です。</li>
          <li><strong>問い合わせ口を1つにまとめています。</strong>メールも添付もMODの絵も新着の知らせも、同じ1本を通ります。Muse側に書いてもらう中継はごく短いもので済みます。</li>
          <li><strong>テーマ・相棒の選択・書きかけのメールは、MioMailのデータベースに保存します。</strong>枠がブラウザに覚えさせられない分をこちらで持ちます。保存したものは仮想マシンが入れ替わっても消えません。スペースを開くたびに、画面が最新の設定を取り直すので、開き直しても残ります(v2.1.27 から。v2.1.26 までは、スペースを開き直すと、Museが画面を置いた時点の設定に戻っていました)。</li>
          <li><strong>親のページの合言葉を書き写してもらってから渡します。</strong>枠の中の画面は、それを載せているページの安全設定(Content-Security-Policy)を引き継ぐ決まりです。そのままでは中のスクリプトが1行も動かないので、枠に入れる前にページ側の合言葉(nonce)を写してもらいます。Muse側に書いてもらうのは数行です。</li>
          <li><strong>スマホへは、小分けにして運んでもらいます。</strong>スペースのファイルは、開くたびに仮想マシンから運ばれます。画面のファイルを1つのまま置くと、PCでは開けてもスマホには届きませんでした。プロンプトでは、200,000バイト以下の部品に切って置くよう頼んでいます。</li>
        </ul>
        <p>
          画面を作り直しているわけではありません。<strong>デスクトップ版とまったく同じ画面</strong>が、
          そのまま枠に入ります。
        </p>

        <h2><Terminal size={20} /> 手動で入れる</h2>
        <ol className="site-docs-steps">
          <li>
            最新版の AppImage を<strong>ホームの中へ展開します</strong>(URLは常に最新版を指します)。
            <pre className="site-docs-code">{INSTALL_APPIMAGE}</pre>
            AppImage版は WebKit と GTK を中に持っているので、展開すればライブラリごとホームに入ります。
            Museの仮想マシンは入れ替えのたびに <code>/usr</code> が初期化されますが、ホームの中は消えません。
            deb版は使いません。deb版の本体は apt で入れるライブラリを必要とし、
            入れ替わった直後はそれが消えているので起動できないためです。
          </li>
          <li>
            展開先に入っていないライブラリが1つだけあります(<code>libEGL.so.1</code>)。写しを展開先に置きます。
            <pre className="site-docs-code">{COPY_EGL}</pre>
            システム側の <code>libEGL.so.1</code> は入れ替わりで消え、戻るまで1〜2分かかります。
            写しがあれば、その間でも起動できます(2026-11-29 に実機で確かめました)。
          </li>
          <li>
            ブラウザから開ける状態で起動します。
            <pre className="site-docs-code">{SERVE_CMD}</pre>
          </li>
          <li>
            <code>http://127.0.0.1:7272/</code> を開き、メールアドレス・サーバー名・パスワードを入力します。
            パスワードは仮想マシンの中に暗号化して保存され、MioMailの外へ出ることはありません。
          </li>
        </ol>
        <p>
          <code>--serve</code> は既定で <strong>127.0.0.1 の 7272番</strong>だけで待ち受けます。
          仮想マシンの外からは見えません。ポートは <code>--port</code> で変えられます。
          ふだんは合言葉付きのURL(<code>?t=…</code>)で守りますが、
          スペースの枠はURLに合言葉を足せないので <code>--no-token</code> で外します。
          これは <strong>127.0.0.1 で待ち受けているときだけ</strong>指定できます。
        </p>
        <p>
          起動は、次を <code>~/miomail-start.sh</code> として保存しておくと楽です。
          <strong>動いていれば何もせず、止まっていれば起動します。</strong>
          スペースの中継からも、これを呼びます。同時に呼ばれても、動き続けるのは1つです。
          2つ起動して、後の方がすぐ終わることがあります(2026-11-29 に1件。理由は分かっていません)。
          害はありません。
        </p>
        <pre className="site-docs-code">{START_SCRIPT}</pre>
        <p>
          この入れ方では自動更新は働きません。新しい版にするときは、MioMailを止めて
          (<code>pkill -f -- '--serve --port 7272'</code>)、同じ手順で展開し直してください。
          ふつうのLinuxのPCで使うなら、<a href={LINUX_APPIMAGE_URL}>AppImage版</a>をそのまま実行するか
          (<code>chmod +x</code> して実行。Ubuntuでは <code>libfuse2</code> が必要です。自動更新が使えます)、
          <a href={LINUX_DEB_URL}>deb版</a>を入れてください。どちらも x86_64 用です。
        </p>

        <h2>仮想マシンが入れ替わったとき</h2>
        <p>
          Muse の仮想マシンは、不規則に入れ替わって<strong>システム領域が初期化されます</strong>
          (2026-11-28 は10回ほどありました)。
          <strong>ホームの中(メール・パスワード・設定・MioMail本体)は消えません</strong>。
          消えるのは <code>/usr</code> のライブラリと、動いていたプロセスです。
        </p>
        <p>
          <strong>何もしなくて構いません。</strong>スペースを開くと、中継が
          <code>~/miomail-start.sh</code> を走らせてMioMailを起動し直します。
          はじめは「MioMail を起動しています」と進み具合の棒が出て、数秒で自動的に元へ戻ります
          (v2.1.27 までの画面は「MioMail のサーバーに繋がりません」と出て、十数秒かかります)。
          アカウントもメールも消えていません。スペースを作り直す必要もありません。
        </p>

        <h2>Museにもメールを扱わせる(MCP)</h2>
        <p>
          MioMailのMCPサーバーも一緒に入ります。実行ファイルは <code>~/miomail-appimage/usr/bin/miomail-mcp</code> で、
          <strong>標準入力に1行のJSON-RPC 2.0を渡すと標準出力に1行返す</strong>だけの作りです。
          初期化のやりとりは要らないので、シェルからそのまま呼べます。
        </p>
        <pre className="site-docs-code">{MCP_TOOLS}</pre>
        <p>
          これでツールの一覧と引数が返ります。Museに
          <strong>「このコマンドをMCPサーバーとして登録して」</strong>と頼めば、あとはMuseが組み立てます。
          アカウントが見えているかは、次で確かめられます。
        </p>
        <pre className="site-docs-code">{MCP_ACCOUNTS}</pre>
        <p>
          ツールの一覧と使い方は <a href="./mcp.html">MCPガイド</a> にあります。
        </p>
        <div className="site-docs-note">
          <AlertTriangle size={18} />
          <span>
            <strong>送信・削除は取り消せません:</strong> <code>send_mail</code>(即時送信)と
            <code>delete_message</code>(ゴミ箱へ移動)は実行すると元に戻せません。
            エージェントに任せる範囲は、内容を確認せずに実行されても困らないところまでにしてください。
          </span>
        </div>

        <h2>Windows版との違い</h2>
        <table className="site-docs-table site-docs-table--wrap">
          <thead>
            <tr><th>機能</th><th>Linux版での扱い</th></tr>
          </thead>
          <tbody>
            {DIFFERENCES.map(([feature, state]) => (
              <tr key={feature}><td>{feature}</td><td>{state}</td></tr>
            ))}
          </tbody>
        </table>

        <h2>うまくいかないとき</h2>
        <h3>ブラウザで開いても「権限がありません」と出る</h3>
        <p>
          URLの末尾に付く <code>?t=…</code> が合言葉です。これが無いと開けません。
          <code>miomail --serve</code> を実行した端末に表示されたURLを、そのまま開いてください。
          一度開けば合言葉はブラウザが覚えるので、次からは <code>?t=…</code> 無しでも開けます。
        </p>

        <h3>スクリーンショットからは操作できない</h3>
        <p>
          仮想マシンのデスクトップで <code>miomail</code> を<strong>そのまま</strong>起動すると、
          返ってくるのはVMの画面の大きさのスクリーンショットだけで、指で押すことはできません。
          Museが操作を渡せるのは<strong>スペースかブラウザだけ</strong>です。
          <code>--serve</code> を付けて起動し、スペースから開いてください。
        </p>

        <h3>似ているけれど別物の画面が出てきた</h3>
        <p>
          エージェントが<strong>自分でWebメールを作ってしまった</strong>ときです。
          相棒キャラクターもMODもテーマも出ません。
          貼り付けるプロンプトには「画面を作らないでください」と書いてあります。
          <code>http://127.0.0.1:7272/</code> が返すものを、そのままスペースに映すよう伝えてください。
        </p>

        <h3>スペースに「MioMail のサーバーに繋がりません」と出る</h3>
        <p>
          たいてい仮想マシンが入れ替わって MioMail が止まっています。
          アカウントもメールも消えていません。
          v2.1.28 からは、まず「MioMail を起動しています」と出て、スペースを開いたままで待つと、中継がMioMailを起動し直し、数秒で自動的に元へ戻ります。
          見出しが「MioMail につなぎ直しています」のこともあります(スペースの中継が返す文面によります。戻り方は同じです)。
          「MioMail のサーバーに繋がりません」は、1分たっても戻らなかったときに出ます。
          そのときは、Museに「<code>sh ~/miomail-start.sh</code> を実行して」と頼んでください。
          v2.1.27 の画面では、最初からこの案内が出ます。そのまま待てば十数秒で戻ります(「もう一度試す」を押しても戻ります)。
          v2.1.26 までの画面では、代わりに「アカウントを追加してください」と出ます(アカウントが消えたように見えますが、消えていません)。
          それでも出ないときは <code>~/miomail-serve.log</code> を見てください。
          ポートが使われている場合は <code>--port</code> で別の番号にしてください。
        </p>

        <h3>「パスワードを再入力してください」と出る</h3>
        <p>
          パスワードはまずGNOMEキーリングに保存し、それが動いていない環境では
          暗号化したファイル(パーミッション0600)へ退避します。退避先はメールと同じ
          ホームの中で、<strong>仮想マシンが入れ替わっても残ります</strong>ので、
          通常この案内は出ません。
          出たときは、設定 → メールアカウント からアカウントを開き、パスワードを
          入れ直して保存してください。
        </p>

        <h3>メールサーバーにつながらない</h3>
        <p>
          仮想マシンの外向き通信が許可されているか確認してください。
          IMAPは993(TLS必須)、SMTPは465または587を使います。
        </p>

        <div className="site-docs-note">
          <ShieldCheck size={18} />
          <span>
            <strong>メールはあなたの仮想マシンの中にあります:</strong> MioMailは
            メールデータを外部のサーバーへ送る仕組みを持っていません。
            読み書きはすべて、あなたのメールサーバーとMioMailの間だけで行われます。
            <code>--serve</code> が開くのも、仮想マシンの中だけで届くアドレスです。
          </span>
        </div>

        <div className="site-docs-cta">
          <a className="site-button site-button--primary" href={LINUX_APPIMAGE_URL}>
            <Download size={18} /> Linux版(AppImage)をダウンロード
          </a>
          <a className="site-text-link" href="./"><ArrowLeft size={15} /> トップへ戻る</a>
        </div>
      </main>

      <footer className="site-docs-footer">
        <span>v{version}</span>
        <span>© 2026 MioMail</span>
        <span style={{ display: 'inline-flex', gap: 18 }}>
          <a href="./mcp.html">MCPガイド</a>
          <a href="./mods.html">MODガイド</a>
          <a href="https://github.com/firemio/miomail">GitHub</a>
        </span>
      </footer>
    </div>
  )
}
