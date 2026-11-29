#!/bin/sh
# MioMail を Meta Muse の仮想マシン(Ubuntu)に入れる。新しい版への入れ替えも、同じ1行。
#
#   curl -fsSL https://miomail.app/muse-install.sh -o /tmp/muse-install.sh && sh /tmp/muse-install.sh
#
# やること(触るのはホームの中だけ。メールのデータベース・パスワード・設定には触らない):
#   1. AppImage 版を取り、展開する
#   2. libEGL.so.1 の写しを展開先に置く(仮想マシンが入れ替わった直後でも起動できるように)
#   3. 新しい版が起動するかを、別のポートと空のデータベースで試す。
#      だめなら、いま入っている版には手を付けずに終わる
#   4. いまの版を ~/miomail-appimage.prev へ退け(1世代だけ)、新しい版を ~/miomail-appimage に置く
#   5. ~/miomail-start.sh を置いて、127.0.0.1:7272 で起動する。起動しなければ前の版へ戻す
#   6. スペースに置く材料を ~/miomail-space-kit に作る
#        screen-parts/part-NN.bin    画面(1枚の HTML)を 200,000 バイト以下に切った部品
#        screen-parts/manifest.json  部品の一覧
#        screen-parts/index.ts       部品を1個ずつ import して、一覧と URL の表にしたもの(束に入れる)
#        screen-parts/bin.d.ts       .bin を import するための型宣言
#        miomail-host.ts / miomail-relay.ts / README.md  スペースの親ページと中継のコード、組み込み方
#
# 何回実行しても同じ結果になる。途中で失敗したら、どこで何が起きたかを出して 0 以外で終わる。
# 本体はそのままで、スペースの材料(6)だけ作り直すときは  sh /tmp/muse-install.sh --kit-only
set -eu

APPIMAGE_URL="${MIOMAIL_APPIMAGE_URL:-https://github.com/firemio/miomail/releases/latest/download/MioMail-x86_64.AppImage}"
SITE="${MIOMAIL_SITE:-https://miomail.app}"
# MIOMAIL_PORT は試験のためのもの。ふだんは 7272(スペースの中継 miomail-relay.ts も 7272 へ繋ぐ)。
# いま入っているものに触らずに全部を試すときは、HOME と MIOMAIL_DB も別の場所にして実行する:
#   HOME=/tmp/t MIOMAIL_DB=/tmp/t/test.db MIOMAIL_PORT=7280 sh /tmp/muse-install.sh
PORT="${MIOMAIL_PORT:-7272}"
PART_BYTES=200000
APPDIR="$HOME/miomail-appimage"
KIT="$HOME/miomail-space-kit"
START="$HOME/miomail-start.sh"
WORK="$HOME/.miomail-install.$$"
TRIAL_PORT=""

say() { printf '%s\n' "$*"; }
die() {
  printf '\n失敗: %s\n' "$*" >&2
  exit 1
}
bytes() { wc -c <"$1" | tr -d ' '; }
alive() { curl --noproxy '*' -sf -m 5 -o /dev/null "http://127.0.0.1:$1/"; }
running() { pgrep -f -- "--serve --port $1" >/dev/null 2>&1; }

# wait_alive <ポート> <秒>
wait_alive() {
  n=0
  while [ "$n" -lt "$2" ]; do
    if alive "$1"; then return 0; fi
    n=$((n + 1))
    sleep 1
  done
  return 1
}

# stop_port <ポート>
stop_port() {
  pkill -f -- "--serve --port $1" 2>/dev/null || true
  n=0
  while [ "$n" -lt 10 ] && running "$1"; do
    n=$((n + 1))
    sleep 1
  done
}

cleanup() {
  if [ -n "$TRIAL_PORT" ]; then
    pkill -f -- "--serve --port $TRIAL_PORT" 2>/dev/null || true
  fi
  rm -rf "$WORK"
}

