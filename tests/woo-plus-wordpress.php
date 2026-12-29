<?php
// Run against a throwaway local WooCommerce database only. No network traffic.
if ( 'cli' !== PHP_SAPI || ! isset( $argv[1] ) ) {
	exit( 1 );
}
if ( '--trash-disabled' === ( $argv[2] ?? '' ) ) {
	define( 'EMPTY_TRASH_DAYS', 0 );
}
require $argv[1] . '/wp-load.php';
if ( 'local' !== wp_get_environment_type() || ! defined( 'WP_HTTP_BLOCK_EXTERNAL' ) || ! WP_HTTP_BLOCK_EXTERNAL
	|| '127.0.0.1' !== wp_parse_url( home_url(), PHP_URL_HOST ) || 'plus_lab' !== DB_NAME ) {
	throw new Exception( 'Requires isolated local plus_lab.' );
}
function plus_expect( $condition, string $message ): void {
	if ( ! $condition ) {
		throw new Exception( $message );
	}
}
function plus_call( $route, $payload = null, $status = 200, $token = WOO_OPS_PLUS_TOKEN, $query = array() ) {
	$path = 0 === strpos( $route, '/stock/' ) ? '/woo-ops-inventory/v1' . substr( $route, 6 ) : '/codzhubwooplus/v1' . $route;
	$request = new WP_REST_Request( $payload ? 'POST' : 'GET', $path );
	$request->set_header( 'Authorization', 'Bearer ' . $token );
	$request->set_query_params( $query );
	if ( $payload ) {
		$request->set_header( 'Content-Type', 'application/json' );
		$request->set_body( json_encode( $payload, JSON_THROW_ON_ERROR ) );
	}
	$response = rest_do_request( $request );
	$body = json_decode( json_encode( $response->get_data() ), true );
	plus_expect( $response->get_status() === $status, $route . ' received ' . $response->get_status() . ' ' . ( $body['code'] ?? 'unknown' ) . ' expected ' . $status );
	return $body;
}
function plus_command( array $data ): array {
	return array( 'operationId' => wp_generate_uuid4(), 'data' => $data );
}
function plus_read( $route, $body, $key = 'id' ) {
	return plus_call( $route . '/' . $body[ $key ] );
}
function plus_delete_command( array $target ): array {
	return plus_command( array( 'action' => 'delete', 'id' => $target['id'], 'version' => $target['version'] ) );
}
function plus_reject_delete( string $path, array $target, string $code, int $status = 409 ): void {
	$command = plus_delete_command( $target );
	$error = plus_call( $path, $command, $status );
	plus_expect( $code === $error['code'], $path . ' expected ' . $code . ', got ' . $error['code'] );
	plus_call( '/operations/' . $command['operationId'], null, 404 );
}
function plus_delete_once( string $path, array $command ): void {
	$id = $command['data']['id'];
	$receipt = array( 'id' => $id, 'deleted' => true );
	plus_expect( $receipt === plus_call( $path, $command ), $path . ' delete response' );
	plus_expect( $receipt === plus_call( $path, $command ), $path . ' delete replay' );
	plus_expect( $receipt === plus_call( '/operations/' . $command['operationId'] ), $path . ' delete recovery' );
	plus_call( $path . '/' . $id, null, 404 );
	$command['data']['id']++;
	plus_expect( 'IDEMPOTENCY_CONFLICT' === plus_call( $path, $command, 409 )['code'], $path . ' replay changed target' );
}
$health = plus_call( '/health' );
plus_expect( $health['stockReady'] && $health['authorSource'] && $health['brandSource'], 'health' );
plus_expect( version_compare( $health['version'], '1.0.3', '>=' ), 'catalog delete support' );
plus_call( '/health', null, 401, WOO_OPS_INVENTORY_TOKEN );
plus_call( '/stock/health', null, 401 );
plus_call( '/stock/health', null, 200, WOO_OPS_INVENTORY_TOKEN );
$prior = $wpdb->get_var( "SELECT movement_id FROM {$wpdb->prefix}woo_ops_stock_movements ORDER BY created_at ASC LIMIT 1" );
if ( $prior ) {
	$old_receipt = plus_call( '/stock/movements/' . $prior, null, 200, WOO_OPS_INVENTORY_TOKEN );
	plus_expect( $old_receipt['movementId'] === $prior, 'prior receipt' );
	echo "PASS retained stock receipt\n";
}
if ( class_exists( 'CodzHub_Paymob' ) ) {
	plus_call( '/paymob/status' );
	plus_call( '/paymob/events', array( 'since' => 0 ) );
	plus_call( '/paymob/inquire', array( 'transactionId' => '123' ), 503 );
}
echo 'PASS health, credentials and stock coexistence ', json_encode( $health['warnings'] ), PHP_EOL;

