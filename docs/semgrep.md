# ローカルSemgrepの使い方

このガイドは、Semgrepでrepository固有のpattern検査を行う手順を扱う。
初回は「SonarQubeとの使い分け」と「リポジトリを検査対象にする」まで読み、それ以降は必要な節だけ参照する。

## SonarQubeとの使い分け

二つのgateは役割が異なるため、置き換えではなく併用する。

| gate | 得意分野 | 実行形態 |
| --- | --- | --- |
| `sonar-quality-gate` | 言語別の品質rule、重複、履歴つきのQuality Gate判定 | OrbStack上のlocal Serverで解析 |
| `semgrep-quality-gate` | repository固有ruleとsecurity patternの即時検査 | serverなしでCLIが数秒で完了 |

SonarQubeのcustom ruleはplugin開発を要するのに対し、SemgrepのruleはYAMLのpatternで書ける。
「このrepositoryで過去に起きたbugの類型を機械検査にする」用途はSemgrepが担う。
coverageや重複などの履歴つき品質判定はSonarQubeが担う。

## globalには実行環境とdefault rule、projectには検査ruleを置く

runner、Semgrep本体、machine-globalのdefault ruleset、AIエージェントの実行規約はdotfilesが管理する。
project側の追加物は一つだけである。
rootの`.semgrep.yaml`で検査ruleを定義する。

| 管理場所 | 対象 |
| --- | --- |
| dotfiles | Nix の `semgrep`（Linux ARM64 は uv）、`semgrep-quality-gate`、`semgrep/default.yaml`、`semgrep/security-compose.yaml`、global agent instructions |
| 検査対象リポジトリ | rootの`.semgrep.yaml`（任意） |

## リポジトリを検査対象にする

検査対象リポジトリのrootへ`.semgrep.yaml`を追加する。
最小構成は次のとおり。

```yaml
rules:
  - id: <rule名>
    languages: [generic]
    severity: ERROR
    message: <指摘時に表示する説明と修正方法>
    pattern: <検出したい文字列pattern>
    paths:
      include:
        - <検査するdirectory>
```

