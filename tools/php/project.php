<?php

declare(strict_types=1);

const PHP_TOOLS = __DIR__ . '/vendor/bin';
const CONFIGS = [
    'phpstan' => ['phpstan.neon', 'phpstan.neon.dist', 'phpstan.dist.neon', '.phpstan.neon', '.phpstan.neon.dist', '.phpstan.dist.neon'],
    'psalm' => ['psalm.xml', 'psalm.xml.dist'],
    'ecs' => ['ecs.php', 'ecs.php.dist', 'ecs.dist.php'],
    'pint' => ['pint.json'],
    'php-cs-fixer' => ['.php-cs-fixer.php', '.php-cs-fixer.dist.php'],
    'phpcs' => ['.phpcs.xml', 'phpcs.xml', '.phpcs.xml.dist', 'phpcs.xml.dist'],
    'rector' => ['rector.php', 'rector.php.dist', 'rector.dist.php'],
    'mago' => ['mago.toml', 'mago.yaml', 'mago.yml', 'mago.json', 'mago.dist.toml', 'mago.dist.yaml', 'mago.dist.yml', 'mago.dist.json'],
];
const CHECKS = [
    'phpstan' => ['phpstan', 'psalm'],
    'ecs' => ['ecs', 'pint', 'php-cs-fixer', 'phpcs'],
    'rector' => ['rector'],
    'mago' => ['mago'],
];

function manifest(): array
{
    if (!is_file('composer.json')) {
        return [];
    }
    $json = json_decode(file_get_contents('composer.json'), true, 512, JSON_THROW_ON_ERROR);
    if (!is_array($json)) {
        throw new RuntimeException('Invalid composer.json');
    }
    return $json;
}

// Only individual check commands qualify, never a combined lint/fix pipeline.
/**
 * @param array<array-key, mixed> $scripts
 * @param list<string> $paths
 * @return list<string>|null
 */
function checkScript(array $scripts, string $tool, array $paths): ?array
{
    foreach ($scripts as $name => $body) {
        $commands = (array) $body;
        if (count($commands) !== 1 || ! is_string($commands[0] ?? null)
            || ! is_string($name) || preg_match('/^[a-zA-Z][a-zA-Z0-9:_-]*$/D', $name) !== 1) {
            continue;
        }
        // A runtime PHP version selector is part of the check, not a second lint step.
        $command = str_replace("$(php -r 'echo PHP_VERSION;')", PHP_VERSION, trim($commands[0]));
        $start = '~^(?:@?php +(?:-d *\S+ +)*)?(?:\./)?(?:vendor/bin/)?' . $tool . '(?: |$)~';
        $args = preg_replace($start, '', $command, 1, $matches);
        if ($matches !== 1 || $args === null
            || preg_match('/[;&|<>\r\n`$]|--(?:fix|generate-baseline|update-baseline|set-baseline|alter|config-set|config-delete)\b/', $command) !== 0) {
            continue;
        }
        $check = match ($tool) {
            'rector', 'php-cs-fixer' => str_contains($command, '--dry-run'),
            'pint' => str_contains($command, '--test'),
            'mago' => preg_match('/\blint\b/', $command) === 1 && ! str_contains($command, ' -f'),
            'ecs' => str_contains($command, ' check') && ! str_contains($command, ' -f'),
            'phpstan' => preg_match('/\banaly[sz]e\b/', $command) === 1 && preg_match('/ -b/', $command) === 0,
            default => true,
        };
        if (! $check) {
            continue;
        }
        return composer_check($name, $tool, $args, $paths);
    }
    return null;
}

/**
 * @param list<string> $paths
 * @return list<string>
 */
function composer_check(string $name, string $tool, string $args, array $paths): array
{
    if ($paths !== []) {
        require_appendable_script($name, $tool, $args);
    }
    $run = ['composer', 'run-script', '--no-interaction', $name];
    $targets = check_targets($tool, $paths);
    return $targets === [] ? $run : [...$run, '--', ...$targets];
}

// Composer appends paths, so any existing positional target would widen the check.
function require_appendable_script(string $name, string $tool, string $args): void
{
    $verb = match ($tool) {
        'phpstan' => ['analyse', 'analyze'],
        'ecs' => ['check'],
        'rector' => ['process'],
        'php-cs-fixer' => ['fix'],
        'mago' => ['lint'],
        default => [''],
    };
    // Unknown options can select extra inputs (e.g. PHPCS --file-list).
    $options = '~(?:^|[ ]+)(?:
        (?:-c|--config|--workspace)(?:[ ]+|=)[\w./-]+
        |--(?:level|memory-limit|php-version|standard)="?[\w./:-]+"?
        |--(?:dry-run|test|verbose|no-progress|no-progress-bar|no-interaction|no-ansi)
    )(?=[ ]|$)~x';
    $remaining = preg_replace($options, '', $args);
    if ($remaining === null || ! in_array(trim($remaining), $verb, true)) {
        throw new RuntimeException("Cannot limit Composer script '{$name}' to selected files. Run it separately.");
    }
}