$unique = wp_generate_password( 10, false, false );
$png = imagecreatetruecolor( 60, 60 );
ob_start();
imagepng( $png );
$image = plus_command( array( 'filename' => 'cover.png', 'base64' => base64_encode( ob_get_clean() ), 'alt' => 'A cover' ) );
$receipt = plus_call( '/media', $image );
plus_expect( $receipt === plus_call( '/media', $image ), 'duplicate upload' );
$cover = $receipt['id'];
plus_call( '/media', plus_command( array( 'id' => $cover, 'alt' => 'No version' ) ), 409 );
plus_call( '/media', plus_command( array( 'id' => $cover, 'alt' => 'A new cover', 'version' => $receipt['version'] ) ) );
plus_call( '/media', plus_command( array( 'id' => $cover, 'alt' => 'Another cover', 'version' => $receipt['version'] ) ), 409 );
plus_expect( plus_read( '/media', $receipt )['alt'] === 'A new cover', 'update alt' );
plus_expect( plus_call( '/media' )['total'] >= 1, 'media library' );
plus_call( '/media', plus_command( array( 'filename' => 'cover.jpg', 'base64' => 'YWJjZA==', 'alt' => '' ) ), 422 );
echo "PASS media create, replay, edit and invalid image\n";

$ids = array();
foreach ( array( 'categories', 'authors', 'brands' ) as $route ) {
	$path = '/' . $route;
	$data = array( 'name' => $route . '-' . $unique, 'parent' => 0, 'imageId' => $cover, 'slug' => '', 'description' => 'Description' );
	$result = plus_call( $path, plus_command( $data ) );
	$ids[ $route ] = $result['id'];
	plus_expect( $result['id'] === plus_read( $path, $result )['id'] && plus_call( $path )['total'] > 0, 'list and get term' );
	$updated = plus_call( $path, plus_command( array_merge( $data, $result, array( 'name' => $data['name'] . ' edited' ) ) ) );
	plus_expect( $result['version'] !== $updated['version'], 'term updated' );
	plus_call( $path, plus_command( $data + $result ), 409 );
	plus_reject_delete( $path, $result, 'STALE_VERSION' );
	if ( 'categories' === $route ) {
		$child = plus_call( $path, plus_command( array_merge( $data, array( 'name' => 'Sub ' . $unique, 'parent' => $result['id'] ) ) ) );
		plus_call( $path, plus_command( array_merge( $data, $updated, array( 'parent' => $child['id'] ) ) ), 422 );
		plus_reject_delete( $path, $updated, 'TERM_IN_USE' );
		plus_reject_delete( '/authors', $child, 'TERM_NOT_FOUND', 404 );
		plus_delete_once( $path, plus_delete_command( $child ) );
	}
}
plus_reject_delete( '/categories', plus_call( '/categories/' . get_option( 'default_product_cat' ) ), 'DEFAULT_TERM' );
plus_reject_delete( '/media', plus_read( '/media', $receipt ), 'MEDIA_IN_USE' );
echo "PASS directories, stale versions and cycles\n";

