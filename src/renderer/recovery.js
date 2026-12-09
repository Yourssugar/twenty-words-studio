'use strict';
// "Забыли пароль?" на экране входа и почта для восстановления в Профиле.
// Сервер: recovery.go. Код приходит только на почту, которую человек подтвердил сам.

const RECOVERY_ERRORS = {
  mail_off: tr('На сервере пока не настроена почта. Напишите админу: он выдаст код сброса пароля.'),
  bad_mail_code: tr('Код не подходит: опечатка, он истёк (30 минут) или логин другой.'),
  code_burned: tr('Слишком много неверных попыток, код больше не действует. Запросите новый.'),
  too_many_mails: tr('Писем уже было 3 за час. Подождите и попробуйте снова.'),
  bad_email: tr('Проверьте адрес почты.'),
};
const recErr = (code) => RECOVERY_ERRORS[code] || errText(code);

// ---------- экран входа ----------

async function forgotPassword() {
  const who = h('input', { placeholder: tr('логин или почта'), spellcheck: 'false', autocomplete: 'username' });
  who.value = $('f-login').value.trim();
  const err = h('p', { class: 'error', role: 'alert' });
  setTimeout(() => who.focus());
  for (;;) {
    const body = h('div', { class: 'col gap-s' },
      h('p', { text: tr('Код придёт на почту, которую вы подтвердили в Профиле. Если почту не подтверждали, сбросить пароль может админ.') }),
      h('label', { class: 'field' }, h('span', { text: tr('Логин или почта') }), who),
      err);
    if (!(await modal({ title: tr('Забыли пароль?'), body, ok: tr('Прислать код') }))) return;
    const value = who.value.trim();
    if (!value) {
      err.textContent = tr('Введите логин или почту.');
      continue;
    }
    try {
      await call(studio.auth.forgot(value));
      return enterMailCode(value.includes('@') ? '' : value);
    } catch (e) {
      err.textContent = recErr(e.code);
      if (e.code === 'mail_off') {
        await modal({ title: tr('Забыли пароль?'), body: recErr('mail_off'), ok: tr('Понятно'), single: true });
        return;
      }
    }
  }
}

async function enterMailCode(login) {
  const fLogin = h('input', { spellcheck: 'false', autocomplete: 'username', placeholder: tr('логин из письма') });
  fLogin.value = login;
  const fCode = h('input', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, placeholder: tr('6 цифр') });
  const fPass = h('input', { type: 'password', autocomplete: 'new-password', placeholder: tr('от 10 символов') });
  const fPass2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('p', { class: 'error', role: 'alert' });
  setTimeout(() => (login ? fCode : fLogin).focus());
  for (;;) {
    const body = h('div', { class: 'col gap-s' },
      h('p', { text: tr('Если у аккаунта есть подтверждённая почта, на неё ушло письмо с кодом. Оно может идти пару минут, загляните и в «Спам».') }),
      h('label', { class: 'field' }, h('span', { text: tr('Логин') }), fLogin),
      h('label', { class: 'field' }, h('span', { text: tr('Код из письма') }), fCode),
      h('label', { class: 'field' }, h('span', { text: tr('Новый пароль') }), fPass),
      h('label', { class: 'field' }, h('span', { text: tr('Новый пароль ещё раз') }), fPass2),
      h('p', { class: 'muted small', text: tr('После смены пароля другие устройства выйдут из аккаунта, а память Юны очистится: она зашифрована старым паролем.') }),
      err);
    if (!(await modal({ title: tr('Новый пароль'), body, ok: tr('Сменить пароль') }))) return;
    if (fPass.value !== fPass2.value) {
      err.textContent = tr('Пароли не совпадают.');
      continue;
    }
    try {
      await call(studio.auth.resetByMail(fLogin.value.trim().toLowerCase(), fCode.value.replace(/\s+/g, ''), fPass.value));
      fPass.value = fPass2.value = '';
      toast(tr('Пароль изменён.'));
      enterApp();
      return;
    } catch (e) {
      err.textContent = recErr(e.code);
      if (e.code === 'code_burned') fCode.value = '';
    }
  }
}

$('auth-forgot').addEventListener('click', forgotPassword);

// ---------- Профиль: почта для восстановления ----------

async function renderMailCard() {
  const box = $('prof-mail');
  if (!box) return;
  let st;
  try {
    st = await call(studio.email.get());
  } catch (e) {
    box.innerHTML = '';
    box.append(h('p', { class: 'muted small', text: e.code === 'http_404' || e.code === 'not_found' ? tr('Появится после обновления сервера.') : errText(e.code) }));
    return;
  }
  box.innerHTML = '';
  if (!st.mail) box.append(h('p', { class: 'muted small', text: tr('На сервере пока не настроена отправка писем. Почту можно будет подтвердить позже, а пароль пока сбрасывает админ.') }));
  if (st.email && st.verified) {
    box.append(h('p', {}, tr('Подтверждена: '), h('b', { text: st.email }), tr('. Если забудете пароль, код придёт сюда.')));
  } else {
    box.append(h('p', { class: 'muted small', text: tr('Почта нужна, чтобы самому сбросить пароль, если забудете его. В чате она не показывается.') }));
  }
  const input = h('input', { type: 'email', maxlength: 120, placeholder: 'you@example.com', spellcheck: 'false' });
  input.value = st.pending || (!st.verified && (st.email || st.suggested)) || '';
  const send = h('button', { class: 'btn', type: 'button', text: st.verified ? tr('Сменить почту') : tr('Прислать код'), disabled: !st.mail });
  box.append(h('div', { class: 'row gap-s' }, input, send));

  const code = h('input', { inputmode: 'numeric', maxlength: 6, placeholder: tr('код из письма'), autocomplete: 'one-time-code' });
  const ok = h('button', { class: 'btn btn-accent', type: 'button', text: tr('Подтвердить') });
  const codeRow = h('div', { class: 'row gap-s' }, code, ok);
  const hint = h('p', { class: 'muted small' });
  codeRow.hidden = hint.hidden = !st.pending;
  if (st.pending) hint.textContent = tr('Код отправлен на {0}. Он действует 30 минут.', st.pending);
  box.append(hint, codeRow);

  send.onclick = async () => {
    send.disabled = true;
    try {
      const r = await call(studio.email.set(input.value.trim()));
      hint.textContent = tr('Код отправлен на {0}. Письмо может идти пару минут, загляните и в «Спам».', r.pending);
      hint.hidden = codeRow.hidden = false;
      code.focus();
    } catch (e) {
      toast(recErr(e.code));
    } finally {
      send.disabled = false;
    }
  };
  ok.onclick = async () => {
    ok.disabled = true;
    try {
      await call(studio.email.confirm(code.value.replace(/\s+/g, '')));
      toast(tr('Почта подтверждена.'));
      renderMailCard();
    } catch (e) {
      toast(recErr(e.code));
      ok.disabled = false;
    }
  };
}
