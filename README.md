# GeoRush

写真から撮影場所を当てる、ブラウザで遊べるマルチプレイ位置当てゲームです。

- 部屋コード（4文字）か招待リンクで友達と対戦（最大16人）。1人でも遊べます
- 地域: 世界 / 日本、ラウンド数・制限時間はホストが設定
- 距離に応じて1ラウンド最大5000点。結果画面で全員のピンと正解を地図に表示
- スマホ対応、リロードや一時的な切断からの自動復帰
- 部屋を作れるのは管理者が承認したアカウントだけ（参加は部屋コードがあれば誰でも可）

## 構成

| 部分 | 技術 |
| --- | --- |
| サーバー | Node.js + Express + Socket.IO（部屋はメモリ上で管理） |
| 地図 | Leaflet + OpenStreetMap |
| 出題画像 | Google ストリートビュー / Mapillary / Wikimedia Commons の写真（キー不要） |

正解の座標はラウンド終了までブラウザに送られません。採点もサーバー側で行います。

```
server/index.js      HTTP・Socket.IO の起動
server/game.js       部屋・ラウンド・採点のロジック
server/locations.js  出題地点の取得（バックグラウンドで先読みしてプール）
server/usage.js      Google Maps の月間利用量カウンター（無料枠の手前で停止）
server/accounts.js   アカウント・パスワード・セッション
server/auth.js       ログイン／申請／管理用 API（/api/...）
server/store.js      保存先（Upstash Redis または data/ 以下のファイル）
public/admin.html    アカウント承認の管理画面（/admin）
public/              画面（HTML/CSS/JS、ビルド不要）
```

## ローカルで動かす

```powershell
npm install
npm start
```

http://localhost:3000 を開きます。別のタブやスマホ（同じWi-Fiで `http://<PCのIP>:3000`）から部屋コードで参加できます。

## アカウントと承認

部屋を作る（ホストになる）にはアカウントが必要です。参加はゲストのままでもできます。

1. 環境変数 `ADMIN_PASSWORD`（8文字以上）と `SESSION_SECRET`（長いランダム文字列）を設定して起動
2. 利用したい人はトップ画面の「アカウント申請」からユーザー名とパスワードを登録（この時点では承認待ち）
3. 管理者が `/admin` を開き、管理者パスワードでログインして「承認」を押す
4. 承認されたアカウントでログインすると「部屋を作る」が使えるようになる

承認を取り消す・削除すると、そのアカウントでは部屋を作れなくなります。ホストが抜けたときにホストを引き継げるのも、承認済みアカウントでログインしているプレイヤーだけです。

アカウントは Upstash Redis（`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`）があればそこに、なければ `data/accounts.json` に保存されます。Render の無料プランはファイルが再起動で消えるので、本番では Upstash を設定してください。

ローカルで試すとき:

```powershell
$env:ADMIN_PASSWORD = 'local-admin-pass'; npm start
```

## 画像ソース

環境変数に応じて、次の優先順で切り替わります。

**Google ストリートビュー（最高品質）**: 実際の道路を歩き回れます。移動あり／移動なし／固定のルール、コンパス、スタート地点に戻るボタン（R キー）付き。無料枠の手前（既定でストリートビュー月4,500回）で自動的にプレイを止めます。設定は [GOOGLE_SETUP.md](GOOGLE_SETUP.md) を参照。

**標準（設定不要）**: Wikimedia Commons の位置情報付き写真。起動直後は先読みに30秒ほどかかります。

**Mapillary（推奨・360°で歩き回れる）**: [Mapillary の開発者ページ](https://www.mapillary.com/dashboard/developers) でアプリを登録し、**クライアントトークン**（`MLY|...`）を環境変数 `MAPILLARY_TOKEN` に設定します。このトークンはブラウザにも渡されるため、公開用のクライアントトークンを使ってください。

## デプロイ

WebSocket が常時使える Node.js 環境が必要です（Vercel/Netlify のサーバーレスは不可）。部屋はメモリ上にあるので **インスタンスは1台** で動かしてください。

### Render（無料枠あり）
1. このフォルダを GitHub リポジトリに push
2. Render で **New → Blueprint** を選び、リポジトリを指定（`render.yaml` が読まれます）
3. `ADMIN_PASSWORD` を設定（`SESSION_SECRET` は自動生成されます）。アカウントを残すため Upstash Redis の設定も推奨
4. 必要なら `MAPILLARY_TOKEN` を設定

無料プランは15分アクセスがないとスリープし、再開時に部屋が消えます。

### Railway / Fly.io / 任意の Docker 環境
`Dockerfile` があるのでそのままデプロイできます。ポートは環境変数 `PORT`（既定 3000）。

```powershell
docker build -t georush .
docker run -p 3000:3000 georush
```

## 公開前の注意

- **地図タイル**: OpenStreetMap の公式タイルは [利用ポリシー](https://operations.osmfoundation.org/policies/tiles/) 上、アクセスの多いサービスでの利用が制限されています。利用者が増えたら MapTiler や Stadia Maps などのタイル配信サービスに切り替えてください（`public/app.js` の `tiles()` を変更）。
- **画像のクレジット**: Commons の写真はラウンド結果画面にファイル名とリンクを表示しています（撮影者・ライセンスはリンク先）。
- 写真の選別はタイトルのキーワードによる簡易フィルタなので、場所の分からない写真がときどき出題されます。
