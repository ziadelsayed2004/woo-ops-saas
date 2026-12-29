<?php
defined( 'ABSPATH' ) || exit;

trait CodzHub_Directories {
	private static $tax = array( 'categories' => 'product_cat', 'authors' => '', 'brands' => '' );

	public static function directories(): void {
		if ( ! post_type_exists( 'product' ) ) {
			return;
		}
		$registered = get_object_taxonomies( 'product' );
		foreach ( array( 'author', 'brand' ) as $kind ) {
			$setting = 'WOO_OPS_' . strtoupper( $kind ) . '_TAXONOMY';
			$source = '';
			if ( defined( $setting ) ) {
				$source = constant( $setting );
				if ( ! in_array( $source, $registered, true ) || in_array( $source, array( 'product_cat', 'product_type', 'product_visibility', 'product_shipping_class', 'product_tag' ), true ) ) {
					self::$warnings[] = strtoupper( $kind ) . '_MAPPING_INVALID';
					continue;
				}
			} else {
				$matches = array_values( preg_grep( '/(?:^|_)' . $kind . 's?$/i', $registered ) );
				if ( count( $matches ) > 1 ) {
					self::$warnings[] = strtoupper( $kind ) . '_MAPPING_AMBIGUOUS';
					continue;
				}
				if ( $matches ) {
					$source = $matches[0];
				} else {
					$source = 'product_' . $kind;
					if ( taxonomy_exists( $source ) ) {
						self::$warnings[] = strtoupper( $kind ) . '_SOURCE_UNAVAILABLE';
						continue;
					}
					// No storefront rewrite or public write path for an OPS-owned directory.
					register_taxonomy( $source, 'product', array(
						'label' => 'Product ' . $kind . 's',
						'public' => false,
						'rewrite' => false,
						'show_ui' => true,
						'capabilities' => array(
							'manage_terms' => 'manage_product_terms', 'edit_terms' => 'edit_product_terms',
							'delete_terms' => 'delete_product_terms', 'assign_terms' => 'assign_product_terms',
						),
					) );
				}
			}
			if ( in_array( $source, self::$tax, true ) ) {
				self::$warnings[] = 'OVERLAPPING_DIRECTORIES';
				continue;
			}
			self::$tax[ $kind . 's' ] = $source;
		}
	}

	private static function taxonomy( string $kind ): string {
		$taxonomy = self::$tax[ $kind ] ?? '';
		self::check( $taxonomy && taxonomy_exists( $taxonomy ), 'TAXONOMY_UNAVAILABLE', 409 );
		return $taxonomy;
	}

	private static function term( int $id, string $taxonomy ): array {
		$term = get_term( $id, $taxonomy );
		self::check( $term instanceof WP_Term, 'TERM_NOT_FOUND', 404 );
		$values = array(
			'id' => $id, 'name' => $term->name, 'slug' => $term->slug, 'parent' => (int) $term->parent,
			'description' => $term->description, 'image' => self::image( (int) get_term_meta( $id, 'thumbnail_id', true ) ),
		);
		return self::versioned( $values ) + array( 'count' => (int) $term->count );
	}

	private static function terms( string $taxonomy, string $search, int $page, int $size ): array {
		$args = array( 'taxonomy' => $taxonomy, 'hide_empty' => false, 'search' => $search );
		$total = wp_count_terms( $args );
		$terms = get_terms( $args + array(
			'orderby' => 'term_id', 'order' => 'DESC', 'number' => $size, 'offset' => ( $page - 1 ) * $size, 'hierarchical' => false,
		) );
		self::check( ! is_wp_error( $terms ) && ! is_wp_error( $total ), 'TERMS_UNAVAILABLE', 503 );
		$rows = array_map( static function ( $term ) use ( $taxonomy ) {
			return self::term( $term->term_id, $taxonomy );
		}, $terms );
		return self::page( $rows, (int) $total, $page, $size );
	}

	private static function product_terms( int $id, string $kind ): array {
		$tax = self::$tax[ $kind ];
		if ( ! $tax ) {
			return array();
		}
		$terms = get_the_terms( $id, $tax );
		self::check( ! is_wp_error( $terms ), 'TERMS_UNAVAILABLE', 503 );
		$rows = array();
		foreach ( $terms ?: array() as $term ) {
			$rows[] = self::term( $term->term_id, $tax );
		}
		return $rows;
	}

