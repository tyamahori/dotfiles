# 詳細手順

本文中の `scripts/`、`references/`、`templates/` とコマンドの相対パスは、
このファイルではなく当該 skill のルートを基準にする。

## プロジェクト内一時成果物の許可境界

`artifact-import` は、ピアが本文だけをプロジェクト内の一時ファイルへ書き、
coordinator が ledger へ取り込む return mode である。
Codex など、シェルスクリプトの実行時に承認画面へ入る可能性があるピアには、
最初からこの mode を使う。承認画面が出てから切り替えない。

- coordinator は flow ごとに `return-directory` を一つ指定する。既定は
  `<git toplevel>/.agent-msgs/<flow>/artifacts/`。プロジェクト内の別ディレクトリ
  も指定できるが、既に ignore されている一時保存先に限る。絶対パスで指定し、
  symlink を経由せず、実パスが git toplevel 配下に収まらなければならない。
- ピアは native の file-write tool で `<sender>-<tag>.md` を新規作成する
  （coordinator が scaffold で skeleton を先置きした場合は、それを埋める）。
  同じ flow で自分が作成した同名ファイルの再書き込みも、追加承認なしでよい。
  ファイルは message body だけとし、`from:` / `to:` / `date:` header を
  書かない。
- この事前承認は、return file の作成と再書き込みだけを対象にする。tracked
  file、実装・設定・hook、他者が作った既存ファイル、プロジェクト外、symlink
  越しの書き込み、削除・移動・権限変更、コマンド実行、対外操作は含まない。
- ピアは return file を書いたら turn を終える。coordinator は内容とパスを
  確認し、`send.sh --record-only` で採番・header 生成・flow 検証を一括して
  台帳へ取り込む。取り込みに失敗した return file は残し、同じピアへ修正を
  依頼する。
- ピアが return file を完成させた後、無関係な承認画面で `blocked` になって
  いても、coordinator は先に成果物を取り込む。承認画面には回答せず、同じピアを
  次の段階で再利用する必要がある場合だけユーザーへ blocker を報告する。

## スクリプト

すべて `~/.agents/skills/omp-herdr-collab/scripts/`（実体は dotfiles）。
herdr 0.8.0 以降を前提とする。**フラグ・exit code・失敗時の対処の正本は
`send.sh --help`**。ここには典型フローだけを書く。

```bash
S=~/.agents/skills/omp-herdr-collab/scripts

# ピア起動: coordinator のタブは分割せず、<repo>-workers workspace（無ければ作る）に
# 素の CLI を herdr agent start で起動・命名する。名前は下の「ワーカー名と roster」。
$S/spawn.sh codex fix-auth-review-codex  # stdout: name=fix-auth-review-codex pane=w2:p2 workspace=w2 cwd=...
# 実装 worker: ブランチ専用の herdr worktree workspace に起動する（下の「実装の委譲」）。
HC_WORKTREE_BRANCH=feat/x HC_WORKTREE_BASE=origin/main $S/spawn.sh codex fix-auth-impl-codex

# 配送: 台帳作成 + validator 検証 + settle 待ち + prompt 配送 + 着火確認。
$S/send.sh --to fix-auth-review-codex --tag review-req --flow fix-auth --body - <<'EOF'
[REVIEW-REQ] ...
EOF

# return file の skeleton 生成（REVIEW-REQ 記録後）。reviewed-revision と
# scope を逐語で埋めた findings / verified の下書きを return-directory へ置く。
$S/review-flow.py scaffold --dir .agent-msgs/fix-auth --tag findings
$S/review-flow.py scaffold --dir .agent-msgs/fix-auth --tag verified

# reviewer が返却前に自分で実行する検査（台帳へは書かない）。
$S/review-flow.py check-return --dir .agent-msgs/fix-auth \
  .agent-msgs/fix-auth/artifacts/fix-auth-review-codex-findings.md

# ピアの return file を採番・header 生成・検証して台帳へ取り込む。
$S/send.sh --record-only --from fix-auth-review-codex --to myrepo-omp \
  --tag findings --flow fix-auth \
  --body .agent-msgs/fix-auth/artifacts/fix-auth-review-codex-findings.md

# 受信確認と状態。status は次の一手も印字する。
$S/inbox.sh --flow fix-auth
$S/review-flow.py status --dir .agent-msgs/fix-auth

# 完了判定。closed-pass / closed-low / closed-risk 以外は失敗。
$S/review-flow.py require-closed --dir .agent-msgs/fix-auth

# 片付け: spawn.sh が返した pane ID で閉じる。worktree workspace にひとりで居る
# worker なら worktree ごと外す（未コミットの変更があれば何も閉じずに失敗する）。
$S/despawn.sh w2:p2
```