# place_egl <展開先>
# 展開先に入っていないライブラリはこれ1つ。システム側のものは仮想マシンの入れ替わりで消え、
# プラットフォームが戻すまで1〜2分かかるので、写しを展開先に置いておく。
place_egl() {
  dst="$1/usr/lib/libEGL.so.1"
  sys=/usr/lib/x86_64-linux-gnu/libEGL.so.1
  if [ -e "$dst" ]; then return 0; fi
  if [ ! -e "$sys" ] && [ -e "$APPDIR/usr/lib/libEGL.so.1" ]; then
    cp -L "$APPDIR/usr/lib/libEGL.so.1" "$dst"
    return 0
  fi
  if [ ! -e "$sys" ]; then
    asroot=""
    if [ "$(id -u)" != 0 ]; then asroot="sudo -n"; fi
    # 起動直後は、プラットフォーム側の復旧が apt のロックを掴んでいることがある。待って試し直す
    n=0
    while [ "$n" -lt 6 ] && [ ! -e "$sys" ]; do
      if [ "$n" = 0 ]; then $asroot apt-get update >/dev/null 2>&1 || true; fi
      $asroot apt-get install -y libegl1 >/dev/null 2>&1 || sleep 10
      n=$((n + 1))
    done
  fi
  if [ -e "$sys" ]; then
    cp -L "$sys" "$dst"
  else
    say "  libEGL.so.1 を用意できませんでした(要るかどうかは、次の起動の試しで分かります)"
  fi
}

# 新しい版を、別のポートと空のデータベースで起動してみる(いま動いている方には触らない)
trial() {
  for p in 7273 7274 7275 7276; do
    if ! alive "$p" && ! running "$p"; then
      TRIAL_PORT=$p
      break
    fi
  done
  [ -n "$TRIAL_PORT" ] || die "起動の試しに使うポート(7273〜7276)が空いていません。"
  MIOMAIL_DB="$WORK/trial.db" nohup "$1/AppRun" --serve --port "$TRIAL_PORT" --single-file --no-token \
    >"$WORK/trial.log" 2>&1 &
  ok=0
  if wait_alive "$TRIAL_PORT" 40; then ok=1; fi
  stop_port "$TRIAL_PORT"
  TRIAL_PORT=""
  if [ "$ok" != 1 ]; then
    tail -n 15 "$WORK/trial.log" >&2 || true
    die "新しい版が起動しませんでした(上が、そのときの出力です)。いま入っている版には手を付けていません。"
  fi
}

write_start() {
  cat >"$WORK/miomail-start.sh" <<'START_SH'
#!/bin/sh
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
  echo "MioMail がありません。入れ直してください: curl -fsSL https://miomail.app/muse-install.sh -o /tmp/muse-install.sh && sh /tmp/muse-install.sh" >&2
  exit 1
fi
nohup "$APP" --serve --port 7272 --single-file --no-token >>"$HOME/miomail-serve.log" 2>&1 9>&- &
sleep 3
if curl --noproxy '*' -sf -o /dev/null http://127.0.0.1:7272/; then
  echo "MioMail は http://127.0.0.1:7272/ で動いています"
else
  echo "起動できませんでした。$HOME/miomail-serve.log を見てください。" >&2
  exit 1
fi
START_SH
  # 試験のために別のポートで入れるとき(MIOMAIL_PORT)は、起動のスクリプトも同じポートにする
  if [ "$PORT" != 7272 ]; then
    sed -i "s/7272/$PORT/g" "$WORK/miomail-start.sh"
  fi
  if [ -f "$START" ] && ! cmp -s "$START" "$WORK/miomail-start.sh"; then
    cp "$START" "$START.prev"
  fi
  cp "$WORK/miomail-start.sh" "$START"
  chmod +x "$START"
}

