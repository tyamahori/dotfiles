#!/usr/bin/env php
<?php

declare(strict_types=1);

require __DIR__ . '/project.php';

// Automatic hooks never execute a project's Composer scripts, autoloader or PHP config.
function diagnostics(array $command, int $findingStatus): array
{
    $errors = tmpfile();
    $process = proc_open($command, [STDIN, ['pipe', 'w'], $errors], $pipes, __DIR__);
    $out = stream_get_contents($pipes[1]);
    fclose($pipes[1]);
    $status = proc_close($process);
    if ($status === 0) {
        return [];
    }
    if ($status !== $findingStatus) {
        rewind($errors);
        throw new RuntimeException($out . stream_get_contents($errors));
    }
    $data = json_decode($out, true, 512, JSON_THROW_ON_ERROR);
    if (empty($data['issues']) && empty($data['files'])) {
        throw new RuntimeException('Unexpected PHP linter failure: ' . $out);
    }
    return $data;
}

function row(string $file, int|string $line, string $key, string $message): void
{
    $message = str_replace(["\t", "\r", "\n"], ' ', $message);
    echo "$file\t$line\t$line\t$key\t$file:$line $message\n";
}

function lintFiles(string $mode, string $workspace, array $files): bool
{
    $project = manifest();
    $found = false;
    $mago = projectCheck('mago', $project) === null ? magoCommand($project, $workspace) : null;
    if ($mago !== null) {
        $data = diagnostics([...$mago, '--reporting-format=json', '--reporting-target=stdout', ...array_keys($files)], 1);
        foreach ($data['issues'] ?? [] as $issue) {
            $span = array_column($issue['annotations'], null, 'kind')['Primary']['span'];
            row($files[$span['file_id']['path']], $span['start']['line'], $issue['code'], 'Mago ' . $issue['code'] . ': ' . $issue['message']);
            $found = true;
        }
    }
    if ($mode === 'commit' && !projectCheck('ecs', $project)) {
        $data = diagnostics([PHP_TOOLS . '/ecs', 'check', '-c', __DIR__ . '/ecs.php', '--no-progress-bar', '--output-format=json', ...array_keys($files)], 2);
        foreach ($data['files'] ?? [] as $path => $report) {
            foreach ($report['errors'] ?? [] as $error) {
                row($files[$path], $error['line'], $error['source_class'], 'ECS ' . $error['message']);
                $found = true;
            }
            foreach ($report['diffs'] ?? [] as $diff) {
                // Compare individual changes, not surrounding context or shifting hunk offsets.
                foreach (array_slice(explode("\n", $diff['diff']), 2) as $line) {
                    if (str_starts_with($line, '+') || str_starts_with($line, '-')) {
                        row($files[$path], '-', 'ecs:' . base64_encode($line), 'ECS ' . $line);
                        $found = true;
                    }
                }
            }
        }
    }
    return $found;
}

try {
    $root = getenv('PHP_CHECK_ROOT');
    $mode = getenv('PHP_CHECK_MODE');
    if (!$root || !in_array($mode, ['edit', 'commit'], true)) {
        throw new RuntimeException('Invoke via lint-on-edit or pre-commit-php.');
    }
    $groups = [];
    $workspace = getcwd();
    foreach (array_slice($argv, 1) as $file) {
        if (is_link($file)) {
            continue;
        }
        if (!is_file($file) || strpbrk($file, "\r\n\t") !== false) {
            throw new RuntimeException('Unsupported PHP input: ' . $file);
        }
        $dir = dirname($root . '/' . $file);
        while ($dir !== $root && $dir !== '/' && !is_file($dir . '/composer.json')) {
            $dir = dirname($dir);
        }
        $groups[$dir][$workspace . '/' . $file] = $file;
    }
    $found = false;
    foreach ($groups as $dir => $files) {
        if (!chdir($dir)) {
            throw new RuntimeException('Cannot enter ' . $dir);
        }
        $found = lintFiles($mode, $workspace, $files) || $found;
    }
    exit($found ? 1 : 0);
} catch (Throwable $error) {
    fwrite(STDERR, 'PHP lint: ' . $error->getMessage() . "\n");
    exit(2);
}
