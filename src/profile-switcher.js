const { APP_USER_ROLES } = require('./app-user-session');

function userRoleLabel(role) {
  return role === APP_USER_ROLES.ADMIN ? 'مدير النظام' : 'موظف';
}

function bindProfileSwitcher({ loadUsers, signIn, onSignedIn, avatarHtml }) {
  const dialog = document.getElementById('profile-switcher');
  const list = document.getElementById('login-users');
  const message = document.getElementById('login-message');
  const cancel = document.getElementById('login-cancel');
  const retry = document.getElementById('login-retry');
  const cardTemplate = document.getElementById('profile-card-template');
  const passwordTemplate = document.getElementById('profile-password-template');
  let current = null;
  let signingIn = false;
  let loadId = 0;

  function collapsePassword() {
    list.querySelector('.profile-password')?.remove();
    list.querySelector('[aria-expanded="true"]')?.setAttribute('aria-expanded', 'false');
    cancel.hidden = !current;
    message.textContent = '';
  }

  function dismiss() {
    if (signingIn) return;
    if (!current) {
      const choice = list.querySelector('[aria-expanded="true"]');
      if (choice) {
        collapsePassword();
        choice.focus();
      }
      return;
    }
    dialog.close();
    list.replaceChildren();
    document.getElementById('nav-user-avatar').focus();
  }

  async function login(username, password = '') {
    if (signingIn) return;
    signingIn = true;
    dialog.setAttribute('aria-busy', 'true');
    list.inert = true;
    cancel.disabled = true;
    message.textContent = '';
    let result;
    try {
      result = await signIn(username, password);
    } catch {
      result = { success: false, error: 'تعذر تسجيل الدخول. حاول مرة أخرى.' };
    } finally {
      signingIn = false;
      dialog.removeAttribute('aria-busy');
      list.inert = false;
      cancel.disabled = false;
    }

    if (!result.success) {
      message.textContent = result.error;
      const input = list.querySelector('input');
      if (input) {
        input.value = '';
        input.focus();
      } else {
        retry.hidden = false;
        retry.focus();
      }
      return;
    }

    dialog.close();
    list.replaceChildren();
    await onSignedIn(result.user);
  }

  function expandPassword(card, user) {
    const button = card.querySelector('.profile-choice');
    const expanded = button.getAttribute('aria-expanded') === 'true';
    collapsePassword();
    if (expanded) return;

    cancel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const form = passwordTemplate.content.firstElementChild.cloneNode(true);
    const input = form.querySelector('input');
    const reveal = form.querySelector('.profile-reveal');
    input.addEventListener('invalid', () => input.setCustomValidity('أدخل كلمة المرور'));
    input.addEventListener('input', () => input.setCustomValidity(''));
    reveal.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      reveal.setAttribute('aria-pressed', String(show));
      reveal.setAttribute('aria-label', show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور');
      input.focus();
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      login(user.username, input.value);
    });
    card.append(form);
    input.focus();
  }

  function createCard(user) {
    const card = cardTemplate.content.firstElementChild.cloneNode(true);
    const choice = card.querySelector('.profile-choice');
    const active = user.username === current?.username;
    const name = user.display_name || user.username;
    card.dataset.loginUsername = user.username;
    card.querySelector('.profile-avatar').innerHTML = avatarHtml(user, 'login-user-avatar');
    card.querySelector('.profile-name').textContent = name;
    card.querySelector('.profile-role').textContent = userRoleLabel(user.role);
    if (active) {
      choice.disabled = true;
      choice.setAttribute('aria-current', 'true');
      card.querySelector('.profile-current').hidden = false;
    } else {
      const action = user.role === APP_USER_ROLES.ADMIN ? 'تسجيل الدخول كمدير' : 'تسجيل الدخول';
      choice.title = action + ' · ' + user.username;
      choice.setAttribute('aria-label', action + ' · ' + name);
      if (user.has_password) {
        card.querySelector('.profile-lock').hidden = false;
        choice.setAttribute('aria-expanded', 'false');
        choice.addEventListener('click', () => expandPassword(card, user));
      } else {
        choice.addEventListener('click', () => login(user.username));
      }
    }
    return card;
  }

  async function refresh() {
    const request = ++loadId;
    list.replaceChildren();
    retry.hidden = true;
    message.textContent = 'جار تحميل الحسابات…';
    try {
      const users = await loadUsers();
      if (!dialog.open || request !== loadId) return;
      if (users.length) {
        const cards = users.map(createCard);
        list.replaceChildren(...cards);
        const active = list.querySelector('[aria-current]')?.closest('.profile-card');
        if (active) list.prepend(active);
        message.textContent = '';
        list.querySelector('.profile-choice:enabled')?.focus({ preventScroll: true });
        return;
      }
      message.textContent = 'لا توجد حسابات نشطة';
    } catch {
      if (!dialog.open || request !== loadId) return;
      message.textContent = 'تعذر تحميل الحسابات';
    }
    retry.hidden = false;
    retry.focus();
  }

  cancel.addEventListener('click', dismiss);
  retry.addEventListener('click', refresh);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    dismiss();
  });
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dismiss();
  });

  return async function open(user) {
    if (dialog.open) return;
    current = user;
    document.getElementById('profile-title').textContent = user ? 'تبديل الحساب' : 'تسجيل الدخول';
    cancel.hidden = !user;
    dialog.showModal();
    await refresh();
  };
}

module.exports = { bindProfileSwitcher, userRoleLabel };
