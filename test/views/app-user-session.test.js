const assert = require('node:assert/strict');
const test = require('node:test');
const { isStartupOperator, selectStartupOperator } = require('../../src/app-user-session');

const coop = { username: 'CO-OP', role: 'operator', is_active: 1, has_password: false };
const other = { ...coop, username: 'second' };
const admin = { ...coop, username: 'admin', role: 'admin' };

test('startup uses CO-OP unless another eligible operator was chosen', () => {
  const users = [admin, other, coop];
  assert.equal(selectStartupOperator(users), coop);
  assert.equal(selectStartupOperator(users, other.username), other);
  assert.equal(selectStartupOperator(users, 'deleted'), coop);
  assert.equal(selectStartupOperator(users, admin.username), coop);
});

test('automatic access requires an active operator with explicit password-free status', () => {
  const invalid = [
    admin,
    { ...coop, role: undefined },
    { ...coop, is_active: 0 },
    { ...coop, is_active: undefined },
    { ...coop, username: ' ' },
    { ...coop, has_password: true },
    { ...coop, has_password: undefined }
  ];
  assert.equal(isStartupOperator(other), true);
  for (const user of invalid) {
    assert.equal(isStartupOperator(user), false);
    assert.equal(selectStartupOperator([user, other], user.username), other);
  }
});

test('when no eligible account exists the application must wait for manual login', () => {
  assert.equal(selectStartupOperator([], 'CO-OP'), null);
  assert.equal(selectStartupOperator([admin, { ...coop, has_password: true }], 'CO-OP'), null);
});
