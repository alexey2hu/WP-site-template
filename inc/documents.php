<?php
/**
 * Оглавление документов из заголовков H2 и подключение их общего оформления.
 */

namespace WPTheme;

defined( 'ABSPATH' ) || exit;

/**
 * Добавляет якоря только в вывод; исходный текст в WordPress не изменяется.
 * Существующие уникальные HTML-якоря сохраняются, включая кириллицу.
 *
 * @return array{content: string, headings: array<array{id: string, title: string}>}
 */
function prepare_document( string $content, int $post_id ): array {
	$ids = array();
	$scan = new \WP_HTML_Tag_Processor( $content );
	while ( $scan->next_tag() ) {
		$id = $scan->get_attribute( 'id' );
		if ( is_string( $id ) && '' !== $id ) {
			$ids[ $id ] = ( $ids[ $id ] ?? 0 ) + 1;
		}
	}

	$html = new \WP_HTML_Tag_Processor( $content );
	$headings = array();
	$current = null;
	while ( $html->next_token() ) {
		$tag = $html->get_tag();
		if ( 'H2' === $tag && ! $html->is_tag_closer() ) {
			$id = $html->get_attribute( 'id' );
			if ( ! is_string( $id ) || '' === $id || preg_match( '/\s/u', $id ) || 1 !== $ids[ $id ] ) {
				$base = 'document-' . $post_id . '-section-' . ( count( $headings ) + 1 );
				$id = $base;
				$suffix = 2;
				while ( isset( $ids[ $id ] ) ) {
					$id = $base . '-' . $suffix++;
				}
				$ids[ $id ] = 1;
				$html->set_attribute( 'id', $id );
			}
			$headings[] = array( 'id' => $id, 'title' => '' );
			$current = array_key_last( $headings );
		} elseif ( in_array( $tag, array( 'H1', 'H2', 'H3', 'H4', 'H5', 'H6' ), true ) ) {
			$current = null;
		} elseif ( null !== $current ) {
			if ( '#text' === $html->get_token_type() ) {
				$headings[ $current ]['title'] .= $html->get_modifiable_text();
			} elseif ( 'BR' === $tag ) {
				$headings[ $current ]['title'] .= ' ';
			}
		}
	}
	foreach ( $headings as &$heading ) {
		$heading['title'] = trim( (string) preg_replace( '/[\s\x{00a0}]+/u', ' ', $heading['title'] ) );
	}
	unset( $heading );

	return array(
		'content' => $html->get_updated_html(),
		'headings' => array_values( array_filter( $headings, static fn( array $heading ): bool => '' !== $heading['title'] ) ),
	);
}

/** Общие стили для назначенной политики и страниц с шаблоном «Документ». */
function document_asset_entries( array $entries ): array {
	if ( is_privacy_policy() || is_page_template( 'page-templates/document.php' ) ) {
		$entries[] = 'src/styles/pages/document.css';
	}
	return $entries;
}

add_filter( 'wp_theme_asset_entries', __NAMESPACE__ . '\\document_asset_entries' );
