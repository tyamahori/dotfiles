<?php

declare(strict_types=1);

use PHPStan\ExtensionInstaller\GeneratedConfig;

if (class_exists(GeneratedConfig::class) && array_key_exists('larastan/larastan', GeneratedConfig::EXTENSIONS)) {
    return [];
}

$extension = '/vendor/larastan/larastan/extension.neon';

return [
    'includes' => [(is_file(getcwd() . $extension) ? getcwd() : __DIR__) . $extension],
];
