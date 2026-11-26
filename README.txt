キャンフェスPay サーバー版
必要なもの: Node.js 20以上 (追加パッケージは不要)

■ 起動 (Mac / Linux)
  ADMIN_PASSWORD='自分で決める(6文字以上推奨)' ADMIN_CODE='半角英数字4〜20文字' node server.js
■ 起動 (Windows PowerShell)
  $env:ADMIN_PASSWORD='...'; $env:ADMIN_CODE='...'; node server.js

運営ID は yazyuu (ADMIN_ID で変更可)。
ADMIN_PASSWORD / ADMIN_CODE は data.json がまだない初回だけ反映されます。

■ 公開するとき
- Node.js を常時動かせて、ファイルが消えないサーバー(永続ディスク)を使う。
  データは data.json に保存される。置き場所は DATA_FILE で変更できる。
- サーバーは1台(1プロセス)で動かす。
- HTTPS で公開する(カメラでのQR読み取りに必要)。
- ポートは PORT で指定できる(初期値 3000)。
- public フォルダ以外は公開されない。静的ホスティング(Netlify Drop等)では動かない。
- 再起動すると再ログインが必要。data.json は定期的にバックアップする。

■ GitHub + Render + Upstash で公開
GitHub にアップロード: server.js core.js package.json README.txt と public フォルダ
 (data.json はアップロードしない)
Render の設定: New > Web Service / Runtime: Node / Build Command: npm install
 Start Command: npm start / Instance Type: Free
環境変数: ADMIN_PASSWORD, ADMIN_CODE, UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN
 (値に引用符は付けない。TOKEN は読み取り専用ではない方。値は GitHub に書かない)
注意: 利用中は再デプロイしない(新旧のサーバーが同時に動くとデータが失われるおそれ)。
