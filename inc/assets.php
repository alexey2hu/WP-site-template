<?php
/**
 * Выбор и подключение CSS и JavaScript через Vite или манифест сборки.
 */

namespace WPTheme;

defined( 'ABSPATH' ) || exit;
require_once __DIR__ . '/vite-dev.php';

/**
 * Определяет режим Vite для исходников темы в локальном WordPress.
 *
 * @return bool Используется ли dev-сервер.
 */
function uses_vite(): bool {
	return (bool) WP_THEME_VITE_ENABLED && '' !== \WPThemeTools\dev_url();
}

/**
 * Читает манифест production-сборки один раз за запрос.
 *
 * @return array Манифест или пустой массив, если сборка отсутствует.
 */
function manifest(): array {
	static $manifest = null;
	if ( null === $manifest ) {
		$path     = get_template_directory() . '/dist/.vite/manifest.json';
		$contents = is_readable( $path ) ? file_get_contents( $path ) : '';
		$data     = json_decode( $contents ?: '{}', true );
		$manifest = is_array( $data ) ? $data : array();
	}

	return $manifest;
}

/**
 * Возвращает версию родительской темы для cache busting production-ресурсов.
 *
 * @return string Версия из заголовка style.css.
 */
function asset_version(): string {
	static $version = null;
	if ( null === $version ) {
		$headers = get_file_data(
			get_template_directory() . '/style.css',
			array( 'version' => 'Version' ),
			'theme'
		);
		$version = (string) ( $headers['version'] ?? '' );
	}

	return $version;
}

/**
 * Выбирает общие ресурсы и существующие ресурсы текущей страницы.
 *
 * @param array $manifest Манифест production-сборки.
 * @param bool  $dev      Используется ли Vite.
 * @return string[] Пути исходных точек входа.
 */
function entry_points( array $manifest, bool $dev ): array {
	$entries = array( 'src/styles/main.css', 'src/js/main.js' );
	$page    = '';

	if ( is_front_page() ) {
		$page = 'front-page';
	} elseif ( is_404() ) {
		$page = '404';
	} elseif ( is_privacy_policy() ) {
		$page = 'privacy-policy';
	} elseif ( is_page() ) {
		$page = get_post_field( 'post_name', get_queried_object_id() );
	}

	if ( $page ) {
		foreach ( array( "src/styles/pages/{$page}.css", "src/js/pages/{$page}.js" ) as $entry ) {
			if ( $dev ? is_file( get_template_directory() . '/' . $entry ) : isset( $manifest[ $entry ] ) ) {
				$entries[] = $entry;
			}
		}
	}

	/**
	 * Позволяет подключать дополнительные точки входа для особых макетов.
	 *
	 * @param string[] $entries Пути исходников относительно корня темы.
	 */
	return array_values( array_unique( apply_filters( 'wp_theme_asset_entries', $entries ) ) );
}

/**
 * Собирает CSS точки входа и её статических зависимостей без повторов.
 *
 * @param string $entry    Ключ записи манифеста.
 * @param array  $manifest Манифест сборки.
 * @param array  $visited  Уже просмотренные записи.
 * @param array  $styles   Найденные CSS-файлы в порядке подключения.
 * @return void
 */
function collect_styles( string $entry, array $manifest, array &$visited, array &$styles ): void {
	if ( isset( $visited[ $entry ] ) || ! isset( $manifest[ $entry ] ) ) {
		return;
	}
	$visited[ $entry ] = true;
	$chunk            = $manifest[ $entry ];

	foreach ( $chunk['imports'] ?? array() as $dependency ) {
		collect_styles( $dependency, $manifest, $visited, $styles );
	}
	if ( isset( $chunk['file'] ) && '.css' === substr( $chunk['file'], -4 ) ) {
		$styles[ $chunk['file'] ] = true;
	}
	foreach ( $chunk['css'] ?? array() as $css ) {
		$styles[ $css ] = true;
	}
}

/**
 * Подключает ресурсы Vite в Local или готовые ресурсы из манифеста.
 *
 * @return void
 */
function enqueue_assets(): void {
	$dev      = uses_vite();
	$manifest = $dev ? array() : manifest();
	$entries  = entry_points( $manifest, $dev );

	if ( $dev ) {
		$origin = \WPThemeTools\dev_url();
		wp_enqueue_script_module( 'wp-theme-vite-client', $origin . '/@vite/client', array(), null );
		foreach ( $entries as $entry ) {
			$handle = 'wp-theme-' . md5( $entry );
			if ( '.css' === substr( $entry, -4 ) ) {
				wp_enqueue_style( $handle, $origin . '/' . $entry, array(), null );
			} else {
				wp_enqueue_script_module( $handle, $origin . '/' . $entry, array(), null );
			}
		}
		return;
	}

	$base    = get_template_directory_uri() . '/dist/';
	$version = asset_version();
	$visited = array();
	$styles  = array();
	$scripts = array();
	foreach ( $entries as $entry ) {
		collect_styles( $entry, $manifest, $visited, $styles );
		$file = $manifest[ $entry ]['file'] ?? '';
		if ( '.js' === substr( $file, -3 ) ) {
			$scripts[ $file ] = true;
		}
	}
	foreach ( array_keys( $styles ) as $file ) {
		wp_enqueue_style( 'wp-theme-' . md5( $file ), $base . $file, array(), $version );
	}
	foreach ( array_keys( $scripts ) as $file ) {
		wp_enqueue_script_module( 'wp-theme-' . md5( $file ), $base . $file, array(), $version );
	}
}

/**
 * Возвращает URL статического файла из src/assets в dev и production.
 *
 * @param string $path Путь внутри src/assets, например images/photo.webp.
 * @return string URL для последующего экранирования через esc_url().
 */
function asset_url( string $path ): string {
	$parts = explode( '/', $path );
	foreach ( $parts as $part ) {
		if ( '' === $part || '.' === $part || '..' === $part || false !== strpos( $part, '\\' ) ) {
			return '';
		}
	}
	$dev  = uses_vite();
	$base = $dev ? \WPThemeTools\dev_url() : get_template_directory_uri() . '/dist';
	$url  = $base . '/' . implode( '/', array_map( 'rawurlencode', $parts ) );

	return $dev ? $url : add_query_arg( 'ver', asset_version(), $url );
}

add_action( 'wp_enqueue_scripts', __NAMESPACE__ . '\\enqueue_assets' );
