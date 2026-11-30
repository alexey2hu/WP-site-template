<?php
/**
 * Template Name: Документ
 * Template Post Type: page
 *
 * Общий вывод политики, согласия и других документов из редактора WordPress.
 */

defined( 'ABSPATH' ) || exit;
get_header();
?>
<main id="main-content" class="document-page">
	<?php while ( have_posts() ) : the_post(); ?>
		<?php
		// the_content() сохраняет штатные блоки, shortcodes и защиту страницы паролем.
		ob_start();
		the_content();
		$document = \WPTheme\prepare_document( (string) ob_get_clean(), (int) get_the_ID() );
		$render_contents = static function () use ( $document ): void {
			?>
			<nav aria-label="<?php esc_attr_e( 'Содержание документа', 'wp-site-template' ); ?>">
				<ol class="document-toc__list">
					<?php foreach ( $document['headings'] as $heading ) : ?>
						<li><a href="<?php echo esc_url( '#' . rawurlencode( $heading['id'] ) ); ?>"><?php echo esc_html( $heading['title'] ); ?></a></li>
					<?php endforeach; ?>
				</ol>
			</nav>
			<?php
		};
		?>
		<article <?php post_class( 'document' ); ?>>
			<header class="document-header">
				<a class="document-back" href="<?php echo esc_url( home_url( '/' ) ); ?>"><?php esc_html_e( 'На главную', 'wp-site-template' ); ?></a>
				<h1><?php the_title(); ?></h1>
			</header>
			<div class="document-layout<?php echo $document['headings'] ? ' document-layout--with-toc' : ''; ?>">
				<?php if ( $document['headings'] ) : ?>
					<aside class="document-toc">
						<div class="document-toc__desktop">
							<p class="document-toc__title"><?php esc_html_e( 'Содержание', 'wp-site-template' ); ?></p>
							<?php $render_contents(); ?>
						</div>
						<details class="document-toc__mobile">
							<summary><?php esc_html_e( 'Содержание', 'wp-site-template' ); ?></summary>
							<?php $render_contents(); ?>
						</details>
					</aside>
				<?php endif; ?>
				<div class="document-content">
					<?php echo $document['content']; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- Output of the_content(), with heading anchors. ?>
					<?php wp_link_pages(); ?>
				</div>
			</div>
		</article>
	<?php endwhile; ?>
</main>
<?php get_footer(); ?>
