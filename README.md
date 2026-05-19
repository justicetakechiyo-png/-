# 📅 Calendar Scheduler

Google カレンダーの空き時間を確認して、日程調整メッセージをコピーできるローカルWebツール。

---

## セットアップ手順

### 1. Google Cloud Console で OAuth2 クレデンシャルを作成

1. [Google Cloud Console](https://console.cloud.google.com/) を開く
2. 新規プロジェクトを作成（または既存プロジェクトを選択）
3. 左メニュー → **「APIとサービス」→「ライブラリ」** を開く
4. 「Google Calendar API」を検索して **有効化**
5. 左メニュー → **「APIとサービス」→「認証情報」** を開く
6. **「認証情報を作成」→「OAuth 2.0 クライアント ID」** を選択
7. アプリケーションの種類: **「デスクトップ アプリ」** を選択
8. 名前を入力（例: `calendar-scheduler`）して **「作成」**
9. 作成された認証情報の **「JSONをダウンロード」** をクリック
10. ダウンロードしたファイルを `credentials.json` にリネームして、このフォルダに配置

> ⚠️ 初回は「OAuth 同意画面」の設定も必要です。「テスト」モードで自分のGmailアドレスをテストユーザーに追加すれば使えます。

---

### 2. 依存パッケージをインストール

```bash
npm install
```

### 3. サーバーを起動

```bash
node server.js
# または
npm start
```

### 4. Google 認証（初回のみ）

`token.json` がない場合、起動時にコンソールに以下のメッセージが表示されます：

```
⚠️  未認証です。ブラウザで以下のURLを開いてGoogleアカウントと連携してください：
   http://localhost:3000/auth
```

ブラウザで `http://localhost:3000/auth` を開き、Googleアカウントでログインしてください。  
認証後は `token.json` が自動生成され、次回以降はログイン不要です。

### 5. アプリを使う

ブラウザで **http://localhost:3000** を開く。

---

## 使い方

1. **開始日・終了日**を設定（デフォルト：今日〜2週間後）
2. **所要時間**を選択（30/60/90/120分）
3. **時間帯モード**を選択：
   - まとめて：夜・昼・土曜の空き時間をすべて表示
   - 🌙 夜：毎日 18〜22時
   - ☀️ 平日昼：月〜金 11〜14時
   - 🗓 土曜夕方：土曜 16〜22時
4. **「空き時間を確認」**ボタンをクリック
5. 表示された候補にチェックを入れる
6. 文体（ビジネス丁寧 / カジュアル / シンプル）を選んでメッセージを確認
7. **「コピー」**ボタンでクリップボードにコピー

---

## ファイル構成

```
calendar-scheduler/
  server.js          # Express サーバー + OAuth2 + API
  public/
    index.html       # フロントエンド（シングルファイル）
  package.json
  .gitignore
  README.md
  credentials.json   # 自分で用意（Google Cloud Consoleからダウンロード）
  token.json         # 初回認証後に自動生成
```

---

## セキュリティ

- サーバーは `127.0.0.1`（ローカルのみ）にバインドされます
- `credentials.json` / `token.json` は `.gitignore` に含まれています（Gitにコミットされません）
- カレンダーへのアクセスは **読み取り専用**（`calendar.readonly`）です
