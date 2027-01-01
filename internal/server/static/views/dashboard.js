views.dashboard = (() => {
    const STATES = {
        approval: ['Needs approval', 'yellow'],
        question: ['Has a question', 'yellow'],
        failed: ['Failed', 'red'],
        reply: ['New reply', 'blue'],
        working: ['Working', 'green'],
        starting: ['Starting', 'neutral'],
        idle: ['Idle', 'neutral'],
        scheduled: ['Scheduled', 'neutral'],
    };
    const ORDER = Object.keys(STATES);
    const DROPS = ['timeless', 'branchless', 'iconless', 'pathless', 'narrow'];

    let root = null;
    let data = null;
    let query = '';
    const stopping = new Set();

    const kindOf = ({ run }) => {
        if (run.pending) return run.question ? 'question' : 'approval';
        if (run.turn || run.state === 'running') return 'working';
        if (run.state === 'starting') return 'starting';
        if (run.failed) return 'failed';
        if (run.scheduled) return 'scheduled';
        return run.unread ? 'reply' : 'idle';
    };

    const pathOf = (p) => data.roots.find((r) => r.id === p.root).path;
    const shared = (p) => data.projects.some((x) => x !== p && x.name === p.name);
    const matches = (p) => ui.fuzzy(query, `${p.name} ${pathOf(p)}`) >= 0;
    const byName = (a, b) => a.name.localeCompare(b.name) || pathOf(a).localeCompare(pathOf(b));
    const part = (name) => root.querySelector(`[data-dash="${name}"]`);

    const link = (p, cls = '') => `<a href="${ui.esc(projects.link(p.id))}" data-tip="${ui.esc(p.name)}" data-tip-truncate class="rounded-lg ${ui.cls.focus} ${cls}">${ui.esc(p.name)}</a>`;
    const path = (p, cls = '') => `<span data-tip="${ui.esc(pathOf(p))}" data-tip-truncate class="truncate font-mono text-xs text-overlay1 ${cls}">${ui.esc(pathOf(p))}</span>`;

    const timeOf = (p, kind) => {
        if (kind === 'scheduled') return p.run.nextAt ? fmt.when(p.run.nextAt) : 'Now';
        if (kind !== 'working' || !p.run.turnAt) return ui.timeAgo(p.lastActive);
        const minutes = Math.max(1, Math.round((Date.now() - p.run.turnAt) / 60000));
        return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
    };

    const row = (p) => {
        const kind = kindOf(p);
        const [label, tone] = STATES[kind];
        const busy = stopping.has(p.id);
        const cell = (html, cls = '') => `<td class="px-3 py-1.5 whitespace-nowrap ${cls}">${html}</td>`;
        const uses = [
            (p.connectors || p.mcp.length) && ['cable', 'Uses MCP servers or connectors'],
            views.compact.enabled(p) && [views.compact.icon, 'Auto-compaction is on'],
        ].filter(Boolean).map(([icon, tip]) => `<span role="img" aria-label="${tip}" data-tip="${tip}"><i data-icon="${icon}" class="size-4"></i></span>`).join('');
        const cadence = kind === 'scheduled' ? `data-tip="${ui.esc(views.schedule.cadence(p.run))}"` : '';
        return `<tr data-action="dash-open" data-id="${ui.esc(p.id)}" class="cursor-pointer transition-colors hover:bg-surface0/50 [&>td:first-child]:rounded-l-2xl [&>td:last-child]:rounded-r-2xl">
            <td class="py-1.5 pr-3 pl-3"><span class="flex items-center gap-3">
                ${agent.mark(p, { cls: 'text-overlay1' })}
                <span class="flex min-w-0 flex-col">
                    ${link(p, 'font-medium whitespace-nowrap text-text group-data-narrow/t:whitespace-normal group-data-narrow/t:wrap-anywhere')}
                    ${shared(p) ? path(p, 'hidden group-data-pathless/t:block group-data-narrow/t:whitespace-normal group-data-narrow/t:wrap-anywhere') : ''}
                </span>
            </span></td>
            ${cell(ui.status(label, tone), 'group-data-narrow/t:px-1')}
            ${cell(`<span class="flex items-center gap-3 text-overlay1">${uses}</span>`, 'group-data-iconless/t:hidden')}
            ${cell(p.branch ? `<span class="flex items-center gap-1.5 text-xs text-overlay1"><i data-icon="git-branch" class="size-3.5 shrink-0"></i><span data-tip="${ui.esc(p.branch)}" data-tip-truncate class="max-w-56 truncate font-mono">${ui.esc(p.branch)}</span></span>` : '', 'group-data-branchless/t:hidden')}
            ${cell(path(p, 'block max-w-72'), 'group-data-pathless/t:hidden')}
            ${cell(`<span ${cadence}>${ui.esc(timeOf(p, kind))}</span>`, 'text-xs text-overlay1 tabular-nums group-data-timeless/t:hidden')}
            <td class="w-px py-1.5 pr-2 pl-3 group-data-narrow/t:pl-2"><span class="flex justify-end [&_svg]:text-red">${ui.button(busy ? 'Stopping' : 'Stop', { icon: busy ? 'loader-circle' : 'square', spin: busy, disabled: busy, size: 'sm', collapse: true, action: 'dash-stop', attrs: `data-id="${ui.esc(p.id)}" data-name="stop-${ui.esc(p.id)}" aria-label="Stop ${ui.esc(p.name)} in ${ui.esc(pathOf(p))}"` })}</span></td>
        </tr>`;
    };

    const table = (rows) => `<table class="group/t w-full border-separate border-spacing-0 text-sm">
        <thead class="sr-only"><tr>
            <th>Project</th><th>State</th><th class="group-data-iconless/t:hidden">Uses</th><th class="group-data-branchless/t:hidden">Branch</th><th class="group-data-pathless/t:hidden">Root</th><th class="group-data-timeless/t:hidden">Time</th><th>Actions</th>
        </tr></thead>
        <tbody>${rows.map(row).join('')}</tbody>
    </table>`;

    const fit = () => {
        const t = root?.querySelector('table');
        if (!t) return;
        DROPS.forEach((k) => delete t.dataset[k]);
        for (const k of DROPS) {
            if (t.offsetWidth <= t.parentElement.clientWidth) return;
            t.dataset[k] = '';
        }
    };

    const offRow = (p) => `<li data-action="dash-open" data-id="${ui.esc(p.id)}" class="flex min-h-10 cursor-pointer items-center gap-3 py-1 pr-1 pl-3 ${ui.cls.row}">
        <span class="flex min-w-0 flex-1 flex-col">
            ${link(p, `block ${ui.cls.rowText} text-sm text-subtext0 max-sm:whitespace-normal max-sm:wrap-anywhere`)}
            ${shared(p) ? path(p, 'sm:hidden') : ''}
        </span>
        ${p.run?.state === 'exited' ? ui.status('Exited', 'red') : ''}
        ${path(p, 'max-w-1/2 max-sm:hidden')}
        ${ui.iconButton('plus', { tip: `New session in ${p.name}`, size: 'sm', action: 'dash-new', attrs: `data-id="${ui.esc(p.id)}"` })}
    </li>`;

    const emptyHtml = () => {
        const only = data.roots.length === 1 && data.roots[0].default;
        return ui.empty({
            icon: 'folder-plus',
            title: 'No projects yet',
            hint: only ? 'Add the folder that holds your projects in Settings, or start a session in a new one.' : 'Every folder in a project root is a project. Start a session in a new one.',
            action: `<span class="flex flex-wrap justify-center gap-2">${ui.button('Open Settings', { icon: 'settings-2', action: 'dash-settings' })}${ui.button('New session', { icon: 'plus', variant: 'primary', action: 'new-session' })}</span>`,
            fill: false,
        });
    };

    const paint = () => {
        if (!root || !data) return;
        const found = data.projects.filter(matches);
        const active = found.filter((p) => p.active).sort((a, b) => ORDER.indexOf(kindOf(a)) - ORDER.indexOf(kindOf(b)) || (b.lastActive ?? 0) - (a.lastActive ?? 0));
        const off = found.filter((p) => !p.active).sort(byName);
        const none = !data.projects.length;
        part('problems').innerHTML = data.roots.filter((r) => r.error).map((r) => ui.banner({ tone: 'peach', icon: 'triangle-alert', body: `<span class="font-mono text-text">${ui.esc(r.path)}</span> is unavailable: ${ui.esc(r.error)}`, actions: ui.button('Open Settings', { size: 'sm', action: 'dash-settings' }) })).join('');
        ui.redraw(part('active'), none ? emptyHtml() : active.length ? table(active) : ui.empty({ icon: 'moon', title: query ? 'No active session matches' : 'No active sessions', fill: false }));
        part('off').hidden = !off.length;
        ui.redraw(part('off-list'), off.map(offRow).join(''));
        root.querySelector('[data-dash-clear]').hidden = !query;
        ui.icons(root);
        fit();
        ui.cursor.resolveAt();
    };

    const load = async () => {
        const here = root;
        try {
            await app.load(true);
        } catch (err) {
            if (root !== here || err.status === 401) return;
            if (data) return ui.toast(err.message, { kind: 'error' });
            ui.redraw(part('active'), ui.empty({ icon: 'circle-alert', title: 'Could not load the projects', hint: ui.esc(err.message), action: ui.button('Retry', { icon: 'refresh-cw', action: 'dash-refresh' }), fill: false }));
            return;
        }
        if (root !== here) return;
        data = store.state;
        paint();
    };

    const stop = async (p) => {
        const now = live.summary[p.id] ?? p.run;
        const busy = now.turn || now.pending || now.tasks || now.state === 'running';
        if (busy || now.scheduled) {
            const ok = await ui.confirm({
                title: `Stop ${p.name}?`,
                icon: 'square',
                message: `${busy ? 'This stops its turn and its background tasks. ' : ''}${now.scheduled ? 'Its schedule pauses until a session starts here again. ' : ''}The conversation stays on disk, so Continue picks it up.`,
                confirmLabel: 'Stop session',
                danger: true,
            });
            if (!ok) return;
        }
        stopping.add(p.id);
        paint();
        const r = await app.act('Stop', () => api.stop(p.id), { success: `${p.name} stopped`, refresh: false });
        stopping.delete(p.id);
        if (!r.ok) return root && load();
        Object.assign(p, { active: false, run: null });
        paint();
    };

    ui.on('dash-open', (el) => app.go(projects.link(el.dataset.id)));
    ui.on('dash-new', (el) => views.newSession.open({ id: el.dataset.id }));
    ui.on('dash-stop', (el) => stop(data.projects.find((p) => p.id === el.dataset.id)));
    ui.on('dash-refresh', (b) => (data ? spinWhile(b, load) : load()));
    ui.on('dash-settings', () => app.go('#/settings/general'));
    ui.on('dash-clear', () => {
        const input = root.querySelector('[data-name="dash-find"]');
        input.value = query = '';
        paint();
        input.focus();
    });

    return {
        load,

        mount(el) {
            data = null;
            query = '';
            const waiting = Array.from({ length: 6 }, (_, i) => `<li class="flex h-11 items-center gap-6 px-3">${ui.skeleton(`h-3 ${['w-40', 'w-56', 'w-32'][i % 3]}`)}${ui.skeleton('h-6 w-24')}</li>`).join('');
            el.innerHTML = `<section class="flex h-full flex-col gap-4">
                <header class="flex shrink-0 items-center gap-2">
                    <span class="relative block min-w-0 flex-1 sm:max-w-sm">
                        ${ui.search({ name: 'dash-find', placeholder: 'Find a project', attrs: 'aria-label="Find a project"' })}
                        <span data-dash-clear hidden class="absolute top-1/2 right-1 -translate-y-1/2">${ui.iconButton('x', { tip: 'Clear', action: 'dash-clear', size: 'sm', variant: 'inset' })}</span>
                    </span>
                    <span class="ml-auto flex shrink-0 items-center gap-2">
                        ${ui.iconButton('refresh-cw', { tip: 'Refresh', variant: 'secondary', action: 'dash-refresh' })}
                        ${ui.button('New session', { icon: 'plus', variant: 'primary', collapse: true, action: 'new-session' })}
                    </span>
                </header>
                <div class="min-h-0 flex-1"><div data-scroll="lane" class="-mr-3 flex h-full flex-col gap-4 overflow-y-auto sm:-mr-3.5">
                    <div data-dash="problems" class="flex shrink-0 flex-col gap-2 empty:hidden"></div>
                    <section aria-label="Active sessions" class="shrink-0 rounded-3xl bg-mantle p-2"><div data-dash="active" class="overflow-x-clip"><ul class="opacity-0 [animation:fade-in_.2s_ease-out_.2s_forwards]">${waiting}</ul></div></section>
                    <section data-dash="off" hidden aria-labelledby="dash-off" class="shrink-0 rounded-3xl bg-mantle p-2">
                        <h2 id="dash-off" class="px-3 pt-2 pb-1 font-display text-[16px] font-medium text-text">Not running</h2>
                        <ul data-dash="off-list" class="grid gap-x-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"></ul>
                    </section>
                </div></div>
            </section>`;
            root = el.firstElementChild;
            root.querySelector('[data-name="dash-find"]').addEventListener('input', (e) => {
                query = e.target.value;
                paint();
            });
            this.resized = new ResizeObserver(fit);
            this.resized.observe(part('active'));
            document.fonts.ready.then(fit);
            load();
        },

        unmount() {
            this.resized.disconnect();
            root = null;
        },
    };
})();
