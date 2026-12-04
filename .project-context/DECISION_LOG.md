# Decision log

## 2026-12-04 — Initial production release

User confirmed Next.js on Vercel/serverless as the first production target, server errors only, Discord developer-role notification for critical events, public npm distribution, and bounded best-effort delivery.

Proposed for approval: publish hamster-error-tracking v0.1.0 under MIT, use Vercel Node.js 26.x as the primary test target, cover Node.js 24 LTS and Bun with platform-neutral APIs, and pin latest stable framework versions in the test fixtures. This avoids requiring a queue or database for the first release. See SPECIFICATION.md for the delivery limits and verification plan.

Blueprint, public release plan, package name and MIT license approved by the user.

## 2026-12-04 — Developer-defined Discord alerts

Added optional per-event title and description to captureError. Kept name and message fallbacks for existing callers. Bumped the local artifact to v0.2.0 so developers can distinguish it from the previously shared tarball. Packaged the reusable skill and Developer Guide together.