配送の要点は次のとおり（詳細は `--help`）。

- 通常配送は宛先の settle を待って注入し、着火（working 遷移）を確認して返る。
  配送成功後は `herdr agent wait <peer>` してよい。
- exit 3 は「ファイルは在るが未配送」。宛先が `blocked` なら
  `herdr agent read <target>` で内容を確認し、合意済み return file が完成して
  いれば先に取り込む。解消後に `--file <パス>` で再配送する。再送を繰り返さない。
- REVIEW-REQ 配送直後に scaffold を実行すれば、ピアが briefing と revision を
  読んでいる間に skeleton が return-directory に届く。厳密に先置きしたければ
  `--record-only` で REVIEW-REQ を記録 → scaffold → `--file` で配送する。
  scaffold は既存ファイルを上書きせず失敗する（ピアが先に書き始めていた場合）。

## ワーカー名と roster

spawn.sh の name は `<task>-<role>-<model>` で明示する（例: `fix-auth-impl-codex`、
`fix-auth-review-claude`）。task は flow 名か短い作業名、role は `impl` か
`review`、model は kind。全体で 32 文字以内、`[a-z][a-z0-9_-]` に収める。
名前で用途が分かるので `herdr agent list` がそのまま roster になり、宛先の
取り違えも防げる。既定名 `<ディレクトリ名>-<kind>` は単発の相談だけに使う。

`<task>-impl-<kind>` か `<task>-review-<kind>` で起動すると、`spawn.sh` は無名の
OMP にだけ `<task>-coord` を付ける。初回の起動が終わってから残りを並列で起動する。
Sheprd の Roster ではその下に実装とレビューの担当が並ぶ。すでに `<task>-coord`
が付いていれば、worker 名にも同じ task を使う。別の作業に切り替えるときは、
進行中の配送がすべて終わってから自分の名前を `herdr agent rename "$HERDR_PANE_ID" fix-auth-coord`
のように変更する。送受信には `herdr agent get` で確認した実際の名前を使う。

## 実装の委譲

実装を worker（codex / claude）へ渡すときは、worker ごとに専用の worktree
workspace を作る。coordinator の作業ツリーと干渉せず、Herdr のサイドバーで
進捗が見え、coordinator のセッションを閉じても worker が巻き添えにならない。

1. briefing（acceptance criteria・非目標・検証手段・ブランチ名）を書く。
2. `HC_WORKTREE_BRANCH=<branch> HC_WORKTREE_BASE=<ref> spawn.sh <kind> <name>` で
   起動する。毎回新しい checkout を作る（既存ブランチも可。別の checkout で
   使用中なら失敗する）。
3. `[HANDOFF]` を `return-mode: artifact-import`、`期待する成果物: <branch> 上の
   コミット` で送る（`--tag handoff`。validator の対象外）。return-directory は
   spawn.sh が返した worker の cwd 配下 `<cwd>/.agent-msgs/<flow>/artifacts/` の
   絶対パスにする。Codex の workspace-write sandbox は worktree の外へ書けない
   ので、coordinator 側 repo を指すと承認画面で止まる。worker は push・PR 作成を
   しない。
4. worker は完了したら `<name>-fyi.md`（先頭 `[FYI]`、最終 commit とブランチ）を
   return-directory に書いて turn を終える。coordinator は `git -C <cwd> log` で
   コミットを確かめ、`send.sh --record-only --from <worker> --to <coordinator>
   --tag fyi --flow <flow> --body <その return file>` で自分の ledger へ取り込む。
5. その commit を revision に固定した通常のレビュー flow を、新しい flow 名・
   別の fresh reviewer で始める。実装者の model family は worker の系統で数える。
6. flow を閉じたら `despawn.sh <pane>` で worktree を外す。worktree 内の
   `.agent-msgs/` も一緒に消えるので、必ず 4 の取り込みの後にする。ブランチは残る。

## 検証とメッセージ規約

- 置き場所: `<git toplevel>/.agent-msgs/<フロー名>/NN-<tag>.md`（NN は
  send.sh が採番）。`.agent-msgs/` は dotfiles の global gitignore で ignore
  済み。リポ外で使う場合は `--root` で起点を明示する。ほかの成果物の置き場と
  重なるフロー名は send.sh が拒否する。
