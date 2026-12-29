<?php
defined( 'ABSPATH' ) || exit;

trait CodzHub_Media {
	private static $uploaded = array();

	/** Exclude order/customer attachments and never return local filesystem paths. */
	private static function image( int $id ): ?array {
		$post = $id ? get_post( $id ) : null;
		if ( ! $post || 'attachment' !== $post->post_type || 'inherit' !== $post->post_status
			|| ! in_array( $post->post_mime_type, self::MIME, true ) || $post->post_password
			|| ( $post->post_parent && ! in_array( get_post_type( $post->post_parent ), array( 'product', 'product_variation' ), true ) ) ) {
			return null;
		}
		$url = wp_get_attachment_url( $id );
		if ( ! $url ) {
			return null;
		}
		return self::versioned( array(
			'id' => $id, 'url' => $url, 'alt' => (string) get_post_meta( $id, '_wp_attachment_image_alt', true ),
			'title' => $post->post_title, 'thumbnail' => wp_get_attachment_image_url( $id, 'thumbnail' ) ?: $url,
		) );
	}

	private static function media( string $search, int $page, int $size ): array {
		global $wpdb;
		$filter = static function ( $where, $query ) use ( $wpdb ) {
			if ( ! $query->get( 'codzhub_media' ) ) {
				return $where;
			}
			return $where . " AND ({$wpdb->posts}.post_parent=0 OR EXISTS (
				SELECT 1 FROM {$wpdb->posts} parent WHERE parent.ID={$wpdb->posts}.post_parent
					AND parent.post_type IN ('product','product_variation')))";
		};
		add_filter( 'posts_where', $filter, 10, 2 );
		try {
			$query = new WP_Query( array(
				'codzhub_media' => true, 'post_type' => 'attachment', 'post_status' => 'inherit',
				'post_mime_type' => array_values( self::MIME ), 'has_password' => false, 's' => $search,
				'posts_per_page' => $size, 'paged' => $page, 'orderby' => 'ID', 'order' => 'DESC',
			) );
		} finally {
			remove_filter( 'posts_where', $filter, 10 );
		}
		$items = array();
		foreach ( $query->posts as $post ) {
			$image = self::image( $post->ID );
			if ( $image ) {
				$items[] = $image;
			}
		}
		return self::page( $items, $query->found_posts, $page, $size );
	}

	private static function check_image_usage( int $id, string $file ): void {
		global $wpdb;
		$identity = array( get_option( 'site_icon' ), get_option( 'site_logo' ), get_theme_mod( 'custom_logo' ),
			get_option( 'woocommerce_placeholder_image' ), get_option( 'woocommerce_email_header_image' ),
			get_theme_mod( 'header_image' ), get_theme_mod( 'background_image' ) );
		$name = wp_basename( $file );
		foreach ( $identity as $value ) {
			self::check( $id !== (int) $value && $name !== wp_basename( (string) $value ), 'MEDIA_IN_USE', 409 );
		}
		self::check_menu_links( $id, 'attachment', 'MEDIA_IN_USE' );
		// Include variations, drafts, non-product covers and duplicate attachment records.
		self::require_no_rows( $wpdb->prepare( "SELECT 1 FROM {$wpdb->postmeta} WHERE
			(meta_key='_thumbnail_id' AND meta_value=%s) OR
			(meta_key='_product_image_gallery' AND FIND_IN_SET(%s,REPLACE(meta_value,' ',''))) OR
			(meta_key='_wp_attached_file' AND meta_value=%s AND post_id<>%d) LIMIT 1",
			(string) $id, (string) $id, $file, $id ), 'MEDIA_IN_USE' );
		self::require_no_rows( $wpdb->prepare( "SELECT 1 FROM {$wpdb->termmeta}
			WHERE meta_key IN ('thumbnail_id','_thumbnail_id') AND meta_value=%s LIMIT 1", (string) $id ), 'MEDIA_IN_USE' );

		// Match image URLs (including resized copies), block attributes, classic
		// galleries and attachment classes without treating e.g. ID 12 as 123.
		$stem = preg_replace( '/-(scaled|rotated)$/', '', pathinfo( $name, PATHINFO_FILENAME ) );
		$stems = array_unique( array( $stem, rawurlencode( $stem ) ) );
		$filename = "(^|[/[:space:]\"'=])(" . implode( '|', array_map( 'preg_quote', $stems ) )
			. ')(-(scaled|rotated))?(-[0-9]+x[0-9]+)?[.](jpe?g|png|webp)';
		$gallery = "ids\"?[[:space:]]*[=:][[:space:]]*[\"'\\[]([0-9]+,[[:space:]]*)*";
		$block = '"(id|mediaId|imageId)"[[:space:]]*:[[:space:]]*"?';
		$pattern = $filename . '|(wp-image-|attachment[_-]|attachment_id=|' . $block . '|' . $gallery . ')' . $id . '([^0-9]|$)';
		self::require_no_rows( $wpdb->prepare( "SELECT 1 FROM {$wpdb->posts}
			WHERE ID<>%d AND post_type<>'revision' AND (post_content REGEXP %s OR post_excerpt REGEXP %s) LIMIT 1",
			$id, $pattern, $pattern ), 'MEDIA_IN_USE' );
		self::require_no_rows( $wpdb->prepare( "SELECT 1 FROM {$wpdb->term_taxonomy}
			WHERE description REGEXP %s LIMIT 1", $pattern ), 'MEDIA_IN_USE' );
	}

	private static function delete_image( int $id, array $data, array &$files ): void {
		global $wpdb;
		self::check( self::sql( $wpdb->prepare( "SELECT ID FROM {$wpdb->posts}
			WHERE ID=%d AND post_type='attachment' FOR UPDATE", $id ) ), 'MEDIA_NOT_FOUND', 404 );
		clean_post_cache( $id );
		$image = self::image( $id );
		self::check( $image && wp_attachment_is_image( $id ), 'MEDIA_NOT_FOUND', 404 );
		self::unchanged( $data, $image );
		$file = get_post_meta( $id, '_wp_attached_file', true );
		self::check( is_string( $file ) && wp_check_filetype( $file, self::MIME )['type'] === get_post_mime_type( $id ), 'UNSUPPORTED_MEDIA', 409 );
		self::check_image_usage( $id, $file );

		// A database rollback cannot restore files. Capture WordPress's original
		// and generated paths and let the transaction owner unlink after COMMIT.
		$defer = static function ( $path ) use ( &$files ) {
			$files[] = $path;
			return '';
		};
		add_filter( 'wp_delete_file', $defer, PHP_INT_MIN );
		try {
			self::check( wp_delete_attachment( $id, true ) instanceof WP_Post, 'DELETE_REJECTED', 409 );
		} finally {
			remove_filter( 'wp_delete_file', $defer, PHP_INT_MIN );
		}
		self::require_no_rows( $wpdb->prepare( "SELECT 1 FROM {$wpdb->posts} WHERE ID=%d", $id ), 'DELETE_REJECTED' );
	}

	private static function save_media( array $data ): array {
		$alt = sanitize_text_field( self::text( $data['alt'] ?? '', 500 ) );
		if ( isset( $data['id'] ) ) {
			self::fields( $data, array( 'id', 'alt', 'version' ) );
			$id = self::identifier( $data['id'], 1 );
			$image = self::image( $id );
			self::check( $image && isset( $data['alt'] ), 'MEDIA_NOT_FOUND', 404 );
			self::unchanged( $data, $image );
		} else {
			self::fields( $data, array( 'filename', 'base64', 'alt' ) );
			$name = sanitize_file_name( self::text( $data['filename'] ?? '' ) );
			$mime = wp_check_filetype( $name, self::MIME )['type'];
			$encoded = $data['base64'] ?? null;
			self::check( $mime && is_string( $encoded ) && strlen( $encoded ) <= 5592408, 'INVALID_IMAGE' );
			$bytes = base64_decode( $encoded, true );
			self::check( $bytes && strlen( $bytes ) <= min( wp_max_upload_size(), 4194304 ), 'INVALID_IMAGE' );
			$dimensions = @getimagesizefromstring( $bytes );
			self::check( $dimensions && $mime === $dimensions['mime'] && $dimensions[0] && $dimensions[1]
				&& $dimensions[0] <= 8192 && $dimensions[1] <= 8192 && $dimensions[0] * $dimensions[1] <= 20000000, 'INVALID_IMAGE' );

			require_once ABSPATH . 'wp-admin/includes/image.php';
			$upload = wp_upload_bits( $name, null, $bytes );
			self::check( ! $upload['error'], 'UPLOAD_FAILED', 503 );
			$file = $upload['file'];
			self::$uploaded[] = $file;
			$editor = wp_get_image_editor( $file );
			self::check( ! is_wp_error( $editor ), 'IMAGE_DECODE_FAILED' );
			// Re-encode decoded image data to remove extraneous file payloads.
			$normalized = $editor->save( $file, $mime );
			self::check( ! is_wp_error( $normalized ) && $normalized['path'] === $file, 'IMAGE_DECODE_FAILED' );
			$id = wp_insert_attachment( array(
				'post_mime_type' => $mime, 'post_title' => pathinfo( $name, PATHINFO_FILENAME ), 'post_status' => 'inherit',
			), $file, 0, true );
			self::check( ! is_wp_error( $id ) && $id, 'MEDIA_SAVE_FAILED', 503 );
			$metadata = wp_generate_attachment_metadata( $id, $file );
			foreach ( $metadata['sizes'] ?? array() as $size ) {
				self::$uploaded[] = dirname( $file ) . '/' . wp_basename( $size['file'] );
			}
			wp_update_attachment_metadata( $id, $metadata );
		}
		update_post_meta( $id, '_wp_attachment_image_alt', wp_slash( $alt ) );
		$image = self::image( $id );
		self::check( $image && $image['alt'] === $alt, 'MEDIA_SAVE_FAILED', 503 );
		return array( 'id' => $id, 'version' => $image['version'] );
	}
}
