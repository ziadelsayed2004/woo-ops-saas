<?php
defined( 'ABSPATH' ) || exit;

trait CodzHub_Products {

	private static function load_product( int $id ): WC_Product {
		$item = wc_get_product( $id );
		self::check( $item && 'product' === get_post_type( $id ) && in_array( $item->get_status( 'edit' ), self::STATUS, true ), 'PRODUCT_NOT_FOUND', 404 );
		return $item;
	}

	private static function price_fields( WC_Product $item ): array {
		return array(
			'id' => $item->get_id(),
			'sku' => (string) $item->get_sku( 'edit' ),
			'regularPrice' => (string) $item->get_regular_price( 'edit' ),
			'salePrice' => (string) $item->get_sale_price( 'edit' ),
			'manageStock' => true === $item->get_manage_stock( 'edit' ),
		);
	}

	private static function product( WC_Product $item ): array {
		$id = $item->get_id();
		$from = $item->get_date_on_sale_from( 'edit' );
		$to = $item->get_date_on_sale_to( 'edit' );
		$images = array_merge( array( $item->get_image_id( 'edit' ) ), $item->get_gallery_image_ids( 'edit' ) );
		$attributes = array();
		$global = array();
		foreach ( $item->get_attributes( 'edit' ) as $attribute ) {
			if ( ! $attribute instanceof WC_Product_Attribute || in_array( $attribute->get_name(), self::$tax, true ) ) {
				continue;
			}
			$options = $attribute->get_options();
			$name = $attribute->get_name();
			if ( $attribute->is_taxonomy() ) {
				$global[ $name ] = array();
				foreach ( $options as $option ) {
					$term = get_term( $option, $name );
					if ( $term instanceof WP_Term ) {
						$global[ $name ][ $term->slug ] = $term->name;
					}
				}
				$options = $global[ $name ];
			}
			if ( $options ) {
				$attributes[] = array( 'name' => $name, 'options' => array_values( $options ), 'variation' => $attribute->get_variation() );
			}
		}
		$variations = array();
		if ( $item->is_type( 'variable' ) ) {
			foreach ( $item->get_children() as $child_id ) {
				$child = wc_get_product( $child_id );
				if ( ! $child || ! $child->is_type( 'variation' ) ) {
					continue;
				}
				$selected = $child->get_attributes( 'edit' );
				$choices = array();
				foreach ( $attributes as $attribute ) {
					$name = $attribute['name'];
					$option = $selected[ sanitize_title( $name ) ] ?? '';
					if ( $attribute['variation'] ) {
						$choices[ $name ] = $global[ $name ][ $option ] ?? $option;
					}
				}
				$variations[] = self::price_fields( $child ) + array(
					'attributes' => (object) $choices,
					'image' => self::image( (int) $child->get_image_id( 'edit' ) ),
				);
			}
		}
		$product = self::price_fields( $item ) + array(
			'name' => $item->get_name( 'edit' ), 'slug' => $item->get_slug( 'edit' ), 'type' => $item->get_type(),
			'status' => $item->get_status( 'edit' ), 'description' => $item->get_description( 'edit' ),
			'shortDescription' => $item->get_short_description( 'edit' ),
			'saleFrom' => $from ? $from->date( 'Y-m-d' ) : '', 'saleTo' => $to ? $to->date( 'Y-m-d' ) : '',
			'weight' => (string) $item->get_weight( 'edit' ), 'length' => (string) $item->get_length( 'edit' ),
			'width' => (string) $item->get_width( 'edit' ), 'height' => (string) $item->get_height( 'edit' ),
			'shippingClass' => (string) $item->get_shipping_class(), 'visibility' => $item->get_catalog_visibility( 'edit' ),
			'featured' => (bool) $item->get_featured( 'edit' ), 'backorders' => $item->get_backorders( 'edit' ),
			'stockStatus' => $item->get_stock_status( 'edit' ), 'stockQuantity' => $item->get_stock_quantity( 'edit' ),
			'images' => array_values( array_filter( array_map( array( self::class, 'image' ), array_unique( $images ) ) ) ),
			'categories' => self::product_terms( $id, 'categories' ), 'authors' => self::product_terms( $id, 'authors' ),
			'brands' => self::product_terms( $id, 'brands' ), 'attributes' => $attributes, 'variations' => $variations,
		);
		// Counts and stock change outside this editor and are not written back by it.
		$version = $product;
		unset( $version['stockStatus'], $version['stockQuantity'] );
		foreach ( self::$tax as $kind => $taxonomy ) {
			$version[ $kind ] = array_column( $version[ $kind ], 'id' );
			sort( $version[ $kind ] );
		}
		return $product + array( 'version' => self::versioned( $version )['version'] );
	}

