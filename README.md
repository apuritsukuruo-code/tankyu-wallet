# tankyu-wallet
視覚的支出管理Webアプリ

## ローカルで動かす

リポジトリのルートで `python3 -m http.server 3000` を実行し、ブラウザーでポート 3000 を開きます。依存関係のインストールやビルドは不要です。自動テストは `node --test tests/wallet.test.cjs` で実行できます。

## ご意見フォームの設定

Googleフォームを用意したら、`wallet-features.js` の `FEEDBACK_FORM_URL` に回答用URLを設定します。空欄の場合、設定画面には「準備中」と表示されます。フォームには家計データを渡しません。

## 初回体験と再体験

初回は残高0円のホームに案内が重なります。「自分の財布を使う」を選ぶか、体験をスキップするとホームを使えます。「＋ 財布にお金を入れる」で、貯金分を差し引いた今月の金額を入力します。最初の金額を確定するまで今月の期間は作りません。支出で残高が0円になっても、すでに期間がある場合は初回用の案内は表示しません。

「まずは体験する」では1,000円の財布で350円の支出を記録できます。全角数字と「350円を入力」ボタンのどちらも使えます。支払いとお釣りの動きを見たあと、翌日の振り返りを練習できます。練習の回答は保存されません。続けてホーム画面への追加方法と意見の送り方を確認できます。どちらも任意で、ホーム画面から起動した場合は追加方法を省略します。ホーム右上のヘルプアイコンと設定から、再体験と画像付きの説明を選べます。

体験中は専用のデータをメモリに保持し、保存処理や通知予約に渡しません。「デモモードを続ける」を選んだときだけ、残高650円と支出1件をデモに渡します。途中で閉じるか再読み込みすると体験は破棄されます。体験から元の画面に戻るときは表示中の入力を保持し、別タブで保存データが変わっていた場合は再読み込みします。デモモードを終了すると端末の保存データを読み直します。

## 財布と支払いの表示

通常・デモ・体験の各モードで `wallet-payment.js` を共有します。支出の記録が成功したあと、元の金種から支払額を決め、お釣りを表示します。金種は学習用の例で、現金の内訳を記録するものではありません。画面を移動しても同じ期間・残高なら金種を維持し、再読み込み時は保存済みの残高から再構成します。表示中の金額は保存しません。

`python tests/payment-browser.py` はテスト用の時計で支払い中の各時点を確認します。連続記録、保存失敗、再読み込み、オフライン、動きを減らす設定も対象です。

Python 版 Playwright と Chromium がある環境では、ルートで `python tests/tutorial-browser.py` を実行できます。引数に出力先ディレクトリを指定するとスマートフォン幅の画面を保存します。一時的なテスト用サイトで新規・既存ユーザーの操作、途中終了、データ保持、模擬の通知予約、オフライン、画面サイズ変更を検証します。`python tests/layout-browser.py`では7つの画面幅で金種表示・支出・振り返り・設定を確認します。キーボード表示やセーフエリアは画面の縮小と余白で模擬するため、実機でも確認してください。

## 月の切り替えとデータ管理

新しい月もホームから「＋ 財布にお金を入れる」を開き、前回金額を設定した月の残高があれば、全額・一部・なしから繰り越しを選びます。確定後、以前の支出を編集しても繰り越し額は変わりません。

JSONはバックアップ・復元用です。CSVは閲覧・分析用です。デモの操作はブラウザー内のメモリに保持し、通常モードの保存データには反映しません。

## PWA

iPhone・iPadでは Safari の共有メニューから「ホーム画面に追加」を選択します。対応する Android・PC のブラウザではインストールボタンやブラウザのメニューを使えます。追加方法は設定画面から見直せます。初回のオンライン読み込みとオフライン機能の準備が完了すると、主な操作をオフラインでも使えます。ホーム画面から開いたアプリにデータが引き継がれない場合は、Safari版の設定からJSONを書き出し、アプリ版で読み込んでください。

### アップデートとデータ保護

