# Mailer

Sends the site's mail: the captain's note about a crew application, and the mail that confirms a
sign-up. It has no public address; the site calls it through its `MAILER` binding.

Daily limits (UTC): 20 notes to the captain; 80 other mails, no more than 3 of them to one address.

It is published by hand, from the repository's root:

```
npx wrangler deploy --config workers/mailer/wrangler.toml
```

## Switching mail off

Don't use "Rollback" for this: Cloudflare won't roll back past the version that added the Durable
Object. Publish the same code without the `[[send_email]]` block instead. The mailer then answers
"Mail is switched off.", and the site tells a visitor that it didn't go through.

```
# 1. From an up-to-date checkout of main, make the configuration without the block.
grep -v -e '^\[\[send_email\]\]$' -e '^name = "SEND_EMAIL"$' workers/mailer/wrangler.toml > workers/mailer/wrangler.off.toml

# 2. Look before publishing: the bindings listed must have COUNT and no SEND_EMAIL.
npx wrangler deploy --config workers/mailer/wrangler.off.toml --dry-run

# 3. Publish it, then remove the copy.
npx wrangler deploy --config workers/mailer/wrangler.off.toml
rm workers/mailer/wrangler.off.toml
```

To switch mail on again, publish `workers/mailer/wrangler.toml` as above.
