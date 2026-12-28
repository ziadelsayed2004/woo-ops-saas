<?php
defined( 'ABSPATH' ) || exit;

/** Optional site-local pairing. An explicit wp-config.php value always wins, even if invalid. */
final class CodzHub_Plus_Pairing {
	private const OPTION = 'codzhub_plus_token_sha256';
	private const PAGE = 'codzhubwooplus';
	private static $issued = '';

	private static function independent( string $key ): bool {
		return ! defined( 'WOO_OPS_INVENTORY_TOKEN' ) || WOO_OPS_INVENTORY_TOKEN !== $key;
	}

	public static function accepts( string $authorization ): bool {
		if ( ! preg_match( '/^Bearer (\S{32,512})$/iD', $authorization, $matches ) || ! self::independent( $matches[1] ) ) {
			return false;
		}
		if ( defined( 'WOO_OPS_PLUS_TOKEN' ) ) {
			return is_string( WOO_OPS_PLUS_TOKEN ) && hash_equals( WOO_OPS_PLUS_TOKEN, $matches[1] );
		}
		$digest = get_option( self::OPTION, '' );
		return is_string( $digest ) && hash_equals( $digest, hash( 'sha256', $matches[1] ) );
	}

	private static function allowed(): bool {
		return current_user_can( 'manage_options' ) && current_user_can( 'manage_woocommerce' );
	}

	private static function url(): string {
		return admin_url( 'admin.php?page=' . self::PAGE );
	}

	public static function links( array $links ): array {
		if ( self::allowed() ) {
			array_unshift( $links, '<a href="' . esc_url( self::url() ) . '">' . ( is_rtl() ? 'ربط إدارة المتجر' : 'Connect to OPS' ) . '</a>' );
		}
		return $links;
	}

	public static function menu(): void {
		if ( ! self::allowed() ) {
			return;
		}
		$hook = add_submenu_page( 'woocommerce', 'CodzHub Woo Plus', 'CodzHub Woo Plus', 'manage_options', self::PAGE, array( self::class, 'render' ) );
		if ( $hook ) {
			add_action( 'load-' . $hook, array( self::class, 'load' ) );
		}
	}

	// Bind the form to the active credential so a refresh cannot silently rotate it again.
	private static function nonce_action(): string {
		return 'codzhub_plus_issue_' . get_option( self::OPTION, '' );
	}

	public static function load(): void {
		nocache_headers();
		header( 'Cache-Control: private, no-store, no-cache, must-revalidate' );
		if ( ! self::allowed() ) {
			wp_die( 'Forbidden', '', 403 );
		}
		if ( 'POST' !== ( $_SERVER['REQUEST_METHOD'] ?? '' ) ) {
			return;
		}
		check_admin_referer( self::nonce_action() );
		if ( ! is_ssl() || defined( 'WOO_OPS_PLUS_TOKEN' ) || 'issue' !== ( $_POST['codzhub_plus_action'] ?? '' )
			|| ( get_option( self::OPTION, '' ) && 'yes' !== ( $_POST['codzhub_plus_rotate'] ?? '' ) ) ) {
			wp_die( is_rtl() ? 'تعذّر تغيير مفتاح الربط. أعد فتح الصفحة وراجع الإعدادات.' : 'Reopen the pairing page and check your settings.', '', 403 );
		}
		$key = bin2hex( random_bytes( 32 ) );
		if ( ! self::independent( $key ) || ! update_option( self::OPTION, hash( 'sha256', $key ), false ) ) {
			wp_die( is_rtl() ? 'تعذّر حفظ مفتاح الربط.' : 'Could not save the pairing key.', '', 500 );
		}
		self::$issued = $key;
	}

