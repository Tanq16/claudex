(() => {
    const AWAY = 60 * 60 * 1000;
    const WARN = 7 * 24 * 60 * 60 * 1000;
    let el = null;
    let panel = null;
    let sheet = null;
    let away = 0;
    let machine = null;
    let loading = false;
    let seq = 0;

    const section = (title, body, aside = '') => `<section><header class="mb-2 flex h-8 items-center gap-2 px-2"><h3 class="${ui.cls.label} flex-1">${title}</h3>${aside}</header>${body}</section>`;

    const day = (iso) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });

    const loginChip = (l) => {
        if (!l) return '';
        const left = l.loginExpiresAt ? Date.parse(l.loginExpiresAt) - Date.now() : Infinity;
        if (!l.loggedIn || left <= 0) return ui.status('Logged out', 'red');
        if (left < WARN) return ui.status(`Login ends ${day(l.loginExpiresAt)}`, 'peach');
        return `<span ${l.loginExpiresAt ? `data-tip="Login ends ${day(l.loginExpiresAt)}"` : ''}>${ui.status('Logged in', 'green')}</span>`;
    };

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
        if (!machine) return `<div class="flex flex-col gap-3 px-2 pt-2">${ui.skeleton('h-10 w-full')}${ui.skeleton('h-10 w-full')}${ui.skeleton('h-10 w-2/3')}</div>`;
        const m = machine;
        const agents = section('Agents', `<ul class="flex flex-col">${agentRow('asterisk', 'Claude Code', m.claude, loginChip(m.claude.login))}${agentRow('orbit', 'Antigravity', m.agy)}</ul>`);
        const list = m.portsError
            ? `<p class="px-2 text-sm text-red">${ui.esc(m.portsError)}</p>`
            : m.ports.length ? `<ul class="flex flex-col">${m.ports.map(portRow).join('')}</ul>` : '<p class="px-2 text-sm text-overlay1">Nothing is listening</p>';
        return agents + section('Listening ports', list, m.ports.length ? ui.count(m.ports.length) : '');
    };

    const paint = () => {
        document.querySelectorAll('[data-machine-body]').forEach((n) => {
            n.innerHTML = bodyHtml();
            ui.icons(n);
        });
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
        try {
            const m = await api.machine();
            if (mine === seq) machine = m;
        } catch (err) {
            if (mine === seq) ui.toast(`Reading the machine status failed: ${err.message}`, { tone: 'red', icon: 'circle-alert' });
        }
        if (mine !== seq) return;
        loading = false;
        paint();
    };

    const layout = () => `
        <div class="flex h-full min-h-0">
            <div data-term-main class="min-w-0 flex-1 md:data-rail-right:mr-14"><div data-term-slot class="h-full"></div></div>
            <aside data-machine aria-label="Machine" class="ml-4 flex flex-col rounded-3xl bg-mantle max-md:hidden">
                <header class="flex h-14 min-w-60 shrink-0 items-center gap-1 pr-2 pl-5 md:h-16">
                    <h2 class="min-w-0 flex-1 truncate font-display text-[16px] font-medium text-text">Machine</h2>
                    <span data-machine-refresh></span>
                    ${ui.iconButton('panel-right-close', { tip: 'Hide machine panel', size: 'sm', action: 'term-machine-toggle' })}
                </header>
                <section data-scroll="lane" class="min-h-0 min-w-60 flex-1 overflow-y-auto px-3 pb-5"><div data-machine-body class="flex flex-col gap-6"></div></section>
            </aside>
            <nav data-rail aria-label="Machine" class="-ml-10 flex w-10 shrink-0 flex-col items-center gap-1 pt-3 max-md:hidden">${ui.iconButton('panel-right-open', { tip: 'Show machine panel', action: 'term-machine-toggle' })}</nav>
        </div>`;

    ui.on('term-machine-toggle', () => {
        if (!panel) return;
        panel.toggle();
        el.querySelector(panel.collapsed ? '[data-rail] button' : '[data-machine] [data-action="term-machine-toggle"]')?.focus({ preventScroll: true });
        if (!panel.collapsed) load();
    });
    ui.on('term-machine-refresh', () => load());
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
            panel.onToggle = sync;
            sync();
            paint();
            if (!panel.collapsed && !ui.media.mobile()) load();
            (async () => {
                await (term.ready ??= term.create());
                if (el !== root) return;
                root.querySelector('[data-term-slot]').replaceWith(term.frame);
                term.fit.fit();
                if (!term.ws) term.start();
                else if (term.alive) term.xterm.focus();
                ui.cursor.resolveAt();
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