	private static function mirror( WC_Product $item ): array {
		// Project only native v3 catalog fields consumed by OPS. Exclude extension metadata,
		// download URLs and the REST controller's private edit-context fields.
		$common = static function ( WC_Product $product ) {
			$modified = $product->get_date_modified( 'edit' );
			$created = $product->get_date_created( 'edit' );
			return array(
				'id' => $product->get_id(), 'name' => $product->get_name( 'edit' ),
				'status' => $product->get_status( 'edit' ), 'sku' => $product->get_sku( 'edit' ),
				'date_created_gmt' => $created ? gmdate( 'Y-m-d\TH:i:s', $created->getTimestamp() ) : null,
				'date_modified_gmt' => $modified ? gmdate( 'Y-m-d\TH:i:s', $modified->getTimestamp() ) : null,
				'price' => (string) $product->get_price( 'edit' ), 'regular_price' => (string) $product->get_regular_price( 'edit' ),
				'sale_price' => (string) $product->get_sale_price( 'edit' ), 'shipping_class' => $product->get_shipping_class(),
				'tax_status' => $product->get_tax_status(), 'tax_class' => $product->get_tax_class(),
				'virtual' => $product->get_virtual(), 'manage_stock' => $product->get_manage_stock(),
				'stock_quantity' => $product->get_stock_quantity(), 'stock_status' => $product->get_stock_status(),
				'backorders' => $product->get_backorders(), 'shipping_class_id' => $product->get_shipping_class_id(),
				'weight' => $product->get_weight(), 'dimensions' => $product->get_dimensions( false ),
			);
		};
		$base = self::product( $item );
		$image = static function ( $media ) {
			return $media ? array( 'id' => $media['id'], 'src' => $media['url'], 'name' => $media['title'], 'alt' => $media['alt'] ) : null;
		};
		$variations = array();
		foreach ( $base['variations'] as $variant ) {
			$attrs = array();
			foreach ( $variant['attributes'] as $name => $option ) {
				$attrs[] = array( 'name' => $name, 'option' => $option );
			}
			$child = wc_get_product( $variant['id'] );
			$variations[] = $common( $child ) + array(
				'parent_id' => $item->get_id(), 'image' => $image( $variant['image'] ),
				'description' => $child->get_name(), 'attributes' => $attrs,
			);
		}
		$tags = get_the_terms( $item->get_id(), 'product_tag' );
		return $common( $item ) + array(
			'slug' => $base['slug'], 'type' => $base['type'], 'featured' => $base['featured'],
			'catalog_visibility' => $base['visibility'], 'images' => array_map( $image, $base['images'] ),
			'categories' => array_map( static function ( $term ) {
				return array_intersect_key( $term, array_flip( array( 'id', 'name', 'slug' ) ) );
			}, $base['categories'] ),
			'tags' => array_map( static function ( $term ) {
				return array( 'id' => $term->term_id, 'name' => $term->name, 'slug' => $term->slug );
			}, is_array( $tags ) ? $tags : array() ),
			'attributes' => $base['attributes'], 'variations' => $variations,
		);
	}

