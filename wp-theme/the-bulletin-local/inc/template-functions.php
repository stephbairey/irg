<?php
/**
 * Helpers used across templates.
 *
 * @package the-bulletin-local
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Read a single Gaggle Settings option, with a defensible default.
 */
function tbl_get_option( string $key ): string {
	$opts = get_option( 'tbl_options', [] );
	return isset( $opts[ $key ] ) ? (string) $opts[ $key ] : '';
}

/**
 * The gaggle locator (subsite title), trimmed. Should be just the geographic
 * descriptor, e.g. "San Jose & Santa Clara County" — not "... Raging Grannies".
 * The "Raging Grannies" suffix is appended by tbl_gaggle_aka() where needed.
 */
function tbl_gaggle_name(): string {
	return trim( wp_strip_all_tags( get_bloginfo( 'name' ) ) );
}

/**
 * The gaggle's full AKA: "<locator> Raging Grannies", unless the gaggle set a
 * Full name in Gaggle Settings (e.g. "Raging Grannies of Rolla").
 * Used in the hero title, footer wordmark, and structured data.
 */
function tbl_gaggle_aka(): string {
	$custom = tbl_get_option( 'display_name' );
	if ( $custom !== '' ) {
		return $custom;
	}
	return tbl_gaggle_name() . ' Raging Grannies';
}

/**
 * Hero title as escaped HTML, with "Raging Grannies" set in <em> when the
 * name contains it. Default names always do; custom ones usually do.
 */
function tbl_gaggle_hero_title_html(): string {
	$aka = tbl_gaggle_aka();
	$pos = stripos( $aka, 'Raging Grannies' );
	if ( $pos === false ) {
		return esc_html( $aka );
	}
	return esc_html( substr( $aka, 0, $pos ) ) . '<em>' . esc_html( substr( $aka, $pos, 15 ) ) . '</em>' . esc_html( substr( $aka, $pos + 15 ) );
}

/**
 * The subsite slug, derived from the blog details path. "/portland/" -> "portland".
 * On the main site (path "/"), returns an empty string.
 */
function tbl_gaggle_slug(): string {
	if ( ! function_exists( 'get_blog_details' ) ) {
		return '';
	}
	$details = get_blog_details();
	if ( ! $details || empty( $details->path ) ) {
		return '';
	}
	$slug = trim( (string) $details->path, '/' );
	if ( $slug === '' ) {
		// Domain-mapped subsites have path "/". Fall back to the per-site
		// irg_slug option (set at mapping time; keeps "western-mass" distinct
		// from the "westernmass" host), then to the host's first label.
		$slug = (string) get_option( 'irg_slug', '' );
	}
	if ( $slug === '' ) {
		$slug = (string) strtok( (string) $details->domain, '.' );
	}
	return $slug;
}

/**
 * Standardized contact email for the gaggle: <slug>@raginggrannies.org.
 * If we can't determine the slug, fall back to a network-safe address.
 */
function tbl_gaggle_email(): string {
	$slug = tbl_gaggle_slug();
	if ( $slug === '' ) {
		return 'connect@raginggrannies.org';
	}
	return $slug . '@raginggrannies.org';
}

/**
 * Tagline (theme option), with a default for fresh installs.
 */
function tbl_tagline(): string {
	$t = tbl_get_option( 'tagline' );
	if ( $t !== '' ) {
		return $t;
	}
	return 'Older women in flowered hats, singing truth to power and joy to the streets. We do not retire quietly.';
}

/**
 * Hero image URL — option override, or bundled default. The default is
 * cache-busted by theme version: WP/LiteSpeed sets a 7-day public cache on
 * static assets, so swapping the bundled image without a URL change leaves
 * browsers stuck on the old copy until cache expiry.
 */
function tbl_hero_image_url(): string {
	$id = (int) tbl_get_option( 'hero_image_id' );
	if ( $id ) {
		$src = wp_get_attachment_image_url( $id, 'large' );
		if ( $src ) {
			return $src;
		}
	}
	return TBL_URI . '/assets/images/default-hero.jpg?v=' . TBL_VERSION;
}