/**
 * @param list<string> $paths
 * @return list<string>
 */
function check_targets(string $tool, array $paths): array
{
    // Both tools open a TCP listener for parallel workers, even for one file.
    if (getenv('PHP_CHECK_SERIAL') === '1' && in_array($tool, ['phpstan', 'rector'], true)) {
        return ['--debug', ...$paths];
    }
    // Explicit paths otherwise override the project's PHP CS Fixer Finder exclusions.
    return $tool === 'php-cs-fixer' && $paths !== [] ? ['--path-mode=intersection', ...$paths] : $paths;
}

// Returning null is the only way to opt into the dotfiles policy.
/**
 * @param key-of<CHECKS> $check
 * @param array<string, mixed> $project
 * @param list<string> $paths
 * @return list<string>|null
 */
function projectCheck(string $check, array $project, array $paths = []): ?array
{
    $scripts = $project['scripts'] ?? [];
    if (! is_array($scripts)) {
        throw new RuntimeException('Invalid Composer scripts.');
    }
    foreach (CHECKS[$check] as $tool) {
        $command = checkScript($scripts, $tool, $paths);
        if ($command !== null) {
            return $command;
        }
    }
    foreach (CHECKS[$check] as $tool) {
        $config = null;
        foreach (['', 'libConfig/', 'config/', 'tools/' . $tool . '/'] as $dir) {
            foreach (CONFIGS[$tool] as $name) {
                if (is_file($dir . $name)) {
                    $config = $dir . $name;
                    break 2;
                }
            }
        }
        $bin = 'vendor/bin/' . $tool;
        if ($config === null) {
            $package = match ($tool) {
                'pint' => 'laravel/pint',
                'php-cs-fixer' => 'friendsofphp/php-cs-fixer',
                'phpcs' => 'squizlabs/php_codesniffer',
                default => null,
            };
            if (!$package || (!is_file($bin) && !isset($project['require-dev'][$package]) && !isset($project['require'][$package]))) {
                continue;
            }
        }
        if (!is_file($bin) && in_array($tool, ['phpstan', 'ecs', 'rector', 'mago'], true)) {
            $bin = PHP_TOOLS . '/' . $tool;
        }
        $command = match ($tool) {
            'phpstan' => [$bin, 'analyse', '-c', $config],
            'psalm' => [$bin, '--config=' . $config],
            'ecs' => [$bin, 'check', '-c', $config],
            'pint' => [$bin, '--test', ...($config ? ['--config=' . $config] : [])],
            'php-cs-fixer' => [$bin, 'fix', '--dry-run', ...($config ? ['--config=' . $config] : [])],
            'phpcs' => [$bin, ...($config !== null ? ['--standard=' . $config] : [])],
            'rector' => [$bin, 'process', '--dry-run', '-c', $config],
            'mago' => [$bin, '--workspace', '.', '--config', $config, 'lint'],
        };
        if ($tool === 'phpcs' && $config === null && $paths === []) {
            $command[] = '.';
        }
        return [...$command, ...check_targets($tool, $paths)];
    }
    return null;
}

/**
 * @param array<string, mixed> $project
 * @return list<string>|null
 */
function magoCommand(array $project, string $workspace): ?array
{
    $version = $project['config']['platform']['php'] ?? $project['require']['php'] ?? '';
    $target = is_string($version) && preg_match('/^[~^= >]*(\d+\.\d+)\b/', $version, $match) === 1
        ? $match[1] : PHP_MAJOR_VERSION . '.' . PHP_MINOR_VERSION;
    if (version_compare($target, '8.0', '<')) {
        // Hooks keep warnings separate from the diagnostic rows compared with HEAD.
        $stream = getenv('PHP_CHECK_WARN_FD') === '3' ? 'php://fd/3' : 'php://stderr';
        file_put_contents($stream, "php-check: warning: skipping Mago for PHP {$target} (requires PHP 8.0 or later).\n");
        return null;
    }
    return [PHP_TOOLS . '/mago', '--workspace', $workspace, '--config', __DIR__ . '/mago.toml', '--php-version', $target, 'lint'];
}
