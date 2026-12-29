# Citrus Hybrid

BitChord HTTP source add-on using three independent catalog sources:

- **Audius** — public track search and MP3 streaming.
- **Jamendo** — optional source; requires your own Jamendo developer `client_id`. Requests FLAC where available.
- **Internet Archive** — fallback search restricted to selected public-domain / permissive Creative Commons licenses, and only items with FLAC files.

## Routes

- `GET /manifest.json`
- `GET /search?q=...`
- `GET /stream/{track-id}`
- `GET /media/{track-id}.{ext}`
- `GET /art?u=...`

Search merges the available providers. Provider failures are isolated so one unavailable source does not break the other results.

## Optional Worker secrets

In Cloudflare Worker settings, add:

- `AUDIUS_API_KEY` — optional; Audius read endpoints support unauthenticated requests, while an API key can provide higher limits.
- `JAMENDO_CLIENT_ID` — optional; required to enable Jamendo search and streaming.
  
Do not put a Jamendo client ID or any private credential into the public repository. Audius API keys are designed for use in app contexts, but keep secrets in Worker variables where possible.

## Audio accuracy

The add-on checks the first bytes returned by the provider before reporting the stream format. FLAC is labeled lossless only when the stream begins with the FLAC signature. Audius results are labeled MP3, not lossless. Jamendo is asked for FLAC, but the actual response is still checked. Internet Archive results are selected from items whose metadata declares one of the allowed licenses and which contain a FLAC file.

A FLAC container signature does not prove the original recording was lossless or high-resolution; it only verifies the delivered container format.

## Deploy

Pushes to `main` trigger the existing GitHub Actions workflow. It runs `npm run check` and deploys with the Cloudflare credentials already configured in repository secrets.

## Notes

This is not a commercial streaming catalog. It will not contain every mainstream artist or release. Some Audius tracks may be gated or unavailable; the add-on skips gated search results and reports playback failures rather than bypassing provider restrictions.
