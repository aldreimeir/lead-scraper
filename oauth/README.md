# OAuth client for Shopify's connector

`shopify-mcp-client.json` is a public OAuth client description (a "client ID metadata document"). A Claude
Code session uses it to sign in to Shopify's own connector for Claude (https://setup.shopify.com/mcp), so it
can edit pages on humanstudios.co when the connector can't be added to a session that's already running.

It holds no secrets: the client is public, sign-in uses PKCE, and Shopify asks the store owner to approve
access each time. The redirect goes to 127.0.0.1, which never loads; the owner pastes that address back into
the session. Its address on jsDelivr (which serves it as JSON from `main`) is the client ID, written inside the file
too, so keep the file at this path: moving or deleting it ends the sign-in for any session that uses it.
