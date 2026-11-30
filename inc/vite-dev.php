<?php
/**
 * Определяет адрес работающего Vite именно для этой темы в локальном WordPress.
 */

namespace WPThemeTools;

defined( 'ABSPATH' ) || exit;

// Адрес Vite определяется по метке сервера. false принудительно выбирает сборку.
if ( ! defined( 'WP_THEME_VITE_ENABLED' ) ) {
	define( 'WP_THEME_VITE_ENABLED', true );
}

/**
 * Проверяет метку dev-сервера и возвращает URL; иначе выбирается production-сборка.
 *
 * @return string URL Vite или пустая строка.
 */
function dev_url(): string {
	static $url = null;
	if ( null !== $url ) {
		return $url;
	}
	$url = '';
	$path = get_template_directory() . '/.vite-dev.json';
	if ( 'local' !== wp_get_environment_type() || ! is_readable( $path ) ) {
		return $url;
	}
	$data = json_decode( file_get_contents( $path ), true );
	if ( ! is_array( $data ) || ! is_string( $data['url'] ?? null ) || ! is_string( $data['token'] ?? null ) ) {
		return $url;
	}
	// Метка не должна позволять запрос к произвольному внешнему серверу.
	if ( ! preg_match( '~^http://127\.0\.0\.1:[0-9]{1,5}$~', $data['url'] ) || '' === $data['token'] ) {
		return $url;
	}
	$response = wp_remote_get( $data['url'] . '/@wp-theme-check', array( 'timeout' => 0.5, 'redirection' => 0 ) );
	if ( ! is_wp_error( $response ) && 200 === wp_remote_retrieve_response_code( $response )
		&& hash_equals( $data['token'], wp_remote_retrieve_body( $response ) ) ) {
		$url = $data['url'];
	}
	return $url;
}
