# RAID SYNC — ラズベリーパイでの設置手順

まもダンのレイド開催ごとに、ギルドで共鳴の日程を合わせ、マガタマ・ツルギの在庫を共有するアプリです。

- サーバー：Node.js（Express）＋ SQLite
- 画面：React（Vite でビルド）
- データ：`server/raid-sync.db` の1ファイルにすべて入ります

---

## 1. 必要なもの

- Raspberry Pi 4 / 5（Pi 3 でも動きますが、ビルドは PC 側で済ませたほうが快適です）
- Raspberry Pi OS（64bit 推奨）
- Node.js 22 以上（better-sqlite3 13 の要件）

Node.js が未導入なら：

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs build-essential python3
```

`build-essential` と `python3` は better-sqlite3 のビルドに使います。

## 2. 設置

このフォルダを Pi の `/home/pi/raid-sync` に置いて：

```bash
cd /home/pi/raid-sync
npm install
npm run build      # 画面を web/dist に書き出す
npm start          # http://<PiのIP>:8080 で起動
```

同じ Wi-Fi のスマホからブラウザで `http://<PiのIP>:8080` を開けば使えます。
IP は `hostname -I` で確認できます。

## 3. 常時稼働させる

`raid-sync.service` を systemd に登録すると、電源を入れ直しても自動で立ち上がります。

```bash
sudo cp raid-sync.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now raid-sync
```

状態の確認とログ：

```bash
systemctl status raid-sync
journalctl -u raid-sync -f
```

ユーザー名が `pi` でない場合は、`.service` の `User=` と `WorkingDirectory=` を実際のものに書き換えてください。

## 4. 家の外から使えるようにする

ここが一番の関門です。**ギルドメンバーは同じ Wi-Fi にいない**ので、そのままでは Pi につながりません。

おすすめは Cloudflare Tunnel です。ルーターのポート開放が不要で、Pi を直接インターネットに晒さずに済みます。

```bash
# cloudflared を入れて
cloudflared tunnel login
cloudflared tunnel create raid-sync
cloudflared tunnel route dns raid-sync raid.example.com   # 自分のドメイン
cloudflared tunnel run --url http://localhost:8080 raid-sync
```

無料ドメインを持っていない場合は、`cloudflared tunnel --url http://localhost:8080` だけでも
一時的な URL が発行されます（再起動のたびに URL が変わります）。

**ポート開放（ポートフォワーディング）はおすすめしません。** 自宅の回線に外から直接アクセスできる
状態になり、アプリの作りが甘いところを突かれると被害が家全体に及びます。

## 5. バックアップ

データは `server/raid-sync.db` だけです。開催が終わったらコピーを取っておけば復元できます。

```bash
sqlite3 server/raid-sync.db ".backup 'backup-$(date +%F).db'"
```

## 6. 開発するとき

```bash
npm run dev     # 画面(5173) とサーバー(8080) を同時に起動
```

`http://localhost:5173` を開くと、画面の変更が即反映されます。API は 8080 に転送されます。

## 6-2. Windows PC で動かす

