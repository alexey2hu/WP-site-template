<?php
/**
 * Первоначальные страницы и меню выбранного сайта. Запускается только через WP-CLI.
 * Сначала preview, затем apply; пример команды находится в README.
 */

defined( 'WP_CLI' ) && WP_CLI || exit;

( static function ( array $arguments ): void {
	// Состав проекта: постоянные ключи не менять после первого запуска.
	// Родитель указывается своим ключом и должен находиться выше дочерней страницы.
	// Дополнительно: 'parent' => 'services', 'template' => 'page-templates/service.php'.
	// Для блога добавить страницу с 'role' => 'posts'; статьи сюда не входят.
	$pages = array(
		'home'    => array( 'title' => 'Главная', 'slug' => 'home', 'status' => 'publish', 'role' => 'front' ),
		'privacy' => array( 'title' => 'Политика конфиденциальности', 'slug' => 'privacy-policy', 'status' => 'draft', 'role' => 'privacy' ),
	);

	// Только согласованные меню. Область location должна быть зарегистрирована темой.
	// 'primary' => array( 'name' => 'Основное меню', 'items' => array(
	//     array( 'page' => 'home', 'label' => 'Главная' ),
	//     array( 'page' => 'home', 'label' => 'Услуги', 'anchor' => 'services' ),
	// ) ),
	$menus = array();

	$mode = $arguments[0] ?? 'preview';
	if ( count( $arguments ) > 1 || ! in_array( $mode, array( 'preview', 'apply' ), true ) ) {
		WP_CLI::error( 'Укажите preview или apply.' );
	}
	$target = WP_CLI::get_runner()->config['url'] ?? '';
	if ( ! is_string( $target ) || ! preg_match( '~^https?://~', $target ) ) {
		WP_CLI::error( 'Укажите полный адрес выбранного сайта через --url.' );
	}
	if ( untrailingslashit( $target ) !== untrailingslashit( home_url( '/' ) ) ) {
		WP_CLI::error( 'Адрес --url не совпадает с адресом загруженного сайта WordPress.' );
	}
	if ( realpath( get_stylesheet_directory() ) !== realpath( dirname( __DIR__ ) ) ) {
		WP_CLI::error( 'На выбранном сайте должна быть активна именно эта рабочая тема. Используйте --use-include.' );
	}

	$option_name = 'wp_theme_setup_pages';
	$saved       = get_option( $option_name, array() );
	if ( ! is_array( $saved ) ) {
		WP_CLI::error( 'Сохранённые соответствия страниц имеют неверный формат.' );
	}
	$role_options = array( 'front' => 'page_on_front', 'privacy' => 'wp_page_for_privacy_policy', 'posts' => 'page_for_posts' );
	$templates    = wp_get_theme()->get_page_templates();
	$resolved     = array();
	$roles        = array();
	$paths        = array();
	$existing_ids = array();
	$conflicts    = array();

	// Сначала проверить весь план. При конфликте ни страницы, ни настройки не меняются.
	foreach ( $pages as $key => $page ) {
		if ( ! is_string( $key ) || ! is_array( $page ) || empty( $page['title'] )
			|| ! preg_match( '/^[a-z0-9]+(?:-[a-z0-9]+)*$/', $page['slug'] ?? '' )
			|| ! in_array( $page['status'] ?? '', array( 'draft', 'publish' ), true ) ) {
			$conflicts[] = "Некорректное описание страницы: {$key}.";
			continue;
		}
		$parent   = $page['parent'] ?? '';
		$role     = $page['role'] ?? '';
		$template = $page['template'] ?? 'default';
		if ( ( $parent && ! isset( $resolved[ $parent ] ) ) || ( $role && ! isset( $role_options[ $role ] ) )
			|| ( 'default' !== $template && ! isset( $templates[ $template ] ) ) ) {
			$conflicts[] = "Проверьте родителя, роль и шаблон страницы {$key}.";
			continue;
		}
		if ( $role && isset( $roles[ $role ] ) ) {
			$conflicts[] = "Роль {$role} указана несколько раз.";
		}
		$path = ( $parent ? $resolved[ $parent ]['path'] . '/' : '' ) . $page['slug'];
		$id   = (int) ( $saved[ $key ] ?? 0 );
		$assigned = $role ? (int) get_option( $role_options[ $role ], 0 ) : 0;
		if ( $id && $role && $id !== $assigned ) {
			$conflicts[] = "Назначение {$role} изменено вручную. Сохранено; проверьте страницу {$key}.";
		}
		$id = $assigned ?: $id;
		$post = $id ? get_post( $id ) : get_page_by_path( $path, OBJECT, 'page' );
		if ( ( $id && ! $post ) || ( $post && ( 'page' !== $post->post_type || in_array( $post->post_status, array( 'trash', 'auto-draft' ), true ) ) ) ) {
			$conflicts[] = "Страница {$key} отсутствует или недоступна; автоматическое восстановление отключено.";
			continue;
		}
		if ( $post ) {
			$id   = (int) $post->ID;
			$path = get_page_uri( $id );
			foreach ( $role_options as $other_role => $other_option ) {
				if ( $role && $other_role !== $role && $id === (int) get_option( $other_option, 0 ) ) {
					$conflicts[] = "Страница {$key} уже назначена для роли {$other_role}.";
				}
			}
			if ( isset( $existing_ids[ $id ] ) ) {
				$conflicts[] = "Страницы {$key} и {$existing_ids[ $id ]} указывают на одну запись.";
			}
			$existing_ids[ $id ] = $key;
		}
		if ( isset( $paths[ $path ] ) ) {
			$conflicts[] = "Адрес {$path} указан несколько раз.";
		}
		$paths[ $path ] = $key;
		$resolved[ $key ] = array( 'id' => $id, 'path' => $path, 'page' => $page, 'status' => $post ? $post->post_status : $page['status'] );
		if ( $role ) {
			$roles[ $role ] = $key;
		}
	}
	if ( isset( $roles['posts'] ) && ! isset( $roles['front'] ) && 'page' !== get_option( 'show_on_front' ) ) {
		$conflicts[] = 'Для отдельной страницы блога сначала задайте статическую главную.';
	}

	$locations  = get_nav_menu_locations();
	$registered = get_registered_nav_menus();
	$menu_plan  = array();
	$menu_names = array();
	foreach ( $menus as $location => $menu ) {
		if ( ! is_array( $menu ) || ! isset( $registered[ $location ] ) || empty( $menu['name'] )
			|| ! is_array( $menu['items'] ?? null ) || ! $menu['items'] ) {
			$conflicts[] = "Проверьте область, название и пункты меню {$location}.";
			continue;
		}
		if ( isset( $menu_names[ $menu['name'] ] ) ) {
			$conflicts[] = "Название меню {$menu['name']} повторяется в плане.";
		}
		$menu_names[ $menu['name'] ] = true;
		$existing = ! empty( $locations[ $location ] ) ? wp_get_nav_menu_object( $locations[ $location ] ) : wp_get_nav_menu_object( $menu['name'] );
		if ( ! empty( $locations[ $location ] ) && ! $existing ) {
			$conflicts[] = "Назначенное меню {$location} недоступно; исправьте назначение вручную.";
		}
		if ( ! $existing ) {
			foreach ( $menu['items'] as $item ) {
				$page_key = $item['page'] ?? '';
				if ( ! isset( $resolved[ $page_key ] ) || 'publish' !== $resolved[ $page_key ]['status']
					|| ( isset( $item['anchor'] ) && ! preg_match( '/^[a-zA-Z][a-zA-Z0-9_-]*$/', $item['anchor'] ) ) ) {
					$conflicts[] = "Пункт меню {$location} должен ссылаться на опубликованную страницу плана и корректный якорь.";
				}
			}
		}
		$menu_plan[ $location ] = array( 'existing' => $existing, 'menu' => $menu );
	}

	WP_CLI::log( 'Сайт: ' . home_url( '/' ) . '; режим: ' . $mode );
	foreach ( $resolved as $key => $entry ) {
		WP_CLI::log( ( $entry['id'] ? 'Сохранить существующую: ' : 'Создать: ' ) . $key . ' /' . $entry['path'] . ' [' . $entry['status'] . ']' );
		$role = $entry['page']['role'] ?? '';
		if ( $role ) {
			WP_CLI::log( ( get_option( $role_options[ $role ] ) ? 'Сохранить назначение: ' : 'Назначить: ' ) . $role );
		}
	}
	foreach ( $menu_plan as $location => $entry ) {
		WP_CLI::log( ( $entry['existing'] ? 'Сохранить существующее меню: ' : 'Создать меню: ' ) . $location );
	}
	foreach ( $conflicts as $conflict ) {
		WP_CLI::warning( $conflict );
	}
	if ( $conflicts ) {
		WP_CLI::error( 'Есть конфликты. Изменения не применены.' );
	}
	if ( 'preview' === $mode ) {
		WP_CLI::success( 'Предпросмотр завершён; база данных не изменялась этим скриптом.' );
		return;
	}

	foreach ( $resolved as $key => &$entry ) {
		$page = $entry['page'];
		if ( ! $entry['id'] ) {
			$id = wp_insert_post( array(
				'post_type'     => 'page',
				'post_title'    => $page['title'],
				'post_name'     => $page['slug'],
				'post_status'   => $page['status'],
				'post_content'  => $page['content'] ?? '',
				'post_parent'   => empty( $page['parent'] ) ? 0 : $resolved[ $page['parent'] ]['id'],
				'page_template' => $page['template'] ?? 'default',
			), true );
			if ( is_wp_error( $id ) || ! $id ) {
				WP_CLI::error( 'Не удалось создать ' . $key . ': ' . ( is_wp_error( $id ) ? $id->get_error_message() : 'ошибка записи' ) );
			}
			$entry['id'] = (int) $id;
		}
		// Сохраняем ID, чтобы переименование страницы не создало дубль при повторном запуске.
		$saved[ $key ] = $entry['id'];
		update_option( $option_name, $saved );
	}
	unset( $entry );
	$had_front = (int) get_option( 'page_on_front', 0 );
	foreach ( $roles as $role => $key ) {
		if ( ! get_option( $role_options[ $role ] ) ) {
			update_option( $role_options[ $role ], $resolved[ $key ]['id'] );
		}
	}
	if ( isset( $roles['front'] ) && ! $had_front ) {
		update_option( 'show_on_front', 'page' );
	}

	foreach ( $menu_plan as $location => $entry ) {
		if ( ! empty( $locations[ $location ] ) ) {
			continue;
		}
		$menu_id = $entry['existing'] ? (int) $entry['existing']->term_id : wp_create_nav_menu( $entry['menu']['name'] );
		if ( is_wp_error( $menu_id ) ) {
			WP_CLI::error( $menu_id->get_error_message() );
		}
		if ( ! $entry['existing'] ) {
			foreach ( $entry['menu']['items'] as $position => $item ) {
				$id   = $resolved[ $item['page'] ]['id'];
				$data = array( 'menu-item-status' => 'publish', 'menu-item-position' => $position + 1 );
				if ( isset( $item['label'] ) ) {
					$data['menu-item-title'] = $item['label'];
				}
				if ( isset( $item['anchor'] ) ) {
					$data['menu-item-type']  = 'custom';
					$data['menu-item-title'] = $item['label'] ?? get_the_title( $id );
					$data['menu-item-url']   = get_permalink( $id ) . '#' . $item['anchor'];
				} else {
					$data['menu-item-type']      = 'post_type';
					$data['menu-item-object']    = 'page';
					$data['menu-item-object-id'] = $id;
				}
				$item_id = wp_update_nav_menu_item( $menu_id, 0, $data );
				if ( is_wp_error( $item_id ) || ! $item_id ) {
					wp_delete_nav_menu( $menu_id );
					WP_CLI::error( 'Не удалось создать пункты меню. Новое неполное меню удалено; существующие меню сохранены.' );
				}
			}
		}
		$locations[ $location ] = (int) $menu_id;
		set_theme_mod( 'nav_menu_locations', $locations );
	}
	WP_CLI::success( 'Подготовка завершена. Существующие страницы и содержимое меню сохранены.' );
} )( $args ?? array() );