rule構文（`patterns`、`pattern-not-inside`、`metavariable-pattern`など）は[Semgrepのrule文書](https://semgrep.dev/docs/writing-rules/overview)を参照する。
shell scriptのように専用parserが未成熟な言語は、`languages: [generic]`のtext patternで検査する。
`.semgrep.yaml`自体はrunnerが検査対象から除外するため、rule内のpattern文字列が自己マッチすることはない。

既存の共有repositoryへ個人用として導入する場合は、SonarQubeと同じく`.semgrep.yaml`をcommitせず`.git/info/exclude`へ追加する（[`docs/sonarqube.md`](sonarqube.md)の該当節を参照）。
チームで同じruleを使うと合意した場合だけversion管理する。

rootに`.semgrep.yaml`がないリポジトリでは、`semgrep-quality-gate`はdotfilesの`semgrep/default.yaml`へfallbackする。
default rulesetは全repositoryの完了をblockするため、誤検知がほぼ出ない普遍的なruleに限定する。
repository固有の事情（directory構成、拡張子なしscript）を検査したいときは、rootの`.semgrep.yaml`で置き換える。
default rulesetも不要なrepositoryは、`rules: []`だけを書いた`.semgrep.yaml`を置いてopt-outする。

Docker Compose fileには、上記のrule解決とは別に`semgrep/security-compose.yaml`が常に追加で適用される。
privileged、Docker socketのmount、host namespaceの共有、`cap_add`のALL/SYS_ADMIN、seccompなどを無効にする`security_opt`を検出する。
repoの`.semgrep.yaml`や`rules: []`のopt-outでは外れない。意図的な設定は該当行の`# nosemgrep: <rule id>`で通す。
trivyはCompose fileの設定検査に対応していないため、Semgrepで担う。

## registry rulesetを取り込む

Semgrep公式のregistry ruleset（`p/secrets`など）を使う場合は、参照ではなくfileへ取り込む。
runnerは解析をlocalに保つため`--metrics=off`で実行しており、registryの動的参照はmetrics送信なしでは動かない。

まず一時fileへ取得し、内容を確認して不要なruleを削る。

```bash
curl -fsS https://semgrep.dev/c/p/<ruleset名> -o /tmp/<ruleset名>.yaml
```

`.semgrep.yaml`がまだないrepositoryでは、確認済みの一時fileをそのまま`.semgrep.yaml`として置く。
既存の`.semgrep.yaml`があるrepositoryでは、追記（`>>`）すると`rules:`のtop-level keyが重複して単一のconfigとして読めなくなるため、一時fileの`rules:`配下のentryを既存fileの`rules:` list末尾へ手で移す。

## Quality Gateを実行する

通常のbuild、test、lintを先に実行し、その結果が通ってから次のcommandを実行する。

```bash
semgrep-quality-gate
```

commandはGit repository内のどのdirectoryから実行してもよい。
Git rootの`.semgrep.yaml`（なければdotfilesのdefault ruleset）をruleとして`semgrep scan`を実行し、指摘が1件でもあればexit statusが非0になる。
`.gitignore`されたファイルは検査しない。
エージェントはこのcommandを完了手順として実行しない。commit時のpre-commit hookが同じruleをstaged fileへ構造的に適用する（次節）。手で全体を検査したいときだけ実行する。

誤検知を1行だけ抑止する場合は、該当行に理由つきで`# nosemgrep: <rule id>`commentを置く。
抑止が繰り返し必要なruleは、rule側の`pattern-not-inside`や`paths`を直す。

## pre-commitでも同じruleが走る

machine-globalのgit hook（`git/global-hooks/checks/pre-commit-semgrep`）が、commitのたびにstaged fileだけを同じrule設定で検査する。
エージェントの完了手順に頼らず、手動commitでも、指摘があるfileはcommitできない。
rule解決はgateと同じで、repoの`.semgrep.yaml`が優先、なければdotfilesのdefault rulesetにfallbackする。
fallbackのときは、machine-globalのruleが`paths.include`で対象にするpath（`*.sh`、`*.bash`、Composeのfile名）に一致するstaged fileだけをsemgrepへ渡す。一致するfileが無いcommitではsemgrepを起動しない（起動だけで約2秒かかるため）。
このglobの一覧はhook側にもあるので、`semgrep/default.yaml`か`semgrep/security-compose.yaml`に対象pathの違うruleを足すときは、hookの`machine_rule_globs`も合わせる。ずれると`scripts/global-hooks.test.ts`が落ちる。
意図的に通す場合は`--no-verify`で1回だけbypassする。
コミットが追加した指摘だけがブロック対象になる。失敗時にHEAD版のstaged fileを同じruleで再検査し、追加された行に触れる指摘、またはruleと該当コード片が同じ指摘のHEAD側の件数を超える分を新規として扱う。行番号だけが動いた既存の指摘は通るが、別の場所へ移した指摘は追加行になるためブロックされる（`git/global-hooks/lib/baseline.bash`）。HEADに存在しない新規・リネームのfileは全指摘が対象になる。一時dirの作成・HEADの取り出し・差分取得・ツール実行のどれかが失敗した場合も、ブロックして出力を示す。
検査対象はstaged fileのworking tree版であり、index版ではない。

## dotfiles自身のCIはrepository全体を検査する

このdotfilesのCI（`.github/workflows/ci.yml`）は、`DOTFILES_ROOT`にcheckoutのdirectoryを指定して`semgrep-quality-gate`を実行する。
適用されるのは、rootの`.semgrep.yaml`と`semgrep/security-compose.yaml`である。
pre-commitと違って検査対象をstaged fileに限らず、HEADとの比較もしない。Gitが無視しないfileをすべて検査し、以前からある指摘も1件あれば失敗する。
semgrepが見つからないときも、skipせずに失敗する。versionはworkflowで固定している。
同じjobでは、gitleaksがHEADにcommitされたtreeを、zizmorがworkflowを検査する。詳細はREADMEの「Machine-global git hooks」にある。
CIが検査するのはこのrepositoryだけで、他のrepositoryではpre-commitのhookだけが検査する。

## エラーから復旧する

### `skipped; no .semgrep.yaml and no ...`

これは正常終了である。
rootの`.semgrep.yaml`もdotfilesの`semgrep/default.yaml`も見つからないマシンでだけ表示される。
dotfilesを`~/dotfiles`へ配置済みなら通常は発生しない。

### `semgrep is required`

`~/dotfiles/scripts/nix-setup` で `semgrep` を導入する。Linux ARM64 では続けて `~/dotfiles/scripts/python` を実行する。

### rule fileの構文エラー

`semgrep scan`はrule fileをparseできないと失敗する。
指摘との区別は、出力末尾のScan Summaryとexit statusで判断する。
