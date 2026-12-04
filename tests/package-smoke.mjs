import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Run from a consumer project that installed the packed tarball.
const requireFromConsumer = createRequire(resolve('package.json'));
const entry = requireFromConsumer.resolve('hamster-error-tracking');
const { init, captureException, discordWebhook } = await import(pathToFileURL(entry).href);
const root = dirname(dirname(entry));
const manifest = requireFromConsumer(join(root, 'package.json'));
assert.equal(manifest.name, 'hamster-error-tracking');
assert.ok(existsSync(join(root, manifest.types)));
assert.ok(existsSync(join(root, 'skills/hamster-error-tracking/SKILL.md')));
assert.ok(existsSync(join(root, 'skills/hamster-error-tracking/references/developer-guide.md')));
const commonjs = requireFromConsumer('hamster-error-tracking');
assert.equal(typeof commonjs.createTracker, 'function');

const alerts = [];
const roleId = '123456789012345678';
init({
  service: 'consumer fixture',
  environment: 'test',
  transports: [discordWebhook({
    webhookUrl: 'https://discord.com/api/webhooks/123456789012345679/mock-token',
    roleIds: [roleId],
    async fetch(url, request) {
      const target = new URL(url);
      assert.equal(target.searchParams.get('wait'), 'true');
      alerts.push(JSON.parse(request.body));
      return Response.json({ id: 'mock-message' });
    },
  })],
});

const regular = await commonjs.captureError(new Error('fixture'));
const critical = await captureException(new Error('fixture'), {
  severity: 'critical',
  statusCode: 503,
  title: 'Operation failed',
  description: 'Review the upstream service.',
});
assert.equal(regular.deliveries[0].status, 'delivered');
assert.equal(critical.deliveries[0].status, 'delivered');
assert.equal(alerts[0].content, undefined);
assert.ok(alerts[0].embeds[0].description.startsWith('**🔎 Error · Needs investigation**'));
assert.deepEqual(alerts[1].allowed_mentions, { parse: [], roles: [roleId] });
assert.equal(alerts[1].content, `<@&${roleId}>`);
assert.equal(alerts[1].embeds[0].title, 'Operation failed');
assert.equal(alerts[1].embeds[0].description, '**🚨 Critical incident · HTTP 503**\n\nReview the upstream service.');
assert.ok(alerts[1].embeds[0].fields[2].value.includes(`Event ID: ${critical.eventId}`));
assert.equal(alerts[1].embeds[0].fields[0].inline, false);
assert.match(alerts[1].embeds[0].thumbnail.url, /ralph-wiggum-the-simpsons\.gif$/);
assert.equal(alerts[1].embeds[0].image, undefined);
console.log(`Package smoke test passed for v${manifest.version}`);
