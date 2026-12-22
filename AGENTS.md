# dotfiles

ここに残すのは、hook・テスト・lint が検査できない判断だけ。検査できる規則は
`git/hooks/`、`agents/command-rules.json`、`scripts/*.test.ts` が持つ。

- このリポジトリは public。マシン固有の計測値、費用、プロジェクト名を commit しない
  （pre-commit と semgrep が拾うのは UUID・金額・ホームのパスと、
  `git/sensitive-patterns.local` に書いた語だけ。プロジェクト名はそこに足す）。
  マシンローカルなファイルには `.gitignore` の項目を足す。
- `docs/ops/` の日誌はユーザーの作業物。エージェントは編集しない。
- 引き継ぎメモ `.agent-msgs/handoff/YYYY-MM-DD-<topic>.md` の日付は手仕舞い日。
