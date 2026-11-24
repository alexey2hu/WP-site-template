<?php
/** CLI-опись установленной темы/плагина; не загружает WordPress и не выполняет их код. */
declare(strict_types=1);

if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }

function release_inventory(string $directory): array
{
    if (is_link($directory)) { throw new RuntimeException('Папка выпуска не должна быть ссылкой.'); }
    $root = realpath($directory);
    if ($root === false || ! is_dir($root)) { throw new RuntimeException('Нет папки выпуска.'); }
    $files = [];
    $walk = function (string $folder, string $prefix = '') use (&$walk, &$files): void {
        foreach (new DirectoryIterator($folder) as $entry) {
            if ($entry->isDot()) { continue; }
            $relative = $prefix . $entry->getFilename();
            if ($entry->isLink()) { throw new RuntimeException('Ссылка в выпуске: ' . $relative); }
            if ($entry->isDir()) { $walk($entry->getPathname(), $relative . '/'); }
            elseif ($entry->isFile()) {
                $hash = hash_file('sha256', $entry->getPathname());
                if ($hash === false) { throw new RuntimeException('Не прочитан файл: ' . $relative); }
                $files[$relative] = $hash;
            } else { throw new RuntimeException('Необычный файл: ' . $relative); }
        }
    };
    $walk($root);
    ksort($files);
    return ['slug' => basename($root), 'files' => (object) $files];
}

try {
    if ($argc < 2 || $argc > 3) { throw new RuntimeException('php release-inventory.php /путь/темы [/путь/плагина]'); }
    $result = ['schemaVersion' => 1, 'generatedAt' => gmdate('c'), 'host' => gethostname(), 'theme' => release_inventory($argv[1])];
    if ($argc === 3) { $result['plugin'] = release_inventory($argv[2]); }
    echo json_encode($result, JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR) . PHP_EOL;
} catch (Throwable $error) { fwrite(STDERR, $error->getMessage() . PHP_EOL); exit(1); }
