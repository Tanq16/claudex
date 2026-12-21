(() => {
    const AWAY = 60 * 60 * 1000;
    const WARN = 7 * 24 * 60 * 60 * 1000;
    let el = null;
    let panel = null;
    let sheet = null;
    let away = 0;
    let machine = null;
    let release = null;
    let loading = false;
    let seq = 0;

    const day = (iso) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });

    const loginChip = (l) => {
        if (!l) return '';
        const left = l.loginExpiresAt ? Date.parse(l.loginExpiresAt) - Date.now() : Infinity;
        if (!l.loggedIn || left <= 0) return ui.status('Logged out', 'red');
        if (left < WARN) return ui.status(`Login ends ${day(l.loginExpiresAt)}`, 'peach');
        return `<span ${l.loginExpiresAt ? `data-tip="Login ends ${day(l.loginExpiresAt)}"` : ''}>${ui.status('Logged in', 'green')}</span>`;
    };

    const loginRow = (l) => `<li class="flex items-center gap-3 px-2 py-1.5">
        <span class="grid size-8 shrink-0 place-items-center text-overlay1"><i data-icon="user-round" class="size-4"></i></span>
        <div class="min-w-0 flex-1"><p data-tip="${ui.esc(l.label)}" data-tip-truncate class="${ui.cls.rowText} text-sm text-subtext0">${ui.esc(l.label)}</p><p class="truncate font-mono text-xs text-overlay1">${ui.esc(l.dir)}</p></div>
        ${l.error ? `<span data-tip="${ui.esc(l.error)}">${ui.status('Check failed', 'peach')}</span>` : loginChip(l)}
    </li>`;

    const agentRow = (icon, label, a, chip = '') => {
        const meta = a.missing ? 'Not installed' : a.error ? `<span class="text-red">${ui.esc(a.error)}</span>` : ui.esc(a.version);
        return `<li class="flex items-center gap-3 px-2 py-1.5">
            ${ui.tile(icon, 'neutral', 'sm')}
            <div class="min-w-0 flex-1"><p class="truncate text-sm text-text">${label}</p><p class="truncate font-mono text-xs text-overlay1">${meta}</p></div>
            ${a.missing ? '' : chip}
        </li>`;
    };

    const portRow = (p) => `<li class="flex items-center gap-3 px-2 py-1.5">
        <span class="w-14 shrink-0 font-mono text-sm text-text tabular-nums">${p.port}</span>
        <div class="min-w-0 flex-1">
            <p data-tip="${ui.esc(p.command)}" data-tip-truncate class="${ui.cls.rowText} text-sm text-subtext0">${ui.esc(p.command)}</p>
            <p class="truncate font-mono text-xs text-overlay1">${p.pid} · ${p.addresses.map(ui.esc).join(', ')}</p>
        </div>
    </li>`;

    const bodyHtml = () => {
        if (!machine) return loading ? `<div class="flex flex-col gap-3 px-2 pt-2">${ui.skeleton('h-10 w-full')}${ui.skeleton('h-10 w-full')}${ui.skeleton('h-10 w-2/3')}</div>` : '';
        const m = machine;
        const r = release;
        const offer = offered() ? ui.button(`Update to ${r.latest}`, { icon: 'download', size: 'sm', variant: 'primary', action: 'term-update' }) : '';
        const failed = r?.error ? `<span data-tip="${ui.esc(r.error)}">${ui.status('Check failed', 'peach')}</span>` : '';
        const self = r ? ui.section('claudex', `<ul class="flex flex-col">${agentRow('package', 'claudex', { version: r.version }, offer || failed)}</ul>`) : '';
        const agents = ui.section('Agents', `<ul class="flex flex-col">${agentRow('fa-claude', 'Claude Code', m.claude)}${(m.claude.logins || []).map(loginRow).join('')}${agentRow('antigravity', 'Antigravity', m.agy)}</ul>`);
        const list = m.portsError
            ? `<p class="px-2 text-sm text-red">${ui.esc(m.portsError)}</p>`
            : m.ports.length ? `<ul class="flex flex-col">${m.ports.map(portRow).join('')}</ul>` : '<p class="px-2 text-sm text-overlay1">Nothing is listening</p>';
        return self + agents + ui.section('Listening ports', list, m.ports.length ? ui.count(m.ports.length) : '');
    };

    const offered = () => (release?.latest && release.latest !== release.version ? release.latest : '');

    const paint = () => {
        document.querySelectorAll('[data-machine-body]').forEach((n) => {
            n.innerHTML = bodyHtml();
            ui.icons(n);
        });
        const update = el?.querySelector('[data-rail-update]');
        if (update) {
            update.innerHTML = offered() ? ui.iconButton('download', { tip: `Update to ${offered()}`, variant: 'primary', action: 'term-update', attrs: 'data-tip-side="left"' }) : '';
            ui.icons(update);
        }
        const tools = el?.querySelector('[data-machine-refresh]');
        if (tools) {
            tools.innerHTML = ui.iconButton(loading ? 'loader-circle' : 'refresh-cw', { tip: 'Refresh', size: 'sm', spin: loading, disabled: loading, action: 'term-machine-refresh' });
            ui.icons(tools);
        }
        ui.cursor.resolveAt();
    };

    const load = async () => {
        const mine = ++seq;
        loading = true;
        paint();
        const [m, r] = await Promise.allSettled([api.machine(), api.checkUpdate()]);
        if (mine === seq) {
            if (m.status === 'fulfilled') machine = m.value;
            else ui.toast(`Reading the machine status failed: ${m.reason.message}`, { kind: 'error' });
            release = r.status === 'fulfilled' ? r.value : null;
        }
        if (mine !== seq) return;
        loading = false;
        paint();
    };

    const checkRelease = async () => {
        const mine = seq;
        const r = await api.checkUpdate().catch(() => null);
        if (mine !== seq || !r) return;
        release = r;
        paint();
    };

    const layout = () => `
        <div class="flex h-full min-h-0">
            <div data-term-main class="min-w-0 flex-1 md:data-rail-right:mr-14"><div data-term-slot class="h-full"></div></div>
            <aside data-machine aria-label="Machine" class="ml-4 flex flex-col rounded-3xl bg-mantle max-md:hidden">
                <header class="flex h-14 min-w-60 shrink-0 items-center gap-1 pr-2 pl-5 md:h-16">
                    <h2 class="min-w-0 flex-1 truncate font-display text-[16px] font-medium text-text">Machine</h2>
                    <span data-term-controls></span>
                    <span data-machine-refresh></span>
                    ${ui.iconButton('panel-right-close', { tip: 'Hide machine panel', size: 'sm', action: 'term-machine-toggle' })}
                </header>
                <section data-scroll="lane" class="min-h-0 min-w-60 flex-1 overflow-y-auto px-3 pb-5"><div data-machine-body class="flex flex-col gap-6"></div></section>
            </aside>
            <nav data-rail aria-label="Machine" class="-ml-10 flex w-10 shrink-0 flex-col items-center gap-1 pt-3 max-md:hidden">${ui.iconButton('panel-right-open', { tip: 'Show machine panel', action: 'term-machine-toggle' })}<span data-term-controls data-size="md"></span><span data-rail-update class="empty:hidden"></span></nav>
        </div>`;

    ui.on('term-machine-toggle', () => {
        if (!panel) return;
        panel.toggle();
        el.querySelector(panel.collapsed ? '[data-rail] button' : '[data-machine] [data-action="term-machine-toggle"]')?.focus({ preventScroll: true });
        if (!panel.collapsed) load();
    });
    ui.on('term-machine-refresh', () => load());

    const restartModal = async (tag) => {
        const m = ui.modal.open({ title: `Updating to ${tag}`, icon: 'download', dismissible: false, body: '<div data-update class="text-sm leading-relaxed text-subtext0"></div>', footer: '<span data-update-actions class="flex gap-2"></span>' });
        const say = (html, actions = '') => {
            m.el.querySelector('[data-update]').innerHTML = html;
            const a = m.el.querySelector('[data-update-actions]');
            a.innerHTML = actions;
            ui.icons(m.el);
        };
        const reload = ui.button('Reload', { icon: 'rotate-cw', variant: 'primary', attrs: 'data-reload' });
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-reload]')) location.reload(); });
        say(`<p class="flex items-center gap-2">${ui.spinner('size-4 shrink-0 text-mauve')}Downloading ${ui.esc(tag)}</p>`);
        try {
            await api.update(tag);
        } catch (err) {
            m.close();
            ui.toast(`Update failed: ${err.message}`, { kind: 'error' });
            return;
        }
        say(`<p class="flex items-center gap-2">${ui.spinner('size-4 shrink-0 text-mauve')}claudex is restarting. Reload the page once it answers to load the new frontend.</p>`);
        const started = Date.now();
        let late = false;
        const poll = async () => {
            const v = await api.version().then((x) => x.version, () => '');
            if (v === tag) return say(`<p>claudex ${ui.esc(tag)} is running. Reload the page to load its frontend.</p>`, reload);
            if (!late && Date.now() - started > 60000) {
                late = true;
                say(`<p>claudex ${ui.esc(tag)} has not answered for a minute. Check the terminal running claudex.</p>`, reload);
            }
            setTimeout(poll, 1000);
        };
        setTimeout(poll, 1000);
    };

    ui.on('term-update', async (b) => {
        let r;
        try {
            r = await api.checkUpdate();
        } catch (err) {
            ui.toast(`Checking for an update failed: ${err.message}`, { kind: 'error' });
            return;
        }
        release = r;
        paint();
        const tag = r.latest;
        if (!tag || tag === r.version) return ui.toast(`claudex ${r.version} is the latest release`, { icon: 'circle-check' });
        const busy = Object.entries(r.busy || {});
        const cut = busy.length ? `<span class="mt-3 block">These sessions are busy, and their turns get cut off:</span><span class="mt-1.5 flex flex-col gap-1">${busy.map(([n, items]) => `<span class="block"><span class="text-text">${ui.esc(n)}</span>: ${ui.esc(items.join(', '))}</span>`).join('')}</span>` : '';
        const yes = await ui.confirm({ title: `Update to ${tag}?`, icon: 'download', confirmLabel: 'Update', message: `claudex replaces its binary with ${ui.esc(tag)} and restarts in place. Running sessions respawn with --continue.${cut}` });
        if (yes) restartModal(tag);
    });
    ui.on('term-machine', () => {
        sheet = ui.modal.open({ title: 'Machine', icon: 'server', body: '<div data-machine-body class="flex flex-col gap-6 pb-2"></div>', onClose: () => { sheet = null; } });
        paint();
        load();
    });

    views.terminal = {
        mount(root) {
            el = root;
            clearTimeout(away);
            root.innerHTML = layout();
            const aside = root.querySelector('[data-machine]');
            const main = root.querySelector('[data-term-main]');
            const rail = root.querySelector('[data-rail]');
            panel = ui.sidebar(aside, { key: 'terminal.machine', initial: 320, min: 260, max: 520, side: 'right' });
            const sync = () => {
                rail.style.transition = main.style.transition = aside.style.transition;
                rail.style.opacity = panel.collapsed ? '1' : '0';
                rail.inert = !panel.collapsed;
                main.toggleAttribute('data-rail-right', panel.collapsed);
            };
            panel.onToggle = (collapsed) => {
                sync();
                if (!collapsed) load();
            };
            sync();
            paint();
            if (!ui.media.mobile()) {
                if (panel.collapsed) checkRelease();
                else load();
            }
            (async () => {
                try {
                    await (term.ready ??= term.create().catch((err) => {
                        term.ready = null;
                        throw err;
                    }));
                } catch (err) {
                    ui.toast(`Terminal failed: ${err.message}`, { kind: 'error' });
                    return;
                }
                if (el !== root) return;
                root.querySelector('[data-term-slot]').replaceWith(term.frame);
                term.fit.fit();
                term.frame.dataset.docked = '';
                term.controls();
                if (term.alive) term.xterm.focus();
                else [...term.frame.querySelectorAll('[data-term-controls] button'), ...root.querySelectorAll('[data-term-controls] button')].find((b) => b.checkVisibility({ opacityProperty: true }))?.focus();
            })();
        },

        unmount() {
            term.frame?.remove();
            clearTimeout(away);
            away = setTimeout(() => term.ws?.close(), AWAY);
            sheet?.close();
            seq++;
            loading = false;
            el = null;
            panel = null;
        },
    };
})();
