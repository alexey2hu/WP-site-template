<?php
/**
 * Несуществующий адрес: пояснение и возврат на главную в общей оболочке сайта.
 */

defined( 'ABSPATH' ) || exit;
get_header();
?>
<main id="main-content" class="not-found">
	<p class="not-found__code" aria-hidden="true">404</p>
	<h1><?php esc_html_e( 'Страница не найдена', 'wp-site-template' ); ?></h1>
	<p class="not-found__description"><?php esc_html_e( 'Возможно, ссылка устарела или в адресе есть опечатка.', 'wp-site-template' ); ?></p>
	<a class="not-found__home" href="<?php echo esc_url( home_url( '/' ) ); ?>"><?php esc_html_e( 'На главную', 'wp-site-template' ); ?></a>
</main>
<?php get_footer(); ?>