/**
 * Gaggle slugs whose songs are hidden from the central Astro archive.
 *
 * MIRRORS data/central-hidden-gaggles.json in the irg repo — the Astro/build
 * side is the source of truth for what's filtered out of the central library;
 * this list exists only so the theme stops linking subsite visitors to a
 * now-empty `?gaggle=<slug>` view. Keep the two in sync when a gaggle opts in
 * or out.
 *
 * @return string[]
 */
// D069: a song flagged "feature on homepage" is published centrally even from
// a hidden gaggle; that is a per-song exception handled in the Astro build and
// does not change this whole-gaggle list.
function tbl_hidden_from_central(): array {
	return [ 'seattle' ];
}

/**
 * True when this subsite's gaggle is hidden from the central archive.
 */
function tbl_is_central_hidden(): bool {
	$slug = tbl_gaggle_slug();
	return $slug !== '' && in_array( $slug, tbl_hidden_from_central(), true );
}

/**
 * Central Astro library URL for this gaggle. Normally pre-filtered by the
 * gaggle slug; but for gaggles hidden from the central archive
 * (tbl_hidden_from_central), the filtered view would be empty, so we point at
 * the unfiltered library instead.
 */
function tbl_central_songs_url(): string {
	$slug = tbl_gaggle_slug();
	if ( $slug === '' || tbl_is_central_hidden() ) {
		return tbl_irg_public_host() . '/songs/';
	}
	return tbl_irg_public_host() . '/songs/?gaggle=' . rawurlencode( $slug );
}

/**
 * URL the Songs pill should point to. When the subsite has the local
 * songs page enabled (Gaggle Settings → Display songs on this subsite),
 * the pill links to that subsite-local page. Otherwise it falls through
 * to the central Astro library (pre-filtered by this gaggle, unless the
 * gaggle is hidden from the central archive).
 *
 * The Astro page does a case-insensitive lookup against the song-
 * library's gaggle taxonomy term names, so the subsite slug resolves
 * to the canonical-cased term ("portland" → "Portland").
 */
function tbl_songs_url(): string {
	if ( (int) tbl_get_option( 'show_local_songs' ) === 1 ) {
		return home_url( '/songs/' );
	}
	return tbl_central_songs_url();
}

/**
 * Public detail URL for a song slug — points to the Astro library's
 * canonical detail page. Host is overrideable via IRG_PUBLIC_HOST.
 */
function tbl_song_detail_url( string $slug ): string {
	$host = defined( 'IRG_PUBLIC_HOST' ) ? rtrim( IRG_PUBLIC_HOST, '/' ) : 'https://raginggrannies.org';
	return $host . '/songs/' . rawurlencode( $slug ) . '/';
}

/**
 * Songs visible on this subsite, queried cross-network from the main site.
 * Returns plain arrays (see irg_get_subsite_songs in irg-core).
 *
 * @return array<int, array<string, mixed>>
 */
function tbl_subsite_songs(): array {
	if ( ! function_exists( 'irg_get_subsite_songs' ) ) {
		return [];
	}
	return irg_get_subsite_songs( tbl_gaggle_slug() );
}

/**
 * Count of songs detected for this subsite. Used by Gaggle Settings to
 * show the gaggle admin a sanity-check that the slug match is working.
 */
function tbl_count_local_songs(): int {
	return count( tbl_subsite_songs() );
}

/**
 * Excerpt the way we want it: prefer manual, fallback to auto. Strips
 * standalone URLs (so YouTube/external links in post bodies don't show up
 * as raw URL text in card excerpts) and collapses whitespace.
 */
function tbl_excerpt( int $words = 28 ): string {
	$post = get_post();
	if ( ! $post ) {
		return '';
	}
	$raw = has_excerpt( $post ) ? get_the_excerpt() : wp_strip_all_tags( $post->post_content );
	$raw = (string) ( $raw ?? '' );
	// Strip URLs (http/https/www-prefixed and bare domain-with-path).
	$raw = preg_replace( '#https?://\S+#i', '', $raw );
	$raw = preg_replace( '#\bwww\.\S+#i', '', $raw );
	$raw = preg_replace( '/\s+/', ' ', $raw );
	return wp_trim_words( trim( $raw ), $words, '…' );
}

/**
 * URL of the featured image for the current post, or the bundled default
 * if no featured image is set. Used by single.php so every Action page has
 * an image — most grannies won't set a featured image on their own. The
 * default is cache-busted by theme version (see tbl_hero_image_url for why).
 */
