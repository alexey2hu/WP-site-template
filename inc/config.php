<?php
/**
 * Общие технические настройки темы.
 */

defined( 'ABSPATH' ) || exit;

// Адрес Vite определяется по метке сервера. false принудительно выбирает сборку.
if ( ! defined( 'WP_THEME_VITE_ENABLED' ) ) {
	define( 'WP_THEME_VITE_ENABLED', true );
}
