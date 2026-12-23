<?php

declare(strict_types=1);

use Rector\Config\RectorConfig;

$config = RectorConfig::configure()
    ->withPreparedSets(
        deadCode: true,
        codeQuality: true,
        codingStyle: true,
        typeDeclarations: true,
        typeDeclarationDocblocks: true,
        privatization: true,
        rectorPreset: true,
    )
    ->withImportNames();

// Without a project target, do not suggest migrations to the host PHP version.
if (is_file('composer.json') && isset(json_decode(file_get_contents('composer.json'), true)['require']['php'])) {
    $config->withPhpSets();
}

return $config;
