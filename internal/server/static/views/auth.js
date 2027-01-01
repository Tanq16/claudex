views.auth = (() => {
    let flash = '';

    const card = (title, body) => `<div data-scroll="lane" class="-mr-3.5 grid h-full overflow-y-auto">
        <section class="${ui.cls.panel} m-auto flex w-full max-w-sm flex-col gap-5 p-6 sm:p-8">
            <div class="flex items-center gap-3"><img src="/static/icons/logo.svg" alt="" draggable="false" class="size-11"><span class="font-display text-xl font-medium text-strong">ClaudeX</span></div>
            ${title ? `<h1 class="font-display text-2xl text-strong">${ui.esc(title)}</h1>` : ''}
            ${body}
        </section>
    </div>`;

    const submit = (label, icon) => ui.button(label, { icon, variant: 'primary', type: 'submit', attrs: 'data-submit' });
    const password = (name, autocomplete) => ui.input({ name, type: 'password', autocomplete });

    const screens = {
        setup: () => card('Set up ClaudeX', `<form novalidate class="flex flex-col gap-4">
            ${ui.field('Setup token', ui.input({ name: 'token', mono: true, placeholder: 'From the server log', attrs: 'autofocus' }))}
            ${ui.field('Username', ui.input({ name: 'username', autocomplete: 'username' }))}
            ${ui.field('Password', password('password', 'new-password'), { hint: 'At least 12 characters' })}
            ${ui.field('Confirm password', password('confirm', 'new-password'))}
            ${submit('Create account', 'user-round-plus')}
        </form>`),
        login: () => card('', `<form novalidate class="flex flex-col gap-4">
            ${ui.field('Username', ui.input({ name: 'username', autocomplete: 'username', attrs: 'autofocus' }))}
            ${ui.field('Password', password('password', 'current-password'))}
            ${submit('Sign in', 'log-in')}
        </form>`),
        code: () => card('Enter your code', `<form novalidate class="flex flex-col gap-4">
            ${ui.field('Code', ui.input({ name: 'code', mono: true, autocomplete: 'one-time-code', placeholder: '000000', attrs: 'inputmode="numeric" maxlength="6" autofocus' }))}
            ${submit('Verify', 'shield-check')}
            <a href="#/login" class="self-center rounded-full px-3 py-1 text-sm text-info-text hover:underline ${ui.cls.focus}">Use a different account</a>
        </form>`),
    };

    const steps = {
        async setup(get) {
            if (get('password').value !== get('confirm').value) throw Object.assign(new Error('The passwords do not match'), { field: 'confirm' });
            await api.auth.setup(get('token').value, get('username').value, get('password').value);
            await app.signedIn();
        },
        async login(get) {
            const r = await api.auth.login(get('username').value, get('password').value);
            if (r.next === 'code') return app.go('#/code');
            await app.signedIn();
        },
        async code(get) {
            try {
                await api.auth.code(get('code').value);
            } catch (err) {
                if (!err.data?.restart) throw err;
                flash = err.message;
                return app.go('#/login');
            }
            await app.signedIn();
        },
    };

    const fallback = { setup: 'token', login: 'password', code: 'code' };

    return {
        mount(el, [mode]) {
            el.innerHTML = screens[mode]();
            ui.icons(el);
            const form = el.querySelector('form');
            const get = (name) => form.querySelector(`[data-name="${name}"]`);
            if (flash && mode === 'login') ui.invalid(get('password'), flash);
            flash = '';
            form.querySelector('[autofocus]').focus();
            form.addEventListener('input', (e) => {
                if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target);
            });
            let busy = false;
            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                if (busy) return;
                busy = true;
                const btn = form.querySelector('[data-submit]');
                const idle = btn.outerHTML;
                btn.outerHTML = ui.button({ setup: 'Creating account', login: 'Signing in', code: 'Verifying' }[mode], { icon: 'loader-circle', spin: true, disabled: true, variant: 'primary', type: 'submit', attrs: 'data-submit' });
                ui.icons(form);
                ui.cursor.busy(true);
                try {
                    await steps[mode](get);
                } catch (err) {
                    const input = get(err.field || err.data?.field || fallback[mode]) || get(fallback[mode]);
                    if (input?.isConnected) {
                        ui.invalid(input, err.message);
                        input.focus();
                    }
                } finally {
                    ui.cursor.busy(false);
                    busy = false;
                    const live = form.isConnected && form.querySelector('[data-submit]');
                    if (live) {
                        live.outerHTML = idle;
                        ui.icons(form);
                    }
                    ui.cursor.resolveAt();
                }
            });
        },
    };
})();
