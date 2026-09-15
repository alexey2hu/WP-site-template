<?php
/**
 * Общие технические настройки темы.
 */

defined( 'ABSPATH' ) || exit;

// Обычно менять не нужно. Переопределяется в wp-config.php при другом адресе Vite.
if ( ! defined( 'WP_THEME_VITE_URL' ) ) {
	define( 'WP_THEME_VITE_URL', 'http://127.0.0.1:5173' );
}