function tbl_action_feature_url( string $size = 'large' ): string {
	$post = get_post();
	if ( $post && has_post_thumbnail( $post ) ) {
		$src = get_the_post_thumbnail_url( $post, $size );
		if ( $src ) {
			return $src;
		}
	}
	return TBL_URI . '/assets/images/default-feat.jpg?v=' . TBL_VERSION;
}

/**
 * Whether the current post has its own (non-default) featured image. Used
 * by templates that want to behave differently for default-vs-real images.
 */
function tbl_action_has_real_feature(): bool {
	$post = get_post();
	return $post ? (bool) has_post_thumbnail( $post ) : false;
}

/**
 * Which logo this gaggle shows (D092): 'historical' (the umbrella granny, the
 * default), 'updated' (the marching granny) or 'custom' (their own upload).
 * Options saved before the choice existed have no logo_choice: an uploaded
 * logo then means custom. A custom choice whose picture is gone falls back
 * to historical.
 */
function tbl_logo_choice(): string {
	static $cache = null;
	if ( $cache !== null ) {
		return $cache;
	}
	$opts   = get_option( 'tbl_options', [] );
	$opts   = is_array( $opts ) ? $opts : [];
	$choice = isset( $opts['logo_choice'] ) ? (string) $opts['logo_choice'] : '';
	$has    = (bool) tbl_logo_attachment( (int) ( $opts['logo_id'] ?? 0 ) );
	if ( $choice === 'updated' ) {
		return $cache = 'updated';
	}
	if ( $choice === 'custom' || ( $choice === '' && $has ) ) {
		return $cache = $has ? 'custom' : 'historical';
	}
	return $cache = 'historical';
}

/**
 * Output an inline SVG logo: 'historical' (the whole umbrella granny, 665x1254),
 * or the updated mark as 'cropped' (526x500) or 'full' (676x1000). The SVG
 * files have no fill attribute so CSS controls color via the parent class.
 *
 * @param string $variant 'historical', 'cropped' or 'full'.
 * @return string SVG markup, or empty string if the file is missing.
 */
function tbl_logo_svg( string $variant = 'cropped' ): string {
	static $cache = [];
	if ( ! in_array( $variant, [ 'historical', 'cropped', 'full' ], true ) ) {
		$variant = 'cropped';
	}
	if ( isset( $cache[ $variant ] ) ) {
		return $cache[ $variant ];
	}
	$file = TBL_DIR . '/assets/images/logo-' . $variant . '.svg';
	if ( ! is_readable( $file ) ) {
		return $cache[ $variant ] = '';
	}
	return $cache[ $variant ] = (string) file_get_contents( $file );
}

/**
 * The gaggle's own logo from Gaggle Settings (D081), or null when unset or
 * the attachment is gone. Returns the `medium` rendition (at most 300px) so
 * the header never loads a multi-megabyte original; the front end fits any
 * aspect ratio with CSS.
 *
 * @return array{id:int,url:string,width:int,height:int,ratio:float}|null
 */
function tbl_custom_logo(): ?array {
	static $cache = false;
	if ( $cache !== false ) {
		return $cache;
	}
	if ( tbl_logo_choice() !== 'custom' ) {
		return $cache = null;
	}
	return $cache = tbl_logo_attachment( (int) tbl_get_option( 'logo_id' ) );
}

/**
 * Optional light-coloured logo for the dark footer (footer_logo_id). Null
 * when unset, when no regular logo is set, or when the attachment is gone.
 *
 * @return array{id:int,url:string,width:int,height:int,ratio:float}|null
 */
function tbl_footer_logo(): ?array {
	static $cache = false;
	if ( $cache !== false ) {
		return $cache;
	}
	if ( ! tbl_custom_logo() ) {
		return $cache = null;
	}
	return $cache = tbl_logo_attachment( (int) tbl_get_option( 'footer_logo_id' ) );
}

/**
 * Shared loader for the two logo options: the `medium` rendition plus its
 * dimensions and aspect ratio, or null when the id is unusable.
 *
 * @return array{id:int,url:string,width:int,height:int,ratio:float}|null
 */