	/**
	 * Read a bounded page of list fields only. A book can have a large description,
	 * gallery or hundreds of variations. Load the WC editor model only on detail.
	 */
	private static function product_summaries( array $posts ): array {
		global $wpdb;
		if ( ! $posts ) {
			return array();
		}
		$ids = array_map( 'intval', array_column( $posts, 'ID' ) );
		$in = implode( ',', $ids );
		$fields = $wpdb->get_results( "SELECT post_id,meta_key,meta_value FROM {$wpdb->postmeta}
			WHERE post_id IN ($in) AND meta_key IN ('_sku','_regular_price','_sale_price','_manage_stock','_stock','_stock_status','_thumbnail_id')
			ORDER BY meta_id ASC" );
		self::check( ! $wpdb->last_error, 'PRODUCTS_UNAVAILABLE', 503 );
		$meta = array();
		foreach ( $fields as $field ) {
			// Match get_post_meta(..., true) even if a legacy import left duplicate keys.
			$value = (string) $field->meta_value;
			$meta[ $field->post_id ][ $field->meta_key ] ??= is_serialized( $value ) ? '' : $value;
		}

		$directories = array_flip( array_filter( self::$tax, 'taxonomy_exists' ) );
		$terms = wp_get_object_terms( $ids, array_merge( array_keys( $directories ), array( 'product_type' ) ), array(
			'fields' => 'all_with_object_id', 'update_term_meta_cache' => false,
		) );
		self::check( ! is_wp_error( $terms ) && ! $wpdb->last_error, 'TERMS_UNAVAILABLE', 503 );
		$groups = array();
		foreach ( $terms as $term ) {
			if ( ! ( $term instanceof WP_Term ) || empty( $term->object_id ) || $term->term_id <= 0 ) {
				continue;
			}
			if ( 'product_type' === $term->taxonomy ) {
				// The display name can be translated. Keep the stable Woo type slug.
				$groups[ $term->object_id ]['type'] ??= (string) $term->slug;
			} elseif ( isset( $directories[ $term->taxonomy ] ) ) {
				$groups[ $term->object_id ][ $directories[ $term->taxonomy ] ][] = array(
					'id' => (int) $term->term_id, 'name' => (string) $term->name,
				);
			}
		}

		// Keep the same attachment visibility checks as detail, without per-row queries.
		$covers = array();
		foreach ( $meta as $id => $data ) {
			$image_id = filter_var( $data['_thumbnail_id'] ?? '', FILTER_VALIDATE_INT );
			if ( $image_id > 0 && $image_id <= 9007199254740991 ) {
				$covers[ $id ] = $image_id;
			}
		}
		if ( $covers ) {
			$attachments = array_values( array_unique( $covers ) );
			_prime_post_caches( $attachments, false, true );
			$parents = array_filter( array_unique( array_map( 'wp_get_post_parent_id', $attachments ) ) );
			if ( $parents ) {
				_prime_post_caches( $parents, false, false );
			}
		}
		$items = array();
		foreach ( $posts as $post ) {
			$id = (int) $post->ID;
			$data = $meta[ $id ] ?? array();
			$cover = self::image( $covers[ $id ] ?? 0 );
			$items[] = array(
				'id' => $id, 'name' => $post->post_title, 'status' => $post->post_status,
				'type' => $groups[ $id ]['type'] ?? 'simple', 'sku' => $data['_sku'] ?? '',
				'regularPrice' => $data['_regular_price'] ?? '', 'salePrice' => $data['_sale_price'] ?? '',
				'manageStock' => 'yes' === ( $data['_manage_stock'] ?? 'no' ),
				'stockStatus' => $data['_stock_status'] ?? 'instock',
				'stockQuantity' => is_numeric( $data['_stock'] ?? null ) ? wc_stock_amount( $data['_stock'] ) : null,
				'images' => $cover ? array( $cover ) : array(),
				'categories' => $groups[ $id ]['categories'] ?? array(),
				'authors' => $groups[ $id ]['authors'] ?? array(),
				'brands' => $groups[ $id ]['brands'] ?? array(),
			);
		}
		return $items;
	}

	private static function products( array $query, string $search, int $page, int $size, ?int $known_total = null ): array {
		global $wpdb;
		$table = $wpdb->prefix . 'wc_product_meta_lookup';
		$where = "p.post_type='product' AND p.post_status IN ('publish','draft','private','pending')";
		if ( ! empty( $query['status'] ) ) {
			self::check( in_array( $query['status'], self::STATUS, true ) );
			$where .= $wpdb->prepare( ' AND p.post_status=%s', $query['status'] );
		}
		if ( ! empty( $query['stockStatus'] ) ) {
			$where .= $wpdb->prepare( ' AND l.stock_status=%s', self::text( $query['stockStatus'] ) );
		}
		if ( '' !== $search ) {
			$like = '%' . $wpdb->esc_like( $search ) . '%';
			$where .= $wpdb->prepare( " AND (p.post_title LIKE %s OR l.sku LIKE %s OR EXISTS (
				SELECT 1 FROM {$wpdb->posts} v JOIN $table vl ON v.ID=vl.product_id
				WHERE v.post_parent=p.ID AND v.post_type='product_variation' AND v.post_status <> 'trash' AND vl.sku LIKE %s))", $like, $like, $like );
		}
		foreach ( array( 'categoryId' => 'categories', 'authorId' => 'authors', 'brandId' => 'brands' ) as $field => $kind ) {
			if ( ! empty( $query[ $field ] ) ) {
				$where .= $wpdb->prepare( " AND EXISTS (SELECT 1 FROM {$wpdb->term_relationships} r
					JOIN {$wpdb->term_taxonomy} t ON r.term_taxonomy_id=t.term_taxonomy_id
					WHERE r.object_id=p.ID AND t.taxonomy=%s AND t.term_id=%d)", self::taxonomy( $kind ), $query[ $field ] );
			}
		}
		$order = array( 'oldest' => 'p.ID ASC', 'name' => 'p.post_title ASC,p.ID ASC', 'newest' => 'p.ID DESC', 'modified' => 'p.post_modified_gmt DESC,p.ID DESC' );
		$sort = $order[ $query['sort'] ?? 'newest' ] ?? $order['newest'];
		$lookup = '' !== $search || ! empty( $query['stockStatus'] ) ? "LEFT JOIN $table l ON l.product_id=p.ID" : '';
		$from = "FROM {$wpdb->posts} p $lookup WHERE $where";
		$total = $known_total ?? (int) $wpdb->get_var( "SELECT COUNT(*) $from" );
		self::check( ! $wpdb->last_error, 'PRODUCTS_UNAVAILABLE', 503 );
		$limit = $wpdb->prepare( ' LIMIT %d OFFSET %d', $size, ( $page - 1 ) * $size );
		// Older OPS versions still expect the full editor payload.
		if ( in_array( $query['compact'] ?? null, array( 1, '1' ), true ) ) {
			$rows = $wpdb->get_results( "SELECT p.ID,p.post_title,p.post_status $from ORDER BY $sort $limit" );
			self::check( ! $wpdb->last_error, 'PRODUCTS_UNAVAILABLE', 503 );
			return self::page( self::product_summaries( $rows ), $total, $page, $size );
		}
		$ids = $wpdb->get_col( "SELECT p.ID $from ORDER BY $sort $limit" );
		self::check( ! $wpdb->last_error, 'PRODUCTS_UNAVAILABLE', 503 );
		if ( $ids ) {
			_prime_post_caches( $ids, true, true );
		}
		$items = array_map( static function ( $id ) {
			return self::product( self::load_product( $id ) );
		}, $ids );
		return self::page( $items, $total, $page, $size );
	}