install_app() {
  [ "$(uname -m)" = "x86_64" ] || die "x86_64 の Linux 専用です(この機械は $(uname -m))。"
  say "1/6 MioMail を取っています"
  curl -fsSL --retry 3 --retry-delay 2 -o "$WORK/MioMail.AppImage" "$APPIMAGE_URL" ||
    die "ダウンロードできませんでした: $APPIMAGE_URL"
  image_bytes=$(bytes "$WORK/MioMail.AppImage")
  [ "$image_bytes" -gt 10000000 ] || die "取れたファイルが小さすぎます($image_bytes バイト)。"
  image_sha=$(sha256sum "$WORK/MioMail.AppImage" | cut -c1-12)
  chmod +x "$WORK/MioMail.AppImage"
  # そのまま実行せず、展開して使う(展開すれば WebKit と GTK ごとホームに入る)
  (cd "$WORK" && ./MioMail.AppImage --appimage-extract >/dev/null 2>&1) || die "AppImage を展開できませんでした。"
  new="$WORK/squashfs-root"
  if [ ! -x "$new/AppRun" ] || [ ! -x "$new/usr/bin/miomail" ] || [ ! -x "$new/usr/bin/miomail-mcp" ]; then
    die "展開した中身が想定と違います(AppRun / usr/bin/miomail / usr/bin/miomail-mcp が揃っていません)。"
  fi
  rm -f "$WORK/MioMail.AppImage"

  say "2/6 libEGL.so.1 の写しを置いています"
  place_egl "$new"

  say "3/6 新しい版が起動するか試しています"
  version=$("$new/AppRun" --version 2>/dev/null | head -n 1 | awk '{print $NF}' | tr -d '\r')
  [ -n "$version" ] || die "新しい版が版番号を返しませんでした。いま入っている版には手を付けていません。"
  trial "$new"

  say "4/6 MioMail $version に入れ替えています"
  # 入れ替えの間に、開いているスペースの中継が古い版を起動し直さないよう、起動のロックを持っておく
  if command -v flock >/dev/null 2>&1; then
    exec 8>"$HOME/.miomail-start.lock"
    flock -w 20 8 || true
  fi
  stop_port "$PORT"
  had_old=0
  rm -rf "$APPDIR.prev"
  if [ -d "$APPDIR" ]; then
    mv "$APPDIR" "$APPDIR.prev"
    had_old=1
  fi
  mv "$new" "$APPDIR"
  write_start
  # ロックを放す(持ったまま起動すると、MioMail が動いている間ずっとロックが残る)
  exec 8>&-

  say "5/6 起動しています"
  sh "$START" >/dev/null 2>&1 || true
  if ! wait_alive "$PORT" 40; then
    stop_port "$PORT"
    if [ "$had_old" = 1 ]; then
      rm -rf "$APPDIR.failed"
      mv "$APPDIR" "$APPDIR.failed"
      mv "$APPDIR.prev" "$APPDIR"
      sh "$START" >/dev/null 2>&1 || true
      die "新しい版が起動しなかったので、前の版へ戻しました。$HOME/miomail-serve.log の最後を見てください(起動しなかった方は $APPDIR.failed にあります)。"
    fi
    die "起動できませんでした。$HOME/miomail-serve.log の最後を見てください。"
  fi
}

