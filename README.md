# Gemini タブと会話一覧 for VS Code

VS Code の右上にある紫の星を押すと、Gemini の会話が新しいタブで開きます。回答を待つあいだに別の質問を始めても、元のタブの下書きはそのまま残ります。

**[初めて使う方のダウンロード（ZIP）](https://github.com/obake0000/gemini-tabs-vscode/releases/latest/download/gemini.zip)**　・　[画面と動画で見る使い方](https://obake0000.github.io/ai-tabs-guide/tabs.html#gemini)　・　[更新履歴と VSIX](https://github.com/obake0000/gemini-tabs-vscode/releases/latest)

Windows x64 用の非公式拡張です。Google Antigravity CLI に接続します。Google 公式の拡張機能とは別にインストールされます。

[![右上の紫の星を押すと新しい会話が開きます。クリックで紹介動画へ](docs/new-tab.jpg)](https://obake0000.github.io/ai-tabs-guide/gemini-tabs.mp4)

## 会話を切り替える

- **新しい相談を始める**　右上の紫の星、または `Ctrl + Shift + A` で空のタブが開きます。
- **前の相談に戻る**　上のタブか、左の会話一覧で相談の名前を押します。同じ PC の作業フォルダーごとに履歴が並びます。Gemini ウェブ版や旧 Code Assist の履歴は統合されません。
- **続けて質問する**　`Enter` で送信、`Shift + Enter` で改行します。回答中に送った文は順番待ちになり、送信前なら編集できます。
- **送れたか確かめる**　会話一覧の上のチェックマークを押すと、届いていない可能性がある文を確認できます。自動で再送はしません。

## 初めて入れる方

Windows x64、VS Code 1.100 以上、Python 3.11 以上、Google アカウントが必要です。ターミナルで `code --version` と `python --version` が使えることを確認してください。

1. [gemini.zip](https://github.com/obake0000/gemini-tabs-vscode/releases/latest/download/gemini.zip) を保存し、右クリックして「すべて展開」を選びます。
2. `install.py` が見えるフォルダーでターミナルを開き、次のコマンドを実行します。

   ```powershell
   python -X utf8 install.py
   ```

   インストーラーが Google の配布情報を確認し、必要に応じて CLI を取得します。初回取得時は検証値・署名・バージョンを照合します。同じ拡張 ID `obake.gemini-tabs` があると上書きします。
3. 作業を保存して VS Code を開き直し、信頼できるローカルフォルダーを開きます。
4. 左の「Gemini のアカウント設定」でログインを選び、ブラウザーで Google の本人確認を済ませます。
5. 紫の星を押して「こんにちは」と送ってみてください。もう一度星を押すと、最初の会話を残して次のタブが開きます。

### すでに CLI がある方

[配布ページ](https://github.com/obake0000/gemini-tabs-vscode/releases/latest) の VSIX は拡張本体のみです。VS Code の拡張機能画面で「…」から「VSIX からのインストール」を選びます。拡張は `%LOCALAPPDATA%\GeminiTabs\bin\agy.exe` または `%USERPROFILE%\.local\bin\agy.exe` を使用します。見つからない場合は上の ZIP から導入してください。

## 利用前に知っておくこと

- 送信した文や添付、作業に必要な情報は Google が処理します。秘密情報を入力しないでください。ログインの変更は同じ PC の Antigravity とほかの Gemini タブにも影響します。
- 最初は通常モードで使ってください。「デンジャラスモード」は、ファイル削除やコマンドの実行を含む許可要求をそのタブで自動承認します。
- 追加入力の記録には本文の先頭最大 80 文字が含まれます。保存先は `%LOCALAPPDATA%\GeminiTabs\queue-audit.jsonl` です。画面共有時は会話名やアカウント表示にもご注意ください。
- ウィンドウ操作には Pillow と pywin32、動画・音声の処理には winget 版 Gyan FFmpeg が別途必要です。

## 拡張を外す

展開したフォルダーで次のコマンドを実行します。Google の CLI、ログイン情報、会話履歴やローカルの記録は残ります。

```powershell
python -X utf8 install.py --restore
```

[動画付きガイド](https://obake0000.github.io/ai-tabs-guide/tabs.html#gemini) ・ [Codex 用のタブ化ツール](https://github.com/obake0000/codex-tabs-vscode)