1. [Node.js](https://nodejs.org/) の LTS 版を入れる（`winget install OpenJS.NodeJS.LTS` でも可）
2. `start-windows.bat` をダブルクリック
   - 初回は部品のインストールが走ります。画面を書き出してから `http://localhost:8080` がブラウザで開きます
   - 止めるときは黒い画面で Ctrl+C
3. 家の外のメンバーにも開いてもらうときは、起動したまま `share-windows.bat` をダブルクリック
   - 事前に `winget install --id Cloudflare.cloudflared -e` で cloudflared を入れておきます
   - 表示される `https://….trycloudflare.com` を共有します。ウィンドウを閉じると使えなくなり、起動し直すたびに URL が変わります

ポートを変えたいときは、コマンドプロンプトで `set PORT=8090` としてから bat を実行します。
Pi で使っていたデータを引き継ぐときは、Pi の `server/raid-sync.db` を、サーバーを止めた状態でこの PC の `server/` にコピーしてください。

Discord Bot も Windows で動きます（`bot/.env` を用意して `npm run bot`）。ただし Pi の Bot と同時に動かすと二重に応答するので、どちらか一方だけにしてください。

## 7. Discord Bot

マガタマ・ツルギ・真共鳴・共鳴の数を Discord だけで入力できる Bot です（`bot/` フォルダ）。
サーバー本体とは別のプロセスで動き、同じ `server/raid-sync.db` を直接読み書きします。
書き込んだ内容は、Web 画面にも15秒以内に反映されます。

| コマンド | 表示 | 内容 | 返信 |
| --- | --- | --- | --- |
| `/link name` | /連携 名前 | Discord アカウントとメンバー名を紐付ける（最初に1回。名前は候補から選べる） | 本人だけ |
| `/zaiko magatama tsurugi shin_kyomei kyomei` | /在庫 マガタマ ツルギ 真共鳴 共鳴 | 開催中レイドの数を更新（入れた項目だけ変わる。1つだけでも可） | 全員 |
| `/ichiran` | /一覧 | 開催中レイドの全員の4項目とギルド合計 | 全員 |

- 「開催中」は、今日（日本時間）が開始日〜終了日に入っている開催です。重なっていたら開始日が新しい方を使います。
- 新しいメンバーの登録は Bot ではできません。先に Web で登録してもらってください。
- 1つのメンバー名に連携できる Discord アカウントは1つだけです。
- エラー（未連携・開催なしなど）は、本人にだけ見える返信になります。

### 7-1. Discord 側の準備

1. [Discord Developer Portal](https://discord.com/developers/applications) を開き、**New Application** でアプリを作る（名前は例：RAID SYNC）
2. **General Information** の **Application ID** を控える → これが `CLIENT_ID`
3. 左の **Bot** を開き、**Reset Token** でトークンを発行して控える → これが `DISCORD_TOKEN`
   - トークンはパスワードと同じです。人に見せたり、チャットに貼ったりしないでください
   - 「Privileged Gateway Intents」は**全部オフのままで大丈夫**です（Bot はメッセージを読みません）
4. 同じ **Bot** の画面で **Public Bot** を**オフ**にする
   - オンのままだと、招待 URL を知った人なら誰でも自分のサーバーに Bot を入れられます。
     コマンドは Bot がいるすべてのサーバーで使えるので、知らない人に在庫を書き換えられるおそれがあります
   - オフにすると、招待できるのはアプリの持ち主（あなた）だけになります

### 7-2. Bot をサーバーに招待する

Developer Portal の **OAuth2** → **OAuth2 URL Generator** で：

- SCOPES：`bot` と `applications.commands` にチェック
- BOT PERMISSIONS：`Send Messages`（メッセージを送信）と `Embed Links`（埋め込みリンク）にチェック

一番下にできた URL を開き、招待するサーバーを選びます。
次の URL の `CLIENT_ID` を書き換えて使っても同じです。

```
https://discord.com/oauth2/authorize?client_id=CLIENT_ID&scope=bot%20applications.commands&permissions=18432
```

コマンドは全サーバー共通で登録しているので、**別のサーバーに招待するときも、この URL で招待するだけ**です。
設定の書き換えや再登録は要りません。どのサーバーから入力しても、同じ RAID SYNC のデータに書き込まれます。

Bot がどのサーバーに入っているかは、ログ（`journalctl -u raid-sync-bot`）の「参加中のサーバー」で確認できます。
心当たりのないサーバーがあれば、Public Bot がオンになっていないか確認してください。

### 7-3. 設定して試運転

`bot/.env.example` をコピーして `bot/.env` を作り、控えた値を書きます。

```bash
cp bot/.env.example bot/.env
nano bot/.env
```

```
DISCORD_TOKEN=控えたトークン
CLIENT_ID=控えたApplication ID
DB_PATH=
```

`DB_PATH` は空なら `server/raid-sync.db` を使います。`bot/.env` は `.gitignore` に入っています。

```bash
npm install          # discord.js などを入れる（初回と package.json 更新時）
npm run bot:deploy   # コマンドを全サーバー共通で登録（コマンドの定義を変えたときだけ実行）
npm run bot          # 試運転。「RAID SYNC bot ready as ...」と出れば成功。Ctrl+C で止める
```

`bot:deploy` は、以前のサーバー単位の登録（ギルドコマンド）が残っていれば自動で消します（同じコマンドが2つ並ばないように）。
新しいコマンドが Discord に出てこないときは、Discord を再起動してください。

### 7-4. Pi で常時稼働させる

```bash
sudo cp raid-sync-bot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now raid-sync-bot
systemctl status raid-sync-bot
journalctl -u raid-sync-bot -f   # ログを見る
```

ユーザー名が `piromaru` でない場合は、`.service` の `User=` と `WorkingDirectory=` を書き換えてください。
node の場所が違う場合は、`command -v node` で調べて `ExecStart=` を直します。

---

## セキュリティについて正直なところ

- ログインは**名前だけ**です。名前を知っていれば誰でもそのアカウントに入れます。
- ギルドマスターだけは合言葉が必要で、合言葉は SHA-256 のハッシュで保存されます。
- ただし、この作りは**ギルド内での取り違えを防ぐ程度**のものです。URL を知られると
  誰でもメンバー一覧と予定が見えます。URL の共有はギルド内に留めてください。
- 本気で守るなら、Cloudflare Access などアプリの手前で認証をかけるのが確実です。

## API の一覧

| メソッド | パス | 内容 |
| --- | --- | --- |
| GET | `/api/state` | メンバーと開催をまとめて取得 |
| POST | `/api/register` | 新規登録（`isGM` と `pin` でマスター登録） |
| POST | `/api/login` | ログイン（マスターは `pin` が必要） |
| POST | `/api/logout` | ログアウト |
| PUT | `/api/raids/:id` | 開催の作成・更新 |
| DELETE | `/api/raids/:id` | 開催の削除 |
| PUT | `/api/me/raids/:raidId` | 自分の予定・在庫の更新 |
| DELETE | `/api/members/:id` | メンバー削除（マスターのみ） |
