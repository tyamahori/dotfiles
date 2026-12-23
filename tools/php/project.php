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
function checkScript(array $scripts, string $tool): ?string
{
    foreach ($scripts as $name => $body) {
        $commands = (array) $body;
        if (count($commands) !== 1 || !is_string($commands[0] ?? null)
            || !preg_match('/^[a-zA-Z][a-zA-Z0-9:_-]*$/D', (string) $name)) {
            continue;
        }
        // A runtime PHP version selector is part of the check, not a second lint step.
        $command = str_replace("$(php -r 'echo PHP_VERSION;')", PHP_VERSION, trim($commands[0]));
        if (!preg_match('~^(?:@?php +(?:-d *\S+ +)*)?(?:\./)?(?:vendor/bin/)?' . $tool . '(?: |$)~', $command)
            || preg_match('/[;&|<>\r\n`$]|--(?:fix|generate-baseline|update-baseline|set-baseline|alter|config-set|config-delete)\b/', $command)) {
            continue;
        }
        $check = match ($tool) {
            'rector', 'php-cs-fixer' => str_contains($command, '--dry-run'),
            'pint' => str_contains($command, '--test'),
            'mago' => preg_match('/\blint\b/', $command) && !str_contains($command, ' -f'),
            'ecs' => str_contains($command, ' check') && !str_contains($command, ' -f'),
            'phpstan' => preg_match('/\banaly[sz]e\b/', $command) && !preg_match('/ -b/', $command),
            default => true,
        };
        if ($check) {
            return $name;
        }
    }
    return null;
}

// Returning null is the only way to opt into the dotfiles policy.
function projectCheck(string $check, array $project): ?array
{
    foreach (CHECKS[$check] as $tool) {
        $script = checkScript($project['scripts'] ?? [], $tool);
        if ($script !== null) {
            return ['composer', 'run-script', '--no-interaction', $script];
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
        return match ($tool) {
            'phpstan' => [$bin, 'analyse', '-c', $config],
            'psalm' => [$bin, '--config=' . $config],
            'ecs' => [$bin, 'check', '-c', $config],
            'pint' => [$bin, '--test', ...($config ? ['--config=' . $config] : [])],
            'php-cs-fixer' => [$bin, 'fix', '--dry-run', ...($config ? ['--config=' . $config] : [])],
            'phpcs' => [$bin, ...($config ? ['--standard=' . $config] : ['.'])],
            'rector' => [$bin, 'process', '--dry-run', '-c', $config],
            'mago' => [$bin, '--workspace', '.', '--config', $config, 'lint'],
        };
    }
    return null;
}

function magoCommand(array $project, string $workspace): array
{
    $version = $project['config']['platform']['php'] ?? $project['require']['php'] ?? '';
    $target = preg_match('/^[~^= >]*(\d+\.\d+)\b/', $version, $match) ? $match[1] : PHP_MAJOR_VERSION . '.' . PHP_MINOR_VERSION;
    return [PHP_TOOLS . '/mago', '--workspace', $workspace, '--config', __DIR__ . '/mago.toml', '--php-version', $target, 'lint'];
}
