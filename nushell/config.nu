# Loaded by the interactive autoload file, after Starship and before fzf.
$env.config.show_banner = false
$env.config.history.file_format = 'sqlite'
$env.config.history.isolation = false
$env.config.history.ignore_space_prefixed = true

# The parent Zsh refreshes this only at its own prompt.
hide-env -i STARSHIP_AGENT_USAGE
$env.PROMPT_INDICATOR = '[nu] '

# Use Carapace without prepending its shim directory to the inherited PATH.
$env.config.completions.external.enable = true
$env.config.completions.external.completer = {|place|
    with-env {CARAPACE_SHELL: 'nushell'} {
        ^carapace $place.command.0 nushell ...$place.command | from json
    }
}

# Check on each prompt so `direnv allow` and changes to watched files take
# effect without a second cd. Even a blocked .envrc can unload the last one.
$env.config.hooks.pre_prompt ++= [{||
    let diff = ^direnv export json | complete
    if $diff.stderr != '' { print -en $diff.stderr }
    if $diff.stdout != '' {
        let changes = $diff.stdout | from json
        let removed = $changes | transpose key value | where value == null | each { $in.key }
        if ($removed | is-empty) {
            load-env $changes
        } else {
            hide-env -i ...$removed
            $changes | reject ...$removed | load-env
        }
    }
}]
