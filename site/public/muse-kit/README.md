<!-- MIOMAIL_KIT readme 2 -->
# MioMail をスペースに組み込む

このフォルダー(`~/miomail-space-kit`)は `muse-install.sh` が作りました。スペースの中身は書き起こさず、ここにあるものをそのまま使ってください。下の書き方は、2026-11-29 に Muse のスペース(`@hatch/space-sdk`)で実際に通った形です。

## 置くもの

| キットの中のファイル | スペースでの置き場所 | 役目 |
|---|---|---|
| `miomail-host.ts` | `client/src/` | 親ページのコード。部品を集めて枠に入れ、枠からの頼みをサーバーアクションへ渡す |
| `miomail-relay.ts` | `server/src/` | 中継のコード。127.0.0.1:7272 の MioMail へ渡し、止まっていれば `~/miomail-start.sh` を走らせる |
| `screen-parts/` を丸ごと | `client/src/screen-parts/` | 画面(1枚の HTML)を 200,000 バイト以下に切った部品 `part-NN.bin`、それを1個ずつ import する `index.ts`、型宣言 `bin.d.ts`、一覧 `manifest.json` |

どのファイルも、中身を変えずに置いてください(型検査が通らないときに、型の注釈だけを直すのは構いません)。

## 書く所は2つだけ

### 1. サーバーアクションを1つ作る

生のソケットと `~/miomail-start.sh` の起動は、特権層でしか動きません。契約とハンドラを `server/src/privileged.ts` に置き、アクションはそれを呼ぶだけにします。

```ts
// server/src/privileged.ts
import { miomailInvoke } from "./miomail-relay";

export const privileged = definePrivilegedContracts({
  miomailInvoke: {
    request: z.object({ cmd: z.string(), args: z.unknown() }),
    response: z.union([
      z.object({ reply: z.unknown() }),
      z.object({ error: z.string() }),
    ]),
    // 中継は、MioMail の応答を 170 秒まで待つ(送信や同期は時間がかかる)。それより先に切らない
    timeoutMs: 185_000,
  },
});

export const privilegedHandlers = definePrivilegedHandlers(privileged, {
  miomailInvoke(args) {
    return miomailInvoke(args.cmd, args.args);
  },
});
```

```ts
// server/src/actions.ts
export const Actions = {
  miomail: defineAction({
    description:
      "Relays one MioMail command (cmd, args) to the MioMail server on this machine and returns its reply, or an error string when MioMail is unreachable.",
    request: z.object({ cmd: z.string(), args: z.unknown() }),
    response: z.union([
      z.object({ reply: z.unknown() }),
      z.object({ error: z.string() }),
    ]),
    privileged: [privileged.miomailInvoke],
    async handler(ctx, args) {
      return ctx.executePrivileged(privileged.miomailInvoke, {
        cmd: args.cmd,
        args: args.args,
      });
    },
  }),
};
```

`import` の行(`defineAction`、`definePrivilegedContracts`、`z` など)は、このスペースのひな形にあるとおりに書いてください。

### 2. 束の中から `mountMioMail` を呼ぶ

```tsx
// client/src/App.tsx
import { useEffect } from "react";
import { api } from "./api"; // サーバーアクションの呼び出し口。このスペースのひな形にあるとおりに
import { mountMioMail } from "./miomail-host";
import { manifest, partUrls } from "./screen-parts";

export function App() {
  useEffect(() => {
    const host = mountMioMail({
      manifest,
      partUrls,
      // 上で作ったサーバーアクションを呼ぶ
      invoke: (cmd, args) => api.miomail({ cmd, args }),
    });
    return () => host.dispose();
  }, []);
  return null;
}
```

- `screen-parts/index.ts` は、部品を1個ずつ `import` しています。束ねる道具(Bun の file ローダー)が1個ずつ別のアセットとして出し、`import` の値はそのアセットの URL になります。部品を1つのファイルにまとめたり、束に焼き込んだりしないでください(スマホへは、200,000 バイトを超える1通が届きませんでした)。
- `screen-parts/bin.d.ts` が `.bin` の型宣言です。同じ宣言(`declare module "*.bin"`)をほかの場所に書かないでください。
- 土台の HTML にスクリプトを書かないでください(nonce が付かず、1行も実行されません)。
- `mountMioMail` は、画面いっぱいに MioMail を出します。余白・枠・固定幅・`transform: scale` を付けず、スペースの画面にはほかに何も置かないでください。MioMail は幅が 899px 以下のときに1カラム(スマホ表示)へ切り替わるので、端末の幅をそのまま渡すことが大事です。

時間切れ・取り直し・nonce の書き写し・起動中の表示・失敗の理由の表示は、どれも `miomail-host.ts` がやります。足さないでください。

## 確かめ方

- ビルドの出力に、`part-00`〜 の `.bin` が1個ずつ別のファイルとして並び、JS の束がそれより小さいこと(部品が束に焼き込まれていないこと)。
- サーバーアクションを `miomail({ cmd: "account_list", args: {} })` で呼ぶと `{ reply: { ok: true, ... } }` が返ります(アカウントが0件でも `ok: true`)。
- `miomail({ cmd: "character_mod_list", args: {} })` は、同梱のキャラクターMODを返します(`packages` が1件以上)。
- スペースを開くと、MioMail の画面がそのまま出ます。あなたの確認用の環境や PC で出たことは、スマホで出た証拠になりません。スマホで開くのは利用者です。
- MioMail を止めて(`pkill -f -- '--serve --port 7272'`)からスペースを開くと、画面はすぐ出て「MioMail を起動しています」と進み具合の棒が出ます。数秒で自動的に戻ります。スペースが開いたままだと、止めても2秒ほどで中継が起動し直します(それが正しい動きです)。

## 新しい版に入れ替えたとき

`muse-install.sh` をもう一度実行すると、このフォルダーも作り直されます。`client/src/screen-parts/` を、新しい `screen-parts/` で丸ごと置き直してください(部品の数が変わっても、`index.ts` が合わせてあります)。`miomail-host.ts` と `miomail-relay.ts` は、先頭の行の番号(`MIOMAIL_KIT host 2` など)が変わったときだけ置き直します。

## ほかの仕組みで使うとき

Muse のスペース以外では、`.bin` の `import` が URL にならないことがあります。そのときは `partUrls` の代わりに `loadPart: (name) => Promise<Uint8Array>` を渡して、部品を自分で取ってください。