function tbl_logo_attachment( int $id ): ?array {
	if ( $id <= 0 || ! wp_attachment_is_image( $id ) ) {
		return null;
	}
	$src = wp_get_attachment_image_src( $id, 'medium' );
	if ( ! $src || empty( $src[0] ) ) {
		return null;
	}
	$w = (int) $src[1];
	$h = (int) $src[2];
	return [
		'id'     => $id,
		'url'    => (string) $src[0],
		'width'  => $w,
		'height' => $h,
		'ratio'  => ( $w > 0 && $h > 0 ) ? $w / $h : 1.0,
	];
}

/**
 * True when a picture is line art in one colour on a see-through background,
 * so the footer can recolour it (D092). Looks at a 48px sample of the
 * `medium` rendition. False when GD is missing or the file is unreadable,
 * which leaves the logo on its chip.
 */
function tbl_image_is_one_colour( int $id ): bool {
	if ( $id <= 0 || ! function_exists( 'imagecreatefromstring' ) || ! function_exists( 'imagecopyresampled' ) ) {
		return false;
	}
	$file = get_attached_file( $id );
	if ( ! $file ) {
		return false;
	}
	$meta = wp_get_attachment_metadata( $id );
	if ( is_array( $meta ) && ! empty( $meta['sizes']['medium']['file'] ) ) {
		$medium = dirname( $file ) . '/' . $meta['sizes']['medium']['file'];
		if ( is_readable( $medium ) ) {
			$file = $medium;
		}
	}
	if ( ! is_readable( $file ) || filesize( $file ) > 3 * 1024 * 1024 ) {
		return false;
	}
	$info = @getimagesize( $file ); // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged
	if ( ! $info || $info[0] * $info[1] > 4000000 ) {
		return false;
	}
	$src = @imagecreatefromstring( (string) file_get_contents( $file ) ); // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged
	if ( ! $src ) {
		return false;
	}
	if ( ! imageistruecolor( $src ) ) {
		imagepalettetotruecolor( $src );
	}
	$n  = 48;
	$im = imagecreatetruecolor( $n, $n );
	imagealphablending( $im, false );
	imagesavealpha( $im, true );
	imagefill( $im, 0, 0, imagecolorallocatealpha( $im, 0, 0, 0, 127 ) );
	imagecopyresampled( $im, $src, 0, 0, 0, 0, $n, $n, imagesx( $src ), imagesy( $src ) );

	$clear = 0;
	$solid = [];
	for ( $y = 0; $y < $n; $y++ ) {
		for ( $x = 0; $x < $n; $x++ ) {
			$c = imagecolorat( $im, $x, $y );
			$a = ( $c >> 24 ) & 0x7F; // 0 opaque, 127 clear
			if ( $a > 110 ) {
				$clear++;
			} elseif ( $a < 20 ) {
				$solid[] = [ ( $c >> 16 ) & 0xFF, ( $c >> 8 ) & 0xFF, $c & 0xFF ];
			}
		}
	}
	if ( $clear < $n * $n * 0.1 || count( $solid ) < 20 ) {
		return false;
	}
	$mean = [ 0, 0, 0 ];
	foreach ( $solid as $p ) {
		$mean[0] += $p[0];
		$mean[1] += $p[1];
		$mean[2] += $p[2];
	}
	$count = count( $solid );
	$mean  = [ $mean[0] / $count, $mean[1] / $count, $mean[2] / $count ];
	foreach ( $solid as $p ) {
		if ( abs( $p[0] - $mean[0] ) > 48 || abs( $p[1] - $mean[1] ) > 48 || abs( $p[2] - $mean[2] ) > 48 ) {
			return false;
		}
	}
	return true;
}

/**
 * True when the gaggle's own logo can be recoloured for the footer. The
 * answer is worked out when Gaggle Settings is saved; a logo set another way
 * (scripts/set-gaggle-logo.mjs) is checked on first view and remembered.
 */
function tbl_logo_is_one_colour(): bool {
	static $cache = null;
	if ( $cache !== null ) {
		return $cache;
	}
	$logo = tbl_custom_logo();
	if ( ! $logo ) {
		return $cache = false;
	}
	$opts = get_option( 'tbl_options', [] );
	$opts = is_array( $opts ) ? $opts : [];
	if ( (int) ( $opts['logo_mono_for'] ?? 0 ) === $logo['id'] ) {
		return $cache = ! empty( $opts['logo_mono'] );
	}
	$mono                  = tbl_image_is_one_colour( $logo['id'] );
	$opts['logo_mono_for'] = $logo['id'];
	$opts['logo_mono']     = $mono ? 1 : 0;
	update_option( 'tbl_options', $opts );
	return $cache = $mono;
}

