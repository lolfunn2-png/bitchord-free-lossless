# BitChord Free Lossless

A small BitChord HTTP add-on backed by Internet Archive audio items that declare a public-domain or permissive Creative Commons license.

## Routes

- `GET /manifest.json`
- `GET /search?q=...`
- `GET /stream/{track-id}`
- `GET /health`

Search results are limited to FLAC files in Archive items whose metadata declares a public-domain, CC0, CC BY, or CC BY-SA license. NC/ND and unknown licenses are excluded. Before a stream is returned, the Worker requests the file header and checks the `fLaC` signature and STREAMINFO metadata. It refuses to describe a non-FLAC response as lossless.

Audio is delivered directly from Internet Archive; the Worker does not proxy or store audio files.

## Deploy (free tier)

1. Create a Cloudflare account and open **Workers & Pages**.
2. Create a Worker from the GitHub repository, or add GitHub Actions secrets:
   - `CLOUDFLARE_API_TOKEN`: token with **Edit Cloudflare Workers** permission.
   - `CLOUDFLARE_ACCOUNT_ID`: your account ID.
3. Push to `main` or run the workflow manually.
4. Your endpoint will be `https://bitchord-free-lossless.<your-subdomain>.workers.dev`.
5. Check `/health`, then add the endpoint plus `/manifest.json` in BitChord-PC.

Cloudflare Workers Free currently has daily request and CPU/subrequest limits. It is not unlimited hosting. The add-on also depends on Internet Archive availability and catalogue coverage.

## Important

This is not a replacement for a commercial music catalogue. Internet Archive search only returns items that are actually indexed there and pass the license filter. It will not contain every mainstream artist or album. A FLAC file extension alone is not proof of lossless audio; the stream endpoint checks the FLAC container header, but cannot prove the provenance of the original recording.