$product = array(
	'name' => 'Book ' . $unique, 'type' => 'simple', 'sku' => 'book-' . $unique, 'description' => '<b>Book</b>',
	'slug' => '', 'status' => 'draft', 'manageStock' => true, 'regularPrice' => '140.50', 'salePrice' => '120.50',
	'featured' => true, 'backorders' => 'no', 'attributes' => array(), 'variations' => array(), 'imageIds' => array( $cover ),
	'categoryIds' => array( $ids['categories'] ), 'authorIds' => array( $ids['authors'] ), 'brandIds' => array( $ids['brands'] ),
);
$command = plus_command( $product );
$result = plus_call( '/products', $command );
plus_expect( $result === plus_call( '/products', $command ) && $result === plus_call( '/operations/' . $command['operationId'] ), 'idempotency' );
$command['data']['name'] = 'Changed';
plus_call( '/products', $command, 409 );
plus_call( '/products', plus_command( $product ), 409 );
$draft = plus_read( '/products', $result );
plus_expect( 'draft' === $draft['status'] && 0 === $draft['stockQuantity'] && $result['version'] === $draft['version'], 'draft state' );
foreach ( $ids as $kind => $id ) {
	plus_expect( $draft[ $kind ][0]['id'] === $id, 'product term ' . $kind );
	plus_reject_delete( '/' . $kind, $draft[ $kind ][0], 'TERM_IN_USE' );
}
$product['status'] = 'publish';
$published = plus_call( '/products', plus_command( $product + $result ) );
plus_expect( 'publish' === plus_read( '/products', $published )['status'], 'publish' );
plus_call( '/products', plus_command( $product + $result ), 409 );
plus_call( '/products', plus_command( $product + $published + array( 'stockQuantity' => 99 ) ), 422 );
plus_call( '/shipping-classes' );
$rows = plus_call( '/products', null, 200, WOO_OPS_PLUS_TOKEN, array( 'search' => $product['sku'], 'categoryId' => $ids['categories'], 'authorId' => $ids['authors'], 'brandId' => $ids['brands'], 'perPage' => 1 ) );
plus_expect( 1 === $rows['total'] && $rows['items'][0]['id'] === $result['id'], 'filtered list' );
plus_expect( $rows['items'][0]['version'] === $published['version'], 'legacy list retains full editor contract' );
$compact = array( 'compact' => '1', 'search' => $product['sku'], 'categoryId' => $ids['categories'], 'authorId' => $ids['authors'], 'brandId' => $ids['brands'], 'perPage' => 1 );
$page = plus_call( '/products', null, 200, WOO_OPS_PLUS_TOKEN, $compact );
plus_expect( 1 === $page['total'] && 1 === $page['pages'] && 1 === count( $page['items'] ), 'compact filters' );
$summary = $page['items'][0];
foreach ( array( 'id', 'name', 'sku', 'status', 'type', 'regularPrice', 'salePrice', 'manageStock', 'stockQuantity', 'stockStatus', 'images' ) as $field ) {
	plus_expect( $summary[ $field ] === $rows['items'][0][ $field ], 'compact field ' . $field );
}
foreach ( $ids as $kind => $id ) {
	plus_expect( array( 'id' => $id, 'name' => $draft[ $kind ][0]['name'] ) === $summary[ $kind ][0], 'compact term ' . $kind );
}
plus_expect( ! array_intersect( array_keys( $summary ), array( 'description', 'shortDescription', 'attributes', 'variations', 'version' ) ), 'compact omits editor data' );
plus_expect( $cover === plus_read( '/mirror', $published )['images'][0]['id'], 'mirror' );
echo "PASS simple product, zero stock, publish, replay, SKU and stale version, filtered list\n";

$movement = array( 'kind' => 'receipt', 'movementId' => wp_generate_uuid4(), 'lines' => array( array( 'productId' => $result['id'], 'quantity' => 5 ) ) );
$stock = plus_call( '/stock/movements', $movement, 200, WOO_OPS_INVENTORY_TOKEN );
plus_expect( 5 === $stock['items'][0]['quantityAfter'] && $stock === plus_call( '/stock/movements', $movement, 200, WOO_OPS_INVENTORY_TOKEN ), 'stock replay' );
$product['name'] .= ' revised';
plus_call( '/products', plus_command( $product + $published ) );
plus_expect( 5 === plus_read( '/products', $published )['stockQuantity'], 'stock after edit' );
echo "PASS receipt and retained stock\n";

