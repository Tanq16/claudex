views.settings = (() => {
    const WARN = 7 * 24 * 60 * 60 * 1000;
    const sections = [
        { id: 'general', label: 'General', icon: 'settings' },
        { id: 'config', label: 'Config', icon: 'sliders-horizontal' },
        { id: 'presets', label: 'Presets', icon: 'package' },
        { id: 'mcp', label: 'MCP', icon: 'plug' },
        { id: 'dictation', label: 'Dictation', icon: 'mic' },
        { id: 'machine', label: 'Machine', icon: 'server' },
    ];

    const s = {
        el: null,
        section: 'general',
        data: null,
        error: '',
        defaults: { claude: null, antigravity: null },
        defaultsError: { claude: '', antigravity: '' },
        target: '',
        usage: null,
        usageError: '',
        log: null,
        logError: '',
        machine: null,
        machineError: '',
        release: null,
        machineSeq: 0,
        dquery: '',
        open: new Set(),
        loading: Promise.resolve(),
        scroll: {},
        pending: new Set(),
        pressed: false,
        stale: false,
        pquery: '',
        presetErrors: {},
        listeners: [],
    };

    const esc = ui.esc;
    const busy = (key) => s.pending.has(key);
    const icon = (name, size = 'size-5') => `<i data-icon="${name}" class="${size} shrink-0"></i>`;
    const groupHeader = (title, count, extra = '') => `<header class="flex items-center gap-2 pl-1">
        <h3 class="flex-1 ${ui.cls.label}">${title}${count === undefined ? '' : ` <span class="tabular-nums text-overlay0">${count}</span>`}</h3>${extra}
    </header>`;
    const spinner = () => `<p class="flex flex-1 items-center justify-center py-10 text-overlay1">${icon('loader-circle', 'size-5 animate-spin')}</p>`;

    const compliance = (a) => {
        if (!a.settingsFound) return { tone: 'red', icon: 'file-x-corner', text: 'settings.json missing' };
        if (a.drift.length) return { tone: 'peach', icon: 'shield-alert', text: `${fmt.plural(a.drift.length, 'key')} drift` };
        return { tone: 'green', icon: 'shield-check', text: 'Matches defaults' };
    };

    const targets = () => [
        ...s.data.accounts.map((a) => ({ id: a.dir, label: a.label, dir: a.dir, account: a, agent: 'claude', mark: { account: a.dir } })),
        ...(s.data.antigravity?.installed ? [{ id: 'antigravity', label: 'Antigravity', dir: s.data.antigravity.dir, account: s.data.antigravity, agent: 'antigravity', mark: { agent: 'antigravity' } }] : []),
    ];
    const selected = () => {
        const list = targets();
        return list.find((t) => t.id === s.target) || list[0];
    };
    const current = () => selected()?.agent || 'claude';

    const counts = () => ({ presets: s.data?.presets.length, mcp: views.mcp.count() });

    const pageHead = () => {
        const c = counts();
        return `<h1 class="shrink-0 font-display text-2xl text-text sm:hidden">Settings</h1>
        <header data-bar class="flex shrink-0 flex-wrap items-center gap-3">
            <nav aria-label="Settings sections" class="inline-flex min-w-0 gap-1 overflow-x-auto rounded-full bg-mantle p-1 max-sm:flex-1">
                ${sections.map((x) => {
                    const on = x.id === s.section;
                    return `<a href="#/settings/${x.id}" data-action="settings-section" data-section="${x.id}" ${on ? 'aria-current="page"' : `data-tip="${x.label}" data-tip-collapse data-tip-side="bottom"`} class="flex h-8 items-center justify-center gap-2 rounded-full px-4 text-sm whitespace-nowrap transition-colors max-sm:flex-1 ${ui.cls.focus} ${on ? 'bg-surface0 text-text' : 'text-overlay1 hover:text-text'}">
                        ${icon(x.icon, `size-4 ${on ? 'text-mauve' : ''}`)}<span data-label class="folded:hidden">${x.label}</span>
                        ${c[x.id] === undefined ? '' : `<span class="text-xs tabular-nums text-overlay1 folded:hidden">${c[x.id]}</span>`}
                    </a>`;
                }).join('')}
            </nav>
            <span class="ml-auto">${ui.button('Sign out', { icon: 'log-out', variant: 'ghost', action: 'auth-logout', collapse: true })}</span>
        </header>`;
    };

    const accountRow = (tile, title, meta, action) => `<li class="flex items-center gap-3 rounded-2xl px-3 py-2.5">
        ${ui.tile(tile, 'neutral', 'sm')}
        <div class="min-w-0 flex-1"><p class="text-sm text-text">${title}</p><p class="truncate text-xs text-overlay1">${meta}</p></div>
        ${action}
    </li>`;

    const day = (iso) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });

    const loginChip = (l) => {
        if (l.error) return `<span data-tip="${esc(l.error)}">${ui.status('Check failed', 'peach')}</span>`;
        const left = l.loginExpiresAt ? Date.parse(l.loginExpiresAt) - Date.now() : Infinity;
        if (!l.loggedIn || left <= 0) return ui.status('Logged out', 'red');
        if (left < WARN) return ui.status(`Login ends ${day(l.loginExpiresAt)}`, 'peach');
        return `<span ${l.loginExpiresAt ? `data-tip="Login ends ${day(l.loginExpiresAt)}"` : ''}>${ui.status('Logged in', 'green')}</span>`;
    };

    const accountLogin = (dir) => {
        if (!s.machine) return busy('machine') ? ui.skeleton('h-6 w-24') : '';
        const l = s.machine.claude.logins?.find((x) => x.dir === dir);
        return l ? loginChip(l) : '';
    };

    const usageGrid = (inner) => `<div class="grid grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-x-4 gap-y-3">${inner}</div>`;

    const usageBody = (r) => {
        if (!r.groups) return usageGrid(Array.from({ length: 2 }, () => `<div class="flex flex-col gap-2.5">${ui.skeleton('h-3 w-1/2')}${ui.skeleton('h-1.5')}</div>`).join(''));
        if (r.error) return `<p class="text-xs wrap-anywhere text-red">${esc(r.error)}</p>`;
        if (!r.groups.length) return '<p class="text-xs text-overlay1">No plan limits</p>';
        return r.groups.map((g) => `<div class="flex flex-col gap-2">${g.name ? `<p class="text-xs text-overlay1">${esc(g.name)}</p>` : ''}${usageGrid(`${limitBar('5-hour', g.fiveHour, fmt.time)}${limitBar('Weekly', g.weekly, fmt.day)}`)}</div>`).join('');
    };

    const usageFor = (pick) => (s.usage ? s.usage.rows.find(pick) : s.usageError ? null : {});

    const usageCard = (t) => {
        const usage = usageFor(t.agent === 'antigravity' ? (r) => r.antigravity : (r) => r.dir === t.dir);
        return `<li class="flex flex-col gap-3 rounded-2xl bg-surface0/50 p-4">
            <header class="flex items-center gap-3">
                ${agent.mark(t.mark, { size: 'tile', tone: 'neutral', tip: '' })}
                <hgroup class="min-w-0 flex-1">
                    <h3 data-tip="${esc(t.label)}" data-tip-truncate class="${ui.cls.rowText} text-sm text-text">${esc(t.label)}</h3>
                    <p class="truncate font-mono text-xs text-overlay1">${esc(t.dir)}</p>
                </hgroup>
                ${t.agent === 'claude' ? accountLogin(t.dir) : ''}
            </header>
            ${usage ? usageBody(usage) : ''}
        </li>`;
    };

    const panel = (title, body, { cls = '', aside = '' } = {}) => `<section class="flex min-w-0 flex-col gap-3 rounded-3xl bg-mantle p-4 md:p-5 ${cls}">
        <header class="flex min-h-8 shrink-0 items-center gap-2 px-1"><h2 class="min-w-0 flex-1 font-display text-[16px] font-medium text-text">${title}</h2>${aside}</header>
        ${body}
    </section>`;

    const accountsPanel = () => {
        const loading = busy('usage');
        return panel('Accounts', `${s.usageError ? `<p role="alert" class="px-1 text-sm wrap-anywhere text-red">${esc(s.usageError)}</p>` : ''}
            <ul class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3">${targets().map(usageCard).join('')}</ul>`, {
            cls: 'sm:col-span-2 lg:col-span-1',
            aside: `${s.usage ? `<span class="text-xs text-overlay1">${ui.timeAgo(s.usage.fetchedAt)}</span>` : ''}${ui.iconButton('refresh-cw', { tip: 'Refresh usage', size: 'sm', action: 'settings-usage-refresh', spin: loading, disabled: loading })}`,
        });
    };

    const offered = () => (s.release?.latest && s.release.latest !== s.release.version ? s.release.latest : '');

    const releasePanel = () => {
        const r = s.release;
        if (!r && !busy('machine')) return '';
        const action = !r ? '' : offered()
            ? ui.button(`Update to ${r.latest}`, { icon: 'download', size: 'sm', variant: 'primary', action: 'settings-update' })
            : r.error ? `<span data-tip="${esc(r.error)}">${ui.status('Check failed', 'peach')}</span>` : '';
        return panel('ClaudeX', `<ul class="-mx-2 flex flex-col">${accountRow('package', 'Version', r ? `<span class="font-mono">${esc(r.version)}</span>` : ui.skeleton('mt-1 h-3 w-24'), action)}</ul>`);
    };

    const rootRow = (r) => `<li class="flex items-center gap-3 rounded-2xl px-3 py-2.5">
        ${ui.tile('folder-root', r.error ? 'red' : 'neutral', 'sm')}
        <div class="min-w-0 flex-1">
            <p data-tip="${esc(r.path)}" data-tip-truncate class="${ui.cls.rowText} font-mono text-sm text-text">${esc(r.path)}</p>
            <p class="text-xs ${r.error ? 'text-red' : 'text-overlay1'}">${r.error ? `Unavailable: ${esc(r.error)}` : `${fmt.plural(r.projects, 'project')}${r.default ? ', used until you add a root' : ''}`}</p>
        </div>
        ${r.default ? '' : ui.iconButton('trash-2', { tip: 'Remove', size: 'sm', variant: 'danger', disabled: busy(`root:${r.id}`), action: 'settings-root-remove', attrs: `data-id="${esc(r.id)}" data-name="root-${esc(r.id)}"` })}
    </li>`;

    const rootsPanel = () => panel('Project roots', `<ul class="-mx-2 flex flex-col">${s.data.roots.map(rootRow).join('')}</ul>`, { aside: ui.button('Add', { icon: 'plus', size: 'sm', action: 'settings-root-add' }) });

    const securityPanel = () => {
        const me = app.me;
        if (!me) return '';
        return panel('Security', `<ul class="-mx-2 flex flex-col gap-1">
            ${accountRow('key-round', 'Password', `Signed in as <span class="font-mono text-subtext0">${esc(me.username)}</span>`, ui.button('Change', { icon: 'pencil', size: 'sm', action: 'auth-password' }))}
            ${accountRow('smartphone', 'Two-factor', me.mfa ? 'On' : 'Off', me.mfa ? ui.button('Remove', { icon: 'shield-off', size: 'sm', variant: 'danger', action: 'auth-mfa-remove' }) : ui.button('Set up', { icon: 'shield-check', size: 'sm', action: 'auth-mfa-setup' }))}
        </ul>`);
    };

    const browserPanel = () => panel('This browser', `<span class="-mx-2 flex flex-col">
        ${ui.switch({ name: 'light-mode', label: 'Light mode', checked: ui.theme.light() })}
        ${ui.switch({ name: 'drawn-pointer', label: 'Custom cursor and caret', checked: ui.cursor.drawn })}
    </span>`);

    const logTone = (event) => (event.endsWith('.failure') ? 'red' : /\.(success|completed)$/.test(event) ? 'green' : 'neutral');

    const th = 'px-3 pb-2 text-left text-[11px] font-medium uppercase tracking-wider whitespace-nowrap text-overlay1';

    const logRow = (e) => `<tr class="transition-colors hover:bg-surface0/50 [&>td:first-child]:rounded-l-2xl [&>td:last-child]:rounded-r-2xl">
        <td class="w-px py-1.5 pr-6 pl-3 sm:whitespace-nowrap">${ui.chip(e.event, { tone: logTone(e.event), mono: true })}${e.detail ? `<span class="mt-1 block text-xs wrap-anywhere text-overlay1 sm:hidden">${esc(e.detail)}</span>` : ''}</td>
        <td class="w-px py-1.5 pr-6 pl-3 font-mono text-xs text-subtext0 sm:whitespace-nowrap">${esc(e.clientIp)}</td>
        <td class="px-3 py-1.5 text-xs wrap-anywhere text-overlay1 max-sm:hidden">${esc(e.detail || '')}</td>
        <td class="px-3 py-1.5 text-right text-xs whitespace-nowrap text-overlay1 tabular-nums">${esc(fmt.when(Date.parse(e.time)))}</td>
    </tr>`;

    const activityPanel = () => {
        const log = s.log === null
            ? (s.logError ? `<p class="px-1 text-sm text-red">${esc(s.logError)}</p>` : `<div class="flex flex-col gap-2 px-1">${ui.skeleton('h-8 w-full')}${ui.skeleton('h-8 w-2/3')}</div>`)
            : s.log.length ? `<div data-scroll="lane" data-scroll-key="log" class="-mr-2 min-h-0 flex-1 overflow-y-auto max-lg:max-h-96"><table class="w-full border-separate border-spacing-0 text-sm">
                <thead class="sticky top-0 z-10 bg-mantle"><tr><th class="${th}">Event</th><th class="${th}">Address</th><th class="${th} max-sm:hidden">Detail</th><th class="${th} text-right">Time</th></tr></thead>
                <tbody>${s.log.map(logRow).join('')}</tbody>
            </table></div>` : ui.empty({ icon: 'history', title: 'No sign-in activity yet', fill: false });
        return `<div class="min-w-0 sm:col-span-2 lg:relative lg:col-span-1 lg:col-start-1 lg:row-start-2">${panel('Sign-in activity', log, { cls: 'lg:absolute lg:inset-0', aside: s.log?.length ? ui.count(s.log.length) : '' })}</div>`;
    };

    const generalBody = () => `<div data-scroll="lane" data-scroll-key="general" class="-mr-3 min-h-0 flex-1 overflow-y-auto sm:-mr-3.5">
        <div class="grid gap-4 sm:grid-cols-2 lg:min-h-full lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_minmax(18rem,1fr)] 3xl:grid-cols-[minmax(0,1fr)_28rem]">
            ${accountsPanel()}
            <div class="contents lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:flex lg:flex-col lg:gap-4">${rootsPanel()}${releasePanel()}${browserPanel()}${securityPanel()}</div>
            ${activityPanel()}
        </div>
    </div>`;

    const agentRow = (tile, label, a) => {
        const meta = !a ? ui.skeleton('h-3 w-24') : a.missing ? 'Not installed' : a.error ? `<span class="text-red">${esc(a.error)}</span>` : esc(a.version);
        return `<li class="flex items-center gap-3 rounded-2xl px-3 py-2.5">
            ${ui.tile(tile, 'neutral', 'sm')}
            <div class="min-w-0 flex-1"><p class="text-sm text-text">${label}</p><p class="truncate font-mono text-xs text-overlay1">${meta}</p></div>
        </li>`;
    };

    const portsTable = (ports) => `<table class="w-full border-separate border-spacing-0 text-sm">
        <thead class="sticky top-0 z-10 bg-mantle"><tr><th class="${th}">Process</th><th class="${th}">Port</th><th class="${th}">PID</th><th class="${th} max-sm:hidden">Addresses</th></tr></thead>
        <tbody>${ports.map((p) => `<tr class="transition-colors hover:bg-surface0/50 [&>td:first-child]:rounded-l-2xl [&>td:last-child]:rounded-r-2xl">
            <td class="px-3 py-2.5 font-mono text-xs text-subtext0 wrap-anywhere">${esc(p.command)}</td>
            <td class="px-3 py-2.5 font-mono text-xs text-text tabular-nums">${p.port}</td>
            <td class="px-3 py-2.5 font-mono text-xs text-overlay1 tabular-nums">${p.pid}</td>
            <td class="px-3 py-2.5 font-mono text-xs whitespace-nowrap text-overlay1 max-sm:hidden">${p.addresses.map(esc).join(', ')}</td>
        </tr>`).join('')}</tbody>
    </table>`;

    const machineBody = () => {
        const m = s.machine;
        if (!m && s.machineError && !busy('machine')) {
            return ui.empty({ icon: 'circle-alert', title: 'Could not read the machine', hint: esc(s.machineError), action: ui.button('Retry', { icon: 'refresh-cw', action: 'settings-machine-refresh' }) });
        }
        const ports = !m
            ? `<div class="flex flex-col gap-2 px-3">${ui.skeleton('h-8 w-full')}${ui.skeleton('h-8 w-full')}${ui.skeleton('h-8 w-2/3')}</div>`
            : m.portsError ? `<p class="px-3 text-sm text-red">${esc(m.portsError)}</p>`
            : m.ports.length ? portsTable(m.ports) : '<p class="px-3 text-sm text-overlay1">Nothing is listening</p>';
        return `<section class="flex flex-col gap-2">
            ${groupHeader('Agents')}
            <ul class="flex flex-col gap-1 md:flex-row md:flex-wrap md:gap-x-6">${agentRow('fa-claude', 'Claude Code', m?.claude)}${agentRow('antigravity', 'Antigravity', m?.agy)}</ul>
        </section>
        <section class="flex flex-col gap-2">
            ${groupHeader('Listening ports', m && !m.portsError ? m.ports.length : undefined)}
            ${ports}
        </section>`;
    };

    const changeValues = (d) => `<span data-tip="Current" class="break-all ${d.actual === 'missing' ? 'italic text-overlay1' : 'text-peach line-through decoration-peach/50'}">${esc(d.actual) || '""'}</span>
            <i data-icon="arrow-right" class="size-3 shrink-0 text-overlay0"></i>
            <span data-tip="Default" class="break-all text-green">${esc(d.expected) || '""'}</span>`;

    const driftRow = (d) => `<li class="rounded-xl bg-surface0/50 px-3 py-2 font-mono text-xs">
        <p class="break-all text-subtext1">${esc(d.key)}</p>
        <p class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            ${changeValues(d)}
        </p>
    </li>`;

    const unmanagedRow = (a, k) => {
        const attrs = `data-dir="${esc(a.dir)}" data-key="${esc(k.key)}"`;
        const pending = busy(`key:${a.dir}:${k.key}`);
        return `<li class="flex items-center gap-2 rounded-xl bg-surface0/50 py-1.5 pr-1.5 pl-3">
            <p class="min-w-0 flex-1 font-mono text-xs">
                <span data-tip="${esc(k.key)}" data-tip-truncate class="block ${ui.cls.rowText} text-subtext1">${esc(k.key)}</span>
                <span data-tip="${esc(k.value)}" data-tip-truncate class="block ${ui.cls.rowText} text-blue">${esc(k.value)}</span>
            </p>
            ${ui.button('Adopt', { icon: pending ? 'loader-circle' : 'import', spin: pending, disabled: pending, size: 'sm', variant: 'ghost', action: 'settings-adopt', attrs })}
            ${ui.iconButton('trash-2', { tip: 'Remove from this account', size: 'sm', variant: 'danger', action: 'settings-remove-key', disabled: pending, attrs })}
        </li>`;
    };

    const kinds = {
        skill: { label: 'Skills', chip: 'skill', icon: 'book-open' },
        agent: { label: 'Agents', chip: 'agent', icon: 'bot' },
        command: { label: 'Commands', chip: 'command', icon: 'square-slash' },
        rule: { label: 'Rules', chip: 'rule', icon: 'scroll-text' },
        mcp: { label: 'MCP servers', chip: 'MCP', icon: 'server' },
        plugin: { label: 'Plugins', chip: 'plugin', icon: 'puzzle' },
        style: { label: 'Output styles', chip: 'style', icon: 'palette' },
        workflow: { label: 'Workflows', chip: 'workflow', icon: 'workflow' },
        theme: { label: 'Themes', chip: 'theme', icon: 'swatch-book' },
        marketplace: { label: 'Marketplaces', chip: 'marketplace', icon: 'store' },
        setting: { label: 'Settings keys', chip: 'setting', icon: 'file-cog' },
    };

    const globalRow = (g) => `<li class="flex items-center gap-2 rounded-xl bg-surface0/50 px-3 py-1.5">
        <p class="min-w-0 flex-1 font-mono text-xs">
            <span data-tip="${esc(g.name)}" data-tip-truncate class="block ${ui.cls.rowText} text-subtext1">${esc(g.name)}</span>
            <span data-tip="${esc(g.path)}" data-tip-truncate class="block ${ui.cls.rowText} text-overlay1">${esc(g.path)}</span>
        </p>
        ${ui.chip(kinds[g.kind].chip, { icon: kinds[g.kind].icon })}
    </li>`;

    const globalsGroup = (globals, key, attrs = '') => {
        const clearing = busy(key);
        return globals.length ? `<section class="flex flex-col gap-1.5">
            ${groupHeader('Globals', globals.length, ui.button(clearing ? 'Clearing' : 'Clear', { icon: clearing ? 'loader-circle' : 'eraser', spin: clearing, disabled: clearing, size: 'sm', variant: 'danger', action: key === 'agy-globals' ? 'settings-agy-clear-globals' : 'settings-clear-globals', attrs }))}
            <ul class="flex flex-col gap-1.5">${globals.map(globalRow).join('')}</ul>
        </section>` : '';
    };

    const valueText = (v) => (v === '' ? '""' : typeof v === 'string' ? v : JSON.stringify(v));
    const groupOf = (key) => (key.includes('.') ? key.split('.')[0] : '');
    const summary = (v) => (Array.isArray(v) ? fmt.plural(v.length, 'item') : v && typeof v === 'object' ? fmt.plural(Object.keys(v).length, 'key') : valueText(v));
    const enumOptions = (values) => values.map((v) => ({ value: v, label: valueText(v) }));
    const isList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

    const schemaLine = (sc) => (sc.error
        ? ui.banner({ tone: 'red', icon: 'cloud-off', title: 'Could not fetch the upstream schema', body: esc(sc.error) })
        : `<p class="flex items-center gap-2 px-1 text-xs text-overlay1">${icon('file-json', 'size-3.5')}<span class="min-w-0 flex-1">${fmt.plural(sc.keys, 'key')} in the schema, fetched ${ui.timeAgo(sc.fetchedAt)}</span></p>`);

    const listChip = (v) => ui.chip(v, { mono: true, remove: 'settings-list-remove' }).replace('bg-surface0', 'bg-surface1');

    const listField = (key, items, attrs = '') => `<div data-list="${esc(key)}" ${attrs} class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 rounded-2xl bg-surface0 p-1.5 focus-within:ring-2 focus-within:ring-mauve/40">
        ${items.map(listChip).join('')}
        <input name="list:${esc(key)}" data-list-input placeholder="Add and press Enter" aria-label="Add to ${esc(key)}" autocomplete="off" spellcheck="false" class="min-w-44 flex-1 bg-transparent px-2 py-1 font-mono text-sm text-text placeholder:text-overlay0 outline-none pointer-coarse:text-[16px]">
    </div>`;

    const listItems = (host) => [...host.querySelectorAll('[data-action="settings-list-remove"]')].map((b) => b.dataset.value);

    const valueControl = (r) => {
        const attrs = `data-key="${esc(r.key)}"`;
        if (r.kind === 'string' && r.enum) return ui.button(valueText(r.value), { icon: 'pencil-line', size: 'sm', action: 'settings-default-edit', attrs });
        switch (r.kind) {
        case 'boolean':
            return ui.toggle({ name: `dv:${r.key}`, checked: r.value === true, label: r.key });
        case 'enum':
            return ui.select({ name: `dv:${r.key}`, value: r.value, pill: true, options: enumOptions(r.enum) });
        case 'string':
        case 'number':
        case 'integer':
            return `<input name="dv:${esc(r.key)}" data-dv="${esc(r.key)}" value="${esc(r.value)}" ${r.kind === 'string' ? '' : 'inputmode="decimal"'} aria-label="${esc(r.key)}" autocomplete="off" spellcheck="false" class="${ui.cls.input} h-10 font-mono sm:w-72">`;
        default:
            return isList(r.value) ? listField(r.key, r.value) : ui.button(summary(r.value), { icon: 'braces', size: 'sm', action: 'settings-default-edit', attrs });
        }
    };

    const reject = (input, message) => {
        ui.invalid(input, message);
        input.focus();
    };

    const keyRow = (r, group) => {
        const attrs = `data-key="${esc(r.key)}"`;
        const pending = busy(`default:${r.key}`);
        const open = s.open.has(r.key);
        const list = r.kind === 'json' && isList(r.value);
        return `<li role="group" aria-label="${esc(r.key)}" class="group flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl px-3 py-1.5 transition-colors hover:bg-surface0/50 [&>[data-error]]:basis-full">
            <span data-tip="${esc(r.key)}" ${group ? '' : 'data-tip-truncate'} class="min-w-0 flex-1 ${ui.cls.rowText} font-mono text-sm text-text">${esc(group ? r.key.slice(group.length + 1) : r.key)}</span>
            ${r.inSchema ? '' : ui.chip('custom', { icon: 'pencil-line' })}
            <span class="flex items-center gap-1 ${list ? 'basis-full' : 'shrink-0'} ${['string', 'number', 'integer'].includes(r.kind) && !r.enum ? 'max-sm:basis-full' : ''}">
                ${pending ? ui.spinner('size-4 text-overlay1') : ''}
                ${valueControl(r)}
                ${r.description ? ui.iconButton('info', { tip: open ? 'Hide description' : 'Show description', size: 'sm', action: 'settings-default-info', pressed: open, attrs }) : '<span class="size-8 shrink-0"></span>'}
                ${ui.iconButton('rotate-ccw', { tip: 'Reset', size: 'sm', action: 'settings-default-reset', disabled: pending, attrs })}
            </span>
            ${open ? `<p class="basis-full pb-1 text-xs leading-relaxed text-subtext0">${esc(r.description)}</p>` : ''}
        </li>`;
    };

    const keysView = (d) => {
        const q = s.dquery.trim().toLowerCase();
        const active = d.rows.filter((r) => r.active && (!q || r.key.toLowerCase().includes(q) || (r.description || '').toLowerCase().includes(q)));
        const groups = new Map();
        for (const r of active) {
            const g = groupOf(r.key);
            if (!groups.has(g)) groups.set(g, []);
            groups.get(g).push(r);
        }
        const names = [...groups.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
        const envAdd = ui.button('Variable', { icon: 'plus', size: 'sm', variant: 'ghost', action: 'settings-env-add' });
        return names.length
            ? names.map((g) => `<section class="flex flex-col gap-1">
                ${g ? groupHeader(`<span class="font-mono normal-case tracking-normal">${esc(g)}</span>`, groups.get(g).length, g === 'env' ? envAdd : '') : ''}
                <ul class="flex flex-col">${groups.get(g).map((r) => keyRow(r, g)).join('')}</ul>
            </section>`).join('')
            : ui.empty({ icon: q ? 'search-x' : 'sliders-horizontal', title: q ? 'No matching keys' : 'No active keys', action: q ? '' : ui.button('Add key', { icon: 'plus', action: 'settings-default-add' }), fill: false });
    };

    const defaultsSection = (agentName) => {
        const d = s.defaults[agentName];
        const err = s.defaultsError[agentName];
        const pending = busy(`restore:${agentName}`);
        const title = agentName === 'claude' ? 'Defaults for every Claude account' : 'Antigravity defaults';
        let body = spinner();
        if (!d && err) body = ui.empty({ icon: 'circle-alert', title: 'Could not load defaults', hint: esc(err), action: ui.button('Retry', { icon: 'refresh-cw', action: 'settings-retry' }), fill: false });
        else if (d) body = `${agentName === 'claude' ? `<span class="min-w-40">${ui.search({ name: 'defaults-query', value: s.dquery, placeholder: 'Filter active keys', attrs: 'data-field="defaults.query" aria-label="Filter keys"' })}</span>` : ''}
            <div data-keys class="flex flex-col gap-4">${keysView(d)}</div>`;
        return `<section class="flex flex-col gap-2">
            ${groupHeader(title, d ? d.rows.filter((r) => r.active).length : undefined, d ? `${ui.button('Use ClaudeX defaults', { icon: pending ? 'loader-circle' : 'undo-2', spin: pending, disabled: pending || !d.changes.length, size: 'sm', action: 'settings-defaults-restore', collapse: true, tip: d.changes.length ? '' : 'Already the ClaudeX defaults' })}${ui.button('Add key', { icon: 'plus', size: 'sm', action: 'settings-default-add', collapse: true })}` : '')}
            ${body}
        </section>`;
    };

    const targetBody = (t) => {
        const a = t.account;
        const c = compliance(a);
        const agy = t.agent === 'antigravity';
        const pending = busy(agy ? 'agy-apply' : `apply:${t.dir}`);
        const unmanaged = a.unmanaged || [];
        return `<section class="flex flex-col gap-3">
                <header class="flex flex-wrap items-center gap-3">
                    ${agent.mark(t.mark, { size: 'tile', tone: 'neutral', tip: '' })}
                    <hgroup class="min-w-0 flex-1">
                        <h3 class="truncate font-display text-[16px] font-medium text-text">${esc(t.label)}</h3>
                        <p class="truncate font-mono text-xs text-overlay1">${esc(t.dir)}</p>
                    </hgroup>
                    ${c.tone === 'green' ? '' : ui.button(pending ? 'Applying' : 'Apply defaults', { icon: pending ? 'loader-circle' : 'wand-sparkles', spin: pending, disabled: pending, size: 'sm', variant: 'primary', action: agy ? 'settings-agy-apply' : 'settings-apply', attrs: agy ? '' : `data-dir="${esc(t.dir)}"` })}
                </header>
                <p class="flex flex-wrap items-center gap-2">${ui.chip(c.text, { tone: c.tone, icon: c.icon })}${unmanaged.length ? ui.chip(`${fmt.plural(unmanaged.length, 'key')} unmanaged`, { tone: 'blue', icon: 'shield-question' }) : ''}${ui.chip(fmt.plural(a.projects, 'project'), { icon: 'folder' })}${a.isDefault ? ui.chip('Default', { icon: 'star' }) : ''}</p>
                ${a.settingsFound ? '' : `<p class="text-sm text-overlay1">Applying defaults creates <span class="font-mono text-subtext1">${esc(t.dir)}/settings.json</span>.</p>`}
            </section>
            ${a.drift.length ? `<section class="flex flex-col gap-1.5">${groupHeader('Drift', a.drift.length)}<ul class="flex flex-col gap-1.5">${a.drift.map(driftRow).join('')}</ul></section>` : ''}
            ${defaultsSection(t.agent)}
            ${unmanaged.length ? `<section class="flex flex-col gap-1.5">
                ${groupHeader('Not in the defaults', unmanaged.length)}
                <ul class="flex flex-col gap-1.5">${unmanaged.map((k) => unmanagedRow(a, k)).join('')}</ul>
            </section>` : ''}
            ${agy ? globalsGroup(a.globals || [], 'agy-globals') : globalsGroup(a.globals || [], `globals:${t.dir}`, `data-dir="${esc(t.dir)}"`)}`;
    };

    const targetRow = (t, on) => {
        const c = compliance(t.account);
        return `<li><button type="button" data-action="settings-target" data-target="${esc(t.id)}" ${on ? 'aria-current="true"' : ''} class="flex h-10 w-full items-center gap-3 rounded-xl px-3 text-left text-sm transition-colors ${on ? 'bg-surface0 text-text' : 'text-subtext0 hover:bg-surface0/50 hover:text-text'} ${ui.cls.focus}">
            <span class="flex ${on ? 'text-mauve' : 'text-overlay1'}">${agent.mark(t.mark, { tip: '' })}</span>
            <span class="min-w-0 flex-1 truncate">${esc(t.label)}</span>
            <span data-tip="${esc(c.text)}" class="flex">${ui.dot(c.tone)}</span>
        </button></li>`;
    };

    const configBody = () => {
        const t = selected();
        if (!t) return ui.empty({ icon: 'users-round', title: 'No accounts' });
        const sc = s.defaults[t.agent]?.schema;
        const pending = busy(`schema:${t.agent}`);
        return `<div class="flex min-h-0 flex-1 flex-col gap-4 pb-5 pl-5 md:flex-row md:gap-6 md:pb-6 md:pl-6">
            <nav aria-label="Accounts" class="flex shrink-0 flex-col gap-3 max-md:pr-5 md:w-60">
                <ul class="flex flex-col gap-0.5">${targets().map((x) => targetRow(x, x.id === t.id)).join('')}</ul>
                ${sc ? `<footer class="flex flex-col gap-2 md:mt-auto">
                    ${schemaLine(sc)}
                    ${ui.button(pending ? 'Refreshing' : 'Refresh upstream schema', { icon: pending ? 'loader-circle' : 'cloud-download', spin: pending, disabled: pending, size: 'sm', action: 'settings-schema-refresh' })}
                </footer>` : ''}
            </nav>
            <div data-scroll="lane" data-scroll-key="config" class="-ml-1 flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto pr-5 pl-1 md:pr-6">${targetBody(t)}</div>
        </div>`;
    };

    const renderKeys = () => {
        const host = s.el?.querySelector('[data-keys]');
        const d = s.defaults[current()];
        if (!host || !d) return render();
        host.innerHTML = keysView(d);
        ui.icons(host);
        ui.cursor.resolveAt();
    };

    const presetsBusy = () => busy('update-all') || busy('update-pinned') || s.data.presets.some((p) => busy(`update:${p.name}`) || busy(`remove:${p.name}`));

    const presetActions = () => {
        const updater = (key, label) => ui.button(busy(key) ? 'Updating' : label, { icon: busy(key) ? 'loader-circle' : key === 'update-all' ? 'refresh-cw' : 'pin', spin: busy(key), disabled: presetsBusy(), action: `settings-preset-${key}`, collapse: true });
        return `<span class="max-lg:order-last max-lg:basis-full lg:w-64">${ui.search({ name: 'presets-query', value: s.pquery, placeholder: 'Filter presets', attrs: 'data-field="presets.query" aria-label="Filter presets"' })}</span>
            <span class="flex items-center gap-2">
                ${s.data.presets.some((p) => p.pinned) ? updater('update-pinned', 'Update pinned') : ''}
                ${updater('update-all', 'Update all')}
                ${ui.button('Add', { icon: 'plus', variant: 'primary', action: 'settings-preset-add', collapse: true })}
            </span>`;
    };

    const presetRow = (p) => {
        const attrs = `data-name="${esc(p.name)}"`;
        const updating = busy(`update:${p.name}`);
        const removing = busy(`remove:${p.name}`);
        const held = updating || removing || busy('update-all') || busy('update-pinned');
        const source = `${p.repo}${p.path ? `/${p.path}` : ''}${p.branch ? ` @ ${p.branch}` : ''}`;
        const err = s.presetErrors[p.name];
        const updated = ui.timeAgo(p.updatedAt);
        return `<tr class="transition-colors hover:bg-surface0/50 [&>td:first-child]:rounded-l-2xl [&>td:last-child]:rounded-r-2xl">
            <td class="w-px py-1.5 pl-1">${ui.iconButton('pin', { tip: p.pinned ? 'Unpin' : 'Pin to the top', variant: 'pin', size: 'sm', action: 'settings-preset-pin', pressed: p.pinned, disabled: busy(`pin:${p.name}`), attrs })}</td>
            <td class="w-full px-3 py-1.5 lg:w-auto">
                <span class="block font-mono text-xs wrap-anywhere text-text">${esc(p.name)}</span>
                <span class="mt-0.5 block text-xs text-overlay1 md:hidden">${fmt.holds(p)} · ${updated}</span>
                ${err ? `<span role="alert" class="mt-1 flex items-start gap-1.5 text-xs text-red">${icon('circle-alert', 'size-3.5 mt-px')}<span class="min-w-0 wrap-anywhere">${esc(err)}</span></span>` : ''}
            </td>
            <td class="px-3 py-1.5 font-mono text-xs text-overlay1 max-lg:hidden"><span class="block min-w-56 wrap-anywhere">${esc(source)}</span></td>
            <td class="px-3 py-1.5 text-xs whitespace-nowrap text-subtext0 max-md:hidden">${fmt.holds(p)}</td>
            <td class="px-3 py-1.5 text-xs whitespace-nowrap text-overlay1 max-md:hidden">${updated}</td>
            <td class="w-px py-1.5 pr-2"><span class="flex justify-end gap-1">
                ${ui.iconButton(updating ? 'loader-circle' : 'refresh-cw', { tip: 'Update', size: 'sm', action: 'settings-preset-update', spin: updating, disabled: held, attrs })}
                ${ui.iconButton(removing ? 'loader-circle' : 'trash-2', { tip: 'Remove', variant: 'danger', size: 'sm', action: 'settings-preset-remove', spin: removing, disabled: held, attrs })}
            </span></td>
        </tr>`;
    };

    const presetsTable = () => {
        const q = s.pquery.trim();
        const rows = q ? s.data.presets.filter((p) => ui.fuzzy(q, `${p.name} ${p.repo}/${p.path}`) >= 0) : s.data.presets;
        if (!rows.length) return ui.empty({ icon: 'search-x', title: 'No matching presets', fill: false });
        return `<table class="w-full border-separate border-spacing-0 text-sm">
            <thead class="sticky top-0 z-10 bg-mantle"><tr>
                <th><span class="sr-only">Pinned</span></th>
                <th class="${th}">Preset</th>
                <th class="${th} max-lg:hidden">Source</th>
                <th class="${th} max-md:hidden">Artifacts</th>
                <th class="${th} max-md:hidden">Updated</th>
                <th><span class="sr-only">Actions</span></th>
            </tr></thead>
            <tbody>${rows.map(presetRow).join('')}</tbody>
        </table>`;
    };

    const presetsBody = () => (s.data.presets.length
        ? `<div data-presets>${presetsTable()}</div>`
        : ui.empty({ icon: 'package-open', title: 'No presets yet', hint: 'A preset is a folder of skills in a git repository. Add one here, then apply it on a project page.', action: ui.button('Add preset', { icon: 'plus', variant: 'primary', action: 'settings-preset-add' }) }));

    const renderPresets = () => {
        const host = s.el?.querySelector('[data-presets]');
        if (!host) return;
        host.innerHTML = presetsTable();
        ui.icons(host);
        ui.cursor.resolveAt();
    };

    const body = (id) => {
        if (id === 'machine') return machineBody();
        if (id === 'mcp') return views.mcp.body();
        if (id === 'dictation') return views.dictation.body();
        if (!s.data && s.error) {
            return ui.empty({ icon: 'circle-alert', title: 'Could not load settings', hint: esc(s.error), action: ui.button('Retry', { icon: 'refresh-cw', action: 'settings-retry' }) });
        }
        if (!s.data) return spinner();
        return presetsBody();
    };

    const panelActions = (id) => {
        if (id === 'mcp') return views.mcp.actions();
        if (id === 'dictation') return views.dictation.actions();
        if (id === 'presets') return s.data?.presets.length ? presetActions() : '';
        if (id === 'machine') {
            const loading = busy('machine');
            return ui.iconButton(loading ? 'loader-circle' : 'refresh-cw', { tip: 'Refresh', size: 'sm', variant: 'secondary', spin: loading, disabled: loading, action: 'settings-machine-refresh' });
        }
        return '';
    };

    const view = () => {
        const x = sections.find((y) => y.id === s.section);
        const config = x.id === 'config' && s.data;
        const general = x.id === 'general' && s.data;
        return `<section aria-label="Settings" class="flex h-full flex-col gap-4">
            ${pageHead()}
            ${general ? generalBody() : `<section aria-labelledby="settings-${x.id}" class="flex min-h-0 flex-1 flex-col rounded-3xl bg-mantle">
                <header class="flex shrink-0 flex-wrap items-center gap-3 px-5 pt-5 pb-4 md:px-6 md:pt-6">
                    <span class="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface0 text-text">${icon(x.icon)}</span>
                    <h2 id="settings-${x.id}" class="min-w-0 flex-1 font-display text-[16px] font-medium text-text">${x.label}</h2>
                    ${panelActions(x.id)}
                </header>
                ${config ? configBody() : `<div data-scroll${['machine', 'presets'].includes(x.id) ? '="lane"' : ''} data-scroll-key="${x.id}" class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 pb-5 md:px-6 md:pb-6">${body(x.id)}</div>`}
            </section>`}
        </section>`;
    };

    const held = () => {
        const el = document.activeElement;
        return s.pressed || ui.popover.current || (s.el.contains(el) && el.matches('[data-dv], [data-list-input]') && el.value !== el.defaultValue);
    };

    const catchUp = () => setTimeout(() => { if (s.el && s.stale) render(); });

    const render = () => {
        if (!s.el) return;
        s.stale = Boolean(held());
        if (s.stale) return;
        s.el.querySelectorAll('[data-scroll-key]').forEach((n) => {
            if (n.offsetParent) s.scroll[n.dataset.scrollKey] = n.scrollTop;
        });
        ui.redraw(s.el, view());
        s.el.querySelectorAll('[data-scroll-key]').forEach((n) => {
            n.scrollTop = s.scroll[n.dataset.scrollKey] || 0;
        });
        views.dictation.mount(s.el);
        ui.cursor.resolveAt();
    };

    ['mouseup', 'dragend'].forEach((type) => document.addEventListener(type, () => {
        s.pressed = false;
        catchUp();
    }, true));

    views.mcp.onChange(render);
    views.dictation.onChange(render);

    const loadSettings = async () => {
        const before = JSON.stringify([s.data, s.error]);
        try {
            s.data = await api.settings();
            s.error = '';
        } catch (err) {
            if (s.data) ui.toast(`Settings refresh failed: ${err.message}`, { kind: 'error' });
            else s.error = err.message;
        }
        if (JSON.stringify([s.data, s.error]) !== before) render();
    };

    const loadDefaults = async (agentName) => {
        const before = JSON.stringify([s.defaults[agentName], s.defaultsError[agentName]]);
        try {
            s.defaults[agentName] = await api.defaults(agentName);
            s.defaultsError[agentName] = '';
        } catch (err) {
            if (s.defaults[agentName]) ui.toast(`Defaults refresh failed: ${err.message}`, { kind: 'error' });
            else s.defaultsError[agentName] = err.message;
        }
        if (JSON.stringify([s.defaults[agentName], s.defaultsError[agentName]]) !== before) render();
    };

    const load = () => Promise.all([loadSettings(), loadDefaults('claude'), loadDefaults('antigravity')]);

    const loadMachine = async () => {
        const mine = ++s.machineSeq;
        s.pending.add('machine');
        render();
        const [m, r] = await Promise.allSettled([api.machine(), api.checkUpdate()]);
        if (mine !== s.machineSeq) return;
        if (m.status === 'fulfilled') {
            s.machine = m.value;
            s.machineError = '';
        } else if (s.machine) ui.toast(`Reading the machine status failed: ${m.reason.message}`, { kind: 'error' });
        else s.machineError = m.reason.message;
        s.release = r.status === 'fulfilled' ? r.value : null;
        s.pending.delete('machine');
        render();
    };

    const loadLog = async () => {
        try {
            s.log = await api.auth.log();
            s.logError = '';
        } catch (err) {
            s.logError = err.message;
        }
        render();
    };

    const reloadMe = async () => {
        try {
            app.me = await api.auth.me();
        } catch {}
        render();
        loadLog();
    };

    const loadUsage = async (refresh = false) => {
        if (busy('usage')) return;
        s.pending.add('usage');
        render();
        try {
            s.usage = await api.usage(refresh);
            s.usageError = '';
        } catch (err) {
            s.usageError = err.message;
        }
        s.pending.delete('usage');
        render();
    };

    const update = () => {
        s.loading = load();
        return s.loading;
    };

    const run = async (key, label, fn, success) => {
        s.pending.add(key);
        render();
        const res = await app.act(label, fn, { success });
        await s.loading;
        s.pending.delete(key);
        render();
        return res;
    };

    const sectionOf = (id) => (sections.some((x) => x.id === id) ? id : 'general');

    const enter = (id, fresh = false) => {
        views.dictation.follow(id === 'dictation');
        if (id === 'general') {
            loadUsage();
            loadLog();
        }
        if ((id === 'general' || id === 'machine') && (fresh || !s.machine) && !busy('machine')) loadMachine();
    };

    const show = (id) => {
        const next = sectionOf(id);
        if (next === s.section) return;
        s.section = next;
        history.pushState(null, '', `#/settings/${next}`);
        render();
        enter(next);
    };

    const lookModal = ({ title, icon: tile, field, verb, verbIcon, ready, wait, look, found: foundHtml, send, done }) => {
        let looking = null;
        let timer = 0;
        const m = ui.modal.open({
            title,
            icon: tile,
            body: `<form id="look-form" novalidate class="flex flex-col gap-4 pt-1">
                ${field}
                <div data-found aria-live="polite" class="empty:hidden"></div>
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button(verb, { icon: verbIcon, variant: 'primary', type: 'submit', attrs: 'form="look-form" hidden' })}`,
            onClose: () => reset(),
        });
        const input = m.el.querySelector('form input');
        const found = m.el.querySelector('[data-found]');
        const go = m.el.querySelector('[type="submit"]');
        const reset = () => {
            clearTimeout(timer);
            looking?.abort();
            looking = null;
        };
        const show = (html) => {
            found.innerHTML = html;
            ui.icons(found);
        };
        const check = async () => {
            reset();
            const mine = new AbortController();
            looking = mine;
            ui.invalid(input);
            m.el.querySelector('[data-form-error]')?.remove();
            show(`<p class="flex items-center gap-2 px-1 text-sm text-overlay1">${ui.spinner()}${wait}</p>`);
            try {
                const r = await look(input.value.trim(), mine.signal);
                if (looking !== mine) return;
                show(foundHtml(r));
                go.hidden = false;
            } catch (err) {
                if (looking !== mine) return;
                show('');
                ui.formError(m, err);
            }
        };
        input.addEventListener('input', () => {
            reset();
            ui.invalid(input);
            m.el.querySelector('[data-form-error]')?.remove();
            show('');
            go.hidden = true;
            if (ready.test(input.value.trim())) timer = setTimeout(check, 600);
        });
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
        m.el.querySelector('form').addEventListener('submit', async (e) => {
            e.preventDefault();
            if (go.hidden) return check();
            if (go.disabled) return;
            const r = await ui.submit(m, () => send(input.value.trim()));
            if (!r.ok) return;
            ui.toast(done(r.result), { kind: 'success' });
            app.refresh();
        });
    };

    const foundList = (title, label, items) => `<h3 class="font-mono text-sm wrap-anywhere text-text">${esc(title)}</h3>
        <div class="flex flex-col gap-2">
            <p class="text-sm text-subtext0">${label}</p>
            ${items.length ? `<ul data-scroll class="flex max-h-56 flex-wrap gap-1.5 overflow-y-auto">${items.map((x) => `<li class="max-w-full">${ui.chip(x, { mono: true })}</li>`).join('')}</ul>` : ''}
        </div>`;

    const addPreset = () => lookModal({
        title: 'Track a preset',
        icon: 'package',
        field: ui.field('Repository path', ui.input({ name: 'source', icon: 'fa-github', placeholder: 'owner/repo/path/to/skills', mono: true, attrs: 'autofocus autocapitalize="off"' }), { hint: 'A link to the folder on GitHub works too.' }),
        verb: 'Track',
        verbIcon: 'plus',
        ready: /[^/]\/[^/]/,
        wait: 'Looking in the repository',
        look: api.lookRemotePreset,
        found: (r) => `<section class="flex flex-col gap-3 rounded-2xl bg-base p-4">
            ${foundList(r.name, r.skills.length ? `Installs ${fmt.plural(r.skills.length, 'skill')}` : 'No skills in this folder', r.skills)}
            <p class="flex items-center gap-2 text-sm text-subtext0">${icon(r.rules ? 'check' : 'circle-minus', `size-4 ${r.rules ? 'text-green' : 'text-overlay1'}`)}${r.rules ? 'Includes rules from' : 'No'} <span class="font-mono text-xs">AGENTS.partial.md</span></p>
        </section>`,
        send: api.addRemotePreset,
        done: (r) => `Tracking ${r.name}`,
    });

    const addRoot = () => lookModal({
        title: 'Add a project root',
        icon: 'folder-root',
        field: ui.field('Folder', ui.input({ name: 'path', icon: 'folder', placeholder: '~/Documents', mono: true, attrs: 'autofocus autocapitalize="off" autocorrect="off"' }), { hint: 'Every folder directly inside it becomes a project.' }),
        verb: 'Add',
        verbIcon: 'plus',
        ready: /^[~/]/,
        wait: 'Looking in the folder',
        look: api.lookRoot,
        found: (r) => `<section class="flex flex-col gap-3 rounded-2xl bg-base p-4">
            ${foundList(r.path, r.projects.length ? `Adds ${fmt.plural(r.projects.length, 'project')}` : 'No folders in it yet', r.projects)}
        </section>
        ${r.repo ? `<div class="mt-3">${ui.banner({ tone: 'peach', icon: 'triangle-alert', body: 'This folder is a git repository itself. To use it as one project, add the folder that holds it.' })}</div>` : ''}`,
        send: api.addRoot,
        done: (r) => `Added ${r.path}${r.resumed ? `, ${fmt.plural(r.resumed, 'session')} resumed` : ''}`,
    });

    const removeRoot = async (id) => {
        const root = s.data.roots.find((r) => r.id === id);
        const active = store.state.projects.filter((p) => p.root === id && p.active);
        if (active.length) {
            ui.modal.open({
                title: 'Stop its sessions first',
                icon: 'folder-root',
                size: 'sm',
                body: `<p class="text-sm text-subtext0"><span class="font-mono text-text">${esc(root.path)}</span> has ${fmt.plural(active.length, 'running session')}. Stop ${active.length === 1 ? 'it' : 'them'} from the dashboard, then remove the root.</p>
                    <ul data-scroll class="mt-3 flex max-h-56 flex-wrap gap-1.5 overflow-y-auto pb-2">${active.map((p) => `<li class="max-w-full">${ui.chip(p.name, { mono: true })}</li>`).join('')}</ul>`,
            });
            return;
        }
        const ok = await ui.confirm({
            title: 'Remove the project root?',
            icon: 'folder-root',
            danger: true,
            confirmLabel: 'Remove',
            message: `<span class="font-mono text-text">${esc(root.path)}</span> and its projects leave ClaudeX. Nothing on disk changes, and adding it again brings back each project's settings.`,
        });
        if (ok) run(`root:${id}`, 'Remove root', () => api.removeRoot(id), `${root.path} removed`);
    };

    ui.on('settings-root-add', addRoot);
    ui.on('settings-root-remove', (el) => removeRoot(el.dataset.id));

    const valueField = (kind, value, options) => {
        switch (kind) {
        case 'boolean':
            return ui.segmented({ name: 'default-value', value: String(value === true), options: [{ value: 'true', label: 'true' }, { value: 'false', label: 'false' }] });
        case 'enum':
            return ui.select({ name: 'default-value', value: value ?? '', options: enumOptions(options), placeholder: 'Pick a value' });
        case 'string':
        case 'number':
        case 'integer':
            return ui.input({ name: 'default-input', value: value ?? '', mono: true, attrs: `data-default-input ${kind === 'string' ? '' : 'inputmode="decimal"'}` });
        case 'list':
            return listField('default-list', isList(value) ? value : [], 'data-list-local');
        default:
            return ui.textarea({ name: 'default-input', rows: 10, mono: true, value: value === undefined ? '' : JSON.stringify(value, null, 2), attrs: 'data-default-input' });
        }
    };

    const readValue = (root, kind, options) => {
        if (kind === 'boolean') return { value: ui.value(root, 'default-value') === 'true' };
        if (kind === 'enum') {
            const v = ui.value(root, 'default-value');
            return options.includes(v) ? { value: v } : { error: 'Pick a value' };
        }
        if (kind === 'list') {
            const host = root.querySelector('[data-list-local]');
            const typed = host.querySelector('[data-list-input]').value.trim();
            const items = listItems(host);
            return { value: typed && !items.includes(typed) ? [...items, typed] : items };
        }
        const raw = root.querySelector('[data-default-input]').value;
        if (kind === 'string') return { value: raw };
        if (kind === 'number' || kind === 'integer') {
            const n = Number(raw.trim());
            if (raw.trim() === '' || !Number.isFinite(n)) return { error: 'Enter a number' };
            if (kind === 'integer' && !Number.isInteger(n)) return { error: 'Enter a whole number' };
            return { value: n };
        }
        try {
            return { value: JSON.parse(raw) };
        } catch (err) {
            return { error: `Not valid JSON: ${err.message}` };
        }
    };

    const typeOptions = (row) => {
        if (!row) return [{ value: 'string', label: 'Text' }, { value: 'number', label: 'Number' }, { value: 'boolean', label: 'True or false' }, { value: 'list', label: 'List' }, { value: 'json', label: 'JSON' }];
        if (row.kind === 'string' && row.enum) return [{ value: 'enum', label: 'Built-in' }, { value: 'string', label: 'Custom' }];
        return row.kind === 'json' ? [{ value: 'list', label: 'List' }, { value: 'json', label: 'JSON' }] : null;
    };

    const defaultField = (kind, value, options) => ui.field('Value', `<div data-default-field class="flex flex-col">${valueField(kind, value, options)}</div>`, { group: ['boolean', 'list'].includes(kind) });

    const openDefault = (row, presetKey = '') => {
        const initial = row ? (row.active ? row.value : row.default) : undefined;
        const ed = { kind: row?.kind ?? 'string' };
        if (ed.kind === 'json' && (initial === undefined || isList(initial))) ed.kind = 'list';
        if (ed.kind === 'string' && row?.enum && (initial === undefined || row.enum.includes(initial))) ed.kind = 'enum';
        const types = typeOptions(row);
        const m = ui.modal.open({
            title: row ? row.key : 'Add a key',
            icon: 'sliders-horizontal',
            body: `<form id="settings-default-form" novalidate class="flex flex-col gap-5 pt-1">
                ${row?.description ? `<p class="text-sm leading-relaxed text-subtext0">${esc(row.description)}</p>` : ''}
                ${row ? '' : ui.field('Key', ui.input({ name: 'default-key', value: presetKey, placeholder: 'env.MY_VARIABLE', mono: true, attrs: 'data-default-key' }))}
                ${types ? ui.field('Type', `<span>${ui.segmented({ name: 'default-kind', value: ed.kind, options: types })}</span>`, { group: true }) : ''}
                ${defaultField(ed.kind, initial, row?.enum)}
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Save', { icon: 'check', variant: 'primary', type: 'submit', attrs: 'form="settings-default-form"' })}`,
        });
        const form = m.el.querySelector('form');
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
        const valueControl = () => form.querySelector('[data-default-field] :is([data-default-input], [data-list-input], [data-ui])');
        m.el.addEventListener('ui-change', (e) => {
            if (e.detail.name === 'default-value') ui.invalid(e.target);
            if (e.detail.name !== 'default-kind') return;
            ed.kind = e.detail.value;
            form.querySelector('[data-default-field]').parentElement.outerHTML = defaultField(ed.kind, undefined, row?.enum);
            ui.icons(form);
        });
        m.el.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' || e.target.dataset.listInput === undefined) return;
            e.preventDefault();
            const host = e.target.closest('[data-list]');
            const v = e.target.value.trim();
            if (!v || listItems(host).includes(v)) return;
            e.target.insertAdjacentHTML('beforebegin', listChip(v));
            e.target.value = '';
            ui.icons(host);
        });
        form.addEventListener('input', (e) => {
            if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target);
        });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const keyInput = form.querySelector('[data-default-key]');
            const key = row ? row.key : keyInput.value.trim();
            if (!key) return reject(keyInput, 'Enter a key');
            const res = readValue(form, ed.kind, row?.enum);
            if (res.error) return reject(valueControl(), res.error);
            const agentName = current();
            const out = await ui.submit(m, () => api.setDefault(agentName, key, res.value));
            if (!out.ok) return;
            ui.toast(`${key} is active`, { kind: 'success' });
            app.refresh();
        });
        if (!ui.media.mobile()) form.querySelector(presetKey ? '[data-default-input], [data-list-input]' : '[data-default-key], [data-default-input], [data-list-input]')?.focus();
    };

    const openPicker = (initial = '') => {
        const rows = s.defaults[current()]?.rows || [];
        const inactive = rows.filter((r) => !r.active);
        const known = new Set(rows.map((r) => r.key));
        const limit = 50;
        let query = initial;
        let active = 0;
        let items = [];
        let total = 0;
        const m = ui.modal.open({
            title: 'Add a key',
            icon: 'plus',
            body: `<div class="flex flex-col gap-3 pt-1">
                ${ui.search({ name: 'picker-q', value: initial, placeholder: inactive.length ? `Search ${fmt.plural(inactive.length, 'key')}, or type a new one` : 'Type a key', attrs: 'data-picker-q aria-label="Search keys" autofocus' })}
                <ul data-picker-list role="listbox" class="flex flex-col gap-0.5"></ul>
            </div>`,
        });
        const input = m.el.querySelector('[data-picker-q]');
        const list = m.el.querySelector('[data-picker-list]');
        const compute = () => {
            const q = query.trim();
            const lower = q.toLowerCase();
            const matched = q
                ? inactive.map((r) => ({ r, score: Math.max(ui.fuzzy(q, r.key), (r.description || '').toLowerCase().includes(lower) ? 1 : -1) }))
                    .filter((x) => x.score >= 0).sort((a, b) => b.score - a.score).map((x) => x.r)
                : inactive;
            total = matched.length;
            items = matched.slice(0, limit).map((row) => ({ key: row.key, row }));
            if (/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(q) && !known.has(q)) items.push({ key: q, custom: true });
            active = Math.min(active, Math.max(0, items.length - 1));
        };
        const draw = () => {
            list.innerHTML = items.length
                ? items.map((it, i) => `<li role="option" data-index="${i}" aria-selected="${i === active}" class="flex flex-col gap-0.5 rounded-xl px-3 py-2 ${i === active ? 'bg-surface0' : ''}">
                    <span class="flex items-center gap-2"><span class="min-w-0 flex-1 truncate font-mono text-sm text-text">${esc(it.key)}</span>${(it.custom ? ui.chip('new key', { icon: 'pencil-line' }) : ui.chip(it.row.kind, { mono: true })).replace('bg-surface0', i === active ? 'bg-surface1' : 'bg-surface0')}</span>
                    ${it.row?.description ? `<span class="line-clamp-1 text-xs text-overlay1">${esc(it.row.description)}</span>` : ''}
                </li>`).join('') + (total > limit ? `<li class="px-3 py-2 text-center text-xs text-overlay1">Showing ${limit} of ${total}; keep typing to narrow</li>` : '')
                : `<li class="px-3 py-6 text-center text-sm text-overlay1">${query.trim() ? 'No matching keys' : 'Type a key to add it'}</li>`;
            ui.icons(list);
            list.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
        };
        const choose = (i) => {
            const it = items[i];
            if (!it) return;
            m.close();
            if (it.custom) openDefault(null, it.key);
            else openDefault(it.row);
        };
        input.addEventListener('input', () => {
            query = input.value;
            active = 0;
            compute();
            draw();
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                active = Math.min(items.length - 1, active + 1);
                draw();
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                active = Math.max(0, active - 1);
                draw();
            } else if (e.key === 'Enter') {
                e.preventDefault();
                choose(active);
            }
        });
        list.addEventListener('mousemove', (e) => {
            const li = e.target.closest('[data-index]');
            if (li && Number(li.dataset.index) !== active) {
                active = Number(li.dataset.index);
                draw();
            }
        });
        list.addEventListener('click', (e) => {
            const li = e.target.closest('[data-index]');
            if (li) choose(Number(li.dataset.index));
        });
        compute();
        draw();
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
    };

    const saveValue = (key, value, agentName = current()) => run(`default:${key}`, 'Save default', () => api.setDefault(agentName, key, value), `${key} saved`);

    const saveInput = (el, agentName) => {
        const row = s.defaults[agentName]?.rows.find((r) => r.key === el.dataset.dv);
        if (!row) return;
        const raw = el.value;
        if (row.kind === 'string') {
            if (raw !== row.value) saveValue(row.key, raw, agentName);
            return;
        }
        const n = Number(raw.trim());
        if (raw.trim() === '' || !Number.isFinite(n) || (row.kind === 'integer' && !Number.isInteger(n))) {
            ui.invalid(el, `${row.key} takes ${row.kind === 'integer' ? 'a whole number' : 'a number'}`);
            return;
        }
        if (n !== row.value) saveValue(row.key, n, agentName);
    };

    const addToList = (input) => {
        const host = input.closest('[data-list]');
        const v = input.value.trim();
        if (!v) return;
        const items = listItems(host);
        if (items.includes(v)) {
            input.value = '';
            return;
        }
        input.value = '';
        saveValue(host.dataset.list, [...items, v]);
    };

    const rowOf = (el) => s.defaults[current()]?.rows.find((r) => r.key === el.dataset.key);

    ui.on('settings-default-add', () => openPicker());
    ui.on('settings-env-add', () => openPicker('env.'));
    ui.on('settings-default-edit', (el) => openDefault(rowOf(el)));

    ui.on('settings-list-remove', (b) => {
        const host = b.closest('[data-list]');
        if (host.hasAttribute('data-list-local')) {
            b.closest('span').remove();
            return;
        }
        saveValue(host.dataset.list, listItems(host).filter((v) => v !== b.dataset.value));
    });

    ui.on('settings-default-info', (el) => {
        const key = el.dataset.key;
        if (!s.open.delete(key)) s.open.add(key);
        render();
    });

    ui.on('settings-target', (el) => {
        if (s.target === el.dataset.target) return;
        s.target = el.dataset.target;
        s.dquery = '';
        s.scroll.config = 0;
        render();
    });

    ui.on('settings-adopt', (el) => {
        const { dir, key } = el.dataset;
        run(`key:${dir}:${key}`, 'Adopt key', () => api.adoptKey(dir, key), `${key} added to the defaults`);
    });

    ui.on('settings-remove-key', async (el) => {
        const { dir, key } = el.dataset;
        const ok = await ui.confirm({
            title: `Remove ${key}?`,
            icon: 'trash-2',
            danger: true,
            confirmLabel: 'Remove',
            message: `Deletes <span class="font-mono text-text">${esc(key)}</span> from <span class="font-mono text-text">${esc(dir)}/settings.json</span>.`,
        });
        if (ok) await run(`key:${dir}:${key}`, 'Remove key', () => api.removeKey(dir, key), `${key} removed from ${dir}`);
    });

    ui.on('settings-default-reset', async (el) => {
        const key = el.dataset.key;
        const agentName = current();
        const ok = await ui.confirm({
            title: `Reset ${key}?`,
            icon: 'rotate-ccw',
            confirmLabel: 'Reset',
            message: `Takes <span class="font-mono text-text">${esc(key)}</span> out of the active set. The next apply removes it from every account ClaudeX wrote it to.`,
        });
        if (ok) await run(`default:${key}`, 'Reset default', () => api.resetDefault(agentName, key), `${key} reset`);
    });

    ui.on('settings-defaults-restore', async () => {
        const agentName = current();
        const { changes } = s.defaults[agentName];
        const ok = await ui.confirm({
            title: 'Use the ClaudeX defaults?',
            icon: 'undo-2',
            size: 'md',
            confirmLabel: 'Override',
            message: `Overrides ${fmt.plural(changes.length, 'key')} in your saved defaults. Take a screenshot of this list if you may want your values back. ${agentName === 'claude' ? 'Each account' : 'Antigravity'} changes only when you click Apply defaults.`,
            details: `<ul class="mt-3 flex flex-col gap-0.5 ${ui.cls.tile} p-2 font-mono text-xs">${changes.map((d) => `<li class="flex flex-wrap items-center gap-x-4 gap-y-1 px-2 py-1"><span class="min-w-40 flex-1 break-all text-subtext1">${esc(d.key)}</span><span class="flex flex-wrap items-center gap-2">${changeValues(d)}</span></li>`).join('')}</ul>`,
        });
        if (ok) await run(`restore:${agentName}`, 'Use ClaudeX defaults', () => api.restoreDefaults(agentName), 'Saved defaults match ClaudeX');
    });

    ui.on('settings-schema-refresh', () => {
        const agentName = current();
        run(`schema:${agentName}`, 'Refresh schema', () => api.refreshSchema(agentName), (r) => `Schema refreshed: ${fmt.plural(r.keys, 'key')}`);
    });

    ui.on('settings-section', (el) => show(el.dataset.section));
    ui.on('settings-usage-refresh', () => loadUsage(true));
    ui.on('settings-machine-refresh', () => loadMachine());
    ui.on('settings-retry', () => {
        s.error = '';
        s.defaultsError = { claude: '', antigravity: '' };
        render();
        update();
    });

    ui.on('settings-agy-apply', async () => {
        const g = s.data.antigravity;
        const target = `<span class="font-mono text-text">${esc(g.dir)}/settings.json</span>`;
        const ok = await ui.confirm({
            title: 'Apply defaults to Antigravity',
            icon: 'wand-sparkles',
            confirmLabel: 'Apply defaults',
            message: g.settingsFound ? `Sets ${fmt.plural(g.drift.length, 'drifted key')} in ${target} to the Antigravity defaults.` : `Creates ${target} with the Antigravity defaults.`,
        });
        if (ok) await run('agy-apply', 'Apply defaults', () => api.agyApplyDefaults(), 'Antigravity matches the defaults');
    });

    ui.on('settings-apply', async (el) => {
        const dir = el.dataset.dir;
        const account = s.data.accounts.find((a) => a.dir === dir);
        const target = `<span class="font-mono text-text">${esc(dir)}/settings.json</span>`;
        const ok = await ui.confirm({
            title: `Apply defaults to ${dir}`,
            icon: 'wand-sparkles',
            confirmLabel: 'Apply defaults',
            message: account.settingsFound
                ? `Sets ${fmt.plural(account.drift.length, 'drifted key')} in ${target} to the defaults.`
                : `Creates ${target} with the ${fmt.plural(s.data.defaultsCount, 'active default')}.`,
        });
        if (ok) await run(`apply:${dir}`, 'Apply defaults', () => api.applyDefaults(dir), `${dir} matches the defaults`);
    });

    const confirmClear = ({ title, typed, scope }, globals) => new Promise((resolve) => {
        const groups = Object.keys(kinds).map((kind) => ({ kind, items: globals.filter((g) => g.kind === kind) })).filter((g) => g.items.length);
        const chosen = new Set(groups.map((g) => g.kind));
        const shown = (g) => (['mcp', 'plugin', 'marketplace'].includes(g.kind) ? g.name : g.kind === 'setting' ? `${g.name} in ${g.path}` : g.path);
        let answered = false;
        const m = ui.modal.open({
            title,
            icon: 'eraser',
            tone: 'red',
            size: 'sm',
            body: `<p class="text-sm leading-relaxed text-subtext0">Deletes the checked groups for every ${scope}. A symlink loses only its link.</p>
                <ul class="my-3 flex flex-col gap-2">${groups.map(({ kind, items }) => `<li class="${ui.cls.well} pb-2.5">
                    ${ui.checkbox({ name: `clear-kind:${kind}`, label: kinds[kind].label, checked: true })}
                    <ul class="flex flex-col gap-1 pr-3 pl-11 font-mono text-xs text-subtext1">${items.map((g) => `<li class="break-all">${esc(shown(g))}</li>`).join('')}</ul>
                </li>`).join('')}</ul>
                <p class="mb-2 text-sm text-subtext0">Type <span class="font-mono text-text">${esc(typed)}</span> to confirm.</p>
                <input name="clear-globals-confirm" data-typed placeholder="${esc(typed)}" aria-label="Confirmation" autocomplete="off" spellcheck="false" class="${ui.cls.input} font-mono" autofocus>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Clear', { icon: 'eraser', variant: 'danger-solid', disabled: true, attrs: 'data-clear' })}`,
            onClose: () => { if (!answered) resolve(null); },
        });
        const input = m.el.querySelector('[data-typed]');
        const go = m.el.querySelector('[data-clear]');
        const sync = () => { go.disabled = input.value.trim() !== typed || !chosen.size; };
        input.addEventListener('input', sync);
        m.el.addEventListener('ui-change', (e) => {
            const kind = e.detail.name?.match(/^clear-kind:(.+)$/)?.[1];
            if (!kind) return;
            if (e.detail.value) chosen.add(kind);
            else chosen.delete(kind);
            sync();
        });
        m.el.addEventListener('click', (e) => {
            if (e.target.closest('[data-close]')) m.close();
            if (e.target.closest('[data-clear]') && !go.disabled) {
                answered = true;
                m.close();
                resolve(globals.filter((g) => chosen.has(g.kind)));
            }
        });
    });

    ui.on('settings-clear-globals', async (el) => {
        const dir = el.dataset.dir;
        const globals = s.data.accounts.find((a) => a.dir === dir)?.globals || [];
        if (!globals.length) return;
        const items = await confirmClear({ title: `Clear globals in ${dir}`, typed: dir, scope: 'project on this account' }, globals);
        if (!items) return;
        await run(`globals:${dir}`, 'Clear globals', () => api.clearGlobals(dir, items), (r) => `Cleared ${fmt.plural(r.removed, 'global item')} from ${r.dir}`);
    });

    ui.on('settings-agy-clear-globals', async () => {
        const globals = s.data.antigravity?.globals || [];
        if (!globals.length) return;
        const items = await confirmClear({ title: 'Clear Antigravity globals', typed: '~/.gemini', scope: 'Antigravity session on this machine' }, globals);
        if (!items) return;
        await run('agy-globals', 'Clear globals', () => api.agyClearGlobals(items), (r) => `Cleared ${fmt.plural(r.removed, 'global item')} from ~/.gemini`);
    });

    ui.on('settings-preset-update', (el) => {
        const name = el.dataset.name;
        delete s.presetErrors[name];
        run(`update:${name}`, 'Update preset', () => api.updateRemotePreset(name), (r) => `${r.name} is up to date`);
    });

    const updatePresets = async (key, names) => {
        if (presetsBusy()) return;
        let updated = 0;
        s.pending.add(key);
        for (const name of names) {
            delete s.presetErrors[name];
            s.pending.add(`update:${name}`);
            render();
            try {
                await api.updateRemotePreset(name);
                updated++;
            } catch (err) {
                s.presetErrors[name] = err.message;
            }
            s.pending.delete(`update:${name}`);
        }
        s.pending.delete(key);
        await app.refresh();
        await s.loading;
        render();
        const all = updated === names.length;
        ui.toast(all ? `Updated ${fmt.plural(updated, 'preset')}` : `Updated ${updated} of ${names.length} presets`, { kind: all ? 'success' : 'warning' });
    };

    ui.on('settings-preset-add', addPreset);
    ui.on('settings-preset-update-all', () => updatePresets('update-all', s.data.presets.map((p) => p.name)));
    ui.on('settings-preset-update-pinned', () => updatePresets('update-pinned', s.data.presets.filter((p) => p.pinned).map((p) => p.name)));

    ui.on('settings-preset-pin', (el) => {
        const { name } = el.dataset;
        run(`pin:${name}`, 'Pin', () => api.pinRemotePreset(name, el.getAttribute('aria-pressed') !== 'true'));
    });

    ui.on('settings-preset-remove', async (el) => {
        const name = el.dataset.name;
        const preset = s.data.presets.find((p) => p.name === name);
        const ok = await ui.confirm({
            title: `Stop tracking ${name}?`,
            icon: 'trash-2',
            danger: true,
            confirmLabel: 'Remove',
            message: `Deletes the local copy of <span class="font-mono text-text">${esc(name)}</span>${preset.repo ? ` pulled from <span class="font-mono text-text">${esc(preset.repo)}</span>` : ''}. Projects keep the files already applied.`,
        });
        if (ok) await run(`remove:${name}`, 'Remove preset', () => api.removeRemotePreset(name), `Stopped tracking ${name}`);
    });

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
        say(`<p class="flex items-center gap-2">${ui.spinner('size-4 shrink-0 text-mauve')}Downloading ${esc(tag)}</p>`);
        try {
            await api.update(tag);
        } catch (err) {
            m.close();
            ui.toast(`Update failed: ${err.message}`, { kind: 'error' });
            return;
        }
        say(`<p class="flex items-center gap-2">${ui.spinner('size-4 shrink-0 text-mauve')}ClaudeX is restarting. Reload the page once it answers to load the new frontend.</p>`);
        const started = Date.now();
        let late = false;
        const poll = async () => {
            const v = await api.version().then((x) => x.version, () => '');
            if (v === tag) return say(`<p>ClaudeX ${esc(tag)} is running. Reload the page to load its frontend.</p>`, reload);
            if (!late && Date.now() - started > 60000) {
                late = true;
                say(`<p>ClaudeX ${esc(tag)} has not answered for a minute. Check the terminal running ClaudeX.</p>`, reload);
            }
            setTimeout(poll, 1000);
        };
        setTimeout(poll, 1000);
    };

    ui.on('settings-update', async () => {
        let r;
        try {
            r = await api.checkUpdate();
        } catch (err) {
            ui.toast(`Checking for an update failed: ${err.message}`, { kind: 'error' });
            return;
        }
        s.release = r;
        render();
        const tag = r.latest;
        if (!tag || tag === r.version) return ui.toast(`ClaudeX ${r.version} is the latest release`, { icon: 'circle-check' });
        const pending = Object.entries(r.busy || {});
        const cut = pending.length ? `<span class="mt-3 block">These sessions are busy, and their turns get cut off:</span><span class="mt-1.5 flex flex-col gap-1">${pending.map(([id, items]) => `<span class="block"><span class="text-text">${esc(projects.name(id))}</span>: ${esc(items.join(', '))}</span>`).join('')}</span>` : '';
        const yes = await ui.confirm({ title: `Update to ${tag}?`, icon: 'download', confirmLabel: 'Update', message: `ClaudeX replaces its binary with ${esc(tag)} and restarts in place. Running sessions respawn with --continue.${cut}` });
        if (yes) restartModal(tag);
    });

    const accountModal = ({ id, title, icon: tile, tone = 'mauve', before = '', fields, submit, verb, submitIcon, variant = 'primary', fieldOf = {}, send, done }) => {
        let saving = false;
        const m = ui.modal.open({ title, icon: tile, tone, size: 'sm', body: `<form id="${id}" novalidate class="flex flex-col gap-4 pt-1">${before}${fields}</form>`, footer: ' ' });
        const form = m.el.querySelector('form');
        const footer = m.el.querySelector('[data-modal-footer]');
        const get = (name) => form.querySelector(`[data-name="${name}"]`);
        const renderFooter = () => {
            footer.innerHTML = `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}
                ${ui.button(saving ? verb : submit, { icon: saving ? 'loader-circle' : submitIcon, spin: saving, disabled: saving, variant, type: 'submit', attrs: `form="${id}"` })}`;
            ui.icons(footer);
            ui.cursor.resolveAt();
        };
        renderFooter();
        footer.addEventListener('click', (e) => {
            if (e.target.closest('[data-close]')) m.close();
        });
        form.addEventListener('input', (e) => {
            if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target);
        });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (saving) return;
            saving = true;
            renderFooter();
            m.el.querySelector('[data-form-error]')?.remove();
            ui.cursor.busy(true, m);
            try {
                await send(get);
                m.close();
                done();
            } catch (err) {
                ui.formError(m, err, fieldOf);
            } finally {
                ui.cursor.busy(false, m);
                saving = false;
                if (m.el.isConnected) renderFooter();
            }
        });
        if (!ui.media.mobile()) form.querySelector('input:not([hidden])')?.focus();
        return m;
    };

    const username = () => `<input type="text" name="username" autocomplete="username" value="${esc(app.me?.username)}" hidden>`;

    ui.on('auth-password', () => accountModal({
        id: 'auth-password-form',
        title: 'Change password',
        icon: 'key-round',
        before: username(),
        fields: `${ui.field('Current password', ui.input({ name: 'pw-current', type: 'password', autocomplete: 'current-password' }))}
            ${ui.field('New password', ui.input({ name: 'pw-new', type: 'password', autocomplete: 'new-password' }), { hint: 'At least 12 characters. Changing it signs out your other devices.' })}
            ${ui.field('Confirm new password', ui.input({ name: 'pw-confirm', type: 'password', autocomplete: 'new-password' }))}`,
        submit: 'Change password',
        verb: 'Changing',
        submitIcon: 'check',
        fieldOf: { current: 'pw-current', password: 'pw-new' },
        send: async (get) => {
            if (get('pw-new').value !== get('pw-confirm').value) throw Object.assign(new Error('The passwords do not match'), { field: 'pw-confirm' });
            await api.auth.password(get('pw-current').value, get('pw-new').value);
        },
        done: () => {
            ui.toast('Password changed', { kind: 'success' });
            loadLog();
        },
    }));

    ui.on('auth-mfa-setup', async () => {
        let begin;
        try {
            begin = await api.auth.mfaBegin();
        } catch (err) {
            if (err.status !== 401) ui.toast(`Two-factor setup failed: ${err.message}`, { kind: 'error' });
            return;
        }
        const m = accountModal({
            id: 'auth-mfa-form',
            title: 'Set up two-factor',
            icon: 'smartphone',
            before: `<div data-qr class="light mx-auto size-52 shrink-0 rounded-3xl bg-crust p-1 text-text"></div>
                <div class="${ui.cls.well} flex items-center gap-2 p-1 pl-4"><code class="min-w-0 flex-1 font-mono text-sm break-all text-text select-all">${esc(begin.secret.match(/.{1,4}/g).join(' '))}</code>${ui.iconButton('copy', { tip: 'Copy', size: 'sm', action: 'auth-copy-secret', attrs: `data-copy="${esc(begin.secret)}"` })}</div>`,
            fields: ui.field('Code', ui.input({ name: 'mfa-code', mono: true, autocomplete: 'one-time-code', placeholder: '000000', attrs: 'inputmode="numeric" maxlength="6"' })),
            submit: 'Turn on',
            verb: 'Turning on',
            submitIcon: 'shield-check',
            fieldOf: { code: 'mfa-code' },
            send: (get) => api.auth.mfaEnable(begin.secret, get('mfa-code').value),
            done: () => {
                ui.toast('Two-factor is on', { kind: 'success', icon: 'shield-check' });
                reloadMe();
            },
        });
        ui.qr.render(m.el.querySelector('[data-qr]'), begin.uri);
    });

    ui.on('auth-mfa-remove', () => accountModal({
        id: 'auth-mfa-remove-form',
        title: 'Remove two-factor',
        icon: 'shield-off',
        tone: 'red',
        before: username(),
        fields: ui.field('Password', ui.input({ name: 'mfa-password', type: 'password', autocomplete: 'current-password' })),
        submit: 'Remove',
        verb: 'Removing',
        submitIcon: 'shield-off',
        variant: 'danger',
        fieldOf: { current: 'mfa-password' },
        send: (get) => api.auth.mfaRemove(get('mfa-password').value),
        done: () => {
            ui.toast('Two-factor is off', { kind: 'success' });
            reloadMe();
        },
    }));

    ui.on('auth-copy-secret', (b) => ui.copy(b.dataset.copy, b));

    ui.on('auth-logout', async () => {
        try {
            await api.auth.logout();
        } catch (err) {
            if (err.status !== 401) {
                ui.toast(`Sign out failed: ${err.message}`, { kind: 'error' });
                return;
            }
        }
        app.signedOut({ remember: false });
    });

    return {
        mount(el, params) {
            s.el = el;
            s.section = sectionOf(params[0]);
            s.listeners = [
                ['input', (e) => {
                    if (e.target.dataset.dv !== undefined && e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target);
                    const key = e.target.dataset.field;
                    if (key === 'defaults.query') {
                        s.dquery = e.target.value;
                        renderKeys();
                    } else if (key === 'presets.query') {
                        s.pquery = e.target.value;
                        renderPresets();
                    }
                }],
                ['change', (e) => {
                    if (e.target.dataset.dv === undefined) return;
                    const agentName = current();
                    setTimeout(() => saveInput(e.target, agentName));
                }],
                ['keydown', (e) => {
                    if (e.key !== 'Enter') return;
                    if (e.target.dataset.dv !== undefined) e.target.blur();
                    if (e.target.dataset.listInput !== undefined) {
                        e.preventDefault();
                        addToList(e.target);
                    }
                }],
                ['ui-change', (e) => {
                    if (e.detail.name?.startsWith('dv:')) saveValue(e.detail.name.slice(3), e.detail.value);
                    if (e.detail.name === 'drawn-pointer') ui.cursor.set(e.detail.value);
                    if (e.detail.name === 'light-mode') ui.theme.set(e.detail.value);
                }],
            ];
            s.listeners.push(['mousedown', () => { s.pressed = true; }], ['focusout', catchUp], ['focusin', catchUp]);
            s.listeners.forEach(([type, fn]) => el.addEventListener(type, fn));
            render();
            update();
            views.mcp.load();
            enter(s.section, true);
        },

        update,

        unmount() {
            s.listeners.forEach(([type, fn]) => s.el.removeEventListener(type, fn));
            s.listeners = [];
            s.machineSeq++;
            s.pending.delete('machine');
            views.dictation.follow(false);
            s.pressed = s.stale = false;
            s.el = null;
        },
    };
})();
