<?php
// Run against a throwaway local WooCommerce database only. No network traffic.
if ( 'cli' !== PHP_SAPI || ! isset( $argv[1] ) ) {
	exit( 1 );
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
$health = plus_call( '/health' );
plus_expect( $health['stockReady'] && $health['authorSource'] && $health['brandSource'], 'health' );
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
	if ( 'categories' === $route ) {
		$child = plus_call( $path, plus_command( array_merge( $data, array( 'name' => 'Sub ' . $unique, 'parent' => $result['id'] ) ) ) );
		plus_call( $path, plus_command( array_merge( $data, $updated, array( 'parent' => $child['id'] ) ) ), 422 );
	}
}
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
