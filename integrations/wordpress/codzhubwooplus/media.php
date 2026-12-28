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