/**
 * How the footer shows the logo: 'svg' (a built-in mark), 'light' (the
 * gaggle's own light version), 'mask' (their one-colour logo, recoloured) or
 * 'chip' (their logo on a cream chip).
 */
function tbl_footer_logo_mode(): string {
	if ( ! tbl_custom_logo() ) {
		return 'svg';
	}
	if ( tbl_footer_logo() ) {
		return 'light';
	}
	return tbl_logo_is_one_colour() ? 'mask' : 'chip';
}

/**
 * Header or footer brand mark: one of the two built-in SVG marks, or the
 * uploaded gaggle logo. Callers wrap this in .tbl-brand-mark / .tbl-footer-logo.
 *
 * @param string $context 'header' or 'footer'.
 */
function tbl_brand_mark_html( string $context = 'header' ): string {
	$logo = tbl_custom_logo();
	if ( ! $logo ) {
		if ( tbl_logo_choice() === 'updated' ) {
			return tbl_logo_svg( $context === 'footer' ? 'full' : 'cropped' );
		}
		return tbl_logo_svg( 'historical' );
	}
	if ( $context === 'footer' ) {
		$mode = tbl_footer_logo_mode();
		if ( $mode === 'light' ) {
			$logo = tbl_footer_logo();
		} elseif ( $mode === 'mask' ) {
			// The picture is used as a stencil; CSS supplies the colour.
			$ratio = ( $logo['width'] && $logo['height'] ) ? $logo['width'] . ' / ' . $logo['height'] : '1 / 1';
			return '<span class="tbl-logo-mask" style="--tbl-logo:url(&quot;' . esc_url( $logo['url'] ) . '&quot;);aspect-ratio:' . esc_attr( $ratio ) . '"></span>';
		}
	}
	$dims = ( $logo['width'] && $logo['height'] )
		? ' width="' . (int) $logo['width'] . '" height="' . (int) $logo['height'] . '"'
		: '';
	return '<img class="tbl-logo-img" src="' . esc_url( $logo['url'] ) . '" alt=""' . $dims . ' decoding="async" />';
}

/**
 * Favicon URL. The chosen built-in mark, unless a near-square gaggle logo is
 * set, in which case its 150px thumbnail is used. Wide or tall logos make
 * poor tab icons, so they get the historical mark.
 */
function tbl_favicon_url(): string {
	$logo = tbl_custom_logo();
	if ( $logo && $logo['ratio'] >= 0.8 && $logo['ratio'] <= 1.25 ) {
		$thumb = wp_get_attachment_image_url( $logo['id'], 'thumbnail' );
		if ( $thumb ) {
			return $thumb;
		}
	}
	$mark = tbl_logo_choice() === 'updated' ? 'cropped' : 'historical';
	return TBL_URI . '/assets/images/logo-' . $mark . '.svg?v=' . TBL_VERSION;
}

/**
 * True when the favicon comes from the gaggle logo (so core's site_icon
 * output should be suppressed to avoid two competing icons).
 */
function tbl_favicon_is_custom(): bool {
	return strpos( tbl_favicon_url(), '/assets/images/logo-' ) === false;
}

/**
 * Collect every attachment ID used by published Action posts: featured
 * images plus images embedded in post_content (Gutenberg's wp-image-NN
 * class is the most reliable hook). Used by the Photos page.
 *
 * @return int[] Unique attachment IDs, ordered newest-post-first.
 */
function tbl_collect_action_attachment_ids(): array {
	$cache_key = 'tbl_action_attachments_v1';
	$cached    = get_transient( $cache_key );
	if ( is_array( $cached ) ) {
		return $cached;
	}

	$ids = [];

	$q = new WP_Query( [
		'post_type'      => 'post',
		'post_status'    => 'publish',
		'posts_per_page' => -1,
		'orderby'        => 'date',
		'order'          => 'DESC',
		'no_found_rows'  => true,
	] );

	foreach ( $q->posts as $p ) {
		$thumb_id = (int) get_post_thumbnail_id( $p );
		if ( $thumb_id ) {
			$ids[ $thumb_id ] = true;
		}
		if ( ! empty( $p->post_content ) && preg_match_all( '/wp-image-(\d+)/i', $p->post_content, $m ) ) {
			foreach ( $m[1] as $aid ) {
				$ids[ (int) $aid ] = true;
			}
		}
	}

	$out = array_keys( $ids );
	set_transient( $cache_key, $out, 5 * MINUTE_IN_SECONDS );
	return $out;
}