	private static function overview( array $query ): array {
		global $wpdb;
		$totals = $wpdb->get_row( "SELECT COUNT(*) total,
			SUM(p.post_status='publish') published,SUM(p.post_status='draft') drafts,
			SUM(l.stock_status='instock') inStock,SUM(l.stock_status='outofstock') outOfStock,
			SUM(l.stock_status='onbackorder') backorders,SUM(l.sku IS NULL OR l.sku='') noSku,
			SUM(l.min_price IS NULL) noPrice,
			SUM(NOT EXISTS (SELECT 1 FROM {$wpdb->postmeta} m WHERE m.post_id=p.ID AND m.meta_key='_thumbnail_id' AND m.meta_value>0)) noImage
			FROM {$wpdb->posts} p LEFT JOIN {$wpdb->prefix}wc_product_meta_lookup l ON l.product_id=p.ID
			WHERE p.post_type='product' AND p.post_status IN ('publish','draft','private','pending')", ARRAY_A );
		self::check( $totals, 'OVERVIEW_UNAVAILABLE', 503 );
		$totals = array_map( 'intval', $totals );
		foreach ( self::$tax as $kind => $taxonomy ) {
			$count = $taxonomy ? wp_count_terms( array( 'taxonomy' => $taxonomy, 'hide_empty' => false ) ) : 0;
			$totals[ $kind ] = is_wp_error( $count ) ? 0 : (int) $count;
		}
		$totals['recent'] = self::products( array( 'sort' => 'modified', 'compact' => $query['compact'] ?? null ), '', 1, 5, $totals['total'] )['items'];
		return $totals;
	}

	private static function decimal( $value ): string {
		self::check( is_string( $value ) && preg_match( '/^(?:[0-9]{1,10}(?:\.[0-9]{1,4})?)?$/D', $value ) );
		return $value;
	}

	private static function units( string $decimal ): string {
		$parts = explode( '.', $decimal, 2 );
		return str_pad( $parts[0], 10, '0', STR_PAD_LEFT ) . str_pad( $parts[1] ?? '', 4, '0' );
	}

	private static function prices( WC_Product $product, array $data, bool $published ): void {
		$price = self::decimal( $data['regularPrice'] ?? '' );
		$sale = self::decimal( $data['salePrice'] ?? '' );
		self::check( ! preg_match( '/\.[0-9]{3,}/', $price . ' ' . $sale ), 'INVALID_PRICE' );
		self::check( ! $published || '' !== $price, 'MISSING_PRICE' );
		self::check( '' === $sale || ( '' !== $price && strcmp( self::units( $sale ), self::units( $price ) ) < 0 ), 'INVALID_SALE' );
		$product->set_regular_price( $price );
		$product->set_sale_price( $sale );
	}

	private static function identify( WC_Product $item, array $data, array &$seen ): void {
		$sku = wc_clean( self::text( $data['sku'] ?? '', 100 ) );
		$managed = $data['manageStock'] ?? null;
		self::check( '' !== $sku && is_bool( $managed ) );
		self::check( ! isset( $seen[ strtolower( $sku ) ] ) && wc_product_has_unique_sku( $item->get_id(), $sku ), 'DUPLICATE_SKU', 409 );
		$seen[ strtolower( $sku ) ] = true;
		$item->set_sku( $sku );
		if ( $item->get_id() ) {
			self::check( ( true === $item->get_manage_stock( 'edit' ) ) === $managed, 'STOCK_OWNER_CHANGE', 409 );
		} else {
			$item->set_manage_stock( $managed );
			if ( $managed ) {
				$item->set_stock_quantity( 0 );
				$item->set_stock_status( 'outofstock' );
			}
		}
	}

	private static function ids( $values ): array {
		self::check( is_array( $values ) && count( $values ) <= 100 );
		foreach ( $values as $id ) {
			self::identifier( $id, 1 );
		}
		self::check( count( $values ) === count( array_unique( $values ) ) );
		return array_values( $values );
	}

	private static function attributes( WC_Product $product, $attributes, array $directories ): array {
		self::check( is_array( $attributes ) && count( $attributes ) <= 40 );
		$old = $product->get_attributes( 'edit' );
		$next = array();
		$used = array();
		$allowed = array();
		foreach ( $attributes as $input ) {
			self::fields( $input, array( 'name', 'options', 'variation' ) );
			$name = wc_clean( self::text( $input['name'] ?? '' ) );
			$slug = sanitize_title( $name );
			$options = $input['options'] ?? null;
			self::check( '' !== $slug && ! isset( $used[ $slug ] ) && is_bool( $input['variation'] ?? null )
				&& ! in_array( $slug, self::$tax, true ) && is_array( $options ) && count( $options ) >= 1 && count( $options ) <= 100 );
			$used[ $slug ] = true;
			$attr = isset( $old[ $slug ] ) ? clone $old[ $slug ] : new WC_Product_Attribute();
			$attr->set_name( $name );
			$attr->set_variation( $input['variation'] );
			$attr->set_position( count( $next ) );
			if ( ! isset( $old[ $slug ] ) ) {
				$attr->set_visible( true );
			}
			$values = array();
			$map = array();
			foreach ( $options as $option ) {
				$option = wc_clean( self::text( $option ) );
				self::check( '' !== $option && false === strpos( $option, '|' ) && ! isset( $map[ $option ] ) );
				if ( $attr->is_taxonomy() ) {
					$term = get_term_by( 'name', $option, $name );
					self::check( $term, 'ATTRIBUTE_TERM_MISSING' );
					$values[] = $term->term_id;
					$map[ $option ] = $term->slug;
				} else {
					$values[] = $option;
					$map[ $option ] = $option;
				}
			}
			$attr->set_options( $values );
			$next[] = $attr;
			if ( $input['variation'] ) {
				$allowed[ $name ] = $map;
			}
		}
		foreach ( $directories as $taxonomy => $ids ) {
			if ( 0 !== strpos( $taxonomy, 'pa_' ) ) {
				continue;
			}
			$attr = isset( $old[ $taxonomy ] ) ? clone $old[ $taxonomy ] : new WC_Product_Attribute();
			self::check( ! $attr->get_variation(), 'DIRECTORY_USED_FOR_VARIATIONS', 409 );
			if ( ! $ids ) {
				continue;
			}
			$attr->set_id( wc_attribute_taxonomy_id_by_name( $taxonomy ) );
			$attr->set_name( $taxonomy );
			$attr->set_options( $ids );
			$attr->set_position( count( $next ) );
			$attr->set_visible( true );
			$next[] = $attr;
		}
		$product->set_attributes( $next );
		return $allowed;
	}

	private static function prepare_variations( WC_Product $product, $rows, array $allowed, array &$seen, bool $published ): array {
		self::check( is_array( $rows ) && count( $rows ) <= 100 );
		if ( ! $product->is_type( 'variable' ) ) {
			self::check( ! $rows && ! $allowed );
			return array();
		}
		self::check( ! $published || $rows, 'MISSING_VARIATIONS' );
		$existing = $product->get_id() ? array_flip( $product->get_children() ) : array();
		$children = array();
		$choices = array();
		foreach ( $rows as $row ) {
			self::fields( $row, array( 'id', 'sku', 'regularPrice', 'salePrice', 'imageId', 'attributes', 'manageStock' ) );
			$id = self::identifier( $row['id'] ?? 0 );
			self::check( ! $id || isset( $existing[ $id ] ), 'INVALID_VARIATION' );
			unset( $existing[ $id ] );
			$child = $id ? wc_get_product( $id ) : new WC_Product_Variation();
			self::check( $child instanceof WC_Product_Variation && ( ! $id || $child->get_parent_id() === $product->get_id() ) );
			self::identify( $child, $row, $seen );
			self::prices( $child, $row, $published );
			$image = self::identifier( $row['imageId'] ?? 0 );
			self::check( ! $image || self::image( $image ), 'INVALID_IMAGE' );
			self::check( ! $id || ! $child->get_image_id( 'edit' ) || self::image( $child->get_image_id( 'edit' ) ), 'UNSUPPORTED_MEDIA', 409 );
			$child->set_image_id( $image );
			$attrs = $row['attributes'] ?? null;
			self::check( $allowed && is_array( $attrs ) && count( $attrs ) === count( $allowed ) );
			$selection = array();
			foreach ( $allowed as $name => $map ) {
				$selected = self::text( $attrs[ $name ] ?? '' );
				self::check( isset( $map[ $selected ] ), 'INVALID_VARIATION' );
				$selection[ sanitize_title( $name ) ] = $map[ $selected ];
			}
			$key = json_encode( $selection, JSON_THROW_ON_ERROR );
			self::check( ! isset( $choices[ $key ] ), 'DUPLICATE_VARIATION', 409 );
			$choices[ $key ] = true;
			$child->set_attributes( $selection );
			$children[] = $child;
		}
		self::check( ! $existing, 'CANNOT_REMOVE_VARIATIONS', 409 );
		return $children;
	}

	private static function lock_product( int $id ): array {
		global $wpdb;
		$locked = $wpdb->get_col( $wpdb->prepare( "SELECT ID FROM {$wpdb->posts} WHERE ID=%d OR (post_parent=%d AND post_type='product_variation') ORDER BY ID FOR UPDATE", $id, $id ) );
		self::check( ! $wpdb->last_error, 'PLUS_STORAGE_UNAVAILABLE', 503 );
		self::check( $locked, 'PRODUCT_NOT_FOUND', 404 );
		foreach ( $locked as $locked_id ) {
			clean_post_cache( $locked_id );
			WC_Cache_Helper::invalidate_cache_group( 'product_' . $locked_id );
		}
		return array_map( 'intval', $locked );
	}

	private static function trash_product( int $id, array $data ): void {
		global $wpdb;
		$locked = self::lock_product( $id );
		$item = self::load_product( $id );
		self::check( $item->is_type( array( 'simple', 'variable' ) ), 'UNSUPPORTED_PRODUCT_TYPE' );
		self::unchanged( $data, self::product( $item ) );
		// WordPress permanently deletes posts when its trash retention is zero.
		self::check( defined( 'EMPTY_TRASH_DAYS' ) && (int) EMPTY_TRASH_DAYS > 0, 'TRASH_DISABLED', 409 );
		self::$touched = $locked;
		self::check( true === $item->delete( false ), 'DELETE_REJECTED', 409 );
		// WooCommerce may report success even if a trash filter vetoes a child.
		$ids = implode( ',', $locked );
		$trashed = $wpdb->get_var( "SELECT COUNT(*) FROM {$wpdb->posts} WHERE ID IN ($ids) AND post_status='trash'" );
		self::check( ! $wpdb->last_error, 'PLUS_STORAGE_UNAVAILABLE', 503 );
		self::check( (int) $trashed === count( $locked ), 'DELETE_REJECTED', 409 );
	}

	private static function save_product( array $data ): array {
		self::fields( $data, array(
			'id', 'version', 'name', 'sku', 'slug', 'type', 'status', 'description', 'shortDescription', 'regularPrice',
			'salePrice', 'saleFrom', 'saleTo', 'weight', 'length', 'width', 'height', 'shippingClass', 'visibility',
			'featured', 'manageStock', 'backorders', 'imageIds', 'categoryIds', 'authorIds', 'brandIds', 'attributes', 'variations',
		) );
		$id = self::identifier( $data['id'] ?? 0 );
		$type = $data['type'] ?? '';
		$status = $data['status'] ?? 'draft';
		$published = 'publish' === $status;
		self::check( in_array( $type, array( 'simple', 'variable' ), true ) && in_array( $status, self::STATUS, true ) );
		if ( $id ) {
			self::lock_product( $id );
			$item = self::load_product( $id );
			self::check( $type === $item->get_type(), 'UNSUPPORTED_PRODUCT_TYPE' );
			self::unchanged( $data, self::product( $item ) );
			// Do not silently detach media outside the catalog library during an edit.
			$existing = array_merge( array( $item->get_image_id( 'edit' ) ), $item->get_gallery_image_ids( 'edit' ) );
			foreach ( array_filter( $existing ) as $image_id ) {
				self::check( self::image( (int) $image_id ), 'UNSUPPORTED_MEDIA', 409 );
			}
		} else {
			$item = 'variable' === $type ? new WC_Product_Variable() : new WC_Product_Simple();
		}
		$name = sanitize_text_field( self::text( $data['name'] ?? '' ) );
		self::check( '' !== $name && is_bool( $data['featured'] ?? null ) );
		$seen = array();
		self::identify( $item, $data, $seen );
		$item->set_name( $name );
		$item->set_status( $status );
		$item->set_slug( sanitize_title( self::text( $data['slug'] ?? '' ) ) );
		$item->set_description( wp_kses_post( self::text( $data['description'] ?? '', 100000 ) ) );
		$item->set_short_description( wp_kses_post( self::text( $data['shortDescription'] ?? '', 24000 ) ) );
		$item->set_featured( $data['featured'] );
		$item->set_catalog_visibility( $data['visibility'] ?? 'visible' );
		$orders = $data['backorders'] ?? 'no';
		self::check( in_array( $orders, array( 'yes', 'no', 'notify' ), true ) );
		$item->set_backorders( $orders );
		if ( 'simple' === $type ) {
			self::prices( $item, $data, $published );
			$from = self::text( $data['saleFrom'] ?? '' );
			$to = self::text( $data['saleTo'] ?? '' );
			foreach ( array( $from, $to ) as $date ) {
				self::check( ! $date || ( preg_match( '/^(\d{4})-(\d{2})-(\d{2})$/D', $date, $parts ) && checkdate( (int) $parts[2], (int) $parts[3], (int) $parts[1] ) ) );
			}
			self::check( ! $from || ! $to || $to >= $from, 'INVALID_SALE' );
			$item->set_date_on_sale_from( $from ? $from . ' 00:00:00' : null );
			$item->set_date_on_sale_to( $to ? $to . ' 23:59:59' : null );
		}
		foreach ( array( 'length', 'width', 'height', 'weight' ) as $dimension ) {
			$item->{ 'set_' . $dimension }( self::decimal( $data[ $dimension ] ?? '' ) );
		}
		$class = self::text( $data['shippingClass'] ?? '' );
		$shipping = '' === $class ? null : get_term_by( 'slug', $class, 'product_shipping_class' );
		self::check( '' === $class || $shipping, 'INVALID_SHIPPING_CLASS' );
		$item->set_shipping_class_id( $shipping ? $shipping->term_id : 0 );

		$images = self::ids( $data['imageIds'] ?? null );
		foreach ( $images as $image_id ) {
			self::check( self::image( $image_id ), 'INVALID_IMAGE' );
		}
		$item->set_image_id( array_shift( $images ) ?: 0 );
		$item->set_gallery_image_ids( $images );
		$directories = array();
		foreach ( array( 'categoryIds' => 'categories', 'authorIds' => 'authors', 'brandIds' => 'brands' ) as $field => $kind ) {
			$ids = self::ids( $data[ $field ] ?? null );
			if ( ! $ids && ! self::$tax[ $kind ] ) {
				continue;
			}
			$taxonomy = self::taxonomy( $kind );
			foreach ( $ids as $term_id ) {
				self::check( term_exists( $term_id, $taxonomy ), 'INVALID_TERM' );
			}
			if ( 'categories' === $kind ) {
				$item->set_category_ids( $ids );
			} else {
				$directories[ $taxonomy ] = $ids;
			}
		}
		$allowed = self::attributes( $item, $data['attributes'] ?? null, $directories );
		$children = self::prepare_variations( $item, $data['variations'] ?? null, $allowed, $seen, $published );
		$id = $item->save();
		self::check( $id, 'PRODUCT_SAVE_FAILED', 503 );
		self::$touched[] = $id;
		foreach ( $directories as $taxonomy => $ids ) {
			$result = wp_set_object_terms( $id, $ids, $taxonomy );
			self::check( ! is_wp_error( $result ), 'TERM_ASSIGNMENT_FAILED', 503 );
		}
		foreach ( $children as $child ) {
			$child->set_parent_id( $id );
			$child_id = $child->save();
			self::check( $child_id, 'VARIATION_SAVE_FAILED', 503 );
			self::$touched[] = $child_id;
		}
		if ( $children ) {
			WC_Product_Variable::sync( $id );
		}
		$saved = self::product( self::load_product( $id ) );
		self::check( $saved['sku'] === $item->get_sku( 'edit' ) && $saved['status'] === $status && count( $saved['variations'] ) === count( $children ), 'PRODUCT_SAVE_FAILED', 503 );
		return array( 'id' => $id, 'version' => $saved['version'] );
	}
}
