const test = require('node:test');
const assert = require('node:assert/strict');
const { handleMobileDataRequest } = require('../../mobile-server/mobile-data-core');

test('unknown mobile views return 404 without querying station data', async () => {
  const response = await handleMobileDataRequest({ query: { view: 'unknown-section' } });
  assert.equal(response.statusCode, 404);
  assert.deepEqual(JSON.parse(response.body), { error: 'unknown_view' });
});
