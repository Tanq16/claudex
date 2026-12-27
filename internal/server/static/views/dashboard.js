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
        this.resized = new ResizeObserver(() => this.fitTables());
        document.fonts.ready.then(() => this.fitTables());
        this.update();
    },

    unmount() {
        document.removeEventListener('live-summary', this.onLive);
        this.resized.disconnect();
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

    renderHeader() {
        const { root, projects, accounts } = store.state;
        const active = projects.filter((p) => p.active).length;
        const inactive = projects.length - active;
        const header = this.root.querySelector('[data-dash-header]');
        ui.redraw(header, `
            <span class="flex size-10 shrink-0 items-center justify-center rounded-full bg-mantle text-mauve"><i data-icon="folder-tree" class="size-5"></i></span>
            <div class="min-w-0 flex-1">
                <h1 data-tip="${ui.esc(root)}" data-tip-truncate class="${ui.cls.rowText} font-mono text-sm text-text">${ui.esc(root)}</h1>
                <p class="truncate text-xs text-overlay1">${fmt.plural(projects.length, 'project')}${agent.multi() ? ` across ${accounts.length} accounts` : ''}</p>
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
            })}</span>` : ''}`);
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
        body.className = 'grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] gap-4 md:grid-cols-[minmax(0,1fr)_20rem] lg:grid-cols-[minmax(0,1fr)_24rem] 3xl:grid-cols-[minmax(0,1fr)_40rem]';
        body.innerHTML = `
            <section data-region="active" class="flex min-h-0 flex-col">
                <div data-scroll="lane" class="-mr-3 flex min-h-0 sm:-mr-3.5 flex-1 flex-col gap-4 overflow-y-auto">
                    <section data-panel="active" class="flex shrink-0 flex-col rounded-3xl bg-mantle p-3 md:p-4">
                        <header class="flex items-center gap-3 px-1 pb-3">
                            <h2 class="flex-1 font-display text-[16px] font-medium text-text">Active sessions</h2>
                            ${ui.button('New session', { icon: 'plus', variant: 'primary', size: 'sm', action: 'new-session' })}
                        </header>
                        <div data-list="active" class="min-w-0 flex-1 overflow-x-clip"></div>
                    </section>
                    <section data-panel="scheduled" hidden class="shrink-0 rounded-3xl bg-mantle p-3 md:p-4">
                        <h2 class="px-1 pb-3 font-display text-[16px] font-medium text-text">Schedules</h2>
                        <div data-list="scheduled" class="min-w-0 overflow-x-clip"></div>
                    </section>
                </div>
            </section>
            <section data-region="inactive" class="flex min-h-0 flex-col rounded-3xl bg-mantle">
                <header class="flex shrink-0 flex-col gap-3 p-3 md:p-4 md:pb-3">
                    <h2 class="flex min-h-8 items-center px-1 font-display text-[16px] font-medium text-text max-md:hidden">Inactive</h2>
                    <div class="flex items-center gap-2">
                        <span class="relative block min-w-0 flex-1">
                            ${ui.search({ name: 'dash-filter', placeholder: 'Filter', value: this.local.filter, attrs: 'data-dash-filter' })}
                            <span data-dash-clear class="absolute top-1/2 right-1 -translate-y-1/2 ${this.local.filter ? '' : 'hidden'}">${ui.iconButton('x', { tip: 'Clear filter', action: 'dash-clear-filter', size: 'sm', variant: 'inset' })}</span>
                        </span>
                        ${ui.iconButton('refresh-cw', { tip: 'Refresh projects', action: 'dash-refresh', variant: 'secondary' })}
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
        this.resized.disconnect();
        this.resized.observe(body.querySelector('[data-region="active"]'));
    },

    setTab(tab) {
        const regions = this.root?.querySelectorAll('[data-region] > [data-scroll]') ?? [];
        regions.forEach((r) => { if (r.offsetParent) r.closest('[data-region]').dataset.top = r.scrollTop; });
        this.local.tab = tab;
        this.applyTab();
        regions.forEach((r) => { if (r.offsetParent) r.scrollTop = Number(r.closest('[data-region]').dataset.top || 0); });
        this.fitTables();
    },

    applyTab() {
        this.root.querySelectorAll('[data-region]').forEach((r) => {
            r.classList.toggle('max-md:hidden', r.dataset.region !== this.local.tab);
        });
    },

    renderActive() {
        const running = store.state.projects.filter((p) => p.active).sort((a, b) => a.name.localeCompare(b.name));
        const scheduled = running.filter((p) => live.summary[p.name]?.scheduled);
        const active = running.filter((p) => !scheduled.includes(p));
        const alone = !running.length;
        const idle = store.state.projects.length - running.length;
        const panel = this.root.querySelector('[data-panel="active"]');
        panel.classList.toggle('flex-1', alone);
        this.root.querySelector('[data-panel="scheduled"]').hidden = !scheduled.length;
        this.draw('active', active.length ? this.table(active) : ui.empty({
            icon: 'moon',
            title: 'No active sessions',
            hint: idle ? `${fmt.plural(idle, 'project')} ${idle === 1 ? 'is' : 'are'} idle. Start a session from Inactive, or start something new.` : 'Start something new.',
            fill: alone,
        }));
        this.draw('scheduled', scheduled.length ? this.table(scheduled, true) : '');
    },

    draw(name, html) {
        const host = this.root.querySelector(`[data-list="${name}"]`);
        if (host._html === html) return;
        host._html = html;
        ui.redraw(host, html);
        this.fitTables();
    },

    table(rows, scheduled = false) {
        const mcp = rows.some((p) => p.mcp.length);
        const th = 'px-3 pb-2 text-left text-[11px] font-medium uppercase tracking-wider whitespace-nowrap text-overlay1';
        const head = (label, cls = '') => `<th class="${th} group-data-stack/t:hidden ${cls}">${label}</th>`;
        return `<table class="group/t w-full border-separate border-spacing-0 text-sm">
            <thead class="group-data-stack/t:sr-only"><tr>
                <th class="${th}">Project</th>
                ${head('Status')}
                ${scheduled ? `${head('Schedule')}${head('Next run')}` : ''}
                ${mcp ? head('MCP servers') : ''}
                ${head('Path', 'group-data-pathless/t:hidden')}
                <th class="w-px"><span class="sr-only">Actions</span></th>
            </tr></thead>
            <tbody>${rows.map((p) => this.tableRow(p, { scheduled, mcp })).join('')}</tbody>
        </table>`;
    },

    tableRow(p, { scheduled, mcp }) {
        const busy = this.local.busy.get(p.name);
        const name = ui.esc(p.name);
        const run = live.summary[p.name];
        const cadence = scheduled ? ui.esc(views.schedule.cadence(run)) : '';
        const next = scheduled ? (run.nextAt ? ui.esc(fmt.when(run.nextAt)) : 'Now') : '';
        const servers = ui.esc(p.mcp.join(', '));
        const status = `${run ? live.stateChip(run.state) : ''}${run?.pending ? `<span data-tip="${fmt.plural(run.pending, 'approval')} pending" class="flex">${ui.count(run.pending, 'yellow')}</span>` : ''}`;
        const cell = (html, cls = '') => `<td class="px-3 py-1.5 whitespace-nowrap group-data-stack/t:hidden ${cls}">${html}</td>`;
        const line = (icon, text) => `<span class="mt-0.5 hidden items-start gap-1.5 text-xs wrap-anywhere text-overlay1 group-data-stack/t:flex"><i data-icon="${icon}" class="mt-0.5 size-3 shrink-0"></i>${text}</span>`;
        const act = (kind, label, doing, icon, variant) => ui.button(busy === kind ? doing : label, { icon: busy === kind ? 'loader-circle' : icon, spin: busy === kind, size: 'sm', variant, collapse: true, action: `dash-${kind}`, disabled: !!busy, attrs: `data-name="${name}" aria-label="${label} ${name}"` });
        return `<tr data-action="dash-open" data-name="${name}" class="cursor-pointer transition-colors hover:bg-surface0/50 [&>td:first-child]:rounded-l-2xl [&>td:last-child]:rounded-r-2xl ${busy ? 'opacity-70' : ''}">
            <td class="py-1.5 pr-3 pl-1"><span class="flex items-center gap-2">
                ${agent.mark(p, { size: 'sm', cls: 'text-overlay1' })}
                <span class="min-w-0">
                    <span class="flex flex-wrap items-center gap-x-2 gap-y-1"><a href="#/project/${encodeURIComponent(p.name)}" class="rounded-lg font-medium whitespace-nowrap text-text group-data-stack/t:whitespace-normal group-data-stack/t:wrap-anywhere ${ui.cls.focus}">${name}</a><span class="hidden items-center gap-1.5 whitespace-nowrap group-data-stack/t:flex">${status}</span></span>
                    ${scheduled ? line(run.hours ? 'clock' : 'repeat', `${cadence} · ${next}`) : ''}
                    ${servers ? line('plug', servers) : ''}
                </span>
            </span></td>
            ${cell(`<span class="flex items-center gap-1.5">${status}</span>`)}
            ${scheduled ? `${cell(cadence, 'text-subtext0')}${cell(next, 'text-subtext0 tabular-nums')}` : ''}
            ${mcp ? cell(`<span data-mcp="${servers}">${servers}</span>`, 'text-subtext0') : ''}
            ${cell(`<span data-tip="${ui.esc(p.dir)}" data-tip-truncate class="block max-w-96 truncate">${ui.esc(p.dir)}</span>`, 'font-mono text-xs text-overlay1 group-data-pathless/t:hidden')}
            <td class="w-px py-1.5 pr-2 pl-3 group-data-stack/t:pl-1"><span class="flex justify-end gap-2 group-data-tight/t:gap-1">${act('restart', 'Restart', 'Restarting', 'rotate-cw')}${act('stop', 'Stop', 'Stopping', 'square', 'danger')}</span></td>
        </tr>`;
    },

    fitTables() {
        this.root?.querySelectorAll('[data-list] > table').forEach((table) => {
            if (table.checkVisibility()) this.fit(table);
        });
    },

    fit(table) {
        const over = () => table.offsetWidth > table.parentElement.clientWidth;
        const lists = [...table.querySelectorAll('[data-mcp]')].map((el) => {
            const names = el.dataset.mcp.split(', ');
            return { el, names, shown: names.length };
        });
        const show = (x, n) => {
            x.shown = n;
            const more = x.names.length - n;
            x.el.textContent = `${x.names.slice(0, n).join(', ')}${more ? ` +${more}` : ''}`;
            if (more) x.el.dataset.tip = x.names.join(', ');
            else delete x.el.dataset.tip;
        };
        const steps = ['pathless', 'tight'];
        [...steps, 'stack'].forEach((k) => delete table.dataset[k]);
        lists.forEach((x) => show(x, x.names.length));
        for (const k of steps) if (over()) table.dataset[k] = '';
        while (over()) {
            const widest = lists.filter((x) => x.shown > 1).sort((a, b) => b.el.offsetWidth - a.el.offsetWidth)[0];
            if (!widest) break;
            show(widest, widest.shown - 1);
        }
        if (over()) table.dataset.stack = '';
    },

    renderInactive() {
        const list = this.root.querySelector('[data-list="inactive"]');
        const inactive = store.state.projects.filter((p) => !p.active).sort((a, b) => a.name.localeCompare(b.name));
        const q = this.local.filter.trim();
        const rows = q
            ? inactive.map((p) => ({ p, s: ui.fuzzy(q, `${p.name} ${p.dir}`) })).filter((m) => m.s >= 0).sort((a, b) => b.s - a.s).map((m) => m.p)
            : inactive;
        list.classList.toggle('h-full', !rows.length);
        if (!inactive.length) {
            ui.redraw(list, `<li class="h-full">${ui.empty({ icon: 'check-check', title: 'Everything is running', hint: 'Every project has an active session.' })}</li>`);
            return;
        }
        if (!rows.length) {
            ui.redraw(list, `<li class="h-full">${ui.empty({
                icon: 'search-x',
                title: 'No matches',
                hint: `No directory matches <span class="font-mono text-subtext0">${ui.esc(q)}</span>.`,
                action: ui.button('Clear filter', { icon: 'x', size: 'sm', variant: 'ghost', action: 'dash-clear-filter' }),
            })}</li>`);
            return;
        }
        ui.redraw(list, rows.slice(0, LIST_CAP).map((p) => this.row(p)).join('') + moreRow(rows));
    },

    row(p) {
        const name = ui.esc(p.name);
        const exited = live.summary[p.name]?.state === 'exited';
        return `<li class="flex items-center gap-3 ${ui.cls.row} py-2.5 pr-2 pl-2">
            ${agent.mark(p, { size: 'sm', cls: '-mr-1 text-overlay1' })}
            <span class="min-w-0 flex-1">
                <span class="flex items-baseline gap-2">
                    <span class="min-w-0 text-sm font-medium wrap-anywhere text-text">${name}</span>
                    ${exited ? `<span class="shrink-0 self-center">${live.stateChip('exited')}</span>` : ''}
                    <span class="shrink-0 text-xs text-overlay1" data-tip="Last active">${ui.esc(ui.timeAgo(p.lastActive))}</span>
                </span>
                <span class="block truncate font-mono text-xs text-overlay1" data-tip="${ui.esc(p.dir)}" data-tip-truncate>${ui.esc(p.dir)}</span>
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

ui.on('dash-refresh', (b) => spinWhile(b, () => app.refresh()));

ui.on('dash-clear-filter', () => {
    const input = views.dashboard.root?.querySelector('[data-dash-filter]');
    if (!input) return;
    input.value = '';
    input.dispatchEvent(new Event('input'));
    input.focus();
});
