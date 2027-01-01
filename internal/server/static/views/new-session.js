views.newSession = (() => {
    const slug = /^[a-z0-9][a-z0-9._-]*$/;

    const section = ({ icon, title, aside = '', body, cls = '' }) => `
        <section class="flex flex-col gap-4 ${cls}">
            <header class="flex items-center gap-2.5">
                <i data-icon="${icon}" class="size-4 text-hint"></i>
                <h3 class="flex-1 font-display text-[16px] font-medium text-strong">${title}</h3>
                ${aside}
            </header>
            ${body}
        </section>`;

    const note = (tone, icon, text, attrs = '') => {
        const tones = { muted: 'text-hint', danger: 'text-danger-text', success: 'text-success-text', warning: 'text-warning-text' };
        return `<p ${attrs} class="flex items-start gap-2 px-1 text-xs leading-relaxed ${tones[tone]}"><i data-icon="${icon}" class="mt-px size-3.5 shrink-0"></i><span class="min-w-0">${text}</span></p>`;
    };

    const spinner = (text) => `<p class="flex items-center gap-2 px-1 text-xs text-hint"><i data-icon="loader-circle" class="size-3.5 animate-spin"></i>${ui.esc(text)}</p>`;

    let opening = false;

    async function open(prefill = {}) {
        if (opening) return;
        if (!store.state) {
            opening = true;
            await app.refresh();
            opening = false;
            if (!store.state) return;
        }
        const s = {
            source: 'existing',
            id: prefill.id || '',
            root: '',
            emptyName: '',
            initGit: true,
            repo: '',
            cloneName: '',
            cloneTouched: false,
            repoQuery: '',
            repos: null,
            reposError: '',
            account: '',
            agent: 'claude',
            agentTouched: false,
            agyModels: null,
            agyLoading: false,
            agyError: '',
            continue: prefill.continue === true,
            model: '',
            effort: '',
            permissionMode: '',
            connectors: false,
            servers: new Set(),
            command: null,
            prefilledFor: undefined,
            launching: false,
            closed: false,
        };

        let data = store.state;
        const state = () => data;
        const roots = () => state().roots;
        const root = () => roots().find((r) => r.id === s.root) || roots().find((r) => !r.error) || roots()[0];
        const rootOf = (p) => roots().find((r) => r.id === p.root);
        const project = () => (s.source === 'existing' ? state().projects.find((p) => p.id === s.id) : undefined);
        const target = () => ({ existing: project()?.name, empty: s.emptyName.trim(), clone: s.cloneName.trim() })[s.source];
        const taken = (name) => state().projects.some((p) => p.root === root().id && p.name === name);
        const canContinue = () => Boolean(project());
        const continuing = () => canContinue() && s.continue;
        const agy = () => s.agent === 'antigravity';
        const defaultAccount = () => (state().accounts.find((a) => a.isDefault) || state().accounts[0])?.dir || '';

        const loadAgyModels = async () => {
            if (s.agyModels || s.agyLoading) return;
            s.agyLoading = true;
            s.agyError = '';
            try {
                s.agyModels = await api.agyModels();
            } catch (err) {
                s.agyError = err.message;
            }
            s.agyLoading = false;
            if (agy() && !s.closed) paint('mode-fields', modeFieldsHtml());
        };

        const nameError = (name) => {
            if (!name) return 'Enter a directory name';
            if (!slug.test(name)) return 'Use lowercase letters, digits, dots, dashes, and underscores, starting with a letter or digit.';
            if (taken(name)) return `${root().path}/${name} already exists. Pick it under Existing instead.`;
            return '';
        };

        const nameNote = (name) => {
            const slot = 'data-region="name-check"';
            if (!name) return note('muted', 'info', 'Lowercase letters, digits, dots, dashes, and underscores.', slot);
            if (nameError(name)) return `<p ${slot} hidden></p>`;
            return note('success', 'circle-check', `${s.source === 'empty' ? 'Creates' : 'Clones into'} <span class="font-mono">${ui.esc(`${root().path}/${name}`)}</span>`, slot);
        };

        const validity = () => {
            if (s.source === 'existing') {
                if (!project()) return 'Pick a directory';
                if (project()?.active) return 'A session already runs in this directory';
            }
            if (s.source === 'clone' && !s.repo) return 'Pick a repository';
            return '';
        };

        const applyDefaults = () => {
            const p = project();
            const key = p ? s.id : null;
            if (s.prefilledFor === key) return;
            s.prefilledFor = key;
            s.connectors = p ? p.connectors : false;
            s.servers = new Set(p?.mcpPicked);
            s.account = p?.account || defaultAccount();
            if (!s.agentTouched) {
                const agent = p?.agent === 'antigravity' ? 'antigravity' : 'claude';
                if (agent !== s.agent) {
                    s.model = '';
                    s.effort = '';
                }
                s.agent = agent;
            }
            if (agy()) loadAgyModels();
        };

        const directoryOptions = () => state().projects.map((p) => ({
            value: p.id,
            label: p.name,
            icon: 'folder',
            hint: [roots().length > 1 ? rootOf(p).path : '', p.active ? 'Active' : 'Inactive', agent.agy(p) || agent.n(p) ? agent.label(p) : ''].filter(Boolean).join(' · '),
        }));

        const selectHtml = () => ui.select({ name: 'ns-directory', value: s.id, options: directoryOptions(), placeholder: 'Pick a directory', searchable: true, icon: 'folder-search' });

        const dirInfoHtml = () => {
            const p = project();
            if (!p) return note('muted', 'info', `Every folder in ${roots().length > 1 ? 'the project roots' : 'the project root'} is listed. Type to filter.`);
            const chips = [
                p.active ? ui.status('Active', 'success', { pulse: true }) : ui.status('Inactive'),
                agent.agy(p) || agent.n(p) ? ui.chip(agent.label(p), { icon: agent.icon(p), tip: agent.tip(p) }) : '',
                ui.chip(`Last active ${ui.timeAgo(p.lastActive)}`, { icon: 'clock' }),
            ].join('');
            const blocked = p.active
                ? ui.banner({ tone: 'danger', icon: 'circle-alert', title: 'A session already runs here', body: 'One directory runs one session at a time.', actions: ui.button('Open project', { size: 'sm', variant: 'danger', icon: 'arrow-up-right', attrs: 'data-ns="open-project"' }) })
                : '';
            return `<p class="truncate px-1 font-mono text-xs text-hint">${ui.esc(p.dir)}</p><p class="flex flex-wrap gap-1.5">${chips}</p>${blocked}`;
        };

        const reposHtml = () => {
            if (s.reposError) return `<li class="flex flex-col items-center gap-3 px-3 py-10 text-center text-sm text-danger-text"><i data-icon="circle-alert" class="size-5"></i><span>${ui.esc(s.reposError)}</span>${ui.button('Retry', { size: 'sm', icon: 'rotate-ccw', attrs: 'data-ns="retry-repos"' })}</li>`;
            if (!s.repos) {
                return Array.from({ length: 6 }, (_, i) => `<li class="flex items-center gap-3 rounded-2xl px-3 py-2.5">${ui.skeleton('size-4 shrink-0')}<span class="flex min-w-0 flex-1 flex-col gap-1.5">${ui.skeleton(`h-3 ${['w-2/5', 'w-3/5', 'w-1/2'][i % 3]}`)}${ui.skeleton('h-2.5 w-1/2')}</span></li>`).join('');
            }
            const q = s.repoQuery.trim();
            const items = q ? s.repos.map((r) => ({ r, score: ui.fuzzy(q, r.full) })).filter((x) => x.score >= 0).sort((a, b) => b.score - a.score).map((x) => x.r) : s.repos;
            if (!items.length) return `<li class="px-3 py-10 text-center text-sm text-hint">No repository matches “${ui.esc(q)}”</li>`;
            const shown = items.slice(0, LIST_CAP);
            if (s.repo && !shown.some((r) => r.full === s.repo)) {
                const picked = items.find((r) => r.full === s.repo);
                if (picked) shown.unshift(picked);
            }
            return shown.map((r) => {
                const [owner, name] = r.full.split('/');
                const on = r.full === s.repo;
                return `<li><button type="button" role="option" aria-selected="${on}" data-ns="repo" data-repo="${ui.esc(r.full)}" class="group flex w-full items-center gap-3 ${ui.cls.row} px-3 py-2.5 text-left aria-selected:bg-control aria-selected:hover:bg-control ${ui.cls.focus}">
                    <i data-icon="${r.private ? 'lock' : 'book-marked'}" class="size-4 shrink-0 text-hint group-aria-selected:text-lead"></i>
                    <span class="min-w-0 flex-1">
                        <span class="block ${ui.cls.rowText} text-sm"><span class="text-hint">${ui.esc(owner)}/</span><span class="text-strong">${ui.esc(name)}</span></span>
                        <span class="block truncate text-xs text-hint">${ui.esc(r.description)}</span>
                    </span>
                    <span class="hidden shrink-0 text-xs text-hint sm:inline">${ui.timeAgo(r.updatedAt)}</span>
                    <i data-icon="check" class="size-4 shrink-0 text-lead ${on ? '' : 'invisible'}"></i>
                </button></li>`;
            }).join('') + moreRow(items);
        };

        const nameField = (field, value, placeholder) => `
            ${roots().length > 1 ? ui.field('Project root', ui.select({ name: 'ns-root', value: root().id, icon: 'folder-root', options: roots().map((r) => ({ value: r.id, label: r.path, hint: r.error ? `Unavailable: ${r.error}` : '' })) })) : ''}
            ${ui.field('Directory name', ui.input({ name: `ns-${field}`, value, placeholder, mono: true, attrs: 'autocapitalize="off"' }))}
            ${nameNote(value.trim())}`;

        const sourceBodyHtml = () => {
            if (s.source === 'existing') {
                return `${selectHtml()}
                    <div data-region="dir-info" class="flex flex-col gap-3">${dirInfoHtml()}</div>`;
            }
            if (s.source === 'empty') {
                return `${nameField('empty-name', s.emptyName, 'my-new-project')}
                    <span class="-mr-3 -ml-2 block">${ui.switch({ name: 'ns-init-git', label: 'Initialize git', hint: 'Runs git init -b main in the new directory', checked: s.initGit })}</span>`;
            }
            return `
                <p class="flex items-center gap-2.5 px-1 text-sm text-body">
                    <i data-icon="fa-github" class="size-4 shrink-0 text-hint"></i>
                    <span class="flex-1">Your GitHub repositories</span>
                    ${s.repos ? ui.chip(`${s.repos.length} repos`) : ''}
                </p>
                ${ui.search({ name: 'ns-repo-query', value: s.repoQuery, placeholder: 'Filter by owner or name', attrs: `aria-label="Filter repositories" ${s.repos ? '' : 'disabled'}` })}
                <div data-scroll="lane" class="-mx-1 h-72 overflow-y-auto lg:h-80"><ul role="listbox" data-region="repos" class="flex flex-col gap-0.5 px-1">${reposHtml()}</ul></div>
                ${s.repo ? nameField('clone-name', s.cloneName, 'directory-name') : note('muted', 'info', 'Pick a repository. The directory name defaults to its name.')}`;
        };

        const sourceHtml = () => section({
            icon: 'folder-tree',
            title: 'Directory',
            aside: roots().length > 1 ? '' : `<span class="font-mono text-xs text-hint">${ui.esc(root().path)}</span>`,
            body: `
                ${ui.segmented({
                    name: 'ns-source',
                    value: s.source,
                    full: true,
                    options: [
                        { value: 'existing', label: 'Existing', icon: 'folder-open' },
                        { value: 'empty', label: 'Empty', icon: 'folder-plus' },
                        { value: 'clone', label: 'Clone', icon: 'folder-down' },
                    ],
                })}
                <div data-region="source-body" class="flex flex-col gap-3">${sourceBodyHtml()}</div>`,
        });

        const saved = (options, hint) => [{ value: '', label: 'Saved', hint }, ...options];

        const agyLevels = () => {
            const model = s.agyModels.find((m) => m.value === s.model);
            return model ? model.efforts : [...new Set(s.agyModels.flatMap((m) => m.efforts))];
        };

        const agyFieldsHtml = () => {
            if (s.agyError) return note('danger', 'circle-alert', `Antigravity models failed to load: ${ui.esc(s.agyError)}`);
            if (!s.agyModels) return spinner('Loading the Antigravity models');
            const hint = "The project's last setting, or agy's default";
            const levels = agyLevels();
            return `<div class="grid gap-3 sm:grid-cols-3">
                ${ui.field('Model', ui.select({ name: 'ns-model', value: s.model, icon: 'sparkles', options: saved(s.agyModels.map((m) => ({ value: m.value, label: m.label })), hint) }))}
                ${ui.field('Effort', ui.select({ name: 'ns-effort', value: levels.includes(s.effort) ? s.effort : '', icon: 'gauge', options: saved(levels.map((v) => ({ value: v, label: views.chat.efforts[v] || v })), hint), attrs: levels.length ? '' : 'disabled' }))}
                ${ui.field('Permissions', ui.select({ name: 'ns-permission', value: s.permissionMode, icon: 'shield', options: saved(views.chat.modes.map((m) => ({ value: m.value, label: m.label, icon: m.icon })), "The project's last setting, or Bypass") }))}
            </div>`;
        };

        const modeFieldsHtml = () => {
            if (agy()) return agyFieldsHtml();
            const hint = "The project's last setting, or claude's default";
            const modeHint = "The project's last setting, or Bypass";
            return `<div class="grid gap-3 sm:grid-cols-3">
                ${ui.field('Model', ui.select({ name: 'ns-model', value: s.model, icon: 'sparkles', options: saved(['default', 'opus', 'fable', 'sonnet', 'haiku'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })), hint) }))}
                ${ui.field('Effort', ui.select({ name: 'ns-effort', value: s.effort, icon: 'gauge', options: saved(Object.entries(views.chat.efforts).map(([value, label]) => ({ value, label })), hint) }))}
                ${ui.field('Permissions', ui.select({ name: 'ns-permission', value: s.permissionMode, icon: 'shield', options: saved(views.chat.modes.map((m) => ({ value: m.value, label: m.label, icon: m.icon })), modeHint) }))}
            </div>`;
        };

        const mcpHtml = () => {
            if (views.mcp.failure()) return note('danger', 'circle-alert', `The MCP servers failed to load: ${ui.esc(views.mcp.failure())}`);
            return views.mcp.count() ? views.mcp.field('ns-servers', s.servers) : '';
        };

        const sessionHtml = () => {
            const agentChoice = ui.choices({
                name: 'ns-agent',
                value: s.agent,
                columns: 2,
                options: [
                    { value: 'claude', label: 'Claude', icon: 'fa-claude' },
                    { value: 'antigravity', label: 'Antigravity', icon: 'antigravity' },
                ],
            });
            if (agy()) {
                return `${agentChoice}
                    <div data-region="mode-fields" class="flex flex-col gap-3">${modeFieldsHtml()}</div>
                    <span class="-mr-3 -ml-2 -my-2 flex flex-col">
                        ${ui.switch({ name: 'ns-continue', label: 'Continue the last conversation', hint: canContinue() ? 'Picks up the newest agy conversation in this directory' : 'Needs an existing directory', checked: continuing(), disabled: !canContinue() })}
                    </span>`;
            }
            const accountField = agent.multi()
                ? ui.field('Account', ui.select({ name: 'ns-account', value: s.account, icon: 'fa-claude', options: state().accounts.map((a) => ({ value: a.dir, label: `Account ${a.n}`, hint: [a.label, a.dir, a.isDefault ? 'default' : ''].filter(Boolean).join(' · '), icon: 'fa-claude' })) }))
                : '';
            return `
                ${agentChoice}
                <div data-region="mode-fields" class="flex flex-col gap-3">${modeFieldsHtml()}</div>
                ${accountField}
                <span class="-mr-3 -ml-2 -my-2 flex flex-col">
                    ${ui.switch({ name: 'ns-continue', label: 'Continue the last conversation', hint: canContinue() ? 'Picks up the newest conversation in this directory' : 'Needs an existing directory', checked: continuing(), disabled: !canContinue() })}
                    ${ui.switch({ name: 'ns-connectors', label: 'claude.ai connectors', hint: 'Sets ENABLE_CLAUDEAI_MCP_SERVERS for this session', checked: s.connectors })}
                </span>`;
        };

        const sessionRegion = () => section({ icon: 'terminal', title: 'Session', body: sessionHtml(), cls: 'lg:col-start-2 lg:row-span-2 lg:row-start-1' });

        const launchRequest = () => {
            const req = {
                root: (project() ? rootOf(project()) : root()).id,
                name: target(),
                source: s.source,
                agent: s.agent,
                account: s.account || defaultAccount(),
                continue: continuing(),
                connectors: agy() ? false : s.connectors,
                initGit: s.initGit,
                servers: views.mcp.picks(s.servers),
            };
            if (s.model) req.model = s.model;
            if (s.effort) req.effort = s.effort;
            if (s.permissionMode) req.permissionMode = s.permissionMode;
            if (s.source === 'clone') req.repo = s.repo;
            return req;
        };

        const quote = (v) => (/^[\w@%+=:,./~-]+$/.test(v) ? v : `'${v.replaceAll("'", `'\\''`)}'`);

        const command = () => {
            const c = s.command;
            if (!c) return [];
            const env = c.env.map((kv) => {
                const [key, ...rest] = kv.split('=');
                return ['env', `${key}=${quote(rest.join('='))}`];
            });
            return [...env, ['bin', c.bin], ...c.args.map((a) => [a.startsWith('-') ? 'flag' : 'value', quote(a)])];
        };

        let commandSeq = 0;
        let commandTimer = 0;
        const refreshCommand = () => {
            clearTimeout(commandTimer);
            commandTimer = setTimeout(async () => {
                const seq = ++commandSeq;
                try {
                    const c = await api.command({ ...launchRequest(), name: target() || 'NAME' });
                    if (seq !== commandSeq || s.closed) return;
                    const before = commandHtml();
                    s.command = c;
                    if (commandHtml() !== before) paint('command', commandHtml());
                } catch {}
            }, 120);
        };

        const commandHtml = () => {
            const tones = { env: 'text-hint', bin: 'text-lead-text', flag: 'text-strong', value: 'text-warning-text' };
            return `<span class="select-none text-hint">$ </span>${command().map(([k, v]) => `<span class="${tones[k]}">${ui.esc(v)}</span>`).join(' ')}`;
        };

        const footerHtml = () => `
            <p class="flex min-w-0 basis-full items-center gap-1 rounded-full bg-well py-1 pl-4 pr-1 md:mr-auto md:basis-0 md:flex-1">
                <span class="relative min-w-0 flex-1"><code data-region="command" data-scroll data-scroll-cue class="block overflow-x-auto whitespace-nowrap pt-1.5 pb-2.5 font-mono text-xs">${commandHtml()}</code></span>
                ${ui.iconButton('copy', { tip: 'Copy command', size: 'sm', attrs: 'data-ns="copy"' })}
            </p>
            <span data-region="footer-actions" class="contents">${actionsHtml()}</span>`;

        const actionsHtml = () => {
            const reason = validity();
            return `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-ns="cancel"', disabled: s.launching })}
                ${ui.button(s.launching ? 'Launching' : continuing() ? 'Continue' : 'Launch', {
                    icon: s.launching ? 'loader-circle' : 'rocket',
                    spin: s.launching,
                    variant: 'primary',
                    disabled: Boolean(reason) || s.launching,
                    tip: reason,
                    type: 'submit',
                    attrs: 'form="new-session-form"',
                })}`;
        };

        applyDefaults();

        const m = ui.modal.open({
            title: 'New session',
            icon: 'square-terminal',
            size: 'xl',
            body: `<form id="new-session-form" novalidate class="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:grid-rows-[auto_1fr] lg:items-start lg:gap-x-8">
                <div data-region="source" class="contents">${sourceHtml()}</div>
                <div data-region="session" class="contents">${sessionRegion()}</div>
                <div data-region="mcp" class="min-w-0 empty:hidden">${mcpHtml()}</div>
            </form>`,
            footer: footerHtml(),
            onClose: () => {
                s.closed = true;
                clearTimeout(commandTimer);
                document.removeEventListener('store-change', onStore);
                ['mouseup', 'dragend'].forEach((type) => document.removeEventListener(type, release, true));
            },
        });
        const el = m.el;
        const body = el.querySelector('[data-modal-body]');

        const paint = (region, html) => {
            const r = el.querySelector(`[data-region="${region}"]`);
            if (!r) return;
            ui.redraw(r, html);
            ui.cursor.resolveAt();
        };

        const nameInput = () => (s.source === 'existing' ? null : el.querySelector(`[data-name="ns-${s.source}-name"]`));

        const checkName = () => {
            const input = nameInput();
            if (!input) return;
            const error = target() ? nameError(target()) : '';
            if (error || input.getAttribute('aria-invalid') === 'true') ui.invalid(input, error);
            const slot = el.querySelector('[data-region="name-check"]');
            if (!slot) return;
            slot.outerHTML = nameNote(target());
            ui.icons(el.querySelector('[data-region="name-check"]'));
        };

        const paintSourceBody = () => {
            paint('source-body', sourceBodyHtml());
            checkName();
        };

        const paintFooter = () => {
            refreshCommand();
            paint('footer-actions', actionsHtml());
        };

        const paintTargetDependents = () => {
            applyDefaults();
            paintSession();
            paintServers();
        };

        const paintSession = () => paint('session', sessionRegion());

        const paintServers = () => paint('mcp', mcpHtml());

        const regions = () => ({ source: sourceHtml(), session: sessionRegion(), mcp: mcpHtml(), 'footer-actions': actionsHtml() });

        let pressed = false;
        let stale = false;

        const onStore = () => {
            stale = pressed || Boolean(ui.popover.current);
            if (stale) return;
            const before = regions();
            data = store.state;
            if (!state().accounts.some((a) => a.dir === s.account)) s.account = defaultAccount();
            applyDefaults();
            for (const [region, html] of Object.entries(regions())) if (html !== before[region]) paint(region, html);
            refreshCommand();
        };
        document.addEventListener('store-change', onStore);

        const catchUp = () => setTimeout(() => { if (stale && !s.closed) onStore(); });
        const release = () => {
            pressed = false;
            catchUp();
        };
        el.addEventListener('mousedown', () => { pressed = true; });
        el.addEventListener('focusin', catchUp);
        ['mouseup', 'dragend'].forEach((type) => document.addEventListener(type, release, true));

        const loadRepos = async () => {
            s.reposError = '';
            s.repos = null;
            if (s.source === 'clone') paintSourceBody();
            try {
                s.repos = await api.repos();
            } catch (err) {
                s.reposError = err.message;
            }
            if (s.source === 'clone') {
                paintSourceBody();
                el.querySelector('[data-name="ns-repo-query"]')?.focus();
            }
        };

        const launch = async () => {
            if (validity() || s.launching) return;
            const error = s.source === 'existing' ? '' : nameError(target());
            if (error) {
                ui.invalid(nameInput(), error);
                nameInput().focus();
                return;
            }
            const req = launchRequest();
            s.launching = true;
            body.inert = true;
            body.classList.add('opacity-60');
            paintFooter();
            ui.cursor.busy(true, m);
            m.el.querySelector('[data-form-error]')?.remove();
            const r = await app.act('Launch', () => api.start(req), { success: `${req.name} is starting`, fail: () => {} });
            ui.cursor.busy(false, m);
            s.launching = false;
            if (r.ok) {
                const wasClosed = s.closed;
                m.close();
                if (!wasClosed) app.go(projects.link(r.result.id));
                return;
            }
            body.inert = false;
            body.classList.remove('opacity-60');
            paintFooter();
            ui.formError(m, r.error);
        };

        el.addEventListener('ui-change', (e) => {
            if (e.target.matches('input, textarea')) return;
            const { name, value } = e.detail;
            if (name === 'ns-source') {
                s.source = value;
                paintSourceBody();
                paintTargetDependents();
                if (value === 'clone' && !s.repos && !s.reposError) loadRepos();
            } else if (name === 'ns-directory') {
                s.id = value;
                paint('dir-info', dirInfoHtml());
                paintTargetDependents();
            } else if (name === 'ns-root') {
                s.root = value;
                checkName();
            } else if (name === 'ns-init-git') {
                s.initGit = value;
            } else if (name === 'ns-account') {
                s.account = value;
            } else if (name === 'ns-agent') {
                s.agent = value;
                s.agentTouched = true;
                s.model = '';
                s.effort = '';
                if (agy()) loadAgyModels();
                paintSession();
            } else if (name === 'ns-continue') {
                s.continue = value;
            } else if (name === 'ns-model') {
                s.model = value;
                if (agy()) {
                    if (!agyLevels().includes(s.effort)) s.effort = '';
                    paint('mode-fields', modeFieldsHtml());
                }
            } else if (name === 'ns-effort') {
                s.effort = value;
            } else if (name === 'ns-permission') {
                s.permissionMode = value;
            } else if (name === 'ns-connectors') {
                s.connectors = value;
            } else if (name === 'ns-servers') {
                s.servers = new Set(value);
            }
            paintFooter();
        });

        el.addEventListener('input', (e) => {
            const { name } = e.target.dataset;
            const value = e.target.value;
            if (name === 'ns-empty-name') {
                s.emptyName = value;
                checkName();
            } else if (name === 'ns-clone-name') {
                s.cloneName = value;
                s.cloneTouched = true;
                checkName();
            } else if (name === 'ns-repo-query') {
                s.repoQuery = value;
                paint('repos', reposHtml());
            }
            paintFooter();
        });

        el.querySelector('form').addEventListener('submit', (e) => {
            e.preventDefault();
            launch();
        });

        el.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.target.matches('[data-name="ns-repo-query"]')) e.preventDefault();
        });

        el.addEventListener('click', (e) => {
            const t = e.target.closest('[data-ns]');
            if (!t || t.hasAttribute('disabled')) return;
            const action = t.dataset.ns;
            if (action === 'repo') {
                s.repo = t.dataset.repo;
                if (!s.cloneTouched) s.cloneName = s.repo.split('/')[1].toLowerCase();
                const list = el.querySelector('[data-region="repos"]');
                const scroll = list.parentElement.scrollTop;
                paintSourceBody();
                el.querySelector('[data-region="repos"]').parentElement.scrollTop = scroll;
            } else if (action === 'retry-repos') {
                loadRepos();
            } else if (action === 'copy') {
                ui.copy(command().map(([, v]) => v).join(' '), t);
            } else if (action === 'cancel') {
                m.close();
            } else if (action === 'open-project') {
                m.close();
                app.go(projects.link(s.id));
            } else {
                return;
            }
            paintFooter();
        });

        refreshCommand();
        const known = views.mcp.stamp();
        views.mcp.load().then(() => {
            if (s.closed || views.mcp.stamp() === known) return;
            paintServers();
            paintFooter();
        });
        return m;
    }

    return { open };
})();