- 更新履歴は `releases.json` で管理します。公開時は実装済みの新機能・機能改善・不具合修正を分類し、バージョンとリリース日とともに先頭へ追加します。`index.html` の `APP_VERSION` も同じ値にします。
- 公開ファイルを更新したら、コミット前に `node scripts/update-cache-version.cjs` を実行します。Service Workerとキャッシュ対象ファイルの内容からバージョンが決まり、GitHub Actionsで一致を検証します。対象ファイルを追加・削除したら `sw.js` の `shell` も更新します。
- 新しいキャッシュの準備が完了すると、利用者が「更新する」を選べます。入力中のフォームは保存するか閉じてから更新します。既存のPWAからそのまま更新できます。
- 古いVisual Walletのキャッシュだけを削除します。既存のlocalStorageキー、保存データ、通知許可・設定を引き継ぎます。保存形式を変更するときは旧バージョンからの移行処理を追加し、旧データで検証します。
- 公開前に通常ブラウザとPWAで、更新時の入力保護とデータ保持を確認します。

## 振り返り通知の配信を有効にする

公開サイトの通知配信先は `https://tankyu-wallet.apuritsukuruo.workers.dev` です。Cloudflare Workers Free の SQLite ベース Durable Objects を使い、端末ごとのアラームで予約を処理します。新しい環境を構成するときは下記の手順を使います。

1. Cloudflare のアカウントで Workers Free と `workers.dev` サブドメインを有効にします。
2. リポジトリの `push-worker` ディレクトリで `npm ci`、`npx wrangler login` を実行します。公開サイトのオリジンを変える場合は `wrangler.toml` の `ALLOWED_ORIGIN` も変更します。
3. `npx web-push generate-vapid-keys` で本番用の鍵を一度だけ作ります。秘密鍵を安全に保管し、公開リポジトリには貼らないでください。
4. `npx wrangler secret put VAPID_PRIVATE_KEY` と `npx wrangler secret put VAPID_SUBJECT` を実行し、それぞれの値を入力します。公開鍵は `wrangler.toml` の `[vars]` に `VAPID_PUBLIC_KEY` として設定します。連絡先には運用者の `mailto:` または HTTPS の連絡先を使います。初回の Worker 作成を求められた場合は `npm run deploy` で作成してから設定します。シークレットを登録した状態で `npm run deploy` を実行します。
5. `pwa.js` の `WALLET_PUSH_API` にデプロイ先の HTTPS URL（末尾のスラッシュなし）、`WALLET_VAPID_KEY` に公開鍵を設定します。`index.html` の CSP の `connect-src 'self'` に Worker のオリジンを追加し、`node scripts/update-cache-version.cjs` を実行してから GitHub Pages に反映します。
6. テスト用のブラウザで設定から通知を許可し、テスト通知で端末への到達を確認します。iPhone・iPadは iOS/iPadOS 16.4 以降で、ホーム画面から起動したアプリで確認します。実際の翌日配信はテスト端末に登録したサンプル支出で確認します。

CloudflareのGit連携を使う場合は、Worker名を `tankyu-wallet`、本番ブランチを `main`、ルートディレクトリを `push-worker` に設定します。デプロイ後はDashboardの「Variables and Secrets」で公開鍵が反映され、秘密鍵と連絡先がSecretとして登録されていることを確認します。

通知をオンにした端末は、ランダムな認証用トークン、Web Push の購読情報、集約された通知日と予定時刻を使用します。Worker は通知の二重送信を防ぐため送信済みの日付を最長4日保持し、更新されない購読を90日で削除します。通知をオフにすると購読と未送信の予定を削除します。オフライン中の操作は再接続後に同期されるため、その間は直前に予約した通知が届く場合があります。通知サービスの応答が不明な送信は二重送信を避けるため再送しません。

