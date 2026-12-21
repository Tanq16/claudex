views.settings = (() => {
    const sections = [
        { id: 'accounts', label: 'Accounts', icon: 'users-round' },
        { id: 'defaults', label: 'Defaults', icon: 'sliders-horizontal' },
        { id: 'presets', label: 'Presets', icon: 'package' },
        { id: 'variables', label: 'Variables', icon: 'variable' },
        { id: 'security', label: 'Security', icon: 'lock-keyhole' },
    ];

    const s = {
        el: null,
        section: 'accounts',
        data: null,
        error: '',
        defaults: null,
        defaultsError: '',
        usage: null,
        usageError: '',
        log: null,
        logError: '',
        dmode: 'keys',
        dquery: '',
        open: new Set(),
        json: { text: '', dirty: false, error: '', saving: false },
        loading: Promise.resolve(),
        scroll: {},
        revealed: new Set(),
        pending: new Set(),
        track: { repo: '', path: '', error: '' },
        presetErrors: {},
        editor: null,
        listeners: [],
    };

    const esc = ui.esc;
    const busy = (key) => s.pending.has(key);
    const icon = (name, size = 'size-5') => `<i data-icon="${name}" class="${size} shrink-0"></i>`;
    const groupHeader = (title, count, extra = '') => `<header class="flex items-center gap-2 px-1">
        <h3 class="flex-1 ${ui.cls.label}">${title}${count === undefined ? '' : ` <span class="tabular-nums text-overlay0">${count}</span>`}</h3>${extra}
    </header>`;

    const compliance = (a) => {
        if (!a.settingsFound) return { tone: 'red', icon: 'file-x-corner', text: 'settings.json missing' };
        if (a.drift.length) return { kind: 'warning', icon: 'shield-alert', text: `${fmt.plural(a.drift.length, 'key')} drift` };
        return { kind: 'success', icon: 'shield-check', text: 'Matches defaults' };
    };

    const agyAttention = () => Boolean(s.data?.antigravity?.installed && compliance(s.data.antigravity).tone !== 'green');

    const counts = () => ({
        ...(s.data ? { accounts: s.data.accounts.length + (s.data.antigravity?.installed ? 1 : 0), presets: s.data.presets.length, variables: s.data.variables.length } : {}),
        ...(s.defaults ? { defaults: s.defaults.rows.filter((r) => r.active).length } : {}),
    });

    const pageHead = () => {
        const c = counts();
        const attention = s.data?.accounts.some((a) => compliance(a).tone !== 'green' || a.unmanaged?.length) || agyAttention();
        return `<h1 class="shrink-0 font-display text-2xl text-text sm:hidden">Settings</h1>
        <header data-bar class="flex shrink-0 flex-wrap items-center gap-3">
            <nav aria-label="Settings sections" class="inline-flex min-w-0 gap-1 overflow-x-auto rounded-full bg-mantle p-1 max-sm:flex-1 3xl:hidden">
                ${sections.map((x) => {
                    const on = x.id === s.section;
                    return `<a href="#/settings/${x.id}" data-action="settings-section" data-section="${x.id}" ${on ? 'aria-current="page"' : `data-tip="${x.label}" data-tip-collapse data-tip-side="bottom"`} class="flex h-8 items-center justify-center gap-2 rounded-full px-4 text-sm whitespace-nowrap transition-colors max-sm:flex-1 ${ui.cls.focus} ${on ? 'bg-surface0 text-text' : 'text-overlay1 hover:text-text'}">
                        ${icon(x.icon, `size-4 ${on ? 'text-mauve' : ''}`)}<span data-label class="folded:hidden">${x.label}</span>
                        ${x.id === 'accounts' && attention ? '<span data-tip="An account needs attention" class="size-1.5 rounded-full bg-peach"></span>' : ''}
                        ${c[x.id] === undefined ? '' : `<span class="text-xs tabular-nums text-overlay1 folded:hidden">${c[x.id]}</span>`}
                    </a>`;
                }).join('')}
            </nav>
            <span class="ml-auto">${ui.button('Sign out', { icon: 'log-out', variant: 'ghost', action: 'auth-logout', collapse: true })}</span>
        </header>`;
    };

    const driftRow = (d) => `<li class="rounded-xl bg-surface0/50 px-3 py-2 font-mono text-xs">
        <p class="break-all text-subtext1">${esc(d.key)}</p>
        <p class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span data-tip="Current" class="break-all ${d.actual === 'missing' ? 'italic text-overlay1' : 'text-peach line-through decoration-peach/50'}">${esc(d.actual)}</span>
            <i data-icon="arrow-right" class="size-3 shrink-0 text-overlay0"></i>
            <span data-tip="Default" class="break-all text-green">${esc(d.expected)}</span>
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

    const globalsGroup = (globals, key, attrs = '') => {
        const clearing = busy(key);
        return globals.length ? `<section class="flex flex-col gap-1.5">
            ${groupHeader('Globals', globals.length, ui.button(clearing ? 'Clearing' : 'Clear', { icon: clearing ? 'loader-circle' : 'eraser', spin: clearing, disabled: clearing, size: 'sm', variant: 'danger', action: key === 'agy-globals' ? 'settings-agy-clear-globals' : 'settings-clear-globals', attrs }))}
            <ul class="flex flex-col gap-1.5">${globals.map(globalRow).join('')}</ul>
        </section>` : '';
    };

    const globalRow = (g) => `<li class="flex items-center gap-2 rounded-xl bg-surface0/50 px-3 py-1.5">
        <p class="min-w-0 flex-1 font-mono text-xs">
            <span data-tip="${esc(g.name)}" data-tip-truncate class="block ${ui.cls.rowText} text-subtext1">${esc(g.name)}</span>
            <span data-tip="${esc(g.path)}" data-tip-truncate class="block ${ui.cls.rowText} text-overlay1">${esc(g.path)}</span>
        </p>
        ${ui.chip(kinds[g.kind].chip, { icon: kinds[g.kind].icon })}
    </li>`;

    const accountCard = (a) => {
        const c = compliance(a);
        const pending = busy(`apply:${a.dir}`);
        const unmanaged = a.unmanaged || [];
        return `<li class="flex flex-col gap-3 rounded-3xl bg-surface0/50 p-4">
            <header class="flex items-center gap-3">
                ${agent.mark({ account: a.dir }, { size: 'tile', tone: 'neutral' })}
                <hgroup class="min-w-0 flex-1">
                    <h3 class="truncate font-display font-medium text-text">${esc(a.label)}</h3>
                    <p class="truncate font-mono text-xs text-overlay1">${esc(a.dir)}</p>
                </hgroup>
                ${a.isDefault ? ui.chip('Default', { icon: 'star' }) : ''}
            </header>
            <p class="flex flex-wrap items-center gap-2">${ui.chip(c.text, { tone: c.tone, icon: c.icon })}${unmanaged.length ? ui.chip(`${fmt.plural(unmanaged.length, 'key')} unmanaged`, { tone: 'blue', icon: 'shield-question' }) : ''}${ui.chip(fmt.plural(a.projects, 'project'), { icon: 'folder' })}</p>
            ${a.drift.length ? `<ul class="flex flex-col gap-1.5">${a.drift.map(driftRow).join('')}</ul>` : ''}
            ${unmanaged.length ? `<section class="flex flex-col gap-1.5">
                ${groupHeader('Not in the defaults', unmanaged.length)}
                <ul class="flex flex-col gap-1.5">${unmanaged.map((k) => unmanagedRow(a, k)).join('')}</ul>
            </section>` : ''}
            ${globalsGroup(a.globals || [], `globals:${a.dir}`, `data-dir="${esc(a.dir)}"`)}
            ${a.settingsFound ? '' : `<p class="text-sm text-overlay1">Applying defaults creates <span class="font-mono text-subtext1">${esc(a.dir)}/settings.json</span>.</p>`}
            ${c.tone === 'green' ? '' : `<footer class="mt-auto flex justify-end">${ui.button(pending ? 'Applying' : 'Apply defaults', { icon: pending ? 'loader-circle' : 'wand-sparkles', spin: pending, disabled: pending, size: 'sm', action: 'settings-apply', attrs: `data-dir="${esc(a.dir)}"` })}</footer>`}
        </li>`;
    };

    const agyCard = (g) => {
        const c = compliance(g);
        const pending = busy('agy-apply');
        return `<li class="flex flex-col gap-3 rounded-3xl bg-surface0/50 p-4">
            <header class="flex items-center gap-3">
                ${ui.tile('antigravity', 'neutral')}
                <hgroup class="min-w-0 flex-1">
                    <h3 class="truncate font-display font-medium text-text">Antigravity</h3>
                    <p class="truncate font-mono text-xs text-overlay1">${esc(g.dir)}</p>
                </hgroup>
            </header>
            <p class="flex flex-wrap items-center gap-2">${ui.chip(c.text, { tone: c.tone, icon: c.icon })}${ui.chip(fmt.plural(g.projects, 'project'), { icon: 'folder' })}</p>
            ${g.drift.length ? `<ul class="flex flex-col gap-1.5">${g.drift.map(driftRow).join('')}</ul>` : ''}
            ${globalsGroup(g.globals || [], 'agy-globals')}
            ${g.settingsFound ? '' : `<p class="text-sm text-overlay1">Applying defaults creates <span class="font-mono text-subtext1">${esc(g.dir)}/settings.json</span>.</p>`}
            ${c.tone === 'green' ? '' : `<footer class="mt-auto flex justify-end">${ui.button(pending ? 'Applying' : 'Apply defaults', { icon: pending ? 'loader-circle' : 'wand-sparkles', spin: pending, disabled: pending, size: 'sm', action: 'settings-agy-apply' })}</footer>`}
        </li>`;
    };

    const usageGrid = (inner) => `<div class="grid grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-x-4 gap-y-3">${inner}</div>`;

    const usageBody = (r) => {
        if (!r.groups) return usageGrid(Array.from({ length: 2 }, () => `<div class="flex flex-col gap-2.5">${ui.skeleton('h-3 w-1/2')}${ui.skeleton('h-1.5')}</div>`).join(''));
        if (r.error) return `<p class="text-xs wrap-anywhere text-red">${esc(r.error)}</p>`;
        if (!r.groups.length) return '<p class="text-xs text-overlay1">No plan limits</p>';
        return r.groups.map((g) => `<div class="flex flex-col gap-2">${g.name ? `<p class="text-xs text-overlay1">${esc(g.name)}</p>` : ''}${usageGrid(`${limitBar('5-hour', g.fiveHour, fmt.time)}${limitBar('Weekly', g.weekly, fmt.day)}`)}</div>`).join('');
    };

    const usageRow = (r) => `<li class="flex flex-col gap-3 rounded-2xl bg-surface0/50 p-4">
        <p class="flex min-w-0 items-center gap-2">${icon(r.antigravity ? 'antigravity' : 'fa-claude', 'size-4 text-overlay1')}<span data-tip="${esc(r.label)}" data-tip-truncate class="min-w-0 ${ui.cls.rowText} text-sm text-text">${esc(r.label)}</span></p>
        ${usageBody(r)}
    </li>`;

    const usageSection = () => {
        const loading = busy('usage');
        const waiting = [...s.data.accounts.map((a) => ({ label: a.label })), ...(s.data.antigravity?.installed ? [{ label: 'Antigravity', antigravity: true }] : [])];
        const rows = s.usage?.rows || (s.usageError ? [] : waiting);
        return `<section class="flex flex-col gap-1.5">
            ${groupHeader('Usage', undefined, `${s.usage ? `<span class="text-xs text-overlay1">${ui.timeAgo(s.usage.fetchedAt)}</span>` : ''}${ui.iconButton('refresh-cw', { tip: 'Refresh usage', size: 'sm', action: 'settings-usage-refresh', spin: loading, disabled: loading })}`)}
            ${s.usageError ? `<p role="alert" class="px-1 text-sm wrap-anywhere text-red">${esc(s.usageError)}</p>` : ''}
            ${rows.length ? `<ul class="grid gap-3 xl:grid-cols-2 3xl:grid-cols-1">${rows.map(usageRow).join('')}</ul>` : ''}
        </section>`;
    };

    const accountsBody = () => `
        ${usageSection()}
        <p class="flex items-center gap-3 rounded-2xl bg-base px-4 py-3">
            <i data-icon="folder-root" class="size-4 shrink-0 text-overlay1"></i>
            <span class="${ui.cls.label}">Projects root</span>
            <span data-tip="${esc(s.data.root)}" data-tip-truncate class="min-w-0 flex-1 ${ui.cls.rowText} text-right font-mono text-sm text-text">${esc(s.data.root)}</span>
            <span data-tip="Read-only" class="text-overlay0">${icon('lock', 'size-3.5')}</span>
        </p>
        <a href="#/settings/defaults" data-action="settings-section" data-section="defaults" class="flex items-center gap-3 rounded-2xl bg-base px-4 py-3 transition-colors hover:bg-surface0 3xl:hidden ${ui.cls.focus}">
            <i data-icon="sliders-horizontal" class="size-4 shrink-0 text-overlay1"></i>
            <span class="${ui.cls.label}">Defaults</span>
            <span class="min-w-0 flex-1 text-right text-sm text-text">${fmt.plural(s.data.defaultsCount, 'active key')}</span>
            <i data-icon="chevron-right" class="size-4 shrink-0 text-overlay0"></i>
        </a>
        <ul class="grid gap-3 xl:grid-cols-2 3xl:grid-cols-1">${s.data.accounts.map(accountCard).join('')}${s.data.antigravity?.installed ? agyCard(s.data.antigravity) : ''}</ul>`;

    const valueText = (v) => (v === '' ? '""' : typeof v === 'string' ? v : JSON.stringify(v));
    const groupOf = (key) => (key.includes('.') ? key.split('.')[0] : '');
    const summary = (v) => (Array.isArray(v) ? fmt.plural(v.length, 'item') : v && typeof v === 'object' ? fmt.plural(Object.keys(v).length, 'key') : valueText(v));

    const schemaLine = (sc) => (sc.error
        ? ui.banner({ tone: 'red', icon: 'cloud-off', title: 'Could not fetch the upstream schema', body: esc(sc.error) })
        : `<p class="flex items-center gap-2 px-1 text-xs text-overlay1">${icon('file-json', 'size-3.5')}<span class="min-w-0 flex-1 truncate">${fmt.plural(sc.keys, 'key')} in the schema, fetched ${ui.timeAgo(sc.fetchedAt)}</span></p>`);

    const valueControl = (r) => {
        const attrs = `data-key="${esc(r.key)}"`;
        switch (r.kind) {
        case 'boolean':
            return ui.toggle({ name: `dv:${r.key}`, checked: r.value === true, label: r.key });
        case 'enum':
            return ui.select({ name: `dv:${r.key}`, value: r.value, pill: true, options: r.enum.map((v) => ({ value: v, label: v })) });
        case 'string':
        case 'number':
        case 'integer':
            return `<input name="dv:${esc(r.key)}" data-dv="${esc(r.key)}" value="${esc(r.value)}" ${r.kind === 'string' ? '' : 'inputmode="decimal"'} aria-label="${esc(r.key)}" autocomplete="off" spellcheck="false" class="${ui.cls.input} h-9 py-1.5 font-mono sm:w-72">`;
        default:
            return ui.button(summary(r.value), { icon: 'braces', size: 'sm', action: 'settings-default-edit', attrs });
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
        return `<li role="group" aria-label="${esc(r.key)}" class="group flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl px-3 py-1.5 transition-colors hover:bg-surface0/50 [&>[data-error]]:basis-full">
            <span data-tip="${esc(r.key)}" ${group ? '' : 'data-tip-truncate'} class="min-w-0 flex-1 ${ui.cls.rowText} font-mono text-sm text-text">${esc(group ? r.key.slice(group.length + 1) : r.key)}</span>
            ${r.inSchema ? '' : ui.chip('custom', { icon: 'pencil-line' })}
            <span class="flex shrink-0 items-center gap-1 ${['string', 'number', 'integer'].includes(r.kind) ? 'max-sm:basis-full' : ''}">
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
                ${groupHeader(g ? `<span class="font-mono normal-case tracking-normal">${esc(g)}</span>` : 'General', groups.get(g).length, g === 'env' ? envAdd : '')}
                <ul class="flex flex-col">${groups.get(g).map((r) => keyRow(r, g)).join('')}</ul>
            </section>`).join('')
            : ui.empty({ icon: q ? 'search-x' : 'sliders-horizontal', title: q ? 'No matching keys' : 'No active keys', action: q ? '' : ui.button('Add key', { icon: 'plus', action: 'settings-default-add' }), fill: false });
    };

    const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
    const documentText = () => (s.json.dirty ? s.json.text : JSON.stringify(sorted(s.defaults.document), null, 2));

    const jsonView = () => `<section class="flex min-h-0 flex-1 flex-col gap-2">
        <textarea name="defaults-json" data-field="defaults.json" data-scroll aria-label="Defaults as settings.json" spellcheck="false" class="${ui.cls.input} min-h-64 flex-1 resize-none font-mono text-xs leading-relaxed">${esc(documentText())}</textarea>
        <p data-json-error role="alert" class="${s.json.error ? '' : 'hidden'} px-1 text-sm whitespace-pre-line text-red">${esc(s.json.error)}</p>
        <footer class="flex flex-wrap items-center justify-end gap-2">
            ${ui.button('Revert', { icon: 'undo-2', size: 'sm', variant: 'ghost', action: 'settings-json-revert', disabled: !s.json.dirty || s.json.saving, attrs: 'data-json-btn' })}
            ${ui.button(s.json.saving ? 'Saving' : 'Save', { icon: s.json.saving ? 'loader-circle' : 'check', spin: s.json.saving, size: 'sm', variant: 'primary', action: 'settings-json-save', disabled: !s.json.dirty || s.json.saving, attrs: 'data-json-btn' })}
        </footer>
    </section>`;

    const defaultsBody = () => {
        const d = s.defaults;
        if (!d && s.defaultsError) {
            return ui.empty({ icon: 'circle-alert', title: 'Could not load defaults', hint: esc(s.defaultsError), action: ui.button('Retry', { icon: 'refresh-cw', action: 'settings-retry' }) });
        }
        if (!d) return `<p class="flex flex-1 items-center justify-center text-overlay1">${icon('loader-circle', 'size-5 animate-spin')}</p>`;
        return `${schemaLine(d.schema)}
            <div class="flex flex-wrap items-center gap-2">
                ${ui.segmented({ name: 'defaults-mode', value: s.dmode, options: [{ value: 'keys', label: 'Keys', icon: 'list' }, { value: 'json', label: 'JSON', icon: 'braces' }] })}
                ${s.dmode === 'keys' ? `<span class="min-w-40 flex-1">${ui.search({ name: 'defaults-query', value: s.dquery, placeholder: 'Filter active keys', attrs: 'data-field="defaults.query" aria-label="Filter keys"' })}</span>` : ''}
            </div>
            ${s.dmode === 'json' ? jsonView() : `<div data-keys class="contents">${keysView(d)}</div>`}`;
    };

    const renderKeys = () => {
        const host = s.el?.querySelector('[data-keys]');
        if (!host) return render();
        host.innerHTML = keysView(s.defaults);
        ui.icons(host);
        ui.cursor.resolveAt();
    };

    const remoteCard = (p) => {
        const attrs = `data-name="${esc(p.name)}"`;
        const updating = busy(`update:${p.name}`);
        const removing = busy(`remove:${p.name}`);
        return `<li class="flex flex-col gap-3 rounded-3xl bg-surface0/50 p-4">
            <header class="flex items-center gap-3">
                <span class="flex size-10 shrink-0 items-center justify-center rounded-2xl ${ui.tone.chip('neutral')}"><i data-icon="fa-github" class="size-4.5"></i></span>
                <hgroup class="min-w-0 flex-1">
                    <h4 class="truncate font-display font-medium text-text">${esc(p.name)}</h4>
                    <p class="truncate font-mono text-xs text-overlay1">${esc(p.repo)}</p>
                </hgroup>
                ${ui.iconButton(removing ? 'loader-circle' : 'trash-2', { tip: 'Remove', variant: 'danger', size: 'sm', action: 'settings-preset-remove', spin: removing, disabled: removing || updating, attrs })}
            </header>
            <p class="text-sm text-subtext0">${esc(p.description)}</p>
            ${s.presetErrors[p.name] ? `<p role="alert" class="flex items-start gap-2 text-sm text-red">${icon('circle-alert', 'size-4 mt-0.5')}<span class="min-w-0 wrap-anywhere">${esc(s.presetErrors[p.name])}</span></p>` : ''}
            <footer class="mt-auto flex flex-wrap items-center gap-2">
                <span class="mr-auto inline-flex items-center gap-1.5 text-xs text-overlay1">${icon('clock', 'size-3.5')}Updated ${ui.timeAgo(p.updatedAt)}</span>
                ${ui.button(updating ? 'Updating' : 'Update now', { icon: updating ? 'loader-circle' : 'refresh-cw', spin: updating, disabled: updating || removing || busy('update-all'), size: 'sm', action: 'settings-preset-update', attrs })}
            </footer>
        </li>`;
    };

    const trackForm = () => {
        const pending = busy('track');
        const disabled = pending ? 'disabled' : '';
        return `<form data-form="track" class="flex flex-col gap-3 rounded-2xl bg-base p-4">
            <p class="text-sm font-medium text-text">Track a preset</p>
            <span class="grid gap-2 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)_auto]">
                <label class="relative block">
                    <span class="sr-only">Repository</span>
                    <i data-icon="fa-github" class="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-overlay1"></i>
                    <input name="track-repo" data-field="track.repo" value="${esc(s.track.repo)}" placeholder="owner/repo" autocomplete="off" spellcheck="false" ${disabled} class="${ui.cls.input} pl-10 font-mono disabled:opacity-60">
                </label>
                <input name="track-path" data-field="track.path" value="${esc(s.track.path)}" placeholder="preset path (optional)" aria-label="Preset path" autocomplete="off" spellcheck="false" ${disabled} class="${ui.cls.input} font-mono disabled:opacity-60">
                ${ui.button(pending ? 'Tracking' : 'Track', { icon: pending ? 'loader-circle' : 'plus', spin: pending, disabled: pending, type: 'submit', variant: 'primary' })}
            </span>
            ${s.track.error ? `<p role="alert" class="flex items-center gap-2 px-1 text-sm text-red">${icon('circle-alert', 'size-4')}${esc(s.track.error)}</p>` : ''}
        </form>`;
    };

    const presetsBody = () => {
        const list = s.data.presets;
        return `<section class="flex flex-col gap-2">
            ${groupHeader('Tracked from GitHub', list.length, list.length ? ui.button(busy('update-all') ? 'Updating' : 'Update all', { icon: busy('update-all') ? 'loader-circle' : 'refresh-cw', spin: busy('update-all'), disabled: busy('update-all') || list.some((p) => busy(`update:${p.name}`) || busy(`remove:${p.name}`)), size: 'sm', action: 'settings-preset-update-all' }) : '')}
            ${trackForm()}
            ${list.length
                ? `<ul class="grid gap-3 xl:grid-cols-2 3xl:grid-cols-1">${list.map(remoteCard).join('')}</ul>`
                : ui.empty({ icon: 'package-open', title: 'No tracked presets', hint: 'Presets tracked from a GitHub repository show up here.', fill: false })}
        </section>`;
    };

    const variableRow = (v) => {
        const shown = s.revealed.has(v.name);
        const deleting = busy(`var:${v.name}`);
        const attrs = `data-name="${esc(v.name)}"`;
        return `<li class="group flex items-center gap-3 ${ui.cls.row} py-2 pr-2 pl-3">
            <span class="min-w-0 flex-1">
                <span class="block font-mono text-sm ${ui.cls.rowText} text-text">${esc(v.name)}</span>
                <span class="block font-mono text-xs ${shown ? 'break-all text-subtext1' : 'tracking-widest text-overlay0'}">${shown ? (v.value === '' ? '<span class="tracking-normal text-overlay1">empty</span>' : esc(v.value)) : '••••••••••••'}</span>
            </span>
            <span class="flex shrink-0 items-center gap-1">
                ${ui.iconButton(shown ? 'eye-off' : 'eye', { tip: shown ? 'Hide value' : 'Show value', size: 'sm', action: 'settings-var-reveal', attrs })}
                ${ui.iconButton('pencil', { tip: 'Edit', size: 'sm', action: 'settings-var-edit', disabled: deleting, attrs })}
                ${ui.iconButton(deleting ? 'loader-circle' : 'trash-2', { tip: 'Delete', variant: 'danger', size: 'sm', action: 'settings-var-delete', spin: deleting, disabled: deleting, attrs })}
            </span>
        </li>`;
    };

    const variablesBody = () => {
        const list = s.data.variables;
        if (!list.length) {
            return ui.empty({ icon: 'variable', title: 'No variables', hint: 'A preset\'s <span class="font-mono text-subtext0">mcp.json</span> reads a variable as <span class="font-mono text-subtext0">${NAME}</span> when presets are applied.', action: ui.button('Add variable', { icon: 'plus', action: 'settings-var-add' }) });
        }
        return `<ul class="flex flex-col gap-1">${list.map(variableRow).join('')}</ul>`;
    };

    const logTone = (event) => (event.endsWith('.failure') ? 'red' : /\.(success|completed)$/.test(event) ? 'green' : 'neutral');

    const logRow = (e) => `<li class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl px-3 py-2 hover:bg-surface0/50">
        ${ui.chip(e.event, { tone: logTone(e.event), mono: true })}
        <span class="font-mono text-xs text-subtext0">${esc(e.clientIp)}</span>
        ${e.detail ? `<span class="min-w-0 text-xs text-overlay1 max-sm:order-last max-sm:basis-full sm:flex-1 sm:truncate">${esc(e.detail)}</span>` : ''}
        <span class="ml-auto shrink-0 text-xs text-overlay1 tabular-nums">${esc(fmt.when(Date.parse(e.time)))}</span>
    </li>`;

    const accountRow = (tile, title, meta, action) => `<li class="flex items-center gap-3 rounded-2xl px-3 py-2.5">
        ${ui.tile(tile, 'neutral', 'sm')}
        <div class="min-w-0 flex-1"><p class="text-sm text-text">${title}</p><p class="truncate text-xs text-overlay1">${meta}</p></div>
        ${action}
    </li>`;

    const securityBody = () => {
        const me = app.me;
        if (!me) return '';
        const log = s.log === null
            ? (s.logError ? `<p class="px-3 text-sm text-red">${esc(s.logError)}</p>` : `<div class="flex flex-col gap-2 px-3">${ui.skeleton('h-8 w-full')}${ui.skeleton('h-8 w-2/3')}</div>`)
            : s.log.length ? `<ul class="flex flex-col gap-0.5">${s.log.map(logRow).join('')}</ul>` : ui.empty({ icon: 'history', title: 'No sign-in activity yet', fill: false });
        return `<section class="flex flex-col gap-2">
            ${groupHeader('Account')}
            <ul class="flex flex-col gap-1">
                ${accountRow('key-round', 'Password', `Signed in as <span class="font-mono text-subtext0">${esc(me.username)}</span>`, ui.button('Change', { icon: 'pencil', size: 'sm', action: 'auth-password' }))}
                ${accountRow('smartphone', 'Two-factor', me.mfa ? 'On' : 'Off', me.mfa ? ui.button('Remove', { icon: 'shield-off', size: 'sm', variant: 'danger', action: 'auth-mfa-remove' }) : ui.button('Set up', { icon: 'shield-check', size: 'sm', action: 'auth-mfa-setup' }))}
            </ul>
        </section>
        <section class="flex flex-col gap-2">
            ${groupHeader('This browser')}
            ${ui.switch({ name: 'drawn-pointer', label: 'Custom cursor and caret', checked: ui.cursor.drawn })}
        </section>
        <section class="flex flex-col gap-2">
            ${groupHeader('Sign-in activity', s.log?.length)}
            ${log}
        </section>`;
    };

    const body = (id) => {
        if (id === 'defaults') return defaultsBody();
        if (id === 'security') return securityBody();
        if (!s.data && s.error) {
            return ui.empty({ icon: 'circle-alert', title: 'Could not load settings', hint: esc(s.error), action: ui.button('Retry', { icon: 'refresh-cw', action: 'settings-retry' }) });
        }
        if (!s.data) return `<p class="flex flex-1 items-center justify-center text-overlay1">${icon('loader-circle', 'size-5 animate-spin')}</p>`;
        return { accounts: accountsBody, presets: presetsBody, variables: variablesBody }[id]();
    };

    const panel = (x) => `<section aria-labelledby="settings-${x.id}" class="${x.id === s.section ? 'flex' : 'hidden'} min-h-0 flex-1 flex-col rounded-3xl bg-mantle 3xl:flex ${x.id === 'variables' || x.id === 'security' ? '' : '3xl:row-span-2'}">
        <header class="flex shrink-0 items-center gap-3 px-5 pt-5 pb-4 md:px-6 md:pt-6">
            <span class="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface0 text-text">${icon(x.icon)}</span>
            <h2 id="settings-${x.id}" class="min-w-0 flex-1 font-display text-[16px] font-medium text-text">${x.label}</h2>
            ${x.id === 'variables' && s.data?.variables.length ? ui.button('Add variable', { icon: 'plus', size: 'sm', action: 'settings-var-add', collapse: true }) : ''}
            ${x.id === 'defaults' ? `${ui.iconButton(busy('schema') ? 'loader-circle' : 'cloud-download', { tip: 'Refresh upstream schema', size: 'sm', variant: 'secondary', action: 'settings-schema-refresh', spin: busy('schema'), disabled: busy('schema') })}
                ${ui.button('Add key', { icon: 'plus', size: 'sm', action: 'settings-default-add', collapse: true })}` : ''}
        </header>
        <div data-scroll data-scroll-key="${x.id}" class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 pb-5 md:px-6 md:pb-6">${body(x.id)}</div>
    </section>`;

    const view = () => `<section aria-label="Settings" class="flex h-full flex-col gap-4">
        ${pageHead()}
        <div class="flex min-h-0 flex-1 flex-col gap-4 3xl:grid 3xl:grid-cols-4 3xl:grid-rows-2">${sections.map(panel).join('')}</div>
    </section>`;

    const render = () => {
        if (!s.el) return;
        s.el.querySelectorAll('[data-scroll-key]').forEach((n) => {
            if (n.offsetParent) s.scroll[n.dataset.scrollKey] = n.scrollTop;
        });
        const active = document.activeElement;
        let focus = null;
        if (s.el.contains(active)) {
            if (active.dataset.field) focus = { selector: `[data-field="${active.dataset.field}"]`, range: [active.selectionStart, active.selectionEnd] };
            else if (active.dataset.ui === 'radio') focus = { selector: `[data-name="${active.closest('[data-name]').dataset.name}"] [aria-checked="true"]` };
        }
        s.el.innerHTML = view();
        ui.icons(s.el);
        s.el.querySelectorAll('[data-scroll-key]').forEach((n) => {
            n.scrollTop = s.scroll[n.dataset.scrollKey] || 0;
        });
        if (focus) {
            const target = s.el.querySelector(focus.selector);
            target?.focus();
            if (focus.range && target?.setSelectionRange) target.setSelectionRange(...focus.range);
        }
        ui.cursor.resolveAt();
    };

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

    const loadDefaults = async () => {
        const before = JSON.stringify([s.defaults, s.defaultsError]);
        try {
            s.defaults = await api.defaults();
            s.defaultsError = '';
        } catch (err) {
            if (s.defaults) ui.toast(`Defaults refresh failed: ${err.message}`, { kind: 'error' });
            else s.defaultsError = err.message;
        }
        if (JSON.stringify([s.defaults, s.defaultsError]) !== before) render();
    };

    const load = () => Promise.all([loadSettings(), loadDefaults()]);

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

    const show = (id) => {
        const next = sections.some((x) => x.id === id) ? id : 'accounts';
        if (next === s.section) return;
        s.section = next;
        history.pushState(null, '', `#/settings/${next}`);
        render();
        if (next === 'accounts') loadUsage();
        if (next === 'security') loadLog();
    };

    const track = async () => {
        if (busy('track')) return;
        const repo = s.track.repo.trim();
        if (!repo) {
            s.track.error = 'Enter a repository as owner/repo';
            render();
            return;
        }
        s.track.error = '';
        const res = await run('track', 'Track preset', () => api.addRemotePreset(repo, s.track.path.trim()), (r) => `Tracking ${r.name}`);
        if (res.ok) s.track = { repo: '', path: '', error: '' };
        else s.track.error = res.error.message;
        render();
    };

    const openVariable = (v) => {
        let saving = false;
        const m = ui.modal.open({
            title: v ? `Edit ${v.name}` : 'Add variable',
            icon: 'variable',
            size: 'sm',
            body: `<form id="settings-var-form" novalidate class="flex flex-col gap-4 pt-1">
                ${ui.field('Name', ui.input({ name: 'var-name', value: v?.name ?? '', placeholder: 'GITHUB_TOKEN', mono: true }))}
                ${ui.field('Value', ui.input({ name: 'var-value', value: v?.value ?? '', type: 'password', mono: true }))}
            </form>`,
            footer: ' ',
            onClose: () => {
                if (s.editor === m) s.editor = null;
            },
        });
        s.editor = m;
        const form = m.el.querySelector('form');
        const nameInput = form.querySelector('[data-name="var-name"]');
        const footer = m.el.querySelector('[data-modal-footer]');
        const renderFooter = () => {
            footer.innerHTML = `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}
                ${ui.button(saving ? 'Saving' : 'Save', { icon: saving ? 'loader-circle' : 'check', spin: saving, disabled: saving, variant: 'primary', type: 'submit', attrs: 'form="settings-var-form"' })}`;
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
            const name = nameInput.value.trim();
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return reject(nameInput, 'Use letters, digits, and underscores, starting with a letter or underscore');
            if (name !== v?.name && s.data.variables.some((x) => x.name === name)) return reject(nameInput, `${name} already exists`);
            saving = true;
            renderFooter();
            m.el.querySelector('[data-form-error]')?.remove();
            const res = await app.act('Save variable', () => api.saveVariable(name, form.querySelector('[data-name="var-value"]').value, v?.name), { success: `${name} saved; apply presets again to use it`, fail: (err) => ui.formError(m, err) });
            await s.loading;
            if (res.ok) {
                if (v && v.name !== name && s.revealed.delete(v.name)) s.revealed.add(name);
                m.close();
                render();
            } else {
                saving = false;
                renderFooter();
            }
        });
        if (!ui.media.mobile()) nameInput.focus();
    };

    const valueField = (kind, value, options) => {
        switch (kind) {
        case 'boolean':
            return ui.segmented({ name: 'default-value', value: String(value === true), options: [{ value: 'true', label: 'true' }, { value: 'false', label: 'false' }] });
        case 'enum':
            return ui.select({ name: 'default-value', value: value ?? '', options: options.map((v) => ({ value: v, label: v })), placeholder: 'Pick a value' });
        case 'string':
        case 'number':
        case 'integer':
            return ui.input({ name: 'default-input', value: value ?? '', mono: true, attrs: `data-default-input ${kind === 'string' ? '' : 'inputmode="decimal"'}` });
        default:
            return ui.textarea({ name: 'default-input', rows: 10, mono: true, value: value === undefined ? '' : JSON.stringify(value, null, 2), attrs: 'data-default-input' });
        }
    };

    const readValue = (root, kind) => {
        if (kind === 'boolean') return { value: ui.value(root, 'default-value') === 'true' };
        if (kind === 'enum') {
            const v = ui.value(root, 'default-value');
            return v ? { value: v } : { error: 'Pick a value' };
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

    const openDefault = (row, presetKey = '') => {
        const ed = { kind: row?.kind ?? 'string', saving: false };
        const initial = row ? (row.active ? row.value : row.default) : undefined;
        const m = ui.modal.open({
            title: row ? row.key : 'Add a key',
            icon: 'sliders-horizontal',
            body: `<form id="settings-default-form" novalidate class="flex flex-col gap-5 pt-1">
                ${row
                    ? (row.description ? `<p class="text-sm leading-relaxed text-subtext0">${esc(row.description)}</p>` : '')
                    : `${ui.field('Key', ui.input({ name: 'default-key', value: presetKey, placeholder: 'env.MY_VARIABLE', mono: true, attrs: 'data-default-key' }))}
                    ${ui.field('Type', `<span>${ui.segmented({ name: 'default-kind', value: ed.kind, options: [{ value: 'string', label: 'Text' }, { value: 'json', label: 'JSON' }] })}</span>`, { group: true })}`}
                ${ui.field('Value', `<div data-default-field class="flex flex-col">${valueField(ed.kind, initial, row?.enum)}</div>`, { group: ed.kind === 'boolean' })}
                <p data-default-error role="alert" class="hidden px-1 text-sm text-red"></p>
            </form>`,
            footer: ' ',
        });
        const form = m.el.querySelector('form');
        const error = form.querySelector('[data-default-error]');
        const footer = m.el.querySelector('[data-modal-footer]');
        const renderFooter = () => {
            footer.innerHTML = `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-default-cancel' })}
                ${ui.button(ed.saving ? 'Saving' : 'Save', { icon: ed.saving ? 'loader-circle' : 'check', spin: ed.saving, disabled: ed.saving, variant: 'primary', type: 'submit', attrs: 'form="settings-default-form"' })}`;
            ui.icons(footer);
            ui.cursor.resolveAt();
        };
        const showError = (msg) => {
            error.textContent = msg;
            error.classList.toggle('hidden', !msg);
        };
        renderFooter();
        footer.addEventListener('click', (e) => {
            if (e.target.closest('[data-default-cancel]')) m.close();
        });
        const valueControl = () => form.querySelector('[data-default-field] :is([data-default-input], [data-ui])');
        m.el.addEventListener('ui-change', (e) => {
            if (e.detail.name === 'default-value') ui.invalid(e.target);
            if (e.detail.name !== 'default-kind') return;
            ed.kind = e.detail.value;
            ui.invalid(valueControl());
            form.querySelector('[data-default-field]').innerHTML = valueField(ed.kind, undefined);
            showError('');
        });
        form.addEventListener('input', (e) => {
            showError('');
            if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target);
        });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (ed.saving) return;
            const keyInput = form.querySelector('[data-default-key]');
            const key = row ? row.key : keyInput.value.trim();
            if (!key) return reject(keyInput, 'Enter a key');
            const res = readValue(form, ed.kind);
            if (res.error) return reject(valueControl(), res.error);
            ed.saving = true;
            renderFooter();
            const out = await app.act('Save default', () => api.setDefault(key, res.value), { success: `${key} is active`, fail: (err) => showError(err.message) });
            await s.loading;
            if (out.ok) m.close();
            else {
                ed.saving = false;
                renderFooter();
            }
        });
        if (!ui.media.mobile()) form.querySelector(presetKey ? '[data-default-input]' : '[data-default-key], [data-default-input]')?.focus();
    };

    const openPicker = (initial = '') => {
        const inactive = s.defaults.rows.filter((r) => !r.active);
        const known = new Set(s.defaults.rows.map((r) => r.key));
        const limit = 50;
        let query = initial;
        let active = 0;
        let items = [];
        let total = 0;
        const m = ui.modal.open({
            title: 'Add a key',
            icon: 'plus',
            body: `<div class="flex flex-col gap-3 pt-1">
                ${ui.search({ name: 'picker-q', value: initial, placeholder: `Search ${fmt.plural(inactive.length, 'key')}, or type a new one`, attrs: 'data-picker-q aria-label="Search keys" autofocus' })}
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
                    <span class="flex items-center gap-2"><span class="min-w-0 flex-1 truncate font-mono text-sm text-text">${esc(it.key)}</span>${it.custom ? ui.chip('new key', { icon: 'pencil-line' }) : ui.chip(it.row.kind, { mono: true })}</span>
                    ${it.row?.description ? `<span class="line-clamp-1 text-xs text-overlay1">${esc(it.row.description)}</span>` : ''}
                </li>`).join('') + (total > limit ? `<li class="px-3 py-2 text-center text-xs text-overlay1">Showing ${limit} of ${total}; keep typing to narrow</li>` : '')
                : '<li class="px-3 py-6 text-center text-sm text-overlay1">No matching keys</li>';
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

    const saveValue = (key, value) => run(`default:${key}`, 'Save default', () => api.setDefault(key, value), `${key} saved`);

    const saveInput = (el) => {
        const row = s.defaults.rows.find((r) => r.key === el.dataset.dv);
        if (!row) return;
        const raw = el.value;
        if (row.kind === 'string') {
            if (raw !== row.value) saveValue(row.key, raw);
            return;
        }
        const n = Number(raw.trim());
        if (raw.trim() === '' || !Number.isFinite(n) || (row.kind === 'integer' && !Number.isInteger(n))) {
            ui.invalid(el, `${row.key} takes ${row.kind === 'integer' ? 'a whole number' : 'a number'}`);
            return;
        }
        if (n !== row.value) saveValue(row.key, n);
    };

    const showJsonError = (msg) => {
        s.json.error = msg;
        const node = s.el?.querySelector('[data-json-error]');
        if (!node) return;
        node.textContent = msg;
        node.classList.toggle('hidden', !msg);
    };

    const saveJson = async () => {
        if (s.json.saving || !s.json.dirty) return;
        let doc;
        try {
            doc = JSON.parse(s.json.text);
        } catch (err) {
            showJsonError(`Not valid JSON: ${err.message}`);
            return;
        }
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
            showJsonError('The document must be a JSON object');
            return;
        }
        s.json.saving = true;
        render();
        const out = await app.act('Save defaults', () => api.replaceDefaults(doc), { success: (r) => `Saved ${fmt.plural(r.keys, 'default key')}` });
        await s.loading;
        s.json.saving = false;
        if (out.ok) s.json = { text: '', dirty: false, error: '', saving: false };
        else s.json.error = out.error.message;
        render();
    };

    const rowOf = (el) => s.defaults.rows.find((r) => r.key === el.dataset.key);

    ui.on('settings-default-add', () => openPicker());
    ui.on('settings-env-add', () => openPicker('env.'));
    ui.on('settings-default-edit', (el) => openDefault(rowOf(el)));

    ui.on('settings-default-info', (el) => {
        const key = el.dataset.key;
        if (!s.open.delete(key)) s.open.add(key);
        render();
    });

    ui.on('settings-json-save', () => saveJson());
    ui.on('settings-json-revert', () => {
        s.json = { text: '', dirty: false, error: '', saving: false };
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
        const ok = await ui.confirm({
            title: `Reset ${key}?`,
            icon: 'rotate-ccw',
            confirmLabel: 'Reset',
            message: `Takes <span class="font-mono text-text">${esc(key)}</span> out of the active set. The next apply removes it from every account claudex wrote it to.`,
        });
        if (ok) await run(`default:${key}`, 'Reset default', () => api.resetDefault(key), `${key} reset`);
    });

    ui.on('settings-schema-refresh', () => {
        run('schema', 'Refresh schema', () => api.refreshSchema(), (r) => `Schema refreshed: ${fmt.plural(r.keys, 'key')}`);
    });

    ui.on('settings-section', (el) => show(el.dataset.section));
    ui.on('settings-usage-refresh', () => loadUsage(true));
    ui.on('settings-retry', () => {
        s.error = '';
        s.defaultsError = '';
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
            message: g.settingsFound ? `Sets ${fmt.plural(g.drift.length, 'drifted key')} in ${target} to the claudex defaults.` : `Creates ${target} with the claudex defaults.`,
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
        const selected = new Set(groups.map((g) => g.kind));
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
        const sync = () => { go.disabled = input.value.trim() !== typed || !selected.size; };
        input.addEventListener('input', sync);
        m.el.addEventListener('ui-change', (e) => {
            const kind = e.detail.name?.match(/^clear-kind:(.+)$/)?.[1];
            if (!kind) return;
            if (e.detail.value) selected.add(kind);
            else selected.delete(kind);
            sync();
        });
        m.el.addEventListener('click', (e) => {
            if (e.target.closest('[data-close]')) m.close();
            if (e.target.closest('[data-clear]') && !go.disabled) {
                answered = true;
                m.close();
                resolve(globals.filter((g) => selected.has(g.kind)));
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

    ui.on('settings-preset-update-all', async () => {
        if (busy('update-all')) return;
        const names = s.data.presets.map((p) => p.name);
        let updated = 0;
        s.pending.add('update-all');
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
        s.pending.delete('update-all');
        await app.refresh();
        await s.loading;
        render();
        const all = updated === names.length;
        ui.toast(all ? `Updated ${fmt.plural(updated, 'preset')}` : `Updated ${updated} of ${names.length} presets`, { kind: all ? 'success' : 'warning' });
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

    ui.on('settings-var-add', () => openVariable(null));
    ui.on('settings-var-edit', (el) => openVariable(s.data.variables.find((v) => v.name === el.dataset.name)));

    ui.on('settings-var-reveal', (el) => {
        const name = el.dataset.name;
        if (!s.revealed.delete(name)) s.revealed.add(name);
        render();
    });

    ui.on('settings-var-delete', async (el) => {
        const name = el.dataset.name;
        const ok = await ui.confirm({
            title: `Delete ${name}?`,
            icon: 'trash-2',
            danger: true,
            confirmLabel: 'Delete',
            message: `Removes <span class="font-mono text-text">${esc(name)}</span> and its value. A <span class="font-mono text-text">.mcp.json</span> already written keeps the value until presets are applied again.`,
        });
        if (!ok) return;
        const res = await run(`var:${name}`, 'Delete variable', () => api.deleteVariable(name), `${name} deleted`);
        if (res.ok) s.revealed.delete(name);
    });

    const accountModal = ({ id, title, icon, tone = 'mauve', before = '', fields, submit, verb, submitIcon, variant = 'primary', fieldOf = {}, send, done }) => {
        let saving = false;
        const m = ui.modal.open({ title, icon, tone, size: 'sm', body: `<form id="${id}" novalidate class="flex flex-col gap-4 pt-1">${before}${fields}</form>`, footer: ' ' });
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
            ui.cursor.busy(true);
            try {
                await send(get);
                m.close();
                done();
            } catch (err) {
                if (m.el.isConnected) ui.formError(m, err, fieldOf);
            } finally {
                ui.cursor.busy(false);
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
            s.section = sections.some((x) => x.id === params[0]) ? params[0] : 'accounts';
            s.listeners = [
                ['input', (e) => {
                    if (e.target.dataset.dv !== undefined && e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target);
                    const key = e.target.dataset.field;
                    if (key === 'defaults.json') {
                        s.json.text = e.target.value;
                        if (!s.json.dirty) {
                            s.json.dirty = true;
                            s.el.querySelectorAll('[data-json-btn]').forEach((b) => { b.disabled = false; });
                        }
                        if (s.json.error) showJsonError('');
                        return;
                    }
                    if (key === 'defaults.query') {
                        s.dquery = e.target.value;
                        renderKeys();
                        return;
                    }
                    if (!key?.startsWith('track.')) return;
                    s.track[key.slice(6)] = e.target.value;
                    if (s.track.error) {
                        s.track.error = '';
                        s.el.querySelector('[data-form="track"] [role="alert"]')?.remove();
                    }
                }],
                ['change', (e) => {
                    if (e.target.dataset.dv !== undefined) saveInput(e.target);
                }],
                ['keydown', (e) => {
                    if (e.key === 'Enter' && e.target.dataset.dv !== undefined) e.target.blur();
                }],
                ['submit', (e) => {
                    if (e.target.dataset.form !== 'track') return;
                    e.preventDefault();
                    track();
                }],
                ['ui-change', (e) => {
                    if (e.detail.name === 'settings-section') show(e.detail.value);
                    if (e.detail.name === 'defaults-mode') {
                        s.dmode = e.detail.value;
                        render();
                    }
                    if (e.detail.name?.startsWith('dv:')) saveValue(e.detail.name.slice(3), e.detail.value);
                    if (e.detail.name === 'drawn-pointer') ui.cursor.set(e.detail.value);
                }],
            ];
            s.listeners.forEach(([type, fn]) => el.addEventListener(type, fn));
            render();
            update();
            const wide = matchMedia('(min-width: 120rem)').matches;
            if (s.section === 'accounts' || wide) loadUsage();
            if (s.section === 'security' || wide) loadLog();
        },

        update,

        unmount() {
            s.listeners.forEach(([type, fn]) => s.el.removeEventListener(type, fn));
            s.listeners = [];
            s.editor?.close();
            s.el = null;
        },
    };
})();
