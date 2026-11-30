<?php
/**
 * Общие публичные контакты текущего сайта и их нативный экран редактирования.
 */

namespace WPTheme;

defined( 'ABSPATH' ) || exit;

/**
 * Возвращает общий контакт для всех мест с одинаковым назначением.
 * Вывод экранируется в шаблоне в соответствии с HTML-контекстом.
 */
function site_contact( string $name ): string {
	if ( ! in_array( $name, array( 'phone', 'email' ), true ) ) {
		return '';
	}

	$contacts = get_option( 'wp_theme_site_contacts', array() );
	return is_array( $contacts ) && isset( $contacts[ $name ] ) && is_string( $contacts[ $name ] )
		? $contacts[ $name ]
		: '';
}

/**
 * Проверяет только предусмотренные поля; неверный ввод не стирает сохранённое.
 * Отсутствующее поле сохраняется, явная пустая строка очищает значение.
 */
function sanitize_site_contacts( $input ): array {
	$contacts = array( 'phone' => site_contact( 'phone' ), 'email' => site_contact( 'email' ) );
	if ( ! is_array( $input ) ) {
		add_settings_error( 'wp_theme_site_contacts', 'invalid_contacts', __( 'Контакты не сохранены: неверный формат данных.', 'wp-site-template' ) );
		return $contacts;
	}

	foreach ( array_keys( $contacts ) as $name ) {
		if ( ! array_key_exists( $name, $input ) ) {
			continue;
		}
		$value = is_string( $input[ $name ] ) ? trim( $input[ $name ] ) : null;
		$valid = null !== $value && strlen( $value ) <= ( 'phone' === $name ? 64 : 254 );
		if ( $valid && '' !== $value ) {
			if ( 'phone' === $name ) {
				$digits = preg_replace( '/\D/', '', $value );
				$valid  = 1 === preg_match( '/^\+?[0-9 ().-]+$/D', $value ) && strlen( $digits ) >= 3 && strlen( $digits ) <= 15;
			} else {
				$valid = false !== is_email( $value );
			}
		}
		if ( ! $valid ) {
			$message = 'phone' === $name
				? __( 'Проверьте телефон: допустимы 3–15 цифр, знак + в начале, пробелы, скобки, точки и дефисы. Прежнее значение сохранено.', 'wp-site-template' )
				: __( 'Проверьте email. Прежнее значение сохранено.', 'wp-site-template' );
			add_settings_error( 'wp_theme_site_contacts', 'invalid_' . $name, $message );
			continue;
		}
		$contacts[ $name ] = 'email' === $name ? sanitize_email( $value ) : sanitize_text_field( $value );
	}

	return $contacts;
}

function register_site_settings(): void {
	register_setting(
		'wp_theme_site_settings',
		'wp_theme_site_contacts',
		array(
			'type'              => 'array',
			'sanitize_callback' => __NAMESPACE__ . '\\sanitize_site_contacts',
			'default'           => array(),
			'show_in_rest'      => false,
		)
	);
}

function add_site_settings_page(): void {
	add_menu_page(
		__( 'Настройки сайта', 'wp-site-template' ),
		__( 'Настройки сайта', 'wp-site-template' ),
		'manage_options',
		'wp-theme-site-settings',
		__NAMESPACE__ . '\\render_site_settings_page',
		'dashicons-admin-generic'
	);
}

function render_site_settings_page(): void {
	if ( ! current_user_can( 'manage_options' ) ) {
		return;
	}
	?>
	<div class="wrap">
		<h1><?php esc_html_e( 'Настройки сайта', 'wp-site-template' ); ?></h1>
		<?php settings_errors(); ?>
		<form action="<?php echo esc_url( admin_url( 'options.php' ) ); ?>" method="post">
			<?php settings_fields( 'wp_theme_site_settings' ); ?>
			<h2><?php esc_html_e( 'Общие контакты', 'wp-site-template' ); ?></h2>
			<p><?php esc_html_e( 'Укажите публичные контакты, которые используются на страницах сайта. Ненужное поле можно оставить пустым.', 'wp-site-template' ); ?></p>
			<table class="form-table" role="presentation">
				<tr>
					<th scope="row"><label for="site-contact-phone"><?php esc_html_e( 'Телефон', 'wp-site-template' ); ?></label></th>
					<td>
						<input id="site-contact-phone" class="regular-text" type="tel" name="wp_theme_site_contacts[phone]" maxlength="64" value="<?php echo esc_attr( site_contact( 'phone' ) ); ?>">
					</td>
				</tr>
				<tr>
					<th scope="row"><label for="site-contact-email"><?php esc_html_e( 'Email', 'wp-site-template' ); ?></label></th>
					<td>
						<input id="site-contact-email" class="regular-text" type="email" name="wp_theme_site_contacts[email]" maxlength="254" value="<?php echo esc_attr( site_contact( 'email' ) ); ?>">
					</td>
				</tr>
			</table>
			<?php submit_button(); ?>
		</form>
	</div>
	<?php
}

add_action( 'admin_init', __NAMESPACE__ . '\\register_site_settings' );
add_action( 'admin_menu', __NAMESPACE__ . '\\add_site_settings_page' );
