# Keep one account's windows together. Never copy identities or provider metadata.
def valid: type == "number" and . >= 0 and . <= 1;
def meter($provider):
  .id as $id | .amount.usedFraction as $used |
  select($used | valid) |
  select(if $provider == "anthropic" then
    $id == "anthropic:7d" or $id == "anthropic:5h" or $id == "anthropic:7d:fable" or $id == "anthropic:7d:opus"
    elif $provider == "xai-oauth" then $id == "xai-oauth:credits:1w"
    else $id == "openai-codex:primary" or $id == "openai-codex:secondary" end) |
  ($id | split(":")[1:] | join(":")) as $window |
  {id:$id, label:$window, scope:{provider:$provider, windowId:$window},
   window:{id:$window, label:$window, durationMs:(.window.durationMs // 604800000 | numbers),
           resetsAt:(.window.resetsAt | if type == "number" then . else null end)},
   amount:{unit:"percent", used:($used*100), limit:100, remaining:((1-$used)*100),
           usedFraction:$used, remainingFraction:(1-$used)}};
[.reports[] | .provider as $p |
  select($p == "anthropic" or $p == "openai-codex" or ($p == "xai-oauth" and $ARGS.named.grok == true)) |
  {provider:$p, fetchedAt:(.fetchedAt | numbers), limits:[.limits[] | meter($p)]} |
  select(.fetchedAt <= now*1000 and .fetchedAt > (now-300)*1000) |
  select(any(.limits[]; .id == "anthropic:7d" or .id == "openai-codex:primary" or .id == "xai-oauth:credits:1w"))] |
group_by(.provider) | map(min_by([.limits[] | select(.id != "anthropic:7d:fable") | .amount.usedFraction] | max))
