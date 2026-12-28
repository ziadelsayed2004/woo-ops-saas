<?php
// Offline pairing contract. No network, WordPress, existing keys or database required.
if ( 'cli' !== PHP_SAPI ) {
	exit( 1 );
}
define( 'ABSPATH', __DIR__ . '/' );
define( 'WOO_OPS_INVENTORY_TOKEN', bin2hex( random_bytes( 32 ) ) );
$permissions = array( 'manage_options', 'manage_woocommerce' );
$https = true;
$stored = array();
$writes = 0;
function expect_pairing( $result, string $label ) {
	if ( ! $result ) {
		throw new RuntimeException( $label );
	}
}
function current_user_can( $capability ) {
	return in_array( $capability, $GLOBALS['permissions'], true );
}
function is_ssl() {
	return $GLOBALS['https'];
}
function nocache_headers() {
	$GLOBALS['private'] = true;
}
function wp_die( $reason, $title, $code ) {
	throw new RuntimeException( 'rejected', $code );
}
function get_option( $option, $default ) {
	return $GLOBALS['stored'][ $option ] ?? $default;
}
function update_option( $option, $value, $autoload ) {
	expect_pairing( false === $autoload, 'Do not autoload key data' );
	$GLOBALS['stored'][ $option ] = $value;
	$GLOBALS['writes']++;
	return true;
}
function check_admin_referer( $action ) {
	if ( ( $_POST['_wpnonce'] ?? '' ) !== hash( 'sha256', $action ) ) {
		wp_die( 'stale nonce', '', 403 );
	}
}
function wp_nonce_field( $action ) {
	$GLOBALS['nonce'] = hash( 'sha256', $action );
}
function is_rtl() {
	return true;
}
function admin_url( $path ) {
	return home_url() . '/wp-admin/' . $path;
}
function home_url() {
	return 'https://store.example.test/shop';
}
function esc_url( $s ) {
	return htmlspecialchars( $s );
}
function esc_attr( $s ) {
	return htmlspecialchars( $s );
}
function esc_html( $s ) {
	return htmlspecialchars( $s );
}
function submit_button( $s ) {
	echo esc_html( $s );
}
function pairing_page() {
	ob_start();
	CodzHub_Plus_Pairing::render();
	return ob_get_clean();
}
function expect_denied() {
	$writes = $GLOBALS['writes'];
	try {
		CodzHub_Plus_Pairing::load();
	} catch ( RuntimeException $error ) {
		expect_pairing( 403 === $error->getCode() && $writes === $GLOBALS['writes'], 'Reject request before modifying state' );
		return;
	}
	throw new RuntimeException( 'Request not rejected' );
}
function issue() {
	CodzHub_Plus_Pairing::load();
	expect_pairing( preg_match( '/id="codzhub-plus-key" value="([a-f0-9]{64})"/', pairing_page(), $matches ), 'New key shown only on issue' );
	$token = $matches[1];
	expect_pairing( CodzHub_Plus_Pairing::accepts( 'Bearer ' . $token ), 'REST authentication' );
	expect_pairing( array_values( $GLOBALS['stored'] ) === array( hash( 'sha256', $token ) ), 'Store only digest' );
	expect_pairing( false === strpos( pairing_page(), $token ), 'Do not redisplay existing key' );
	return $token;
}
require __DIR__ . '/../integrations/wordpress/codzhubwooplus/pairing.php';
$_SERVER['REQUEST_METHOD'] = 'GET';
CodzHub_Plus_Pairing::load();
expect_pairing( $private && 0 === $writes, 'Private GET without mutations' );
expect_pairing( false !== strpos( pairing_page(), home_url() ), 'Show matching store' );
expect_pairing( ! CodzHub_Plus_Pairing::accepts( 'Bearer ' . WOO_OPS_INVENTORY_TOKEN ), 'Stock key rejected' );
$_SERVER['REQUEST_METHOD'] = 'POST';
$_POST = array( 'codzhub_plus_action' => 'issue' );
expect_denied();
$_POST['_wpnonce'] = $nonce;
$permissions = array( 'manage_woocommerce' );
expect_denied();
expect_pairing( ! CodzHub_Plus_Pairing::links( array() ), 'No settings link for shop managers' );
$permissions[] = 'manage_options';
$https = false;
expect_denied();
$https = true;
$key = issue();
expect_denied(); // Replaying the original POST cannot replace the key.
$_POST['_wpnonce'] = $nonce;
expect_denied(); // Even with a fresh nonce, replacing requires confirmation.
$_POST['codzhub_plus_rotate'] = 'yes';
$replacement = issue();
expect_pairing( ! CodzHub_Plus_Pairing::accepts( 'Bearer ' . $key ), 'Rotation invalidates previous key' );
define( 'WOO_OPS_PLUS_TOKEN', bin2hex( random_bytes( 32 ) ) );
expect_pairing( CodzHub_Plus_Pairing::accepts( 'Bearer ' . WOO_OPS_PLUS_TOKEN ), 'Config still works' );
expect_pairing( ! CodzHub_Plus_Pairing::accepts( 'Bearer ' . $replacement ), 'No fallback with configured constant' );
expect_pairing( false === strpos( pairing_page(), WOO_OPS_PLUS_TOKEN ), 'Never reveal configured key' );
$_POST['_wpnonce'] = $nonce;
expect_denied();
echo "PASS pairing issuance, permissions, single display, rotation and config precedence\n";