- ファイル先頭の `from:` / `to:` / `date:` header は send.sh が書く。review tag
  は送信・取り込みの前に `review-flow.py validate-message` が内容と状態遷移を
  検証し、不正なら配送・記録しない。
- coordinator 自身が herdr agent 未登録だと `from:` が再起動で変わる pane ID に
  なる。`--from <安定名>` を明示して trust boundary の「期待する送信元」を
  安定させる。
- レビュー flow の完了報告の直前に必ず `review-flow.py require-closed --dir <flow-dir>` を
  実行する。通らなければ完了と報告しない（SKILL.md の軽量委譲は対象外）。
- ディレクトリ名を汎用名（`.agents/` 等）に変えない。ignore 対象は
  agent 出力専用の `.agent-msgs/` に限定する。
- msgs ディレクトリがそのままフローの作業ログになる（改ざん耐性はない —
  監査証跡が要る場合は永続化先へ別途保存する）。
- 片付けの対象は自分が spawn したペインと、それが作った workspace・worktree
  だけ。workers workspace は最後のペインが閉じると herdr が一緒に閉じる。

## レビューの実行

### coordinator（実装者側）

1. briefing を `templates/briefing-template.md` から書く（acceptance criteria・
   非目標・focus・検証手段は必須）。対象を commit にして revision を固定する。
2. reviewer を spawn し、handoff フィールドと
   `instructions:`（`templates/reviewer-instructions.md` の絶対パス）を含む
   `[REVIEW-REQ]` を配送する。直後に findings の scaffold を実行する。
   既存ピアを使う場合だけ `[HANDOFF]` → go/no-go → `[REVIEW-REQ]` に分ける。
3. `herdr agent wait <reviewer>` で turn 終了を待ち、return file を
   `--record-only` で台帳へ取り込み、`[FINDINGS]` を triage する。正しい
   high/mid だけ直し、却下には理由を付ける。low は既定で直さず `dismissed` に
   入れ、`reason-N: low: follow-up` としてユーザー報告の follow-up（issue 候補）に
   残す。直すと判断した low だけ resolved にしてよい。
4. 指摘があれば、全 ID を `resolved` / `dismissed` に一度ずつ振り分けた
   `[APPLIED]` を配送し、verified の scaffold を実行する。修正後 revision と
   verification を必ず記録する。
5. reviewer の settle 後に `[VERIFIED]` を取り込む。unresolved high/mid は
   ユーザーの `[DECISION]` を待つ。`rework` ならこの flow を閉じず、旧 flow を
   context に結んだ新規 flow を始める。
6. `require-closed` を実行する。通った flow に、次回のレビューでも再利用できる手順や
   判断基準があれば、`learn` へ候補として保存する。`FINDINGS` と
   `APPLIED` / `VERIFIED` を根拠にする。未検証の指摘、通常のコードバグ、
   単発の好みは保存しない。
   `learn` は候補の記録だけに使い、skill への昇格は `omp-learning-loop` の
   裏取りと項目別承認に委ねる。
7. low-only は ID と理由も含めて完了を報告する。
8. 棄却した指摘の類型は、次回の briefing の非目標欄へ還流する。

### reviewer

契約の正本は `templates/reviewer-instructions.md`。REVIEW-REQ の
`instructions:` でその絶対パスを配達する。ここに別記しない（二重化しない）。

### hunk による live 案内（任意・presentation 層）

レビュー対象の checkout で hunk TUI（Nix 版）が開いているときだけ、
coordinator は指摘を画面上で案内してよい。台帳が唯一の正本で、hunk の
コメントは live session 限りの表示にすぎない。

- 発動条件: `hunk session list` に対象 repo / worktree の session がある
  ときだけ。案内のために TUI の起動をピアへ要求しない。
- FINDINGS を台帳へ取り込んだ後、high/mid を
  `hunk session comment apply --repo <対象> --stdin` で鏡映し（summary 先頭に
  source ID）、`navigate --next-comment` で該当行を案内する。
  `hunk session reload --repo <対象> -- show <commit>` で pane を固定 revision
  （APPLIED 後は result-revision）に合わせられる。
- 操作は coordinator のみ。reviewer の contract は不変。hunk 上のコメント
  有無・既読状態から FINDINGS / VERIFIED / closure を主張しない。
