<?php
/**
 * Базовые возможности темы WordPress, не зависящие от макета сайта.
 */

namespace WPTheme;

defined( 'ABSPATH' ) || exit;

/**
 * Включает управление заголовком документа и HTML5-разметку WordPress.
 *
 * @return void
 */
function setup(): void {
	load_theme_textdomain( 'wp-site-template', get_template_directory() . '/languages' );
	add_theme_support( 'title-tag' );
	add_theme_support( 'html5', array( 'search-form', 'comment-form', 'comment-list', 'gallery', 'caption', 'style', 'script' ) );
}

add_action( 'after_setup_theme', __NAMESPACE__ . '\setup' );