make_kit() {
  say "6/6 スペースに置く材料を作っています"
  kit="$WORK/kit"
  mkdir -p "$kit/screen-parts"
  # 部品も一覧も、同じ1回の取り出しから作る(HTML は取り出すたびに数バイト変わる)
  curl --noproxy '*' -sf -m 30 -o "$WORK/screen.html" "http://127.0.0.1:$PORT/" ||
    die "画面を取り出せませんでした${done_note}。"
  total=$(bytes "$WORK/screen.html")
  [ "$total" -gt 100000 ] || die "取り出した画面が小さすぎます($total バイト)。${done_note}"
  screen_sha=$(sha256sum "$WORK/screen.html" | cut -d' ' -f1)
  (cd "$kit/screen-parts" && split -b "$PART_BYTES" -d -a 2 "$WORK/screen.html" part-)
  for f in "$kit"/screen-parts/part-*; do mv "$f" "$f.bin"; done
  {
    printf '{\n  "version": "%s",\n  "totalBytes": %s,\n  "sha256": "%s",\n  "parts": [' "$version" "$total" "$screen_sha"
    sep=""
    for f in "$kit"/screen-parts/part-*.bin; do
      printf '%s\n    { "name": "%s", "bytes": %s }' "$sep" "$(basename "$f")" "$(bytes "$f")"
      sep=","
    done
    printf '\n  ]\n}\n'
  } >"$kit/screen-parts/manifest.json"
  # 部品を1個ずつ import する index.ts。束ねる道具が1個ずつ別のアセットとして出し、値はその URL になる。
  # 部品の数は版によって変わるので、手で書かずにここで作る
  {
    echo '// MIOMAIL_KIT parts 1'
    echo '// muse-install.sh が作りました。手で直さないでください(新しい版にすると作り直されます)。'
    echo '// 部品は1個ずつ import します。束ねる道具が1個ずつ別のアセットとして出し、値はそのアセットの URL になります。'
    i=0
    for f in "$kit"/screen-parts/part-*.bin; do
      echo "import part$(printf '%02d' "$i") from './$(basename "$f")';"
      i=$((i + 1))
    done
    echo ''
    echo 'export const manifest = {'
    echo "  version: '$version',"
    echo "  totalBytes: $total,"
    echo "  sha256: '$screen_sha',"
    echo '  parts: ['
    for f in "$kit"/screen-parts/part-*.bin; do
      echo "    { name: '$(basename "$f")', bytes: $(bytes "$f") },"
    done
    echo '  ],'
    echo '};'
    echo ''
    echo 'export const partUrls: Record<string, string> = {'
    i=0
    for f in "$kit"/screen-parts/part-*.bin; do
      echo "  '$(basename "$f")': part$(printf '%02d' "$i"),"
      i=$((i + 1))
    done
    echo '};'
  } >"$kit/screen-parts/index.ts"
  cat >"$kit/screen-parts/bin.d.ts" <<'BIN_DTS'
// MIOMAIL_KIT types 1
// .bin を import すると、束ねる道具がそのファイルを別のアセットとして出し、値はその URL(文字列)になる。
declare module "*.bin" {
  const url: string;
  export default url;
}
BIN_DTS
  count=$(ls "$kit"/screen-parts/part-*.bin | wc -l | tr -d ' ')
  joined_sha=$(cat "$kit"/screen-parts/part-*.bin | sha256sum | cut -d' ' -f1)
  [ "$joined_sha" = "$screen_sha" ] || die "切った部品をつないでも元の画面に戻りません${done_note}。"
  for f in miomail-host.ts miomail-relay.ts README.md; do
    curl -fsSL --retry 3 --retry-delay 2 -o "$kit/$f" "$SITE/muse-kit/$f" ||
      die "$SITE/muse-kit/$f を取れませんでした${done_note}。"
    grep -q 'MIOMAIL_KIT' "$kit/$f" || die "$f の中身が想定と違います${done_note}。"
  done
  rm -rf "$KIT.prev"
  if [ -d "$KIT" ]; then mv "$KIT" "$KIT.prev"; fi
  mv "$kit" "$KIT"
}

main() {
  command -v curl >/dev/null 2>&1 || die "curl がありません。"
  trap cleanup EXIT
  trap 'exit 1' INT TERM
  rm -rf "$WORK"
  mkdir -p "$WORK"
  had_old=0
  image_bytes=""
  image_sha=""
  done_note=""
  if [ "${1:-}" = "--kit-only" ]; then
    alive "$PORT" || die "MioMail が 127.0.0.1:$PORT で動いていません。先に sh $START を実行してください。"
    version=$("$APPDIR/AppRun" --version 2>/dev/null | head -n 1 | awk '{print $NF}' | tr -d '\r') || true
    [ -n "${version:-}" ] || version="不明"
  else
    install_app
    done_note="(本体の入れ替えと起動は済んでいます)"
  fi
  make_kit

  say ""
  say "できました: MioMail $version"
  say "  本体            $APPDIR"
  if [ -n "$image_bytes" ]; then
    say "                  (取った AppImage: $image_bytes バイト、sha256 先頭12文字 $image_sha)"
  fi
  say "  動いているもの  http://127.0.0.1:$PORT/ (プロセス $(pgrep -f -c -- "--serve --port $PORT" || true) 個)"
  say "  MCP サーバー    $APPDIR/usr/bin/miomail-mcp"
  say "  スペースの材料  $KIT"
  say "                  (画面 $total バイト、sha256 先頭12文字 $(printf '%s' "$screen_sha" | cut -c1-12)、部品 $count 個)"
  if [ "$had_old" = 1 ]; then
    say "  前の版          $APPDIR.prev(問題が無ければ消して構いません)"
  fi
  say ""
  say "スペースをまだ作っていなければ、$KIT/README.md のとおりに組み込んでください。"
  say "作ってあれば、スペースの screen-parts/ を $KIT/screen-parts/ で丸ごと置き直してください。"
}

main "$@"