/**
 * Bust the photos transient whenever an Action is saved.
 */
function tbl_invalidate_photos_cache( int $post_id ): void {
	if ( get_post_type( $post_id ) !== 'post' ) {
		return;
	}
	delete_transient( 'tbl_action_attachments_v1' );
}
add_action( 'save_post', 'tbl_invalidate_photos_cache' );
add_action( 'deleted_post', 'tbl_invalidate_photos_cache' );

/**
 * The label irg-core sets for the Posts CPT on subsites is "Action" /
 * "Actions". Use that consistently when we render UI strings.
 */
function tbl_actions_label( bool $plural = true ): string {
	return $plural ? 'Actions' : 'Action';
}

/**
 * SVG icons used as the "no featured image" fallback in action cards and
 * list rows. Rotated by the caller's index so successive placeholders vary.
 *
 * @return string Inline SVG markup (currentColor stroke; sized via CSS).
 */
function tbl_placeholder_icon( int $idx ): string {
	$icons = [
		// Musical notes
		'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
		// People silhouette
		'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 21v-4a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v4"/><circle cx="12" cy="7" r="4"/></svg>',
		// Megaphone
		'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11l15-7v16l-15-7z"/><path d="M8 12v5a3 3 0 0 0 6 0v-2"/></svg>',
	];
	return $icons[ $idx % count( $icons ) ];
}

/**
 * Term ID of the "Gaggle Notes" category on this subsite. Creates it
 * lazily if missing (covers subsites that pre-date the category, since
 * the seeder only runs on theme activation). Cached per-request.
 */
function tbl_gaggle_notes_category_id(): int {
	static $cached = null;
	if ( $cached !== null ) {
		return $cached;
	}
	$existing = get_term_by( 'slug', 'gaggle-notes', 'category' );
	if ( $existing instanceof WP_Term ) {
		$cached = (int) $existing->term_id;
		return $cached;
	}
	$cached = function_exists( 'tbl_ensure_gaggle_notes_category' )
		? tbl_ensure_gaggle_notes_category()
		: 0;
	return $cached;
}

/**
 * Latest published posts in the Gaggle Notes category, newest first.
 * Returns a WP_Query so callers can run a normal `the_post()` loop.
 */
function tbl_get_gaggle_notes( int $limit = 6 ): WP_Query {
	$cat_id = tbl_gaggle_notes_category_id();
	return new WP_Query( [
		'post_type'      => 'post',
		'post_status'    => 'publish',
		'posts_per_page' => max( 1, $limit ),
		'no_found_rows'  => true,
		'category__in'   => $cat_id ? [ $cat_id ] : [ -1 ], // -1 forces empty result if cat is missing
	] );
}

/**
 * Whether Action lists (front page, blog, archives) show the featured-image /
 * placeholder column. Gaggle Settings stores the inverted 'hide' flag so the
 * default (option absent) keeps images on.
 */
function tbl_show_action_images(): bool {
	return ! (bool) (int) tbl_get_option( 'hide_action_images' );
}

/**
 * Whether this gaggle has a published Photos page. Gates the Photos links
 * in the nav, footer, and 404 page so gaggles without a gallery don't
 * advertise one (same pattern as tbl_has_member_map_page).
 */
function tbl_has_photos_page(): bool {
	static $cached = null;
	if ( $cached !== null ) {
		return $cached;
	}
	$page   = get_page_by_path( 'photos' );
	$cached = ( $page instanceof WP_Post && $page->post_status === 'publish' );
	return $cached;
}

/**
 * True if this subsite has a published page at the "member-map" slug.
 * Used to gate the "Grannies Only" nav item so gaggles that haven't set
 * up a members-only page don't show a dead link. Cached per-request.
 */
