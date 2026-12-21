views.dashboard = {
    local: { tab: 'active', filter: '', busy: new Map() },
    root: null,
    shape: null,

    mount(el) {
        el.innerHTML = `<section class="flex h-full flex-col gap-3 md:gap-4">
            <header data-dash-header class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-3"></header>
            <div data-dash-body class="min-h-0 flex-1"></div>
        </section>`;
        this.root = el.firstElementChild;
        this.shape = null;
        this.root.addEventListener('ui-change', (e) => {
            if (e.detail.name === 'dash-tab') this.setTab(e.detail.value);
        });
        this.onLive = () => this.paint();
        document.addEventListener('live-summary', this.onLive);
        this.update();
    },

    unmount() {
        document.removeEventListener('live-summary', this.onLive);
        this.root = null;
    },

    update() {
        this.paint();
    },

    paint() {
        if (!this.root || !store.state) return;
        const { projects } = store.state;
        this.renderHeader();
        const shape = projects.length ? 'full' : 'empty';
        if (shape !== this.shape) {
            this.shape = shape;
            this.renderBody();
        }
        if (shape === 'full') {
            this.renderActive();
            this.renderInactive();
        }
        ui.icons(this.root);
        ui.cursor.resolveAt();
    },

    accountLabel(dir) {
        return store.state.accounts.find((a) => a.dir === dir)?.label ?? dir;
    },

    multiAccount() {
        return store.state.accounts.length > 1;
    },

    renderHeader() {
        const { root, projects, accounts } = store.state;
        const active = projects.filter((p) => p.active).length;
        const inactive = projects.length - active;
        const header = this.root.querySelector('[data-dash-header]');
        header.innerHTML = `
            <span class="flex size-10 shrink-0 items-center justify-center rounded-full bg-mantle text-mauve"><i data-icon="folder-tree" class="size-5"></i></span>
            <div class="min-w-0 flex-1">
                <h1 data-tip="${ui.esc(root)}" data-tip-truncate class="${ui.cls.rowText} font-mono text-sm text-text">${ui.esc(root)}</h1>
                <p class="truncate text-xs text-overlay1">${fmt.plural(projects.length, 'project')}${this.multiAccount() ? ` across ${accounts.length} accounts` : ''}</p>
            </div>
            ${projects.length ? `<span class="hidden items-center gap-2 md:flex">
                ${ui.chip(`${active} active`, { tone: active ? 'green' : 'neutral', icon: 'activity' })}
                ${ui.chip(`${inactive} inactive`, { icon: 'moon' })}
            </span>
            <span class="w-full md:hidden">${ui.segmented({
                name: 'dash-tab',
                value: this.local.tab,
                full: true,
                ground: true,
                options: [
                    { value: 'active', label: 'Active', icon: 'activity', count: active },
                    { value: 'inactive', label: 'Inactive', icon: 'folders', count: inactive },
                ],
            })}</span>` : ''}`;
    },

    renderBody() {
        const body = this.root.querySelector('[data-dash-body]');
        if (this.shape === 'empty') {
            body.className = 'min-h-0 flex-1 rounded-3xl bg-mantle';
            body.innerHTML = ui.empty({
                icon: 'folder-plus',
                title: 'No projects yet',
                hint: `Every folder under <span class="font-mono text-subtext0">${ui.esc(store.state.root)}</span> is a project. Start a session in a new one.`,
                action: ui.button('New session', { icon: 'plus', variant: 'primary', action: 'new-session' }),
            });
            return;
        }
        const grid = 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-4 3xl:grid-cols-[repeat(auto-fill,minmax(26rem,1fr))]';
        body.className = 'grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] gap-4 md:grid-cols-[minmax(0,1fr)_20rem] lg:grid-cols-[minmax(0,1fr)_24rem] 3xl:grid-cols-[minmax(0,1fr)_40rem]';
        body.innerHTML = `
            <section data-region="active" class="flex min-h-0 flex-col">
                <header class="flex items-center gap-3 pb-3 pl-1">
                    <h2 class="flex-1 font-display text-[16px] font-medium text-text">Active sessions</h2>
                    ${ui.button('New session', { icon: 'plus', variant: 'primary', size: 'sm', action: 'new-session' })}
                </header>
                <div data-scroll="lane" class="-mr-3.5 min-h-0 flex-1 overflow-y-auto rounded-3xl md:mr-0">
                    <ul data-list="active" class="${grid}"></ul>
                    <section data-sched hidden>
                        <h2 class="pt-6 pb-3 pl-1 font-display text-[16px] font-medium text-text">Schedules</h2>
                        <ul data-list="scheduled" class="${grid}"></ul>
                    </section>
                </div>
            </section>
            <section data-region="inactive" class="flex min-h-0 flex-col rounded-3xl bg-mantle">
                <header class="flex shrink-0 flex-col gap-3 p-3 md:p-4 md:pb-3">
                    <h2 class="px-1 font-display text-[16px] font-medium text-text max-md:hidden">Inactive</h2>
                    <div class="relative">
                        ${ui.search({ name: 'dash-filter', placeholder: 'Filter', value: this.local.filter, attrs: 'data-dash-filter' })}
                        <span data-dash-clear class="absolute top-1/2 right-1 -translate-y-1/2 ${this.local.filter ? '' : 'hidden'}">${ui.iconButton('x', { tip: 'Clear filter', action: 'dash-clear-filter', size: 'sm', variant: 'inset' })}</span>
                    </div>
                </header>
                <div data-scroll="lane" class="min-h-0 flex-1 overflow-y-auto px-2 pb-2 md:px-3 md:pb-3">
                    <ul data-list="inactive" class="flex flex-col gap-1"></ul>
                </div>
            </section>`;
        body.querySelector('[data-dash-filter]').addEventListener('input', (e) => {
            this.local.filter = e.target.value;
            body.querySelector('[data-dash-clear]').classList.toggle('hidden', !this.local.filter);
            this.renderInactive();
            ui.icons(body.querySelector('[data-list="inactive"]'));
        });
        this.applyTab();
    },

    setTab(tab) {
        const regions = this.root?.querySelectorAll('[data-region] > [data-scroll]') ?? [];
        regions.forEach((r) => { if (r.offsetParent) r.closest('[data-region]').dataset.top = r.scrollTop; });
        this.local.tab = tab;
        this.applyTab();
        regions.forEach((r) => { if (r.offsetParent) r.scrollTop = Number(r.closest('[data-region]').dataset.top || 0); });
    },

    applyTab() {
        this.root.querySelectorAll('[data-region]').forEach((r) => {
            r.classList.toggle('max-md:hidden', r.dataset.region !== this.local.tab);
        });
    },

    renderActive() {
        const list = this.root.querySelector('[data-list="active"]');
        const sched = this.root.querySelector('[data-sched]');
        const running = store.state.projects.filter((p) => p.active).sort((a, b) => b.startedAt - a.startedAt);
        const scheduled = running.filter((p) => live.summary[p.name]?.scheduled);
        const active = running.filter((p) => !scheduled.includes(p));
        sched.hidden = !scheduled.length;
        sched.querySelector('ul').innerHTML = scheduled.map((p) => this.card(p)).join('');
        const alone = !running.length;
        list.classList.toggle('h-full', alone);
        if (!active.length) {
            const idle = store.state.projects.length;
            list.innerHTML = `<li class="col-span-full ${alone ? 'h-full' : ''} rounded-3xl bg-mantle">${ui.empty({
                icon: 'moon',
                title: 'No active sessions',
                hint: `${fmt.plural(idle, 'project')} ${idle === 1 ? 'is' : 'are'} idle. Start a session from Inactive, or start something new.`,
                action: ui.button('New session', { icon: 'plus', action: 'new-session' }),
                fill: alone,
            })}</li>`;
            return;
        }
        list.innerHTML = active.map((p) => this.card(p)).join('');
    },

    card(p) {
        const busy = this.local.busy.get(p.name);
        const name = ui.esc(p.name);
        const agy = p.agent === 'antigravity';
        const run = live.summary[p.name];
        const meta = [
            run?.scheduled && { icon: run.hours ? 'clock' : 'repeat', label: 'Schedule', value: ui.esc(views.schedule.cadence(run)) },
            run?.scheduled && { icon: 'calendar-clock', label: 'Next run', value: run.nextAt ? ui.esc(fmt.when(run.nextAt)) : 'Now' },
            !agy && this.multiAccount() && { icon: 'user-round', label: 'Account', value: ui.esc(this.accountLabel(p.account)) },
            { icon: 'plug', label: 'MCP servers', value: p.mcp.length ? `${p.mcp.length} <span class="text-overlay1">${ui.esc(p.mcp.join(', '))}</span>` : '<span class="text-overlay1">None</span>' },
        ].filter(Boolean);
        return `<li>
            <article data-action="dash-open" data-name="${name}" class="flex h-full cursor-pointer flex-col gap-3 rounded-3xl bg-mantle p-4 transition-colors hover:bg-base ${busy ? 'opacity-70' : ''}">
                <header class="flex items-center gap-3">
                    ${ui.tile(agy ? 'orbit' : 'asterisk')}
                    <div class="min-w-0 flex-1">
                        <h3 class="font-display leading-snug font-medium wrap-anywhere text-text"><a href="#/project/${encodeURIComponent(p.name)}" class="${ui.cls.focus}">${name}</a></h3>
                        <p class="truncate font-mono text-xs text-overlay1" data-tip="${ui.esc(p.dir)}" data-tip-truncate>${ui.esc(p.dir)}</p>
                    </div>
                    ${run ? `<span class="flex shrink-0 flex-col items-end gap-1">${live.stateChip(run.state)}${run.pending ? ui.chip(`${run.pending} pending`, { tone: 'yellow', icon: 'shield-question' }) : ''}</span>` : ''}
                </header>
                <dl class="grid grid-cols-2 gap-x-4 gap-y-3">
                    ${meta.map((m) => `<div class="min-w-0">
                        <dt class="flex items-center gap-1.5 text-xs text-overlay1"><i data-icon="${m.icon}" class="size-3.5"></i>${m.label}</dt>
                        <dd class="mt-0.5 truncate text-sm text-subtext1">${m.value}</dd>
                    </div>`).join('')}
                </dl>
                <footer class="mt-auto flex items-center gap-2">
                    ${ui.button(busy === 'restart' ? 'Restarting' : 'Restart', { icon: busy === 'restart' ? 'loader-circle' : 'rotate-cw', spin: busy === 'restart', size: 'sm', action: 'dash-restart', disabled: !!busy, attrs: `data-name="${name}"` })}
                    ${ui.button(busy === 'stop' ? 'Stopping' : 'Stop', { icon: busy === 'stop' ? 'loader-circle' : 'square', spin: busy === 'stop', size: 'sm', variant: 'danger', action: 'dash-stop', disabled: !!busy, attrs: `data-name="${name}"` })}
                </footer>
            </article>
        </li>`;
    },

    renderInactive() {
        const list = this.root.querySelector('[data-list="inactive"]');
        const inactive = store.state.projects.filter((p) => !p.active);
        const q = this.local.filter.trim();
        const rows = q
            ? inactive.map((p) => ({ p, s: ui.fuzzy(q, `${p.name} ${p.dir}`) })).filter((m) => m.s >= 0).sort((a, b) => b.s - a.s || b.p.lastActive - a.p.lastActive).map((m) => m.p)
            : inactive;
        list.classList.toggle('h-full', !rows.length);
        if (!inactive.length) {
            list.innerHTML = `<li class="h-full">${ui.empty({ icon: 'check-check', title: 'Everything is running', hint: 'Every project has an active session.' })}</li>`;
            return;
        }
        if (!rows.length) {
            list.innerHTML = `<li class="h-full">${ui.empty({
                icon: 'search-x',
                title: 'No matches',
                hint: `No directory matches <span class="font-mono text-subtext0">${ui.esc(q)}</span>.`,
                action: ui.button('Clear filter', { icon: 'x', size: 'sm', variant: 'ghost', action: 'dash-clear-filter' }),
            })}</li>`;
            return;
        }
        list.innerHTML = rows.slice(0, LIST_CAP).map((p) => this.row(p)).join('') + moreRow(rows);
    },

    row(p) {
        const name = ui.esc(p.name);
        const exited = live.summary[p.name]?.state === 'exited';
        return `<li class="flex items-center gap-3 ${ui.cls.row} py-2.5 pr-2 pl-3">
            <span class="min-w-0 flex-1">
                <span class="flex items-baseline gap-2">
                    <span class="min-w-0 text-sm font-medium wrap-anywhere text-text">${name}</span>
                    ${exited ? `<span class="shrink-0 self-center">${live.stateChip('exited')}</span>` : ''}
                    <span class="shrink-0 text-xs text-overlay1" data-tip="Last active">${ui.esc(ui.timeAgo(p.lastActive))}</span>
                </span>
                <span class="block truncate font-mono text-xs text-overlay1" data-tip="${ui.esc(p.dir)}" data-tip-truncate>${ui.esc(p.dir)}</span>
                ${p.agent === 'antigravity'
                    ? '<span class="mt-0.5 flex items-center gap-1.5 text-xs text-overlay1"><i data-icon="orbit" class="size-3 shrink-0"></i><span class="truncate">Antigravity</span></span>'
                    : this.multiAccount() ? `<span class="mt-0.5 flex items-center gap-1.5 text-xs text-overlay1"><i data-icon="user-round" class="size-3 shrink-0"></i><span class="truncate">${ui.esc(this.accountLabel(p.account))}</span></span>` : ''}
            </span>
            ${ui.iconButton('plus', { tip: 'New session', size: 'sm', variant: 'secondary', action: 'dash-new', attrs: `data-name="${name}"` })}
            ${ui.iconButton('folder-open', { tip: 'Browse files', size: 'sm', action: 'dash-open', attrs: `data-name="${name}"` })}
        </li>`;
    },

    async run(name, kind, label, fn, success) {
        this.local.busy.set(name, kind);
        this.paint();
        await app.act(label, fn, { success });
        this.local.busy.delete(name);
        this.paint();
    },
};

ui.on('dash-open', (el) => app.go(`#/project/${encodeURIComponent(el.dataset.name)}`));

ui.on('dash-restart', (el) => {
    const { name } = el.dataset;
    views.dashboard.run(name, 'restart', 'Restart', () => api.restart(name), `${name} restarted with --continue`);
});

ui.on('dash-stop', async (el) => {
    const { name } = el.dataset;
    const p = store.state.projects.find((x) => x.name === name);
    const ok = await ui.confirm({
        title: `Stop ${name}?`,
        icon: 'square',
        message: `This stops the ${p?.agent === 'antigravity' ? 'agy' : 'claude'} process, its turn, and its background tasks. The conversation stays on disk, so Continue picks it up.`,
        confirmLabel: 'Stop session',
        danger: true,
    });
    if (ok) views.dashboard.run(name, 'stop', 'Stop', () => api.stop(name), `${name} stopped`);
});

ui.on('dash-new', (el) => views.newSession.open({ name: el.dataset.name }));

ui.on('dash-clear-filter', () => {
    const input = views.dashboard.root?.querySelector('[data-dash-filter]');
    if (!input) return;
    input.value = '';
    input.dispatchEvent(new Event('input'));
    input.focus();
});
