<?php

declare(strict_types=1);

use PHPStan\ExtensionInstaller\GeneratedConfig;

$installed = class_exists(GeneratedConfig::class) ? GeneratedConfig::EXTENSIONS : [];
$includes = [];
foreach (['phpstan/phpstan-strict-rules', 'phpstan/phpstan-deprecation-rules'] as $package) {
    if (!isset($installed[$package])) {
        $includes[] = __DIR__ . '/vendor/' . $package . '/rules.neon';
    }
}

return ['includes' => $includes];