	public static function render(): void {
		if ( ! self::allowed() ) {
			wp_die( 'Forbidden', '', 403 );
		}
		$ar = is_rtl();
		$issued = self::$issued;
		self::$issued = '';
		$exists = (bool) get_option( self::OPTION, '' );
		?>
		<div class="wrap">
			<h1>CodzHub Woo Plus</h1>
			<div class="card" style="max-width: 48rem">
				<h2><?php echo $ar ? 'ربط إدارة المتجر' : 'Connect your store to OPS'; ?></h2>
				<p><?php echo $ar ? 'تأكد أن عنوان المتجر في OPS يطابق العنوان التالي.' : 'Use the matching WooCommerce connection in OPS.'; ?></p>
				<p><code dir="ltr"><?php echo esc_html( home_url() ); ?></code></p>
				<?php if ( defined( 'WOO_OPS_PLUS_TOKEN' ) ) : ?>
					<?php if ( is_string( WOO_OPS_PLUS_TOKEN ) && self::independent( WOO_OPS_PLUS_TOKEN ) && preg_match( '#^[A-Za-z0-9_~+./-]{32,256}={0,2}$#D', WOO_OPS_PLUS_TOKEN ) ) : ?>
						<p><?php echo $ar ? 'المفتاح مضبوط في wp-config.php. استخدم قيمة WOO_OPS_PLUS_TOKEN نفسها في OPS. لن تظهر القيمة هنا.' : 'Use the same WOO_OPS_PLUS_TOKEN set in wp-config.php. Its value stays hidden.'; ?></p>
					<?php else : ?>
						<p><?php echo $ar ? 'قيمة WOO_OPS_PLUS_TOKEN في wp-config.php غير صالحة أو مطابقة لمفتاح المخزون. صحّحها أو أزل تعريفها لتوليد مفتاح مستقل هنا.' : 'WOO_OPS_PLUS_TOKEN is invalid or shared with stock. Correct it in wp-config.php or remove the definition to generate an independent key here.'; ?></p>
					<?php endif; ?>
				<?php elseif ( ! is_ssl() ) : ?>
					<p><?php echo $ar ? 'افتح لوحة تحكم ووردبريس عبر HTTPS لإنشاء المفتاح.' : 'Open WordPress admin over HTTPS to issue a key.'; ?></p>
				<?php elseif ( $issued ) : ?>
					<p><strong><label for="codzhub-plus-key"><?php echo $ar ? 'انسخ المفتاح الآن. يظهر مرة واحدة فقط.' : 'Copy the key now. It is displayed only once.'; ?></label></strong></p>
					<input class="large-text code" type="text" autocomplete="off" spellcheck="false" readonly dir="ltr" id="codzhub-plus-key" value="<?php echo esc_attr( $issued ); ?>">
					<p><button type="button" class="button button-primary" id="codzhub-plus-copy"><?php echo $ar ? 'نسخ المفتاح' : 'Copy key'; ?></button>
					<span id="codzhub-plus-result" role="status"></span></p>
					<script>
					document.getElementById('codzhub-plus-copy').addEventListener('click', async function () {
						const input = document.getElementById('codzhub-plus-key');
						const result = document.getElementById('codzhub-plus-result');
						input.select();
						try {
							await navigator.clipboard.writeText(input.value);
							result.textContent = '<?php echo $ar ? 'تم النسخ' : 'Copied'; ?>';
						} catch {
							result.textContent = '<?php echo $ar ? 'انسخ النص المحدد يدويًا.' : 'Copy the selected text manually.'; ?>';
						}
					});
					</script>
				<?php else : ?>
					<form method="post" action="<?php echo esc_url( self::url() ); ?>">
						<?php wp_nonce_field( self::nonce_action() ); ?>
						<input type="hidden" name="codzhub_plus_action" value="issue">
						<?php if ( $exists ) : ?>
							<p><?php echo $ar ? 'سبق إنشاء مفتاح الربط. إذا فقدته يمكنك استبداله.' : 'A key has already been issued. Replace it only if needed.'; ?></p>
							<p><label><input type="checkbox" name="codzhub_plus_rotate" value="yes" required>
								<?php echo $ar ? 'أفهم أن استبدال المفتاح سيوقف الاتصال السابق فورًا حتى أحفظ المفتاح الجديد في OPS.' : 'Replacing the key immediately stops existing connections until I update OPS.'; ?>
							</label></p>
						<?php endif; ?>
						<?php submit_button( $exists ? ( $ar ? 'استبدال مفتاح الربط' : 'Replace pairing key' ) : ( $ar ? 'إنشاء مفتاح الربط' : 'Generate pairing key' ) ); ?>
					</form>
				<?php endif; ?>
				<p><?php echo $ar ? 'في OPS افتح إدارة المتجر ← حالة الربط، ثم الصق المفتاح واحفظه. احتفظ بسريته ولا تشاركه في المحادثات.' : 'Open Store Management → Connection in OPS, paste the key and save. Keep the key private and out of chat.'; ?></p>
			</div>
		</div>
		<?php
	}
}
