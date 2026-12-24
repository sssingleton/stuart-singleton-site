# Booking and contact

## Sub-features
- Three services: free call (no agreement), portrait, band press photos. The last two need the agreement opened, read to the end, and ticked.
- Contact form, sent through Formspree.

## How a visitor gets there
- Shop or gallery, then Book. Direct link `/book`, used in posts and bios.
- Contact button on the home page. `/contact` is a separate page. "Message me" under a country we don't ship to opens the form with the text started.

## Drive it
```bash
# Free call
node tools/verify-site/verify.mjs --route /book --click "#svc-call" --fill "#bk-form [name=name]=>Checker" \
  --fill "#bk-form [name=email]=>checker@verify.test" --fill "#bk-form [name=d0]=>2099-01-15" \
  --fill "#bk-form [name=brief]=>fixture" --click "#bk-send" --expect-text "Request sent." \
  --expect-write "bookings=>service:call"
# Band shoot with the agreement
node tools/verify-site/verify.mjs --route /book --click "#svc-band" --expect "#bk-send:disabled" --expect "#bk-agree:disabled" \
  --click "#bk-expand" --scroll "#bk-doc-end" --click "#bk-agree" --fill "#bk-form [name=name]=>Checker" \
  --fill "#bk-form [name=email]=>checker@verify.test" --fill "#bk-form [name=d0]=>2099-01-15" \
  --fill "#bk-form [name=brief]=>fixture" --click "#bk-send" --expect-text "Request sent." \
  --expect-write "agreement_acceptances=>email:checker@verify.test=>1. WHAT YOU GET=>2. WHAT IT COSTS=>3. WHO OWNS=>4. WHAT YOU CAN DO=>5. WHAT STUART CAN DO=>6. RESCHEDULING=>7. ACCEPTING ONLINE=>8. THE NECESSARY PART=>venue in Davidson County." --expect-write "bookings=>service:band"
# Contact form
node tools/verify-site/verify.mjs --route / --click 'button[onclick="openContact()"]' \
  --fill "form[name=contact] [name=name]=>Checker" --fill "form[name=contact] [name=email]=>checker@verify.test" \
  --fill "form[name=contact] [name=message]=>fixture" --click "#contact-submit" --expect-text "message sent" \
  --expect-write "formspree.io=>checker@verify.test"
```

## What fools a tester
- The agreement gate is a legal record. Any layout change to `/book` must show the checkbox still disabled before the agreement is opened, and the saved `agreement_text` must be the full text. The band command checks that all eight section headings and the last line were saved. It does not compare every word: after any change to the agreement or to how it is saved, read the whole `agreement_text` in `report.json` against the page.
- The acceptance is saved before the booking. If the order flips, a shoot can exist with no agreement.
- The email call is not waited for. "Request sent." does not prove an email went out.
- Never test this on the live site. It files a real booking and sends real email.
