/**
 * Contact page forms: AJAX submit to admin-ajax.php. Each form names its
 * action in data-tbl-action (tbl_contact, or tbl_join for the join form,
 * D091). The recipient is set server-side; the client just sends the fields.
 */
(function () {
	if (typeof window.TBL_CONTACT === "undefined") return;
	var forms = document.querySelectorAll("form[data-tbl-action]");

	Array.prototype.forEach.call(forms, function (form) {
		var statusEl = form.querySelector(".tbl-form-status");
		var widget = form.querySelector(".cf-turnstile");

		function setStatus(state, msg) {
			if (!statusEl) return;
			if (state) statusEl.dataset.state = state; else statusEl.removeAttribute("data-state");
			statusEl.textContent = msg || "";
		}

		// Two forms can share the page, so reset this form's widget only.
		function resetTurnstile() {
			if (widget && window.turnstile && typeof window.turnstile.reset === "function") {
				try { window.turnstile.reset(widget); } catch (e) { /* widget not rendered yet */ }
			}
		}

		form.addEventListener("submit", function (e) {
			e.preventDefault();
			var btn = form.querySelector("button[type=submit]");

			// novalidate keeps the browser bubbles off; point at the first gap ourselves.
			if (typeof form.checkValidity === "function" && !form.checkValidity()) {
				setStatus("error", "Please fill in the required fields.");
				var bad = form.querySelector(":invalid");
				if (bad && typeof bad.focus === "function") bad.focus();
				return;
			}

			setStatus("sending", "Sending\u2026");
			if (btn) btn.disabled = true;

			var fd = new FormData(form);
			fd.append("action", form.getAttribute("data-tbl-action"));
			fd.append("nonce", window.TBL_CONTACT.nonce);

			fetch(window.TBL_CONTACT.ajaxUrl, {
				method: "POST",
				body: fd,
				credentials: "same-origin"
			})
				.then(function (res) { return res.json().then(function (j) { return { ok: res.ok, json: j }; }); })
				.then(function (r) {
					if (r.ok && r.json && r.json.success) {
						setStatus("ok", (r.json.data && r.json.data.message) || "Thanks for reaching out!");
						form.reset();
						if (btn) btn.disabled = false;
					} else {
						var msg = (r.json && r.json.data && r.json.data.message) || "Something went wrong. Please try again.";
						setStatus("error", msg);
						if (btn) btn.disabled = false;
					}
					resetTurnstile();
				})
				.catch(function () {
					setStatus("error", "Couldn't reach the server. Please try again.");
					if (btn) btn.disabled = false;
					resetTurnstile();
				});
		});
	});
})();
