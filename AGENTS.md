# dotfiles

- エージェントの引き継ぎメモは
  `.agent-msgs/handoff/YYYY-MM-DD-<topic>.md` に置く（日付は手仕舞い日）。
- `docs/ops/` の日誌はユーザーの作業物。エージェントは編集・commit しない
  （`git add -A` で巻き込まない）。
- リモートの取り込みは作業前後に `git status --short --branch` を確認する。
- `omp/config.yml`・`omp/extensions/` を変えたら、設定と extension は起動時に
  読み込まれる（`docs/omp.md`）ので、稼働中の OMP セッションに再起動が必要だと伝える。
- このリポジトリは public。マシン固有の計測値、セッション ID、費用、プロジェクト名を
  commit しない。マシンローカルなファイルには `.gitignore` の項目を足す
  （pre-commit と semgrep が検査する。経緯は `agents/measured-notes.md`）。
- Claude の設定は `claude/settings.json` を直接編集する。`update-config` skill は
  意図して止めてある。
- `claude/settings.json`・`codex/config.toml`・`omp/config.yml` のモデルピンを変えたら、
  `model-migration-review` で公式の情報源と照合し、承認された変更だけを適用して
  journal に記録する。
- 常時注入の指示（`agents/global-instructions.md`・`omp/APPEND_SYSTEM.md`）には
  バイト数の上限がある（`agents/instruction-budget.json`）。足すなら、同じ変更で
  別の規則を消すか、hook・skill・このファイルへ移す。
- SonarQube の前に、`docs/sonarqube.md`「このdotfilesでは、先にBunのカバレッジを
  生成する」の全テスト計測を実行する。レポートなしの Gate 単独実行はしない。
