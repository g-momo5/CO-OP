const APP_USER_ROLES = {
  ADMIN: 'admin',
  OPERATOR: 'operator'
};

// Only public user records with an explicit password status can start a session automatically.
function isStartupOperator(user) {
  return user?.role === APP_USER_ROLES.OPERATOR
    && user.is_active === 1
    && user.has_password === false
    && typeof user.username === 'string'
    && user.username.trim().length > 0;
}

function selectStartupOperator(users, preferredUsername) {
  const operators = users.filter(isStartupOperator);
  return operators.find(user => user.username === preferredUsername)
    || operators.find(user => user.username === 'CO-OP')
    || operators[0]
    || null;
}

module.exports = { APP_USER_ROLES, isStartupOperator, selectStartupOperator };
