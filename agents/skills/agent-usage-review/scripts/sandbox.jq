# Keep commands inside jq. Only fixed labels leave this filter.
def shell_events($client):
  if $client == "Claude" then
    ((.toolUseResult | objects) // {}) as $result | .message.content | arrays | .[] | objects
    | if .type == "tool_use" and .name == "Bash" then
        {id, cmd: .input.command, outside: (.input.dangerouslyDisableSandbox == true), background: .input.run_in_background}
      elif .type == "tool_result" then
        {id: .tool_use_id, error: (.is_error == true), text: .content,
         unfinished: ($result.backgroundTaskId != null or $result.interrupted == true)}
      else empty end
  elif $client == "OMP" then
    select(.type == "message") | .message
    | if .role == "assistant" then
        .content | arrays | .[] | objects | select(.type == "toolCall" and .name == "bash")
        | {id, cmd: .arguments.command}
      elif .role == "toolResult" and .toolName == "bash" then
        {id: .toolCallId, error: .isError, text: .content, unfinished: (.details.async.state == "running")}
      else empty end
  else
    # Code-mode exec can wrap multiple commands. Match the actual executions, not the JS.
    .payload | select(.type == "item_completed") | .item
    | select(.type == "CommandExecution" and (.exit_code | type) == "number" and .command != null)
    | {id, cmd: ([.cwd, .command] | tojson)}, {id, error: (.exit_code != 0), text: .aggregated_output}
  end | select((.id | type) == "string" and .id != "");

def permission_error:
  tostring | test("Operation not permitted|Permission denied|\\b(EPERM|EACCES)\\b|sandbox[_ ](denied|violation)|read-only file system"; "i");

# One pass per session, shared with the existing failure classifier. A failure can
# match only the next identical command, not a later successful invocation.
def failure_signals($client; $cutoff_epoch; classify):
  foreach (inputs
    | (try (.timestamp | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601) catch empty) as $time
    | select($time >= $cutoff_epoch)
    | (classify, (shell_events($client) + {time: $time}))) as $event
    ({pending: {}, denied: {}};
     .signals = []
     | if ($event | type) == "string" then .signals = [$event]
       elif ($event.cmd | type) == "string" and $event.cmd != "" then
         .denied[$event.cmd] as $last
         | ($last != null and $event.time >= $last and $event.time - $last < 600) as $retry
         | del(.denied[$event.cmd])
         | .pending[$event.id] = {cmd: $event.cmd, outside: $event.outside, retry: $retry, background: $event.background}
         | if $retry then .signals = [if $event.outside then "sandbox:retry-outside" else "sandbox:retry" end]
           elif $event.outside then .signals = ["sandbox:outside-unmatched"]
           else . end
       elif .pending[$event.id] != null then
         .pending[$event.id] as $call | del(.pending[$event.id])
         | if $event.error == false and $call.retry and (($call.background or $event.unfinished) | not) then
             .signals = [if $call.outside then "sandbox:retry-outside-ok" else "sandbox:retry-ok" end]
           elif $event.error == true and ($call.outside | not) and ($event.text | permission_error) then
             .denied[$call.cmd] = $event.time | .signals = ["sandbox:permission-error"]
           else . end
       else . end;
     .signals[]);
