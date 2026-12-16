# Write the behaviour list when planning multi-behaviour or high-risk changes

The viewpoint walk's result is for a human to check before code exists, where a wrong or
missing behaviour is cheapest to catch. Write the two lists below when drafting
a plan, adding multi-behaviour functionality, changing state touched by several
actors or steps, or crossing a security boundary. Skip them for single-site
fixes, refactors, and config edits where the test or `done-contract` already
states the whole contract.

- **Behaviours to confirm**: name the check and expected observation for
  each outcome, including those preserved by a refactor. Count an existing,
  integration or manual check here when it observes the outcome.
- **Behaviours left unverified**: state why and what could still go wrong.
  Distinguish out-of-scope risks from viewpoints that do not apply.

When the change holds state that several actors or steps touch (stock,
money, balances, quotas, permissions, a multi-step flow), put first in
**Behaviours to confirm** the rules that must hold after any sequence of
operations, by anyone, in any order: 「売れたチケットの枚数は、最初の在庫数を
超えない。」 Each rule names its source (ticket, spec, the user's words). A
rule read off the implementation is no oracle: code and tests written from
the same assumptions miss the same cases and pass together. The rules are
what the user checks. Generate the cases that exercise them by enumeration
or with a [stateful property test](property-tests.md).

When the change touches authentication or authorization, secrets, untrusted
input, file or command execution, outbound requests, or CI/deploy privileges,
answer `software-design`'s security gate, and for each touched boundary list
the refused case beside the allowed one: the Authority row's two directions; a
hostile input (a path that climbs out of its root, shell metacharacters, an
oversized value) rejected or kept inert; a secret that never reaches logs,
output, or argv; an outbound request to an unintended destination refused. The
allowed case keeps its own item, so a change that refuses everyone still fails
a test.

In the final report, note only items that changed from the plan during
implementation instead of repeating unchanged lists.

Follow the [wording rules](../SKILL.md#behaviour-list) for each item.

Not `auth middleware coverage for public routes`, but
「ログアウトしている利用者が公開ページを開くと、ログインを求められずに表示される。」
