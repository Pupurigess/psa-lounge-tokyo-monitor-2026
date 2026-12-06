# PSA Lounge Tokyo 予約空き枠監視

公式カレンダーで、申し込み・提出向け2メニューを確認します。対象は2026年12月17日の17:00以降、12月18日の正午より前、12月19日の終日です。通知のタップ先は公式予約ページです。

## 運用

- GitHub Actions の標準 Linux ランナーで日本時間の毎時18分と48分に実行します。GitHubの混雑時には遅延や実行の取りこぼしがあります。
- 予約サイトの画面が使う読み取り専用のJSONを、通常時は30分ごとに各メニュー1回取得します。空き時間は受付期間、時刻ごとの選択可否、時間帯の表示で判定します。HTTP 401、403、429では回避を行わず、最低30分またはサーバー指定時間のうち長い方まで待ちます。サイトの利用規約ページでは店舗への問い合わせが案内されています。
- `monitor-state` ブランチの `state.json` に、観測結果と未送信の通知を保存します。復旧時に空きが継続していれば送信を再試行します。通知先の受理直後に状態保存に失敗した場合は、同じ通知が再送されることがあります。
- 一度満席になったことを観測した後の再開放は、再通知します。確認間隔内で発生して消えた枠は観測できない場合があります。
- `PSA monitor watchdog` は30分ごとに別のワークフローで稼働記録を検査します。記録が65分以上途絶えた場合にntfyで通知します。GitHub Actions全体が停止すると両方が止まるため、その障害は監視範囲外です。
- 2026年12月19日19:00 JSTにサイト監視を終了します。以降に起動するワークフローが最終状態を保存し、監視と異常検知のスケジュールを無効化します。GitHubのスケジューラー遅延により、無効化の表示は終了時刻より後になる場合があります。
- 公開リポジトリの標準GitHubホステッドランナーとntfy無料サービスを使い、このリポジトリの利用見込みは0円です。クラウドの有料リソースは使用しません。

## ログ・停止・再開

GitHubリポジトリの **Actions** で各実行のログを確認できます。直近の状態と終了記録は **Code** から `monitor-state` ブランチを開き、`state.json` を確認します。

手動停止する場合は、**Actions** で `PSA reservation monitor` と `PSA monitor watchdog` の両方を選び、各ページのメニューから **Disable workflow** を選択します。手動で稼働中の実行も止める場合は **Cancel workflow** を選択します。期限前の再開は両方を **Enable workflow** にし、`PSA reservation monitor` で **Run workflow** の `poll` を選択します。期限後は有効化しても予約サイトの取得は行われません。

Android側のテストは、ntfyで購読したうえで、同ワークフローから `notification-test` を実行します。通知先トピックは GitHub Actions の `NTFY_TOPIC` Secret で管理します。ntfy無料トピックは名前を知っている人がアクセスできるため、トピック名には十分な長さの乱数を使い、公開情報に含めないでください。

## Codex Cloudでの代替運用

GitHub Actionsの定期実行や通知用Secretを利用できない場合は、`cloud-runner.sh` が同じ監視処理をクラウド環境で実行します。監視開始時に状態が古ければ一度確認し、その後は日本時間の毎時18分と48分に実行します。`PSA_MONITOR_DIR` には書き込み権限がある非公開のディレクトリを指定し、通知先をアクセス権600の `topic` ファイルに置きます。

```sh
PSA_MONITOR_DIR=/path/to/private-directory bash cloud-runner.sh
```

状態は同じディレクトリの `state.json` に保存します。バックグラウンド起動時の標準出力・標準エラーを `monitor.log` に保存して実行記録を確認できます。停止時は `runner.pid` に記録された監視プロセスにSIGTERMを送ります。手動停止後の再開は同じコマンドを実行します。ファイルロックで多重起動を抑止し、監視プロセスが異常終了した場合は1分後に再起動します。クラウド環境全体が停止した場合は、環境を起動したうえで監視プロセスを起動してください。

## 調査・検証

- [公式予約ページ](https://airrsv.net/psaloungetokyo/calendar)
- [予約ページの利用規約](https://airrsv.net/psaloungetokyo/policy/agreement/)
- [公式営業時間](https://www.psacard.com/ja-JP/info/PSA-Lounge-Tokyo)
- [公式Xの営業告知](https://x.com/PSALoungeTokyo)
- [GitHubのスケジューラー](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
- [GitHub Actionsの料金](https://docs.github.com/en/actions/concepts/billing-and-usage)
- [ntfyのAndroidアプリ](https://docs.ntfy.sh/subscribe/phone/)

`npm test` は模擬予約データで通知・再開放・通信異常・自動終了を確認します。`npm run live` は公式サイトへ一度問い合わせ、取得時点の状態を表示します。Node.js 20以降で動作します。