Workers Free は Workers と Durable Objects がそれぞれ日10万リクエスト、Durable Objects の SQLite 書き込みが日10万行などの上限を設けています。アラーム実行も Durable Objects のリクエストに含まれ、無料枠を超えると該当する操作が失敗します。現在の上限と条件は公式資料を確認してください。[Workers の料金](https://developers.cloudflare.com/workers/platform/pricing/) · [Durable Objects の料金](https://developers.cloudflare.com/durable-objects/platform/pricing/)

テストはリポジトリのルートで `node --test tests/wallet.test.cjs`、`push-worker` で `npm ci && npm test` を実行します。

### 予約通知の確認と回帰テスト

設定の「振り返り通知」には、端末で計算した予定と、同期先の端末別予約を分けて表示します。対象件数は次回分で、サーバーには送信しません。予定時刻から15分までを送信可能とし、配信サービスの一時エラー時は1分後、さらに3分後の最大2回まで再試行します。配信サービスが指定した待機時間も守り、期限を超える再試行はしません。応答不明の場合は重複防止のため再送しません。受理済みでも端末への到達は未確認です。

「3分後にテスト通知を予約」は通常の振り返りとは別の予約です。予約時刻を確認後、アプリを閉じて受信を確認します。再起動を試すときは通知前に再度開いて「予約を再同期」を押し、予約時刻が変わらないことを確認します。予約テストの繰り返し操作で、同時に複数の予約は作成されません。

- `push-worker` で `npm ci` 後に `npx wrangler deploy --dry-run --outdir .wrangler/check && node alarm-check.mjs` を実行すると、ローカルの workerd で実時間の Alarm と模擬配信先を使い、約3分で再試行と予約テストを検証できます。
- v1.5.0 のコミットを含む作業ツリーで、Python 版 Playwright と Chromium が利用できる場合は、ルートで `python tests/update-browser.py` を実行します。通常ブラウザとインストール済み PWA で、更新時の入力保護、データ保持、再同期と回答後の取り消しを検証します。テスト用の一時プロファイルと模擬購読を使用します。

### Apple 宛ての HTTP 400 の切り分け

即時テストは Durable Object の `fetch`、予約テストと通常の振り返りは `alarm` から同じ送信処理を呼びます。いずれも POST、Urgency は normal、暗号化は aes128gcm です。TTL は即時が60秒、予約と振り返りが600秒です。暗号化前の本文には種類だけが入ります。

v1.4.0 の `Topic` は即時が `wallet-test`（11文字）、予約が `wallet-scheduled-test`（21文字）、振り返りが `wallet-review`（13文字）でした。いずれも RFC 8030 の文字種・長さの範囲内ですが、後者の2つは長さが 4n+1 のため Base64URL データとしては復号できません。厳密に復号する模擬サービスではこの2種類だけが拒否されます。旧版は Apple の `BadWebPushTopic` を `unrecognized` と記録しており、過去の実際の理由は復元できません。

v1.4.1 は Apple 向けの全通知で `Topic` を省略しました。v1.4.2 では Apple を含む全配信先で即時テストに `wallet-test`、予約テストに `d2FsbGV0LXNjaGVkdWxlZC10ZXN0`、通常通知に `d2FsbGV0LXBlbmRpbmctcmV2aWV3` を使います。後者2つはそれぞれ `wallet-scheduled-test` と `wallet-pending-review` を Base64URL に変換した固定値です。どちらもパディング不要の28文字で、再試行でも変わりません。TTL や Urgency は従来どおりです。

実機で確認するには、新しい予約テストを1件登録し、予定時刻を過ぎたら「振り返り通知」の「予約テスト」でその時刻の結果を確認します。必要に応じて「予約を再同期」を押します。Apple HTTP 201 は配信サービスによる受理を示します。通知が端末に表示されたかどうかは別に確認します。Apple HTTP 400 と `BadWebPushTopic` が同時に表示された場合、Apple がその送信の Topic を拒否したと判断できます。別の理由や応答不明の場合、Topic が原因とは断定できません。旧版で完了した送信の HTTP 応答は表示されません。

Observability では `wallet_push_accepted` の `httpStatus`、または `wallet_push_failed` の `status` と `reason` を確認します。いずれも `provider`、`kind` と配信サービスに送った固定の `topic` で検証条件を区別できます。未知の文字列やレスポンス本文、認証情報は記録しません。

ローカルの `alarm-check.mjs` は使い捨ての購読と鍵を用い、即時・予約・振り返りの送信内容を模擬配信先で検証します。署名と JWT の宛先・有効期限、Content-Length、暗号化本文、種類別の再試行回数を確認します。Apple の受理と実機への到達は別途確認が必要です。

参照資料は [Apple の Web Push ガイド](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)、[RFC 8030 §5.4](https://www.rfc-editor.org/rfc/rfc8030#section-5.4)、[RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)、[RFC 8292](https://www.rfc-editor.org/rfc/rfc8292) です。