$product['type'] = 'variable';
$product['manageStock'] = false;
$product['sku'] .= '-variable';
$product['attributes'][] = array( 'name' => 'Size', 'options' => array( 'Large', 'Small' ), 'variation' => true );
foreach ( array( 'Large', 'Small' ) as $size ) {
	$product['variations'][] = array(
		'id' => 0, 'sku' => $size . $unique, 'regularPrice' => '100', 'salePrice' => '90',
		'manageStock' => true, 'imageId' => $cover, 'attributes' => array( 'Size' => $size ),
	);
}
$result = plus_call( '/products', plus_command( $product ) );
$variable = plus_read( '/products', $result );
plus_expect( count( $variable['variations'] ) === 2 && 2 === count( plus_read( '/mirror', $result )['variations'] ), 'variable children' );
foreach ( $variable['variations'] as $index => $variation ) {
	$product['variations'][ $index ] = array_diff_key( $variation, array( 'image' => true ) ) + array( 'imageId' => $cover );
}
$product['variations'][0]['regularPrice'] = '125';
$product['attributes'][0]['options'][] = 'Medium';
plus_call( '/products', plus_command( $product + $result ) );
$edited = plus_read( '/products', $result );
plus_expect( '125' === $edited['variations'][0]['regularPrice'], 'edited variable' );
plus_expect( in_array( 'Medium', $edited['attributes'][0]['options'], true ), 'edited attribute' );
$overview = plus_call( '/overview' );
plus_expect( $overview['total'] >= 2 && $overview['published'] >= 2 && $overview['recent'], 'overview' );
$compact_overview = plus_call( '/overview', null, 200, WOO_OPS_PLUS_TOKEN, array( 'compact' => 1 ) );
plus_expect( array_column( $overview['recent'], 'id' ) === array_column( $compact_overview['recent'], 'id' ) && ! isset( $compact_overview['recent'][0]['description'] ), 'compact recent' );
$translate = static function ( $terms ) {
	foreach ( $terms as $index => $term ) {
		if ( $term instanceof WP_Term && 'product_type' === $term->taxonomy ) {
			$terms[ $index ] = clone $term;
			$terms[ $index ]->name = 'Translated type';
		}
	}
	return $terms;
};
add_filter( 'wp_get_object_terms', $translate );
$page = plus_call( '/products', null, 200, WOO_OPS_PLUS_TOKEN, $compact );
remove_filter( 'wp_get_object_terms', $translate );
plus_expect( 2 === $page['total'] && 2 === $page['pages'] && 'variable' === $page['items'][0]['type'] && ! isset( $page['items'][0]['variations'] ), 'compact variable first page' );
$next = plus_call( '/products', null, 200, WOO_OPS_PLUS_TOKEN, $compact + array( 'page' => 2 ) );
plus_expect( 2 === $next['page'] && $summary['id'] === $next['items'][0]['id'] && 5 === $next['items'][0]['stockQuantity'], 'compact second page' );
$empty = plus_call( '/products', null, 200, WOO_OPS_PLUS_TOKEN, $compact + array( 'page' => 3 ) );
plus_expect( array() === $empty['items'] && 2 === $empty['total'], 'compact empty page' );
$child = plus_call( '/products', null, 200, WOO_OPS_PLUS_TOKEN, array( 'compact' => '1', 'search' => $product['variations'][0]['sku'] ) );
plus_expect( 1 === $child['total'] && $result['id'] === $child['items'][0]['id'], 'compact variation SKU search' );
echo "PASS compact listing, directory filters, pagination, variation SKU and overview\n";
echo "PASS variable create, update, mirror and overview\n";

$trash = plus_delete_command( $edited );
plus_call( '/products', $trash, 401, WOO_OPS_INVENTORY_TOKEN );
if ( ! EMPTY_TRASH_DAYS ) {
	plus_reject_delete( '/products', $edited, 'TRASH_DISABLED' );
	plus_expect( 2 === count( plus_read( '/products', $edited )['variations'] ), 'disabled trash preserves product and variations' );
	echo "PASS disabled WordPress Trash prevents permanent product deletion\n";
	exit( 0 );
}
foreach ( array( array( 'force' => true ), array( 'name' => 'Mixed edit' ), array( 'action' => 'remove' ), array( 'id' => 0 ), array( 'id' => '1' ) ) as $override ) {
	plus_call( '/products', plus_command( $override + $trash['data'] ), 422 );
}
plus_call( '/products', plus_command( array( 'action' => 'delete', 'id' => $edited['id'] ) ), 409 );
plus_reject_delete( '/products', $variable, 'STALE_VERSION' );
plus_reject_delete( '/products', array( 'id' => $edited['variations'][0]['id'] ) + $edited, 'PRODUCT_NOT_FOUND', 404 );
plus_reject_delete( '/media', $edited, 'MEDIA_NOT_FOUND', 404 );
$block_child = static function ( $decision, $post ) use ( $edited ) {
	return $post->ID === $edited['variations'][0]['id'] ? false : $decision;
};
add_filter( 'pre_trash_post', $block_child, 10, 2 );
try {
	plus_reject_delete( '/products', $edited, 'DELETE_REJECTED' );
} finally {
	remove_filter( 'pre_trash_post', $block_child );
}
plus_expect( 'publish' === get_post_status( $edited['id'] ), 'parent rollback after child veto' );
plus_delete_once( '/products', $trash );
foreach ( array_merge( array( $edited ), $edited['variations'] ) as $entity ) {
	plus_expect( 'trash' === get_post_status( $entity['id'] ), 'recoverable product or variation' );
}
plus_call( '/mirror/' . $edited['id'], null, 404 );
plus_delete_once( '/products', plus_delete_command( plus_read( '/products', $published ) ) );
plus_expect( 'trash' === get_post_status( $published['id'] ) && 5 === (int) get_post_meta( $published['id'], '_stock', true ), 'recoverable product stock' );
foreach ( $ids as $kind => $id ) {
	$path = '/' . $kind;
	plus_reject_delete( $path, plus_call( $path . '/' . $id ), 'TERM_IN_USE' );
	$unused = plus_call( $path, plus_command( array( 'name' => $kind . ' disposable ' . $unique ) ) );
	plus_delete_once( $path, plus_delete_command( $unused ) );
}
plus_expect( wp_untrash_post( $edited['id'] ), 'WooCommerce restore' );
plus_call( '/products', $trash );
plus_expect( 2 === count( plus_read( '/products', $edited )['variations'] ), 'replay leaves restored product and variations intact' );
echo "PASS strict deletes, trash and restore safeguards, protected and unused directories, receipts\n";