	private static function lock_term( int $id, string $taxonomy ): int {
		global $wpdb;
		$tt = $wpdb->get_var( $wpdb->prepare( "SELECT tt.term_taxonomy_id FROM {$wpdb->terms} t
			JOIN {$wpdb->term_taxonomy} tt ON t.term_id=tt.term_id
			WHERE t.term_id=%d AND tt.taxonomy=%s FOR UPDATE", $id, $taxonomy ) );
		self::check( ! $wpdb->last_error, 'PLUS_STORAGE_UNAVAILABLE', 503 );
		self::check( $tt, 'TERM_NOT_FOUND', 404 );
		clean_term_cache( $id, $taxonomy );
		wp_cache_delete( $id, 'term_meta' );
		return (int) $tt;
	}

	private static function delete_term( int $id, string $taxonomy, array $data ): void {
		global $wpdb;
		$tt = self::lock_term( $id, $taxonomy );
		self::unchanged( $data, self::term( $id, $taxonomy ) );
		self::check( $id !== (int) get_option( 'default_term_' . $taxonomy ), 'DEFAULT_TERM', 409 );
		if ( 'product_cat' === $taxonomy ) {
			self::check( ! in_array( (int) get_option( 'default_product_cat' ), array( $id, $tt ), true ), 'DEFAULT_TERM', 409 );
		}
		// Published counts miss drafts and trashed items. WordPress would silently
		// detach relationships and reparent children during wp_delete_term().
		self::require_no_rows( $wpdb->prepare( "SELECT 1 FROM {$wpdb->term_relationships}
			WHERE term_taxonomy_id=%d LIMIT 1 FOR UPDATE", $tt ), 'TERM_IN_USE' );
		self::require_no_rows( $wpdb->prepare( "SELECT 1 FROM {$wpdb->term_taxonomy}
			WHERE parent=%d AND taxonomy=%s LIMIT 1 FOR UPDATE", $id, $taxonomy ), 'TERM_IN_USE' );
		self::check_menu_links( $id, $taxonomy, 'TERM_IN_USE' );
		self::check( true === wp_delete_term( $id, $taxonomy ), 'DELETE_REJECTED', 409 );
		self::require_no_rows( $wpdb->prepare( "SELECT 1 FROM {$wpdb->term_taxonomy} WHERE term_taxonomy_id=%d", $tt ), 'DELETE_REJECTED' );
	}

	private static function save_term( string $taxonomy, array $data ): array {
		self::fields( $data, array( 'id', 'version', 'name', 'slug', 'description', 'parent', 'imageId' ) );
		$id = self::identifier( $data['id'] ?? 0 );
		$name = sanitize_text_field( self::text( $data['name'] ?? '' ) );
		$parent = self::identifier( $data['parent'] ?? 0 );
		$image = self::identifier( $data['imageId'] ?? 0 );
		self::check( '' !== $name && ( ! $image || self::image( $image ) ) );
		if ( $id ) {
			self::lock_term( $id, $taxonomy );
			$original = self::term( $id, $taxonomy );
			self::unchanged( $data, $original );
			self::check( ! isset( $data['imageId'] ) || $original['image'] || ! get_term_meta( $id, 'thumbnail_id', true ), 'UNSUPPORTED_MEDIA', 409 );
		}
		if ( $parent ) {
			self::check( is_taxonomy_hierarchical( $taxonomy ) && term_exists( $parent, $taxonomy )
				&& $id !== $parent && ! in_array( $id, get_ancestors( $parent, $taxonomy, 'taxonomy' ), true ), 'INVALID_PARENT' );
		}
		$args = array(
			'slug' => sanitize_title( self::text( $data['slug'] ?? '' ) ),
			'parent' => $parent,
			'description' => wp_kses_post( self::text( $data['description'] ?? '', 10000 ) ),
		);
		$existing = get_term_by( 'name', $name, $taxonomy );
		self::check( ! $existing || $existing->term_id === $id || (int) $existing->parent !== $parent, 'DUPLICATE_TERM', 409 );
		if ( $args['slug'] ) {
			$existing = get_term_by( 'slug', $args['slug'], $taxonomy );
			self::check( ! $existing || $existing->term_id === $id, 'DUPLICATE_TERM', 409 );
		}
		$result = $id ? wp_update_term( $id, $taxonomy, wp_slash( $args + array( 'name' => $name ) ) ) : wp_insert_term( wp_slash( $name ), $taxonomy, wp_slash( $args ) );
		self::check( ! is_wp_error( $result ), 'TERM_REJECTED', 409 );
		$id = (int) $result['term_id'];
		if ( $image ) {
			update_term_meta( $id, 'thumbnail_id', $image );
		} elseif ( isset( $data['imageId'] ) ) {
			delete_term_meta( $id, 'thumbnail_id' );
		}
		$term = self::term( $id, $taxonomy );
		self::check( ! isset( $data['imageId'] ) || $image === ( $term['image']['id'] ?? 0 ), 'TERM_IMAGE_FAILED', 503 );
		return array( 'id' => $id, 'version' => $term['version'] );
	}
}
