<?php
/**
 * Template Name: Contact (form)
 *
 * Submits via admin-ajax (action: tbl_contact). Recipient is derived from
 * the subsite slug: <slug>@raginggrannies.org. Cloudflare Turnstile is
 * rendered when IRG_TURNSTILE_SITEKEY is configured in wp-config; without
 * it, the form falls back to honeypot only.
 *
 * When the subsite has a join form configured (site option tbl_join_form,
 * D091) the page opens with two buttons and shows the matching form on
 * click: the join form (action: tbl_join, relayed to the gaggle's Google
 * Form) or this contact form. The panels open with CSS :target, so
 * /contact/#join and /contact/#talk are linkable and work without JS.
 *
 * @package the-bulletin-local
 */
get_header();
$gaggle_email     = tbl_gaggle_email();
$page             = get_post();
$has_page_content = $page && trim( wp_strip_all_tags( (string) $page->post_content ) ) !== '';
$turnstile_key    = function_exists( 'irg_turnstile_sitekey' ) ? irg_turnstile_sitekey() : '';
// D091: a gaggle with a join form configured gets two buttons first, and
// each one opens its own form. Everyone else gets the plain contact form.
$join_form        = tbl_join_form_config();
?>

<article class="tbl-page tbl-contact">
	<header class="tbl-page-head">
		<div class="tbl-kicker">Get in touch</div>
		<h1 class="tbl-page-title">Contact Us</h1>
		<?php if ( $has_page_content ) : ?>
			<div class="tbl-page-deck">
				<?php
				// Lets each gaggle replace the default deck text by adding
				// content to their Contact page in WP admin (e.g. links to
				// a separate signup form, hours, etc.). Falls back to the
				// default tagline when the page content is empty.
				echo apply_filters( 'the_content', $page->post_content ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped — filtered through the_content; matches how WP renders editor output everywhere else.
				?>
			</div>
		<?php elseif ( ! $join_form ) : ?>
			<p class="tbl-page-deck">Drop us a line. A granny will write back.</p>
		<?php endif; ?>
	</header>

	<?php if ( $join_form ) : ?>
	<nav class="tbl-contact-choose" aria-label="What would you like to do?">
		<a class="tbl-button tbl-button--big" href="#join">I want to join the Raging Grannies</a>
		<a class="tbl-button tbl-button--big" href="#talk">I want to talk about something else</a>
	</nav>

	<section id="join" class="tbl-contact-panel" aria-labelledby="tbl-join-title">
		<h2 id="tbl-join-title" class="tbl-contact-panel-title">Join the <?php echo esc_html( tbl_gaggle_aka() ); ?></h2>
		<p class="tbl-contact-panel-deck">Tell us a little about yourself so you don't get lost in the piles of email we receive. A Granny will be in touch.</p>

		<form id="tbl-join-form" class="tbl-form" data-tbl-action="tbl_join" novalidate>
			<label class="tbl-field" for="tbl-join-name">
				<span class="tbl-field-label">Your name</span>
				<input type="text" id="tbl-join-name" name="name" required maxlength="200" autocomplete="name" />
			</label>

			<label class="tbl-field" for="tbl-join-email">
				<span class="tbl-field-label">Your email address</span>
				<input type="email" id="tbl-join-email" name="email" required maxlength="200" autocomplete="email" />
			</label>

			<label class="tbl-field" for="tbl-join-address">
				<span class="tbl-field-label">Your street address</span>
				<span class="tbl-field-help">We use this to match you with a Granny mentor in your general neighborhood.</span>
				<textarea id="tbl-join-address" name="address" rows="2" required maxlength="500" autocomplete="street-address"></textarea>
			</label>

			<label class="tbl-field" for="tbl-join-city">
				<span class="tbl-field-label">City</span>
				<span class="tbl-field-help">Not all of us live in <?php echo esc_html( tbl_gaggle_name() ); ?>!</span>
				<input type="text" id="tbl-join-city" name="city" required maxlength="200" autocomplete="address-level2" />
			</label>

			<label class="tbl-field" for="tbl-join-zip">
				<span class="tbl-field-label">Your zip code</span>
				<input type="text" id="tbl-join-zip" name="zip" required maxlength="20" autocomplete="postal-code" />
			</label>

			<label class="tbl-field" for="tbl-join-phone">
				<span class="tbl-field-label">Your phone number (optional)</span>
				<span class="tbl-field-help">So we can contact you.</span>
				<input type="tel" id="tbl-join-phone" name="phone" maxlength="50" autocomplete="tel" />
			</label>

			<fieldset class="tbl-field tbl-field-choice">
				<legend class="tbl-field-label">Do you want to receive invitations to attend our meetings?</legend>
				<label><input type="radio" name="invites" value="Yes" required /> Yes</label>
				<label><input type="radio" name="invites" value="No" /> No</label>
			</fieldset>

			<label class="tbl-field" for="tbl-join-notes">
				<span class="tbl-field-label">Anything else you want us to know? (optional)</span>
				<textarea id="tbl-join-notes" name="notes" rows="4" maxlength="4000"></textarea>
			</label>

			<div class="tbl-hp" aria-hidden="true">
				<label>Don't fill this in if you're human <input type="text" name="hp" tabindex="-1" autocomplete="off" /></label>
			</div>

			<?php if ( $turnstile_key !== '' ) : ?>
				<div class="cf-turnstile" data-sitekey="<?php echo esc_attr( $turnstile_key ); ?>" data-theme="light"></div>
			<?php endif; ?>

			<div class="tbl-form-actions">
				<button type="submit" class="tbl-button">Send it in</button>
				<span class="tbl-form-status" role="status" aria-live="polite"></span>
			</div>
		</form>
	</section>

	<section id="talk" class="tbl-contact-panel" aria-labelledby="tbl-talk-title">
		<h2 id="tbl-talk-title" class="tbl-contact-panel-title">Talk with us</h2>
		<p class="tbl-contact-panel-deck">Drop us a line. A Granny will write back.</p>
	<?php endif; ?>

	<form id="tbl-contact-form" class="tbl-form" data-tbl-action="tbl_contact" novalidate>
		<label class="tbl-field" for="tbl-contact-name">
			<span class="tbl-field-label">Your name</span>
			<input type="text" id="tbl-contact-name" name="name" required maxlength="200" autocomplete="name" />
		</label>

		<label class="tbl-field" for="tbl-contact-email">
			<span class="tbl-field-label">Email</span>
			<input type="email" id="tbl-contact-email" name="email" required maxlength="200" autocomplete="email" />
		</label>

		<label class="tbl-field" for="tbl-contact-message">
			<span class="tbl-field-label">Message</span>
			<textarea id="tbl-contact-message" name="message" rows="6" required minlength="10" maxlength="8000"></textarea>
		</label>

		<div class="tbl-hp" aria-hidden="true">
			<label>Don't fill this in if you're human <input type="text" name="hp" tabindex="-1" autocomplete="off" /></label>
		</div>

		<?php if ( $turnstile_key !== '' ) : ?>
			<div class="cf-turnstile" data-sitekey="<?php echo esc_attr( $turnstile_key ); ?>" data-theme="light"></div>
		<?php endif; ?>

		<div class="tbl-form-actions">
			<button type="submit" class="tbl-button">Send message</button>
			<span class="tbl-form-status" role="status" aria-live="polite"></span>
		</div>
	</form>

	<p class="tbl-contact-direct">
		Or write directly to <a href="mailto:<?php echo esc_attr( $gaggle_email ); ?>" class="tbl-inline-link"><?php echo esc_html( $gaggle_email ); ?></a>.
		<?php if ( tbl_get_option( 'facebook_url' ) ) : ?>
			You'll also find us <a href="<?php echo esc_url( tbl_get_option( 'facebook_url' ) ); ?>" class="tbl-inline-link" rel="noopener" target="_blank">on Facebook</a>.
		<?php endif; ?>
	</p>
	<?php if ( $join_form ) : ?>
	</section>
	<?php endif; ?>
</article>

<?php get_footer(); ?>