function tbl_has_member_map_page(): bool {
	static $cached = null;
	if ( $cached !== null ) {
		return $cached;
	}
	$page   = get_page_by_path( 'member-map' );
	$cached = ( $page instanceof WP_Post && $page->post_status === 'publish' );
	return $cached;
}

/**
 * Resolve a YouTube channel URL (handle, /c/, /channel/, custom) into the
 * canonical UC… channel ID. Returns "" if it can't be determined. Cached
 * via transient: 7 days on hit, 1 hour on miss so a misconfigured URL
 * doesn't hammer YouTube on every page load.
 */
function tbl_resolve_youtube_channel_id( string $url ): string {
	$url = trim( $url );
	if ( $url === '' ) {
		return '';
	}
	// Direct channel URL: /channel/UCxxx — no scrape needed.
	if ( preg_match( '#youtube\.com/channel/(UC[A-Za-z0-9_-]{22})#', $url, $m ) ) {
		return $m[1];
	}
	$cache_key = 'tbl_yt_chid_' . md5( $url );
	$cached    = get_transient( $cache_key );
	if ( is_string( $cached ) ) {
		return $cached;
	}
	$resp = wp_remote_get(
		$url,
		[
			'timeout'     => 8,
			'redirection' => 3,
			'headers'     => [
				// Desktop UA so YouTube returns the embedded JSON we scrape from
				// rather than a stripped-down mobile shell.
				'User-Agent' => 'Mozilla/5.0 (compatible; IRG-Theme/1.0)',
			],
		]
	);
	if ( is_wp_error( $resp ) || (int) wp_remote_retrieve_response_code( $resp ) !== 200 ) {
		set_transient( $cache_key, '', HOUR_IN_SECONDS );
		return '';
	}
	$body = (string) wp_remote_retrieve_body( $resp );
	$patterns = [
		'#"channelId":"(UC[A-Za-z0-9_-]{22})"#',
		'#"externalId":"(UC[A-Za-z0-9_-]{22})"#',
		'#<meta\s+itemprop="channelId"\s+content="(UC[A-Za-z0-9_-]{22})"#',
	];
	foreach ( $patterns as $p ) {
		if ( preg_match( $p, $body, $m ) ) {
			set_transient( $cache_key, $m[1], 7 * DAY_IN_SECONDS );
			return $m[1];
		}
	}
	set_transient( $cache_key, '', HOUR_IN_SECONDS );
	return '';
}

/**
 * Fetch the latest videos from a YouTube channel via its public RSS feed
 * (https://www.youtube.com/feeds/videos.xml?channel_id=UC…). No API key
 * required. Returns an array of [ 'videoId', 'title', 'published' ].
 * Cached for 1 hour.
 */
function tbl_fetch_youtube_videos( string $channel_id, int $limit = 6 ): array {
	if ( $channel_id === '' ) {
		return [];
	}
	$cache_key = 'tbl_yt_videos_' . $channel_id;
	$cached    = get_transient( $cache_key );
	if ( is_array( $cached ) ) {
		return array_slice( $cached, 0, $limit );
	}
	$rss_url = 'https://www.youtube.com/feeds/videos.xml?channel_id=' . rawurlencode( $channel_id );
	$resp    = wp_remote_get( $rss_url, [ 'timeout' => 8 ] );
	if ( is_wp_error( $resp ) || (int) wp_remote_retrieve_response_code( $resp ) !== 200 ) {
		set_transient( $cache_key, [], 10 * MINUTE_IN_SECONDS );
		return [];
	}
	$body = (string) wp_remote_retrieve_body( $resp );
	$prev = libxml_use_internal_errors( true );
	$xml  = @simplexml_load_string( $body );
	libxml_use_internal_errors( $prev );
	if ( ! $xml ) {
		set_transient( $cache_key, [], 10 * MINUTE_IN_SECONDS );
		return [];
	}
	$videos = [];
	foreach ( $xml->entry as $entry ) {
		$yt  = $entry->children( 'yt', true );
		$vid = (string) ( $yt->videoId ?? '' );
		if ( $vid === '' ) {
			continue;
		}
		$videos[] = [
			'videoId'   => $vid,
			'title'     => trim( (string) $entry->title ),
			'published' => (string) $entry->published,
		];
	}
	set_transient( $cache_key, $videos, HOUR_IN_SECONDS );
	return array_slice( $videos, 0, $limit );
}