$unused = plus_call( '/media', plus_command( array( 'filename' => 'disposable-' . $unique . '.png' ) + $image['data'] ) );
$picture = plus_read( '/media', $unused );
$picture_id = $picture['id'];
$file = get_attached_file( $picture_id );
$page_id = wp_insert_post( array( 'post_title' => 'Test page ' . $unique, 'post_status' => 'draft', 'post_type' => 'page' ) );
plus_expect( $page_id && is_file( $file ), 'image protection fixtures' );
plus_reject_delete( '/media', $receipt, 'STALE_VERSION' );
wp_update_post( array( 'ID' => $picture_id, 'post_parent' => $page_id ) );
plus_reject_delete( '/media', $picture, 'MEDIA_NOT_FOUND', 404 );
wp_update_post( array( 'ID' => $picture_id, 'post_parent' => 0 ) );
foreach ( array( '_thumbnail_id' => $picture_id, '_product_image_gallery' => $cover . ', ' . $picture_id . ', 12' ) as $key => $value ) {
	update_post_meta( $page_id, $key, $value );
	plus_reject_delete( '/media', $picture, 'MEDIA_IN_USE' );
	delete_post_meta( $page_id, $key );
}
foreach ( array( 'pre_option_site_icon', 'theme_mod_custom_logo', 'pre_option_woocommerce_placeholder_image' ) as $hook ) {
	$use_image = static function () use ( $picture_id ) {
		return $picture_id;
	};
	add_filter( $hook, $use_image );
	try {
		plus_reject_delete( '/media', $picture, 'MEDIA_IN_USE' );
	} finally {
		remove_filter( $hook, $use_image );
	}
}
foreach ( array( '<img src="' . $picture['url'] . '">', '<img class="wp-image-' . $picture_id . '">', '[gallery ids="2,' . $picture_id . '"]', '<!-- wp:image {"id":' . $picture_id . '} /-->' ) as $content ) {
	wp_update_post( array( 'ID' => $page_id, 'post_content' => $content ) );
	plus_reject_delete( '/media', $picture, 'MEDIA_IN_USE' );
}
wp_update_post( array( 'ID' => $page_id, 'post_content' => '<img class="wp-image-' . $picture_id . '0">' ) );
$delete_picture = plus_delete_command( $picture );
$reject_receipt = static function ( $query ) use ( $wpdb ) {
	return 0 === strpos( $query, "INSERT INTO {$wpdb->prefix}codzhub_plus_operations " ) ? '' : $query;
};
add_filter( 'query', $reject_receipt );
try {
	plus_call( '/media', $delete_picture, 503 );
} finally {
	remove_filter( 'query', $reject_receipt );
}
clearstatcache();
plus_expect( is_file( $file ) && $picture === plus_read( '/media', $unused ), 'attachment and file survive failed receipt' );
plus_call( '/operations/' . $delete_picture['operationId'], null, 404 );
plus_delete_once( '/media', $delete_picture );
clearstatcache();
plus_expect( ! is_file( $file ) && ! get_post( $picture_id ), 'unused image file and attachment removed' );
echo "PASS protected media, receipt rollback, permanent image deletion and replay\n";
