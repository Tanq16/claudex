(() => {
    let S = null;
    let poll = 0;
    let shelved = null;
    const holds = new Set();
    const memory = new Map();

    const tierOf = () => (ui.media.mobile() ? 'mobile' : ui.media.wide() ? 'wide' : 'laptop');
    const project = () => projects.find(S.id);
    const running = (p) => p.active || views.chat.state(p.id) === 'exited';
    const dirname = (path) => path.split('/').slice(0, -1).join('/');
    const folderLabel = (folder) => (folder ? `${folder}/` : 'project root');
    const $ = (sel) => S.el.querySelector(sel);

    const unitOf = (n) => (n < 1024 ? [1, 'B', 0] : n < 1024 * 1024 ? [1024, 'KB', 1] : [1024 * 1024, 'MB', 1]);
    const fmtSize = (n) => {
        const [d, u, p] = unitOf(n);
        return `${(n / d).toFixed(p)} ${u}`;
    };
    const fmtPair = (n, total) => {
        const [d, u, p] = unitOf(total);
        return `${(n / d).toFixed(p)} / ${(total / d).toFixed(p)} ${u}`;
    };

    const fileIcon = (node) => {
        const ext = node.name.split('.').pop().toLowerCase();
        if (node.type === 'symlink') return ['link-2', 'text-teal'];
        if (node.kind === 'image' || ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico'].includes(ext)) return ['file-image', 'text-pink'];
        if (node.kind === 'pdf') return ['file-text', 'text-maroon'];
        if (node.kind === 'video') return ['file-video-camera', 'text-lavender'];
        if (node.kind === 'audio') return ['file-music', 'text-sapphire'];
        if (node.kind === 'binary') return ['file-box', 'text-overlay1'];
        if (node.kind === 'markdown') return ['file-text', 'text-sky'];
        if (['json', 'yaml', 'yml', 'toml'].includes(ext)) return ['file-braces', 'text-rosewater'];
        if (['csv', 'tsv'].includes(ext)) return ['sheet', 'text-teal'];
        if (node.kind === 'code') return ['file-code', 'text-flamingo'];
        return ['file', 'text-overlay1'];
    };

    const CHANGES = { M: ['Modified', 'yellow'], A: ['Added', 'green'], U: ['Untracked', 'green'], D: ['Deleted', 'red'] };

    const wrapLines = {
        on: localStorage.getItem('claudex.wrap') === 'on',
        toggle(b) {
            wrapLines.on = !wrapLines.on;
            try { localStorage.setItem('claudex.wrap', wrapLines.on ? 'on' : 'off'); } catch {}
            b.setAttribute('aria-pressed', String(wrapLines.on));
            S.el.querySelectorAll('[data-code]').forEach((n) => n.toggleAttribute('data-wrap', wrapLines.on));
        },
    };

    const csv = {
        page: 500,
        number: /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/,

        parse(text, sep = ',') {
            const rows = [];
            let row = [];
            let field = '';
            let quoted = false;
            for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
                const c = text[i];
                if (quoted) {
                    if (c !== '"') field += c;
                    else if (text[i + 1] === '"') { field += '"'; i++; }
                    else quoted = false;
                } else if (c === '"' && field === '') quoted = true;
                else if (c === sep) { row.push(field); field = ''; }
                else if (c === '\n' || c === '\r') {
                    if (c === '\r' && text[i + 1] === '\n') i++;
                    row.push(field);
                    rows.push(row);
                    row = [];
                    field = '';
                } else field += c;
            }
            if (field || row.length) { row.push(field); rows.push(row); }
            return rows.filter((r) => r.length > 1 || r[0] !== '');
        },

        read(text, sep = ',') {
            const [head = [], ...data] = csv.parse(text, sep);
            const cols = data.reduce((n, r) => Math.max(n, r.length), head.length);
            const num = Array.from({ length: cols }, (_, c) => data.some((r) => r[c]) && data.every((r) => !r[c] || csv.number.test(r[c])));
            return { head, data, cols, num };
        },

        cell(v = '', tag, right) {
            return `<${tag} class="px-3 ${tag === 'th' ? 'pb-2 font-medium text-overlay1' : 'py-2 text-subtext1'} ${right ? 'text-right tabular-nums' : 'text-left'}"><span ${v ? `data-tip="${ui.esc(v)}" data-tip-truncate` : ''} class="block max-w-80 ${ui.cls.rowText}">${ui.esc(v)}</span></${tag}>`;
        },

        row(r, t) {
            return `<tr class="transition-colors hover:bg-surface0/50 [&>td:first-child]:rounded-l-2xl [&>td:last-child]:rounded-r-2xl">${Array.from({ length: t.cols }, (_, c) => csv.cell(r[c], 'td', t.num[c])).join('')}</tr>`;
        },

        mount(section, t) {
            const body = section.querySelector('[data-csv-body]');
            if (!body) return;
            const tbody = body.querySelector('tbody');
            let shown = 0;
            const io = new IntersectionObserver(([e]) => {
                if (!e.isIntersecting) return;
                tbody.insertAdjacentHTML('beforeend', t.data.slice(shown, shown + csv.page).map((r) => csv.row(r, t)).join(''));
                shown += csv.page;
                if (shown >= t.data.length) io.disconnect();
            }, { root: body, rootMargin: '0px 0px 600px 0px' });
            io.observe(body.querySelector('[data-csv-end]'));
        },
    };

    const tables = new WeakMap();
    const sepOf = (path) => (/\.tsv$/i.test(path) ? '\t' : /\.csv$/i.test(path) ? ',' : '');
    const tableOf = (f) => {
        if (!tables.has(f)) tables.set(f, csv.read(f.content, sepOf(f.path)));
        return tables.get(f);
    };
    const SOURCE_MAX = 2 * 1024 * 1024;
    const isTable = (f) => f.kind === 'code' && !!sepOf(f.path);
    const renderedOnly = (f) => (isTable(f) && f.size > SOURCE_MAX) || (f.kind === 'page' && f.content === undefined);
    const modeKey = (f) => (f.kind === 'page' ? 'pageMode' : 'mode');
    const showsRendered = (f) => (f.kind === 'markdown' || f.kind === 'page' || isTable(f)) && (S[modeKey(f)] === 'rendered' || renderedOnly(f));

    const indexTree = (node, map = new Map()) => {
        map.set(node.path, node);
        node.children?.forEach((c) => indexTree(c, map));
        return map;
    };

    const graft = (index, node, sub) => {
        node.children = sub.children;
        delete node.lazy;
        node.children.forEach((c) => indexTree(c, index));
    };

    const ancestors = (path) => {
        const parts = path ? path.split('/') : [];
        return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
    };

    const fillLazy = async (cur, index) => {
        const open = () => [...new Set([...cur.expanded, ...ancestors(cur.selected)])].filter((p) => index.get(p)?.lazy);
        for (let paths = open(); paths.length; paths = open()) {
            const subs = await Promise.all(paths.map((p) => api.tree(cur.id, p).catch(() => ({ children: [] }))));
            paths.forEach((p, i) => graft(index, index.get(p), subs[i]));
        }
    };

    const loadDir = async (path) => {
        const cur = S;
        try {
            const sub = await api.tree(cur.id, path);
            const node = cur.index.get(path);
            if (S !== cur || !node?.lazy) return;
            graft(cur.index, node, sub);
            if (cur.expanded.has(path)) setExpanded(path, true);
            [...cur.expanded].filter((p) => p.startsWith(`${path}/`) && cur.index.get(p)?.lazy).forEach(loadDir);
        } catch (err) {
            ui.toast(`Loading ${path} failed: ${err.message}`, { kind: 'error' });
        }
    };

    const onDisk = (path, index = S.index) => {
        const node = index.get(path);
        return node && !node.deleted ? node : null;
    };

    const findNode = async (path) => {
        const cur = S;
        for (const dir of ancestors(path)) {
            if (cur.index.get(dir)?.lazy) await loadDir(dir);
            if (S !== cur || cur.index.get(dir)?.type !== 'dir') return null;
        }
        return onDisk(path, cur.index);
    };

    const defaultPath = () => {
        for (const p of ['README.md', 'AGENTS.md']) if (onDisk(p)?.type === 'file') return p;
        const first = (n) => {
            if (n.type !== 'dir') return n.deleted ? null : n.path;
            for (const c of n.children) {
                const f = first(c);
                if (f) return f;
            }
            return null;
        };
        return S.tree ? first(S.tree) : null;
    };

    const expandTo = (path) => {
        const parts = path.split('/');
        for (let i = 1; i < parts.length; i++) {
            const dir = parts.slice(0, i).join('/');
            if (!S.expanded.has(dir)) setExpanded(dir, true);
        }
    };

    const busyButton = (key, label, opts) => ui.button(label, {
        ...opts,
        icon: key && S.busy === key ? 'loader-circle' : opts.icon,
        spin: !!key && S.busy === key,
        disabled: opts.disabled ?? !!S.busy,
        collapse: true,
    });

    const primary = (p) => (running(p)
        ? [
            busyButton('restart', 'Restart', { icon: 'rotate-cw', action: 'project-restart' }),
            busyButton('stop', 'Stop', { icon: 'square', variant: 'danger', action: 'project-stop' }),
        ]
        : [
            busyButton('continue', 'Continue', { icon: 'play', variant: 'primary', action: 'project-continue' }),
            busyButton('new', 'New', { icon: 'plus', action: 'project-new' }),
        ]).join('');

    const railActions = (p) => {
        const b = (key, icon, tip, action, variant = 'ghost') => ui.iconButton(S.busy === key ? 'loader-circle' : icon, { tip, action, variant, spin: S.busy === key, disabled: !!S.busy });
        return running(p)
            ? b('restart', 'rotate-cw', 'Restart', 'project-restart') + b('stop', 'square', 'Stop', 'project-stop', 'danger')
            : b('continue', 'play', 'Continue', 'project-continue') + b('new', 'plus', 'New session', 'project-new');
    };

    const actionStrip = (p, kind) => {
        const agy = p.agent === 'antigravity';
        const compacts = Boolean(p.compact && !p.compact.off);
        const act = (key, icon, label, action, { tip = label, toggle = false, pressed, disabled = !!S.busy } = {}) => (kind === 'rail'
            ? ui.iconButton(key && S.busy === key ? 'loader-circle' : icon, { tip, action, variant: toggle ? 'toggle' : 'ghost', pressed, spin: !!key && S.busy === key, disabled })
            : busyButton(key, label, { icon, action, variant: toggle ? 'toggle' : 'secondary', pressed, disabled, tip: disabled && tip !== label ? tip : '' }));
        return [
            kind === 'rail' ? railActions(p) : primary(p),
            kind === 'sheet' ? '' : act(null, 'fold-horizontal', 'Narrow', 'column-toggle', { tip: 'Narrow column', toggle: true, pressed: column.confined, disabled: false }),
            act(null, 'cable', 'Connectors', 'project-connectors', { tip: agy ? 'MCP servers' : 'Connectors and MCP servers', toggle: true, pressed: p.connectors || p.mcpPicked.length > 0 }),
            act(null, views.compact.icon, 'Auto-compact', 'project-compact', { tip: compacts ? `Auto-compacts from ${p.compact.threshold}%, and stops a turn at ${p.compact.stopAt}%` : 'Auto-compaction', toggle: true, pressed: compacts }),
            act(null, 'clipboard-copy', 'Copy', 'project-copy-session', { tip: 'Copy session' }),
            act(null, 'square-terminal', 'Command', 'project-shell'),
            kind === 'rail' && store.state.presets.length ? act('presets', 'layers', 'Apply presets', 'project-presets') : '',
            kind === 'rail' && p.cleanable ? ui.iconButton(S.busy === 'clean' ? 'loader-circle' : 'brush-cleaning', { tip: 'Clean', action: 'project-clean', variant: 'danger', spin: S.busy === 'clean', disabled: !!S.busy }) : '',
        ].join('');
    };

    const detailsHtml = (p, { actions = false } = {}) => {
        const acc = agent.account(p);
        const agy = agent.agy(p);
        const busy = !!S.busy;
        const term = (label, inner) => `<dt data-tip="${label}" class="flex h-6 items-center text-overlay1">${inner}<span class="sr-only">${label}</span></dt>`;
        const row = (icon, label, value) => `${term(label, `<i data-icon="${icon}" class="size-4"></i>`)}<dd class="min-w-0 text-subtext1">${value}</dd>`;
        const actionRow = (key, icon, label, action, danger = false) => `
            <li><button type="button" data-action="${action}" ${busy ? 'disabled' : ''} class="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left text-sm transition-colors disabled:opacity-40 ${danger ? 'text-red hover:bg-red/10' : 'text-subtext0 hover:bg-surface0/50 hover:text-text'} ${ui.cls.focus}">
                <i data-icon="${S.busy === key ? 'loader-circle' : icon}" class="size-4 shrink-0 ${S.busy === key ? 'animate-spin' : ''}"></i>
                <span class="min-w-0 flex-1">${label}</span>
            </button></li>`;
        const state = views.chat.state(p.id);
        const rows = actions ? [
            store.state.presets.length ? actionRow('presets', 'layers', 'Apply presets', 'project-presets') : '',
            p.cleanable ? actionRow('clean', 'brush-cleaning', 'Clean', 'project-clean', true) : '',
        ].join('') : '';
        return `
            <section>
                <dl class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 px-2 pt-1 text-sm">
                    ${row('activity', 'Status', state ? live.stateChip(state) : p.active ? ui.status('Active', 'green', { pulse: true }) : ui.status('Inactive'))}
                    ${row('clock', 'Started', p.active && p.startedAt ? ui.timeAgo(p.startedAt) : 'Not running')}
                    ${row('history', 'Last active', ui.timeAgo(p.lastActive))}
                    ${term(agy ? 'Agent' : 'Account', agent.mark(p, { tip: '' }))}<dd class="min-w-0 text-subtext1">${agy ? 'Antigravity' : acc ? `<span class="block truncate">${ui.esc(acc.label)}</span><span class="block truncate font-mono text-xs text-overlay1">${ui.esc(acc.dir)}</span>` : ui.esc(p.account)}</dd>
                </dl>
            </section>
            <div data-p-live class="flex flex-col gap-6 empty:hidden"></div>
            ${rows ? `<ul class="flex flex-col gap-0.5">${rows}</ul>` : ''}`;
    };

    const renderSession = () => {
        const p = project();
        if (!p) return;
        const paint = (el, html) => {
            if (el) ui.redraw(el, html);
        };
        paint($('[data-p-rail-agent]'), agent.mark(p, { size: 'sm', tip: '' }));
        paint($('[data-p-rail-actions]'), actionStrip(p, 'rail'));
        paint($('[data-p-bar]'), `
            ${ui.iconButton('folder-tree', { tip: 'Files', action: 'project-toggle-tree' })}
            <div class="flex min-w-0 flex-1 items-center gap-2 px-1">
                <h1 class="truncate font-display text-2xl text-text">${ui.esc(p.name)}</h1>
                <span data-tip="${p.active ? 'Active' : 'Inactive'}" class="size-2 shrink-0 rounded-full ${p.active ? 'bg-green' : 'bg-overlay0'}"></span>
            </div>`);
        paint($('[data-p-bar-actions]'), ui.iconButton('info', { tip: 'Session details', action: 'project-toggle-details' }));
        if (S.pop?.isConnected) paint(S.pop.querySelector('[data-p-pop]'), detailsHtml(p));
        if (S.sheet?.el.isConnected) paint(S.sheet.el.querySelector('[data-p-sheet]'), `<div class="text-center leading-none text-balance *:m-0.5 *:align-middle">${actionStrip(p, 'sheet')}</div>${detailsHtml(p, { actions: true })}`);
        views.chat.paintLive();
        ui.cursor.resolveAt();
    };

    const treeRow = (c) => {
        const pad = `style="padding-left:${(c.path.split('/').length - 1) * 14 + 8}px"`;
        const selected = c.path === S.selected ? 'data-selected' : '';
        const base = `group flex min-h-8 w-full items-center py-1.5 gap-2 rounded-xl pr-2 text-left text-sm text-subtext0 transition-colors hover:bg-surface0/50 ${ui.cls.focus} data-selected:bg-surface0 data-selected:text-text data-drop:bg-mauve/15 data-drop:text-mauve ${c.ignored ? 'opacity-60' : ''}`;
        const [label, tone] = CHANGES[c.change] || [];
        const name = `<span class="${ui.cls.rowText} ${tone ? `text-${tone}` : ''}">${ui.esc(c.name)}</span>`;
        if (c.type === 'dir') {
            const open = S.expanded.has(c.path);
            return `<button type="button" data-action="project-tree" data-path="${ui.esc(c.path)}" data-tree-dir="${ui.esc(c.path)}" tabindex="-1" class="${base}" ${pad}>
                    <i data-icon="chevron-right" data-chevron class="size-3.5 shrink-0 text-overlay0 transition-transform duration-150 ${open ? 'rotate-90' : ''}"></i>
                    <i data-icon="folder" data-closed class="size-4 shrink-0 text-overlay1 ${open ? 'hidden' : ''}"></i>
                    <i data-icon="folder-open" data-open class="size-4 shrink-0 text-overlay1 ${open ? '' : 'hidden'}"></i>
                    ${name}
                    ${tone ? `<span data-tip="Uncommitted changes" class="ml-auto grid w-3 shrink-0 place-items-center">${ui.dot(tone)}</span>` : ''}
                </button>`;
        }
        const [icon, iconTone] = fileIcon(c);
        return `<button type="button" data-action="project-tree" data-path="${ui.esc(c.path)}" tabindex="-1" ${selected} ${c.deleted ? 'aria-disabled="true"' : ''} class="${base} ${c.deleted ? 'cursor-default' : ''}" ${pad}>
                <span class="size-3.5 shrink-0"></span>
                <i data-icon="${icon}" class="size-4 shrink-0 ${iconTone} group-data-selected:text-mauve"></i>
                ${name}
                ${c.type === 'symlink' ? `<span class="flex min-w-0 shrink items-center gap-1 text-xs text-overlay0"><i data-icon="arrow-right" class="size-3 shrink-0"></i><span class="truncate font-mono">${ui.esc(c.target)}</span></span>` : ''}
                ${tone ? `<span data-tip="${label}" class="ml-auto w-3 shrink-0 text-center font-mono text-[11px] font-medium text-${tone}">${c.change}</span>` : ''}
            </button>`;
    };

    const treeItem = (c) => {
        if (c.type !== 'dir') return `<li role="treeitem">${treeRow(c)}</li>`;
        const open = S.expanded.has(c.path);
        return `<li role="treeitem" aria-expanded="${open}">${treeRow(c)}${open ? `<ul role="group">${treeRows(c)}</ul>` : ''}</li>`;
    };

    const treeRows = (node) => node.children.map(treeItem).join('');

    const rowOf = (path) => $(`[data-p-tree-list] [data-path="${CSS.escape(path)}"]`);

    const ensureTabStop = () => {
        const ul = $('[data-p-tree-list]');
        if (ul && !ul.querySelector('[tabindex="0"]')) (ul.querySelector('[data-selected]') || ul.querySelector('button'))?.setAttribute('tabindex', '0');
    };

    const renderTree = () => {
        const ul = $('[data-p-tree-list]');
        if (!ul || !S.tree) return;
        const top = ul.scrollTop;
        ul.querySelectorAll(':scope > li').forEach((li) => li.remove());
        ul.insertAdjacentHTML('afterbegin', S.tree.children.length ? treeRows(S.tree) : `<li class="px-3 py-6 text-center text-sm text-overlay1">No files yet</li>`);
        ui.icons(ul);
        ul.scrollTop = top;
        ensureTabStop();
        ui.cursor.resolveAt();
    };

    const sameRow = (a, b) => ['kind', 'target', 'ignored', 'change', 'deleted'].every((k) => a[k] === b[k]);

    const patchGroup = (list, prev, next) => {
        const before = new Map(prev.children.map((c) => [c.path, c]));
        const items = new Map([...list.children].map((li) => [li.firstElementChild?.dataset.path, li]));
        const kept = new Set(next.children.map((c) => c.path));
        for (const [path, li] of items) if (!kept.has(path)) li.remove();
        let at = null;
        for (const c of next.children) {
            const old = before.get(c.path);
            let li = items.get(c.path);
            if (!li || old?.type !== c.type) {
                li?.remove();
                if (at) at.insertAdjacentHTML('afterend', treeItem(c));
                else list.insertAdjacentHTML('afterbegin', treeItem(c));
                li = at ? at.nextElementSibling : list.firstElementChild;
                ui.icons(li);
            } else {
                if ((at ? at.nextElementSibling : list.firstElementChild) !== li) {
                    if (at) at.after(li);
                    else list.prepend(li);
                }
                const row = li.firstElementChild;
                if (!sameRow(old, c)) {
                    row.insertAdjacentHTML('beforebegin', treeRow(c));
                    const fresh = row.previousElementSibling;
                    fresh.tabIndex = row.tabIndex;
                    row.remove();
                    ui.icons(fresh);
                }
                const group = c.type === 'dir' && li.querySelector(':scope > [role="group"]');
                if (group) patchGroup(group, old, c);
            }
            at = li;
        }
    };

    const patchTree = (prev) => {
        const ul = $('[data-p-tree-list]');
        if (!ul) return;
        if (!prev.children.length || !S.tree.children.length) {
            if (prev.children.length !== S.tree.children.length) renderTree();
            return;
        }
        const focused = document.activeElement?.closest?.('[data-p-tree-list] [data-path]')?.dataset.path;
        const shown = !!S.selected && !!rowOf(S.selected);
        patchGroup(ul, prev, S.tree);
        if (focused && !ul.contains(document.activeElement)) rowOf(focused)?.focus({ preventScroll: true });
        if (!shown && S.selected && rowOf(S.selected)) markSelected();
        ensureTabStop();
        ui.cursor.resolveAt();
    };

    const setExpanded = (path, open) => {
        if (open) S.expanded.add(path);
        else S.expanded.delete(path);
        const row = $(`[data-tree-dir="${CSS.escape(path)}"]`);
        const node = S.index.get(path);
        if (!row || node?.type !== 'dir') return;
        row.parentElement.setAttribute('aria-expanded', String(open));
        row.querySelector('[data-chevron]').classList.toggle('rotate-90', open);
        row.querySelector('[data-closed]').classList.toggle('hidden', open);
        row.querySelector('[data-open]').classList.toggle('hidden', !open);
        const group = row.nextElementSibling;
        if (group?.contains(document.activeElement)) row.focus();
        if (group?.querySelector('[tabindex="0"]')) row.tabIndex = 0;
        group?.remove();
        if (!open) return;
        row.insertAdjacentHTML('afterend', `<ul role="group">${treeRows(node)}</ul>`);
        ui.icons(row.nextElementSibling);
        if (node.lazy) loadDir(path);
    };

    const markSelected = () => {
        S.el.querySelectorAll('[data-p-tree-list] [data-selected], [data-p-tree-list] [tabindex="0"]').forEach((b) => {
            b.removeAttribute('data-selected');
            b.tabIndex = -1;
        });
        const row = $(`[data-p-tree-list] [data-path="${CSS.escape(S.selected || '')}"]`);
        if (!row) return;
        row.setAttribute('data-selected', '');
        row.tabIndex = 0;
        row.scrollIntoView({ block: 'nearest' });
    };

    const revealDir = (path) => {
        expandTo(`${path}/x`);
        S.folder = path;
        if (S.tier === 'mobile') setDrawer(true);
        else if (S.panels.tree?.collapsed) S.panels.tree.toggle(false);
        const row = $(`[data-tree-dir="${CSS.escape(path)}"]`);
        row?.scrollIntoView({ block: 'nearest' });
        row?.focus();
    };

    const openFile = async (path, show = true) => {
        if (!path) {
            S.selected = null;
            S.file = null;
            renderViewer(true);
            renderPaneSwitch();
            return;
        }
        S.selected = path;
        S.folder = dirname(path);
        S.stale = null;
        S.outline = true;
        if (show) showPane('file');
        else renderPaneSwitch();
        expandTo(path);
        markSelected();
        if (S.tier === 'mobile') setDrawer(false);
        S.loading = true;
        renderViewerHeader();
        const cur = S;
        try {
            const f = await api.file(S.id, path);
            if (S !== cur || S.selected !== path) return;
            S.file = f;
            S.pageMode = 'rendered';
        } catch (err) {
            if (S !== cur || S.selected !== path) return;
            S.file = { path, error: err.message };
        }
        S.loading = false;
        renderViewer(true);
    };

    const refreshFile = async () => {
        if (!S.selected || S.loading) return;
        const cur = S;
        try {
            const f = await api.file(S.id, S.selected);
            if (S !== cur || S.selected !== f.path) return;
            if (f.content !== S.file?.content || f.target !== S.file?.target || f.url !== S.file?.url || f.size !== S.file?.size || S.file?.error) {
                S.file = f;
                renderViewer(false);
            }
        } catch {}
    };

    const switchPane = (which) => {
        showPane(which);
        if (which === 'file') refreshFile();
    };

    const openViewer = () => {
        const f = S.file;
        if (!f || f.error) return;
        if (f.kind === 'image') {
            viewer.image(f.url, f.path, 'project-image-close');
            return;
        }
        if (f.kind === 'page') {
            viewer.expand($('[data-p-page]'), onMedia);
            return;
        }
        if (f.kind === 'pdf') reader.openFull(f.url, f.path);
    };

    const crumbs = (path) => {
        if (!path) return '';
        const parts = path.split('/');
        const name = parts.pop();
        const pill = 'flex h-6 shrink-0 items-center rounded-full px-2.5 text-xs text-overlay1 transition-colors hover:bg-surface0 hover:text-text';
        const sep = '<i data-icon="chevron-right" class="size-3 shrink-0 text-overlay0"></i>';
        return `<span data-crumbs-more hidden class="flex shrink-0 items-center gap-1"><button type="button" data-action="project-crumbs-more" aria-label="Show folders" aria-haspopup="menu" aria-expanded="false" class="${pill} ${ui.cls.focus}"><i data-icon="ellipsis" class="size-3.5"></i></button>${sep}</span>
            ${parts.map((part, i) => `<span data-crumb class="flex shrink-0 items-center gap-1"><button type="button" data-action="project-crumb" data-path="${ui.esc(parts.slice(0, i + 1).join('/'))}" class="${pill} ${ui.cls.focus}">${ui.esc(part)}</button>${sep}</span>`).join('')}
            <span aria-current="page" class="min-w-0 truncate px-1 text-sm text-text">${ui.esc(name)}</span>`;
    };

    const fitCrumbs = () => {
        const nav = S && $('[data-p-crumbs]');
        const file = nav?.querySelector('[aria-current]');
        if (!file) return;
        const more = nav.querySelector('[data-crumbs-more]');
        const folders = [...nav.querySelectorAll('[data-crumb]')];
        folders.forEach((c) => { c.hidden = false; });
        more.hidden = false;
        file.classList.add('shrink-0');
        const gap = parseFloat(getComputedStyle(nav).columnGap) || 0;
        const widths = folders.map((c) => c.offsetWidth + gap);
        const extra = more.offsetWidth + gap;
        let over = nav.scrollWidth - extra - nav.clientWidth;
        let hide = 0;
        if (over > 0) {
            over += extra;
            while (over > 0 && hide < folders.length) over -= widths[hide++];
        }
        folders.forEach((c, i) => { c.hidden = i < hide; });
        more.hidden = hide === 0;
        file.classList.remove('shrink-0');
    };

    const fileMeta = (f) => {
        if (!f || f.error) return '';
        if (f.kind === 'symlink') return 'symlink';
        if (f.content === undefined) return fmtSize(f.size || 0);
        const sep = sepOf(f.path);
        const count = sep ? tableOf(f).data.length : f.content.replace(/\n$/, '').split('\n').length;
        const kind = f.kind === 'markdown' ? 'markdown' : sep === '\t' ? 'tsv' : sep ? 'csv' : f.lang;
        return [kind, `${count.toLocaleString()} ${sep ? 'row' : 'line'}${count === 1 ? '' : 's'}`, fmtSize(new Blob([f.content]).size)].filter(Boolean).join(' · ');
    };

    const renderViewerHeader = () => {
        const header = $('[data-p-viewer-header]');
        if (!header) return;
        const f = S.file;
        const ok = f && !f.error;
        const textual = ok && f.content !== undefined;
        const rendered = ok && showsRendered(f);
        const [label, icon] = !ok || renderedOnly(f) ? [] : f.kind === 'markdown' ? ['Rendered', 'eye'] : f.kind === 'page' ? ['Page', 'eye'] : isTable(f) ? ['Table', 'sheet'] : [];
        const full = ok && (f.kind === 'image' || f.kind === 'pdf' || (f.kind === 'page' && rendered));
        ui.redraw(header, `
            <nav data-p-crumbs aria-label="Path" class="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">${crumbs(S.selected || '')}</nav>
            <p class="flex shrink-0 items-center gap-2 text-xs whitespace-nowrap text-overlay1">${S.loading ? '<i data-icon="loader-circle" class="size-3.5 animate-spin"></i>' : ''}<span data-p-meta class="hidden sm:inline">${ui.esc(fileMeta(f))}</span></p>
            ${label ? ui.segmented({ name: 'project-mode', value: S[modeKey(f)], options: [{ value: 'rendered', label, icon, compact: true }, { value: 'source', label: 'Source', icon: 'code', compact: true }] }) : ''}
            ${textual && !rendered ? ui.iconButton('wrap-text', { tip: 'Wrap lines', size: 'sm', pressed: wrapLines.on, action: 'project-wrap' }) : ''}
            ${rendered && f.kind === 'markdown' ? `<span data-p-contents hidden>${ui.iconButton('list', { tip: 'Contents', size: 'sm', action: 'project-contents' })}</span>` : ''}
            ${textual ? ui.iconButton('copy', { tip: 'Copy file contents', action: 'project-copy-file', size: 'sm' }) : ''}
            ${ok && f.kind === 'pdf' ? `<span class="flex shrink-0 items-center gap-0.5">${readerTools(false)}</span>` : ''}
            ${full ? `<span data-p-full ${f.kind === 'image' ? 'hidden' : ''}>${ui.iconButton('maximize-2', { tip: 'Full screen', size: 'sm', action: 'project-view-open' })}</span>` : ''}`);
        requestAnimationFrame(fitCrumbs);
    };

    const fitFull = () => {
        const img = S?.file?.kind === 'image' && $('[data-p-content] img');
        const button = img?.naturalWidth && $('[data-p-full]');
        if (button) button.hidden = img.naturalWidth <= img.clientWidth && img.naturalHeight <= img.clientHeight;
    };

    const splitLines = (html) => {
        const lines = [];
        const open = [];
        let line = '';
        for (const part of html.split(/(<span[^>]*>|<\/span>|\n)/)) {
            if (part === '\n') {
                lines.push(line + '</span>'.repeat(open.length));
                line = open.join('');
            } else {
                if (part.startsWith('<span')) open.push(part);
                else if (part === '</span>') open.pop();
                line += part;
            }
        }
        lines.push(line + '</span>'.repeat(open.length));
        return lines;
    };

    const codeWell = (content, lang) => {
        const text = content.replace(/\n$/, '');
        const language = hljs.getLanguage(lang) ? lang : 'plaintext';
        const lines = splitLines(hljs.highlight(text, { language }).value);
        return `<pre data-p-scroller data-scroll data-scroll-cue data-code ${wrapLines.on ? 'data-wrap' : ''} style="--gutter:${String(lines.length).length}ch" class="group/code min-h-0 flex-1 overflow-auto rounded-b-3xl py-4 font-mono text-[13px] leading-6 3xl:text-sm 3xl:leading-7"><code class="hljs language-${language} block w-max min-w-full overflow-visible! bg-transparent! p-0! text-subtext1 group-data-wrap/code:w-auto [counter-reset:line] [&>span]:before:sticky [&>span]:before:left-0 [&>span]:before:bg-mantle [&>span]:before:pr-5 [&>span]:before:pl-4 [&>span]:before:text-right [&>span]:before:text-overlay0 [&>span]:before:select-none [&>span]:before:[counter-increment:line] [&>span]:before:content-[counter(line)] [&>span]:grid [&>span]:grid-cols-[calc(var(--gutter)+2.25rem)_minmax(0,1fr)] [&>span>span]:whitespace-pre [&>span>span]:pr-6 group-data-wrap/code:[&>span>span]:whitespace-pre-wrap group-data-wrap/code:[&>span>span]:wrap-anywhere">${lines.map((l) => `<span><span>${l}</span></span>`).join('')}</code></pre>`;
    };

    const notice = ({ icon, tone, title, detail, action = '' }) => `
        <div class="flex flex-1 items-center justify-center p-6">
            <section class="flex w-full max-w-md flex-col items-center gap-3 rounded-3xl bg-base px-6 py-10 text-center">
                <span class="flex size-14 items-center justify-center rounded-full bg-surface0 ${tone}"><i data-icon="${icon}" class="size-6"></i></span>
                <h2 class="font-display text-[16px] font-medium text-text">${title}</h2>
                ${detail}
                ${action}
            </section>
        </div>`;

    const noPreview = (f, title = 'No preview') => {
        const node = S.index.get(f.path);
        const [icon] = node ? fileIcon(node) : ['file-box'];
        return scroller(notice({
            icon,
            tone: 'text-overlay1',
            title,
            detail: `<p class="text-sm text-overlay1"><span class="font-mono text-subtext1">${ui.esc(f.path.split('/').pop())}</span> · ${fmtSize(f.size || 0)}</p>`,
        }));
    };

    const symlinkNotice = (f, resolved, node, pending) => notice({
        icon: 'link-2',
        tone: 'text-teal',
        title: `${ui.esc(f.path.split('/').pop())} is a symlink`,
        detail: `<p class="flex max-w-full items-center gap-2 rounded-full bg-surface0 px-4 py-1.5 font-mono text-sm text-subtext1"><i data-icon="arrow-right" class="size-4 shrink-0 text-overlay1"></i><span class="truncate">${ui.esc(f.target)}</span></p>`,
        action: node
            ? ui.button(node.type === 'dir' ? `Reveal ${resolved}/` : `Open ${resolved}`, { icon: node.type === 'dir' ? 'folder-open' : 'file-text', variant: 'primary', action: 'project-open-target', attrs: `data-path="${ui.esc(resolved)}"` })
            : pending ? ui.spinner('size-5 text-overlay1') : '<p class="text-sm text-overlay1">The target is outside the project or missing.</p>',
    });

    const pageFrame = (f) => `<iframe src="${ui.esc(f.url)}&theme=${ui.theme.light() ? 'light' : 'dark'}" title="${ui.esc(f.path)}" class="min-h-0 w-full flex-1 in-data-dropping:pointer-events-none"></iframe>`;

    const pageHtml = (f) => `<section data-p-page data-path="${ui.esc(f.path)}" class="group/page flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-3xl data-full:fixed data-full:inset-0 data-full:z-50 data-full:rounded-none data-full:bg-crust">
        <div class="relative hidden h-16 shrink-0 group-data-full/page:block">${viewer.bar(f.path, '', 'project-image-close')}</div>
        ${pageFrame(f)}
    </section>`;

    const scroller = (inner) => `<div data-p-scroller data-scroll class="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-b-3xl">${inner}</div>`;

    const renderMarkdown = async (content, f, current) => {
        content.innerHTML = `
            <div class="flex min-h-0 flex-1">
                <div data-p-scroller data-p-doc data-scroll class="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto rounded-bl-3xl px-5 py-6 md:px-10 md:py-8 3xl:px-16 3xl:py-12">
                    <article data-p-markdown class="markdown-body w-full"></article>
                </div>
                <div data-p-outline-wrap class="flex min-h-0 max-w-0 shrink-0 overflow-hidden opacity-0 transition-[max-width,padding,opacity] duration-300 ease-out">
                    <nav data-p-outline aria-label="Outline" class="flex min-h-0 flex-col pt-6 md:pt-8 3xl:pt-12"></nav>
                </div>
            </div>`;
        const article = content.querySelector('[data-p-markdown]');
        await md.render(article, f.content, { file: f.path });
        if (!current()) return false;
        article.querySelectorAll(':scope > *').forEach((n) => {
            n.dataset.column = '';
            n.classList.add('mx-auto', 'transition-[max-width]', 'duration-300', 'ease-out', column.cls());
        });
        S.headings = [...article.querySelectorAll('h1, h2, h3')];
        S.picked = null;
        buildOutline(content);
        const doc = content.querySelector('[data-p-doc]');
        doc.addEventListener('scroll', spy, { passive: true });
        for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown']) doc.addEventListener(type, () => { S.picked = null; }, { passive: true });
        return true;
    };

    const buildOutline = (content) => {
        const nav = content.querySelector('[data-p-outline]');
        if (S.headings.length < 3) return;
        const depth = (h) => Number(h.tagName[1]);
        const minDepth = Math.min(...S.headings.map(depth));
        const indent = (h) => (depth(h) - minDepth) * 12 + 12;
        nav.innerHTML = `
            <ul data-scroll class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto pr-3 pb-3">${S.headings.map((h, i) => `
                <li><button type="button" data-action="project-outline" data-index="${i}" style="padding-left:${indent(h)}px" class="flex min-h-8 w-full items-center rounded-xl py-1.5 pr-3 text-left text-sm text-overlay1 transition-colors hover:bg-surface0/50 hover:text-text data-active:bg-surface0 data-active:text-text data-active:hover:bg-surface0 ${ui.cls.focus}"><span data-tip="${ui.esc(h.textContent)}" data-tip-truncate class="${ui.cls.rowText}">${ui.esc(h.textContent)}</span></button></li>`).join('')}
            </ul>`;
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.font = '14px Inter';
        const widest = Math.max(...S.headings.map((h) => indent(h) + ctx.measureText(h.textContent).width));
        ui.sidebar(nav, { key: 'project.outline', min: 160, max: 320, initial: Math.round(Math.min(320, Math.max(160, widest + 32))), side: 'right' });
        renderOutline(true);
    };

    const outlineFits = () => {
        const wrap = $('[data-p-outline-wrap]');
        return wrap.parentElement.clientWidth - wrap.firstElementChild.offsetWidth - 12 >= 680;
    };

    const renderOutline = (instant = false) => {
        const wrap = $('[data-p-outline-wrap]');
        if (!wrap) return;
        const nav = wrap.firstElementChild;
        const long = S.headings.length > 2;
        const room = outlineFits();
        const show = long && room && S.outline;
        if (instant) wrap.style.transition = 'none';
        wrap.classList.toggle('max-w-0', !show);
        wrap.classList.toggle('opacity-0', !show);
        wrap.classList.toggle('max-w-96', show);
        wrap.classList.toggle('pl-3', show);
        wrap.inert = !show;
        const contents = $('[data-p-contents]');
        if (contents) {
            contents.hidden = !long;
            const button = contents.firstElementChild;
            if (room) button.setAttribute('aria-pressed', String(show));
            else button.removeAttribute('aria-pressed');
        }
        if (instant) {
            void wrap.offsetWidth;
            wrap.style.transition = '';
        }
    };

    const spy = () => {
        const doc = $('[data-p-doc]');
        const nav = $('[data-p-outline]');
        if (!doc || !nav || !S.headings.length) return;
        const offset = doc.getBoundingClientRect().top + 96;
        let active = 0;
        S.headings.forEach((h, i) => {
            if (h.getBoundingClientRect().top <= offset) active = i;
        });
        if (doc.scrollHeight > doc.clientHeight + 4 && doc.scrollTop + doc.clientHeight >= doc.scrollHeight - 4) active = S.headings.length - 1;
        if (S.picked && S.headings.includes(S.picked)) active = S.headings.indexOf(S.picked);
        nav.querySelectorAll('[data-index]').forEach((b) => b.toggleAttribute('data-active', Number(b.dataset.index) === active));
    };

    let bodySeq = 0;
    const renderViewerBody = async (resetScroll) => {
        const content = $('[data-p-content]');
        if (!content) return;
        const seq = ++bodySeq;
        const current = () => seq === bodySeq && content.isConnected;
        const prev = content.querySelector('[data-p-scroller]');
        const top = prev?.scrollTop ?? 0;
        const left = prev?.scrollLeft ?? 0;
        const f = S.file;
        S.headings = [];
        if (!reader.full) reader.close();
        const page = content.querySelector('[data-p-page]');
        if (page && f?.kind === 'page' && showsRendered(f) && page.dataset.path === f.path) {
            page.querySelector('iframe').outerHTML = pageFrame(f);
            return;
        }
        if (page && viewer.current?.el === page) viewer.current.close();
        if (!S.selected || !f) {
            content.innerHTML = scroller(ui.empty({ icon: 'file-search', title: S.tree ? 'Nothing selected' : 'Loading files', hint: S.tree ? 'Pick a file from the tree.' : '' }));
        } else if (f.error) {
            content.innerHTML = openFailed(f.error);
        } else if (f.kind === 'symlink') {
            const resolved = f.target.startsWith('/') ? inProject(f.target) : resolvePath(dirname(f.path), f.target);
            const node = resolved === null ? null : onDisk(resolved);
            const pending = resolved !== null && !node;
            content.innerHTML = scroller(symlinkNotice(f, resolved, node, pending));
            if (pending) {
                findNode(resolved).then((found) => {
                    if (S?.file !== f || !content.isConnected) return;
                    content.innerHTML = scroller(symlinkNotice(f, resolved, found, false));
                    ui.icons(content);
                });
            }
        } else if (f.kind === 'image') {
            content.innerHTML = `<div class="flex min-h-0 flex-1 items-center justify-center p-3"><img src="${ui.esc(f.url)}" alt="${ui.esc(f.path)}" class="max-h-full max-w-full object-contain"></div>`;
            const img = content.querySelector('img');
            img.addEventListener('load', () => {
                if (S?.file !== f) return;
                const meta = $('[data-p-meta]');
                if (meta && img.naturalWidth) meta.textContent = `${img.naturalWidth} × ${img.naturalHeight} · ${fmtSize(f.size || 0)}`;
                fitFull();
            });
        } else if (f.kind === 'pdf') {
            content.innerHTML = `<div class="relative min-h-0 flex-1 overflow-hidden rounded-b-3xl bg-base">${readerBody('py-3')}</div>`;
            if (!reader.full) reader.open(S.el, f.url, f.path);
        } else if (f.kind === 'page' && showsRendered(f)) {
            content.innerHTML = pageHtml(f);
        } else if (f.kind === 'video' || f.kind === 'audio') {
            const el = player.open(content, f);
            el.addEventListener('loadedmetadata', () => {
                const meta = $('[data-p-meta]');
                if (S?.file === f && meta && el.videoWidth) meta.textContent = `${el.videoWidth} × ${el.videoHeight} · ${fmtSize(f.size || 0)}`;
            });
            el.addEventListener('error', () => {
                if (S?.file !== f || !el.isConnected) return;
                content.innerHTML = noPreview(f, 'This browser cannot play this file');
                ui.icons(content);
            });
        } else if (f.kind === 'binary') {
            content.innerHTML = noPreview(f);
        } else if (f.kind === 'markdown' && showsRendered(f)) {
            if (!(await renderMarkdown(content, f, current))) return;
        } else if (showsRendered(f)) {
            const t = tableOf(f);
            content.innerHTML = t.cols ? `<div data-p-scroller data-csv-body data-scroll="lane" data-scroll-cue class="min-h-0 flex-1 overflow-auto px-2 pb-2">
                <table class="min-w-full border-separate border-spacing-0 font-mono text-xs">
                    <thead class="sticky top-0 z-10 bg-mantle"><tr>${Array.from({ length: t.cols }, (_, c) => csv.cell(t.head[c], 'th', t.num[c])).join('')}</tr></thead>
                    <tbody></tbody>
                </table>
                <div data-csv-end class="h-px"></div>
            </div>` : scroller(ui.empty({ icon: 'sheet', title: 'Empty file' }));
            csv.mount(content, t);
        } else {
            await md.ready();
            if (!current()) return;
            content.innerHTML = codeWell(f.content, f.kind === 'markdown' ? 'markdown' : f.lang);
        }
        ui.icons(content);
        const next = content.querySelector('[data-p-scroller]');
        if (next && !resetScroll) {
            next.scrollTop = top;
            next.scrollLeft = left;
        }
        spy();
    };

    const renderViewer = (resetScroll) => {
        if (S.pane !== 'file') {
            S.stale = !!S.stale || resetScroll;
            return;
        }
        S.stale = null;
        renderViewerHeader();
        const run = renderViewerBody(resetScroll);
        const seq = bodySeq;
        run.catch((err) => {
            const content = $('[data-p-content]');
            if (seq !== bodySeq || !content) return;
            content.innerHTML = openFailed(err.message);
            ui.icons(content);
        });
        ui.cursor.resolveAt();
    };

    const openFailed = (message) => scroller(notice({ icon: 'file-x-2', tone: 'text-red', title: 'Could not open this file', detail: `<p class="text-sm text-overlay1">${ui.esc(message)}</p>`, action: ui.button('Try again', { icon: 'rotate-cw', size: 'sm', action: 'project-reload-file' }) }));

    const resolvePath = (base, rel) => {
        const out = base ? base.split('/') : [];
        for (const part of rel.split('/')) {
            if (part === '..') {
                if (!out.length) return null;
                out.pop();
            } else if (part && part !== '.') out.push(part);
        }
        return out.join('/');
    };

    const loadTree = () => {
        const cur = S;
        const seq = ++cur.treeSeq;
        cur.treeLoad = (async () => {
            try {
                const tree = await api.tree(cur.id);
                if (S !== cur) return;
                if (seq !== cur.treeSeq) return cur.treeLoad;
                const index = indexTree(tree);
                await fillLazy(cur, index);
                if (S !== cur) return;
                if (seq !== cur.treeSeq) return cur.treeLoad;
                const prev = cur.tree;
                cur.tree = tree;
                cur.index = index;
                if (treeHidden()) cur.treeStale = true;
                else if (prev) patchTree(prev);
                else renderTree();
                [...cur.expanded].filter((p) => index.get(p)?.lazy).forEach(loadDir);
            } catch (err) {
                ui.toast(`Loading files failed: ${err.message}`, { kind: 'error' });
            }
        })();
        return cur.treeLoad;
    };

    const PR_STATES = {
        DRAFT: ['git-pull-request-draft', 'Draft', 'neutral'],
        OPEN: ['git-pull-request', 'Ready', 'green'],
        MERGED: ['git-merge', 'Merged', 'lavender'],
        CLOSED: ['git-pull-request-closed', 'Closed', 'red'],
    };

    const checksBadge = ({ total, failed, pending }) => {
        if (!total) return '';
        const [icon, tone, tip] = failed
            ? ['circle-x', 'text-red', `${failed} of ${total} checks failing`]
            : pending
                ? ['circle-dashed', 'text-yellow', `${pending} of ${total} checks pending`]
                : ['circle-check', 'text-green', `All ${total} checks passed`];
        return `<span data-tip="${tip}" class="flex shrink-0"><i data-icon="${icon}" class="size-4 ${tone}"></i></span>`;
    };

    const renderGit = () => {
        const host = $('[data-p-git]');
        if (!host) return;
        const g = S.git;
        if (!g?.branch) {
            host.innerHTML = '';
            return;
        }
        const pr = g.pr;
        const [icon, label, tone] = pr ? PR_STATES[pr.draft && pr.state === 'OPEN' ? 'DRAFT' : pr.state] || PR_STATES.OPEN : [];
        host.innerHTML = `
            <p ${g.detached ? 'data-tip="Detached HEAD"' : ''} class="flex h-8 items-center gap-2 px-3"><i data-icon="${g.detached ? 'git-commit-horizontal' : 'git-branch'}" class="size-4 shrink-0 text-overlay1"></i><span ${g.detached ? '' : `data-tip="${ui.esc(g.branch)}" data-tip-truncate`} class="${ui.cls.rowText} font-mono text-xs text-subtext1">${ui.esc(g.branch)}</span></p>
            ${pr ? `<a href="${ui.esc(pr.url)}" target="_blank" rel="noopener noreferrer" class="flex min-h-8 items-center gap-2 rounded-xl px-3 py-1.5 text-sm transition-colors hover:bg-surface0/50 ${ui.cls.focus}">
                <i data-icon="${icon}" class="size-4 shrink-0 text-overlay1"></i>
                <span class="shrink-0 font-mono text-xs text-text">#${pr.number}</span>
                <span data-tip="${ui.esc(pr.title)}" data-tip-truncate class="min-w-0 flex-1 ${ui.cls.rowText} text-subtext0">${ui.esc(pr.title)}</span>
                ${ui.chip(label, { tone })}
                ${checksBadge(pr.checks)}
            </a>` : ''}`;
        ui.icons(host);
        ui.cursor.resolveAt();
    };

    const loadGit = async (latest = false) => {
        const cur = S;
        try {
            const g = await api.git(S.id, latest);
            if (S !== cur) return;
            S.git = g;
            if (!treeHidden()) renderGit();
        } catch {}
    };

    const treeHidden = () => !!S.panels.tree?.collapsed;

    const gitCovered = () => (S.tier === 'mobile' && !S.drawer) || ui.modal.stack.length > 0;

    const gitCatchUp = () => {
        if (!S?.gitMissed || gitCovered()) return;
        S.gitMissed = false;
        loadGit(true);
    };

    const refreshGit = () => {
        if (treeHidden()) return;
        if (gitCovered()) S.gitMissed = true;
        else loadGit(true);
    };

    const treeSoon = () => {
        const cur = S;
        if (cur.treeTimer) return;
        cur.treeTimer = setTimeout(() => {
            cur.treeTimer = 0;
            cur.treeAt = Date.now();
            if (S === cur) loadTree();
        }, Math.max(0, cur.treeAt + 10000 - Date.now()));
    };

    const turnEnded = () => {
        clearTimeout(S.treeTimer);
        S.treeTimer = 0;
        S.treeAt = Date.now();
        loadTree();
        refreshGit();
    };

    const setDrawer = (open) => {
        if (S.tier !== 'mobile') return;
        S.drawer = open;
        const aside = $('[data-p-tree]');
        const scrim = $('[data-p-scrim]');
        if (!aside) return;
        const held = aside.contains(document.activeElement);
        aside.style.transform = open ? '' : 'translateX(calc(-100% - 1.5rem))';
        aside.inert = !open;
        if (held && !open) $('[data-p-bar] [data-action="project-toggle-tree"]')?.focus({ preventScroll: true });
        scrim.hidden = !open;
        if (open) gitCatchUp();
    };

    const panelBtn = (icon, tip, action, attrs = '') => ui.iconButton(icon, { tip, action, size: 'sm', attrs });

    const viewerHtml = () => `
        <header data-p-viewer-header class="flex h-12 shrink-0 items-center gap-2 px-3"></header>
        <div data-p-content class="relative flex min-h-0 flex-1 flex-col"></div>`;

    const filePaneHtml = () => `<div data-p-pane="file" hidden class="flex min-h-0 flex-1 flex-col">${viewerHtml()}</div>`;

    const centerHtml = () => `<div data-p-pane="chat" class="relative min-h-0 flex-1"></div>${filePaneHtml()}`;

    const renderPaneSwitch = () => {
        const options = [
            { value: 'chat', label: 'Chat', icon: 'message-square' },
            { value: 'file', label: 'Preview', icon: S.selected ? fileIcon(S.index.get(S.selected) || { name: S.selected })[0] : 'file', disabled: !S.selected },
        ];
        S.el.querySelectorAll('[data-p-pane-switch]').forEach((host) => {
            const kind = host.dataset.pPaneSwitch;
            ui.redraw(host, ui.segmented({ name: 'project-pane', value: S.pane, vertical: kind === 'rail', ground: kind === 'bar' || kind === 'rail', options: kind === 'bar' ? options.map((o) => ({ ...o, compact: true })) : options }));
        });
    };

    const pausePlayer = () => $('[data-p-content] :is(video, audio)')?.pause();

    const showPane = (which) => {
        const from = S.pane;
        if (from === 'chat' && which !== 'chat') views.chat.saveScroll();
        S.pane = which;
        S.el.querySelectorAll('[data-p-pane]').forEach((el) => { el.hidden = el.dataset.pPane !== which; });
        if (which === 'chat' && from !== 'chat') views.chat.restoreScroll();
        if (which !== 'file') pausePlayer();
        if (which === 'file' && S.stale != null) renderViewer(S.stale);
        if (which === 'file' && S.file?.kind === 'pdf' && !reader.full && reader.host?.root !== S.el && $('[data-p-content] [data-reader-container]')) reader.open(S.el, S.file.url, S.file.path);
        renderPaneSwitch();
    };

    const mountCenter = () => {
        views.chat.mount($('[data-p-pane="chat"]'), S.id, { onSession: renderSession, onTurnEnd: turnEnded, onFileChange: treeSoon }, S.restore?.chat);
        renderPaneSwitch();
        const content = $('[data-p-content]');
        new ResizeObserver(() => {
            if (!S || !content.isConnected) return;
            renderOutline();
            spy();
            fitFull();
        }).observe(content);
        new ResizeObserver(fitCrumbs).observe($('[data-p-viewer-header]'));
    };

    const layout = () => {
        const p = project();
        const mobile = S.tier === 'mobile';
        const treeCls = mobile
            ? 'fixed inset-y-3 left-3 z-40 flex w-[min(21rem,calc(100vw-3rem))] flex-col rounded-3xl bg-mantle transition-transform duration-200'
            : 'mr-4 flex flex-col rounded-3xl bg-mantle';
        const rail = (side, cls, inner = '') => `<nav data-p-rail="${side}" aria-label="${side === 'left' ? 'Files' : 'Session'}" class="${cls} flex w-10 shrink-0 flex-col items-center gap-1 pt-2 md:pt-3">${inner}</nav>`;
        return `
            <section data-project class="relative flex h-full flex-col gap-3">
                ${mobile ? `
                <header class="flex shrink-0 items-center gap-1">
                    <div data-p-bar class="flex min-w-0 flex-1 items-center gap-1"></div>
                    <div data-p-pane-switch="bar" class="empty:hidden"></div>
                    <div data-p-bar-actions class="flex shrink-0 items-center gap-1"></div>
                </header>` : ''}
                <div class="flex min-h-0 flex-1">
                    ${mobile
                        ? '<button type="button" data-p-scrim data-action="project-drawer-close" aria-label="Close files" hidden class="fixed inset-0 z-30 bg-crust/70 backdrop-blur-sm [animation:fade-in_.15s_ease-out]"></button>'
                        : rail('left', '-mr-10', ui.iconButton('panel-left-open', { tip: 'Show files', action: 'project-toggle-tree' }))}
                    <aside data-p-tree aria-label="Files" class="${treeCls}" ${mobile ? 'inert style="transform:translateX(calc(-100% - 1.5rem))"' : ''}>
                        <header class="flex h-14 shrink-0 items-center gap-0.5 pr-2 md:h-16 ${mobile ? 'pl-5' : 'pl-2'}">
                            ${mobile ? '' : panelBtn('panel-left-close', 'Hide files', 'project-toggle-tree')}
                            <h2 data-p-title data-tip="${ui.esc(p.dir)}" class="min-w-0 flex-1 truncate px-1 font-display text-[16px] font-medium text-text">${ui.esc(p.name)}</h2>
                            ${mobile ? panelBtn('x', 'Close', 'project-drawer-close') : ''}
                        </header>
                        <div class="flex shrink-0 flex-wrap items-center justify-center gap-1 pb-3 ${mobile ? 'px-5' : 'px-2'}">
                            ${[['search', 'Find a file or folder', 'project-find'], ['file-plus', 'New file', 'project-new-file'], ['upload', 'Upload files', 'project-upload'], ['chevrons-down-up', 'Collapse all', 'project-collapse'], ['refresh-cw', 'Refresh files', 'project-refresh-tree']].map(([icon, tip, action]) => ui.iconButton(icon, { tip, action, size: 'sm' })).join('')}
                        </div>
                        <section data-p-git aria-label="Git" class="flex shrink-0 flex-col gap-0.5 px-2 pb-2 empty:hidden"></section>
                        <ul role="tree" data-p-tree-list data-scroll="lane" class="min-h-0 flex-1 overflow-y-auto px-2 pb-3"></ul>
                    </aside>
                    <section data-p-center class="flex min-w-0 flex-1 flex-col rounded-3xl bg-mantle data-rail-left:ml-14">${centerHtml()}</section>
                    ${mobile ? '' : `
                    ${rail('right', 'ml-4', `<button type="button" data-p-rail-agent data-action="project-toggle-details" aria-label="Session details" data-tip="Session details" aria-haspopup="dialog" aria-expanded="false" class="grid size-10 place-items-center rounded-full text-overlay1 transition-colors hover:bg-surface0 hover:text-text aria-expanded:bg-surface0 aria-expanded:text-text ${ui.cls.focus}"></button><div data-p-pane-switch="rail" class="my-1 empty:hidden"></div><div data-p-rail-actions class="flex flex-col items-center gap-1"></div><div data-p-rail-limits class="mt-1 flex flex-col items-center gap-1 empty:hidden"></div><div class="mt-auto pb-2 md:pb-3">${ui.iconButton('command', { tip: 'Keyboard shortcuts', action: 'app-shortcuts' })}</div>`)}`}
                </div>
                <input type="file" multiple hidden data-p-file-input>
                <div data-p-drop aria-hidden="true" class="pointer-events-none absolute inset-0 z-50 hidden items-end justify-center rounded-3xl bg-mauve/10 pb-10 [animation:fade-in_.12s_ease-out]">
                    <p class="flex items-center gap-3 rounded-full bg-mauve py-3 pl-5 pr-6 text-sm font-medium text-crust in-[.light]:bg-[color-mix(in_oklab,var(--ctp-mauve)_75%,var(--ctp-crust))]"><i data-icon="cloud-upload" class="size-5"></i><span>Drop to upload into <span data-p-drop-target class="font-mono"></span></span></p>
                </div>
            </section>`;
    };

    const render = () => {
        views.chat.unmount(true);
        S.tier = tierOf();
        S.panels = {};
        S.sheet?.close();
        if (pageFull()) viewer.current.close();
        const p = project();
        if (!p) {
            S.el.innerHTML = `<section class="h-full rounded-3xl bg-mantle">${ui.empty({
                icon: 'folder-x',
                title: `No project named ${projects.name(S.id)}`,
                hint: 'The folder may have been moved, or the link is out of date.',
                action: ui.button('Back to dashboard', { icon: 'arrow-left', action: 'project-back' }),
            })}</section>`;
            ui.icons(S.el);
            return;
        }
        S.el.innerHTML = layout();
        const root = $('[data-project]');
        if (S.tier !== 'mobile') {
            const center = $('[data-p-center]');
            const rail = (side, panel, collapsed) => {
                const el = $(`[data-p-rail="${side}"]`);
                el.style.transition = center.style.transition = panel.style.transition;
                el.style.opacity = collapsed ? '1' : '0';
                el.inert = !collapsed;
                center.toggleAttribute(`data-rail-${side}`, collapsed);
            };
            const tree = $('[data-p-tree]');
            S.panels.tree = ui.sidebar(tree, { key: `project.tree.${S.tier}`, min: 200, max: 560, initial: S.tier === 'wide' ? 340 : 280 });
            S.panels.tree.onToggle = (c) => {
                rail('left', tree, c);
                if (c) return;
                if (S.treeStale) {
                    S.treeStale = false;
                    renderTree();
                }
                renderGit();
                loadGit(true);
            };
            rail('left', tree, S.panels.tree.collapsed);
        }
        $('[data-p-file-input]').addEventListener('change', (e) => {
            const files = [...e.target.files];
            e.target.value = '';
            if (files.length) upload(S.folder, files);
        });
        $('[data-p-tree-list]').addEventListener('keydown', treeKeys);
        root.addEventListener('click', markdownLinks);
        root.addEventListener('ui-change', (e) => {
            if (e.detail.name === 'project-pane') switchPane(e.detail.value);
            if (e.detail.name !== 'project-mode') return;
            S[modeKey(S.file)] = e.detail.value;
            renderViewer(true);
        });
        ui.icons(S.el);
        fill();
    };

    const fill = () => {
        mountCenter();
        renderSession();
        renderGit();
        loadGit();
        const m = S.restore;
        S.restore = null;
        if (S.tree) renderTree();
        if (S.tree && m?.treeTop) $('[data-p-tree-list]').scrollTop = m.treeTop;
        if (S.tree && !m) {
            renderViewer(false);
            showPane(S.pane);
            return;
        }
        renderViewer(true);
        loadTree();
    };

    const remember = () => {
        if (S.id) memory.set(S.id, { expanded: new Set(S.expanded), chat: views.chat.scrollMark(), tree: S.tree, index: S.index, treeTop: $('[data-p-tree-list]')?.scrollTop ?? 0 });
    };

    const fresh = (el, id) => {
        const m = memory.get(id);
        return {
            el,
            id,
            tier: null,
            tree: m?.tree ?? null,
            index: m?.index ?? new Map(),
            expanded: new Set(m?.expanded),
            selected: null,
            folder: '',
            file: null,
            mode: 'rendered',
            pageMode: 'rendered',
            outline: true,
            loading: false,
            busy: null,
            panels: {},
            drawer: false,
            dragDepth: 0,
            headings: [],
            sheet: null,
            pane: 'chat',
            git: null,
            treeSeq: 0,
            treeTimer: 0,
            treeAt: 0,
            restore: m ?? null,
        };
    };

    const treeKeys = (e) => {
        const ul = e.currentTarget;
        const rows = [...ul.querySelectorAll('button[data-path]')].filter((b) => b.offsetParent !== null);
        const i = rows.indexOf(document.activeElement);
        if (i < 0) return;
        const row = rows[i];
        const dir = row.dataset.treeDir !== undefined ? row.dataset.treeDir : null;
        const open = dir !== null && S.expanded.has(dir);
        const focus = (b) => {
            if (!b) return;
            rows.forEach((r) => { r.tabIndex = -1; });
            b.tabIndex = 0;
            b.focus();
        };
        if (e.key === 'ArrowDown') focus(rows[i + 1]);
        else if (e.key === 'ArrowUp') focus(rows[i - 1]);
        else if (e.key === 'ArrowRight' && dir !== null) open ? focus(rows[i + 1]) : setExpanded(dir, true);
        else if (e.key === 'ArrowLeft') {
            if (open) setExpanded(dir, false);
            else focus(row.parentElement.parentElement.closest('li')?.firstElementChild);
        } else return;
        e.preventDefault();
    };

    const inProject = (path) => {
        const root = `${project().dir.replace(/^~/, '')}/`;
        const at = /^[~/]/.test(path) ? path.indexOf(root) : -1;
        return at < 0 ? null : resolvePath('', path.slice(at + root.length));
    };

    const linkTarget = (href, base) => {
        let path = href.split(/[?#]/)[0].replace(/(:\d+(-\d+)?)+$/, '');
        try { path = decodeURIComponent(path); } catch {}
        return inProject(path) ?? resolvePath(path.startsWith('/') ? '' : base, path);
    };

    const imageUrl = (src, file = '', version = '') => {
        if (/^([a-z]+:|\/\/|\/api\/projects\/[^/]+\/raw\?)/i.test(src) || !S || !project()) return src;
        const path = linkTarget(src, dirname(file));
        return path ? `${api.rawUrl(S.id, path)}${version ? `&v=${encodeURIComponent(version)}` : ''}` : src;
    };

    const markdownLinks = async (e) => {
        const a = e.target.closest('.markdown-body a[href]');
        if (!a) return;
        const href = a.getAttribute('href');
        if (/^([a-z]+:|\/\/)/i.test(href)) return;
        e.preventDefault();
        if (href.startsWith('#')) {
            a.closest('.markdown-body').querySelector(`[id="${CSS.escape(href.slice(1))}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
        }
        const target = linkTarget(href, a.closest('[data-p-content]') ? dirname(S.selected) : '');
        if (target === '') return;
        const cur = S;
        const node = target && await findNode(target);
        if (S !== cur) return;
        if (!node) return ui.toast(`${target ?? href} is not in this project`, { icon: 'file-x-2' });
        if (node.type === 'dir') revealDir(target);
        else openFile(target);
    };

    const showDrop = (folder) => {
        const overlay = $('[data-p-drop]');
        if (!overlay) return;
        overlay.parentElement.toggleAttribute('data-dropping', folder !== null);
        overlay.classList.toggle('hidden', folder === null);
        overlay.classList.toggle('flex', folder !== null);
        if (folder !== null) overlay.querySelector('[data-p-drop-target]').textContent = folderLabel(folder);
        S.el.querySelectorAll('[data-drop]').forEach((r) => r.removeAttribute('data-drop'));
        if (folder) $(`[data-tree-dir="${CSS.escape(folder)}"]`)?.setAttribute('data-drop', '');
    };

    const dropFolder = (e) => {
        const row = e.target.closest?.('[data-tree-dir]');
        return row ? row.dataset.treeDir : S.folder;
    };

    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files') && !e.target.closest?.('[data-chat-composer]');

    const onDragEnter = (e) => {
        if (!hasFiles(e) || !project()) return;
        e.preventDefault();
        S.dragDepth++;
        showDrop(dropFolder(e));
    };
    const onDragOver = (e) => {
        if (!hasFiles(e) || !project()) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        showDrop(dropFolder(e));
    };
    const onDragLeave = (e) => {
        if (!hasFiles(e)) return;
        S.dragDepth = Math.max(0, S.dragDepth - 1);
        if (!S.dragDepth) showDrop(null);
    };
    const onDrop = (e) => {
        if (!hasFiles(e) || !project()) return;
        e.preventDefault();
        S.dragDepth = 0;
        const folder = dropFolder(e);
        showDrop(null);
        const files = [...e.dataTransfer.files];
        if (files.length) upload(folder, files);
    };

    const onKey = (e) => {
        if (e.key === 'Escape' && S.drawer && !ui.modal.stack.length) setDrawer(false);
    };

    const pageFull = () => !!viewer.current?.el.matches('[data-p-page]');

    const onMedia = () => {
        if (tierOf() !== S.tier && !pageFull()) {
            S.drawer = false;
            render();
        }
    };

    const hold = (count) => {
        count(true);
        const release = () => {
            if (holds.delete(release)) count(false);
        };
        holds.add(release);
        return release;
    };

    const uploadJob = (files, folder) => {
        const name = files.length === 1 ? files[0].name : `${files.length} files`;
        const bytes = files.reduce((n, f) => n + f.size, 0);
        const card = document.createElement('div');
        card.className = 'pointer-events-auto w-full rounded-2xl bg-mantle p-3 ring-1 ring-surface0 [animation:toast-in_.18s_ease-out]';
        ui.toasts.job(card);
        let t0 = 0;
        let mark = null;
        let rate = null;
        const job = {
            start() {
                card.innerHTML = ui.job({ verb: 'Uploading', name, context: folderLabel(folder) });
                ui.icons(card);
                t0 = performance.now();
                mark = { t: t0, sent: 0 };
                rate = null;
            },
            progress(sent, total) {
                const now = performance.now();
                if (now - mark.t >= 500) {
                    rate = ((sent - mark.sent) * 1000) / (now - mark.t);
                    mark = { t: now, sent };
                }
                ui.jobSet(card, {
                    pct: total ? (sent / total) * 100 : null,
                    amount: total ? fmtPair(sent, total) : fmtSize(sent),
                    rate: rate === null ? '' : `${fmtSize(rate)}/s`,
                    eta: total && rate ? fmt.dur(((total - sent) / rate) * 1000) : '',
                });
            },
            done() {
                const ms = Math.max(1, performance.now() - t0);
                card.innerHTML = ui.jobDone({ name, detail: [fmtSize(bytes), fmt.dur(ms), `avg ${fmtSize((bytes * 1000) / ms)}/s`].join('\u00a0\u00a0') });
                ui.icons(card);
                setTimeout(() => {
                    Object.assign(card.style, { transition: 'opacity .25s, transform .25s', opacity: '0', transform: 'translateY(calc(var(--rise) * 8px))' });
                    setTimeout(() => card.remove(), 260);
                }, 3500);
            },
            fail(message) {
                card.innerHTML = `<div class="flex items-center gap-2"><div class="min-w-0 flex-1">${ui.jobDone({ name, ok: false, detail: message })}</div>${ui.iconButton('x', { tip: 'Dismiss', size: 'sm' })}</div>`;
                ui.icons(card);
                card.querySelector('button').addEventListener('click', () => card.remove());
            },
            remove: () => card.remove(),
        };
        job.start();
        return job;
    };

    const upload = async (folder, files) => {
        const id = S.id;
        const job = uploadJob(files, folder);
        const release = hold(ui.cursor.progress);
        const send = (overwrite) => api.upload(id, folder, files, { overwrite, onProgress: job.progress });
        try {
            try {
                await send(false);
            } catch (err) {
                if (err.status !== 409) throw err;
                const yes = await ui.confirm({ title: 'Overwrite files?', icon: 'file-warning', danger: true, confirmLabel: 'Overwrite', message: ui.esc(`${err.message.charAt(0).toUpperCase()}${err.message.slice(1)}.`) });
                if (!yes) return job.remove();
                job.start();
                await send(true);
            }
            job.done();
        } catch (err) {
            job.fail(err.message);
            return app.refresh();
        } finally {
            release();
        }
        await app.refresh();
    };

    const runBusy = async (p, key, label, fn, opts) => {
        if (S?.id !== p.id) return app.act(label, fn, opts);
        S.busy = key;
        renderSession();
        const cur = S;
        const release = hold(ui.cursor.busy);
        const r = await app.act(label, fn, opts);
        release();
        if (S !== cur) return r;
        S.busy = null;
        renderSession();
        return r;
    };

    const restart = (p) => runBusy(p, 'restart', 'Restart', () => api.restart(p.id), { success: `Restarted ${p.name} with --continue` });

    const offerRestart = async (id, what) => {
        const p = projects.find(id);
        if (!p?.active) return;
        const yes = await ui.confirm({ title: `Restart ${p.name}?`, icon: 'rotate-cw', message: `${what} The running session only picks this up after a restart, which continues the same conversation.`, confirmLabel: 'Restart now' });
        if (yes) restart(p);
    };


    const clearInvalid = (m) => m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });

    const openNewFile = () => {
        const { id } = S;
        const dirs = [...S.index.values()].filter((n) => n.type === 'dir').map((n) => ({ value: n.path, label: n.path ? `${n.path}/` : '/ (project root)', icon: n.path ? 'folder' : 'folder-git-2' }));
        const m = ui.modal.open({
            title: 'New file',
            icon: 'file-plus',
            subtitle: ui.esc(projects.name(id)),
            body: `<form id="new-file-form" novalidate class="flex flex-col gap-4 pt-1">
                ${ui.field('Folder', ui.select({ name: 'nf-folder', value: S.folder, options: dirs, searchable: dirs.length > 8, icon: 'folder' }))}
                ${ui.field('File name', ui.input({ name: 'nf-name', placeholder: 'notes.md', mono: true, attrs: 'autofocus' }))}
                ${ui.field('Content', ui.textarea({ name: 'nf-content', rows: 12, mono: true, placeholder: 'Paste the file contents' }))}
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Create file', { icon: 'check', variant: 'primary', type: 'submit', attrs: 'form="new-file-form"' })}`,
        });
        const nameInput = m.el.querySelector('[data-name="nf-name"]');
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
        clearInvalid(m);
        m.el.querySelector('form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const folder = ui.value(m.el, 'nf-folder');
            const name = nameInput.value.trim();
            const content = ui.value(m.el, 'nf-content');
            const refuse = (message) => {
                ui.invalid(nameInput, message);
                nameInput.focus();
            };
            if (!name) return refuse('Enter a file name');
            if (name.includes('/')) return refuse('Pick the folder above; the name cannot contain a slash');
            const path = folder ? `${folder}/${name}` : name;
            if (S?.id === id && onDisk(path)) return refuse(`${path} already exists`);
            const r = await ui.submit(m, () => api.createFile(id, path, content), { path: 'nf-name' });
            if (!r.ok) return;
            ui.toast(`Created ${path}`, { kind: 'success' });
            await app.refresh();
            if (S?.id === id) openFile(path);
        });
    };

    const openFind = () => {
        const nodes = [...S.index.values()].filter((n) => n.path && !n.deleted);
        let hits = [];
        let active = 0;
        const m = ui.modal.open({
            title: 'Find a file or folder',
            icon: 'search',
            body: `<div class="flex flex-col gap-2 pt-1">
                ${ui.search({ name: 'find-file', placeholder: 'Search files and folders', attrs: 'autofocus' })}
                <ul role="listbox" aria-label="Files and folders" data-scroll="lane" class="h-80 overflow-y-auto"></ul>
            </div>`,
        });
        const input = m.el.querySelector('input');
        const list = m.el.querySelector('[role="listbox"]');
        const draw = () => {
            if (!hits.length) {
                const typed = input.value.trim();
                list.innerHTML = `<li class="h-full">${ui.empty({ icon: typed ? 'search-x' : 'file-search', title: typed ? 'No matches' : 'Type a name' })}</li>`;
            } else {
                list.innerHTML = hits.map((n, i) => {
                    const [icon, tone] = n.type === 'dir' ? ['folder', 'text-overlay1'] : fileIcon(n);
                    const dir = dirname(n.path);
                    return `<li role="option" aria-selected="${i === active}" data-index="${i}" class="flex items-center gap-3 rounded-xl px-3 py-2 text-sm ${i === active ? 'bg-surface0 text-text' : 'text-subtext0'}">
                        <i data-icon="${icon}" class="size-4 shrink-0 ${tone}"></i>
                        <span class="min-w-0 flex-1"><span class="block truncate">${ui.esc(n.name)}</span>${dir ? `<span class="block truncate font-mono text-xs text-overlay1">${ui.esc(dir)}</span>` : ''}</span>
                    </li>`;
                }).join('');
            }
            ui.icons(list);
            list.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
        };
        const choose = (i) => {
            const n = hits[i];
            if (!n) return;
            m.close();
            if (n.type === 'dir') revealDir(n.path);
            else openFile(n.path);
        };
        input.addEventListener('input', () => {
            const q = input.value.trim();
            hits = q ? nodes.map((n) => {
                const name = ui.fuzzy(q, n.name);
                return { n, s: name >= 0 ? name + 1000 : ui.fuzzy(q, n.path) };
            }).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s || a.n.path.length - b.n.path.length).slice(0, LIST_CAP).map((x) => x.n) : [];
            active = 0;
            draw();
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(hits.length - 1, active + 1); draw(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); draw(); }
            else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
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
        draw();
    };

    const openPresets = async () => {
        const id = S.id;
        let status;
        try {
            status = await api.presetStatus(id);
        } catch (err) {
            ui.toast(`Apply presets failed: ${err.message}`, { kind: 'error' });
            return;
        }
        if (S?.id !== id) return;
        const presets = store.state.presets;
        const order = [];
        const code = (t) => `<span class="font-mono text-text">${ui.esc(t)}</span>`;
        const presetRow = (x) => ui.checkbox({ name: `preset:${x.name}`, label: x.name, hint: fmt.holds(x), numbered: true, mono: true, attrs: `data-preset="${ui.esc(x.name)}"` });
        const exclude = !status.git
            ? ['folder-x', 'Not a git repository, so there is no exclude file']
            : status.excluded ? ['eye-off', `The ClaudeX block is in ${code('.git/info/exclude')}`] : ['eye', `No ClaudeX block in ${code('.git/info/exclude')}`];
        const existing = status.existing;
        const m = ui.modal.open({
            title: 'Apply presets',
            icon: 'layers',
            subtitle: ui.esc(projects.name(id)),
            body: `<div class="flex flex-col gap-5 pt-1">
                <section class="flex flex-col gap-2">
                    <h3 class="${ui.cls.label} px-1">In the folder</h3>
                    ${existing.length
                        ? `<ul class="${ui.cls.well} flex flex-col gap-1 px-4 py-3 font-mono text-xs text-subtext1">${existing.map((e) => `<li class="flex min-w-0 items-center gap-1.5 wrap-anywhere">${ui.esc(e.path)}${e.target ? `<i data-icon="arrow-right" class="size-3 shrink-0 text-overlay0"></i><span class="text-overlay1">${ui.esc(e.target)}</span>` : ''}</li>`).join('')}</ul>`
                        : `<p class="px-1 text-sm text-overlay1">None of the paths presets write exist yet.</p>`}
                    <p class="flex items-center gap-2 px-1 text-sm text-subtext0"><i data-icon="${exclude[0]}" class="size-4 shrink-0 text-overlay1"></i><span class="min-w-0">${exclude[1]}</span></p>
                    ${existing.length ? ui.choices({ name: 'apply-existing', value: 'discard', columns: 2, options: [
                        { value: 'discard', label: 'Discard', icon: 'trash-2', hint: 'Delete them' },
                        { value: 'preserve', label: 'Preserve', icon: 'archive', hint: 'Zip them into .agents/old-ai-files-<time>.zip' },
                    ] }) : ''}
                </section>
                <section class="flex flex-col gap-1">
                    <h3 class="${ui.cls.label} px-1">Presets</h3>
                    ${presets.length
                        ? presets.map(presetRow).join('')
                        : ui.empty({ icon: 'package-open', title: 'No presets', hint: 'Add a preset repository in Settings.', action: ui.button('Open Settings', { icon: 'settings-2', size: 'sm', attrs: 'data-open-settings' }), fill: false })}
                </section>
            </div>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-modal-cancel' })}${ui.button('Apply presets', { icon: 'check', variant: 'primary', disabled: true, attrs: 'data-submit' })}`,
        });
        const submit = m.el.querySelector('[data-submit]');
        const paint = () => {
            m.el.querySelectorAll('[data-preset]').forEach((b) => {
                const i = order.indexOf(b.dataset.preset);
                b.querySelector('[data-order]').textContent = i < 0 ? '' : String(i + 1);
            });
            submit.disabled = !order.length;
        };
        m.el.addEventListener('ui-change', (e) => {
            const picked = e.detail.name?.match(/^preset:(.+)$/)?.[1];
            if (!picked) return;
            if (e.detail.value) order.push(picked);
            else order.splice(order.indexOf(picked), 1);
            paint();
        });
        m.el.addEventListener('click', async (e) => {
            if (e.target.closest('[data-modal-cancel]')) return m.close();
            if (e.target.closest('[data-open-settings]')) {
                m.close();
                return app.go('#/settings/presets');
            }
            if (!e.target.closest('[data-submit]') || !order.length) return;
            const picked = [...order];
            const choice = existing.length ? ui.value(m.el, 'apply-existing') : '';
            const r = await ui.submit(m, () => api.applyPresets(id, picked, choice));
            if (!r.ok) return;
            app.refresh();
            const { renamed, archive } = r.result;
            const parts = [`Applied ${picked.join(', ')}`];
            if (archive) parts.push(`old files in ${archive}`);
            if (renamed.length) parts.push(`renamed ${renamed.map((x) => `${x.skill} from ${x.preset} to ${x.as}`).join(', ')}`);
            ui.toast(parts.join('; '), { kind: 'success', timeout: renamed.length || archive ? 9000 : 3500 });
            offerRestart(id, 'The instruction files and skills changed.');
        });
    };

    const clean = async () => {
        const p = project();
        const code = (t) => `<span class="font-mono text-text">${t}</span>`;
        const yes = await ui.confirm({
            title: `Clean ${p.name}?`,
            icon: 'brush-cleaning',
            danger: true,
            confirmLabel: 'Clean',
            message: `Deletes ${['AGENTS.md', 'CLAUDE.md', '.agents/skills/', '.claude/skills/'].map(code).join(', ')}, and the ClaudeX block in ${code('.git/info/exclude')}.`,
        });
        if (yes) runBusy(p, 'clean', 'Clean', () => api.clean(p.id), { success: `Cleaned ${p.name}` });
    };

    ui.on('project-back', () => app.go('#/'));
    ui.on('project-continue', () => views.newSession.open({ id: S.id, continue: true }));
    ui.on('project-new', () => views.newSession.open({ id: S.id }));
    ui.on('project-copy-session', (b) => ui.menu(b, [
        { icon: 'tags', label: 'Copy with tags', hint: 'Each message starts with [user] or [agent]', onSelect: () => views.copySession.copy(S.id, true) },
        { icon: 'clipboard-copy', label: 'Copy without tags', hint: 'Messages separated by blank lines', onSelect: () => views.copySession.copy(S.id, false) },
    ]));
    ui.on('project-shell', () => views.shell.open(S.id));
    ui.on('project-connectors', () => views.mcp.pick(project()));
    ui.on('project-compact', () => views.compact.open(project()));
    ui.on('project-restart', () => restart(project()));
    ui.on('project-stop', async () => {
        const p = project();
        const message = `Stops the ${p.agent === 'antigravity' ? 'agy' : 'claude'} process, its turn, and its background tasks. The conversation stays on disk, so Continue picks it up later.`;
        const yes = await ui.confirm({ title: `Stop ${p.name}?`, icon: 'square', danger: true, confirmLabel: 'Stop session', message });
        if (!yes) return;
        const r = await runBusy(p, 'stop', 'Stop', () => api.stop(p.id), { success: `Stopped ${p.name}` });
        if (r.ok && S?.id === p.id) app.go('#/');
    });
    ui.on('project-presets', openPresets);
    ui.on('project-clean', clean);
    ui.on('project-toggle-tree', () => {
        if (S.tier === 'mobile') return setDrawer(!S.drawer);
        S.panels.tree.toggle();
        $(S.panels.tree.collapsed ? '[data-p-rail="left"] button' : '[data-p-tree] header button')?.focus({ preventScroll: true });
    });
    ui.on('project-drawer-close', () => setDrawer(false));
    ui.on('project-toggle-details', (button) => {
        const p = project();
        if (S.tier === 'mobile') {
            S.sheet = ui.modal.open({ title: p.name, icon: 'info', body: '<div data-p-sheet class="flex flex-col gap-6 pb-2"></div>', onClose: () => { if (S) S.sheet = null; } });
            renderSession();
            return;
        }
        if (S.pop?.isConnected) return ui.popover.close();
        button.setAttribute('aria-expanded', 'true');
        S.pop = ui.popover.open(button, '<div data-p-pop class="flex flex-col gap-6 px-2 pt-3 pb-2"></div>', {
            align: 'end',
            width: 320,
            onClose: () => {
                button.setAttribute('aria-expanded', 'false');
                if (S) S.pop = null;
            },
        });
        renderSession();
    });
    ui.on('project-tree', (el) => {
        const path = el.dataset.path;
        const node = S.index.get(path);
        if (!node) return;
        if (node.type === 'dir') {
            S.folder = path;
            setExpanded(path, !S.expanded.has(path));
        } else if (!node.deleted) openFile(path);
    });
    ui.on('project-collapse', () => {
        S.expanded.clear();
        renderTree();
        markSelected();
    });
    ui.on('project-crumb', (el) => revealDir(el.dataset.path));
    ui.on('project-crumbs-more', (b) => ui.menu(b, [...S.el.querySelectorAll('[data-crumb][hidden] [data-path]')].map((c) => ({
        icon: 'folder',
        label: c.textContent,
        onSelect: () => revealDir(c.dataset.path),
    })), { align: 'start' }));
    ui.on('project-open-target', (el) => {
        const node = S.index.get(el.dataset.path);
        if (node?.type === 'dir') revealDir(node.path);
        else openFile(el.dataset.path);
    });
    const goHeading = (h) => {
        const doc = $('[data-p-doc]');
        S.picked = h;
        doc.scrollTo({ top: doc.scrollTop + h.getBoundingClientRect().top - doc.getBoundingClientRect().top - 24, behavior: 'smooth' });
        spy();
    };
    ui.on('project-outline', (el) => goHeading(S.headings[Number(el.dataset.index)]));
    ui.on('project-contents', (b) => {
        if (!outlineFits()) return ui.menu(b, S.headings.map((h) => ({ icon: h.tagName === 'H3' ? 'corner-down-right' : 'hash', label: h.textContent, onSelect: () => goHeading(h) })));
        S.outline = !S.outline;
        renderOutline();
    });
    ui.on('project-wrap', (b) => wrapLines.toggle(b));
    ui.on('project-copy-file', (b) => S.file?.content !== undefined && ui.copy(S.file.content, b));
    ui.on('project-reload-file', () => openFile(S.selected));
    ui.on('project-find', () => S.index && openFind());
    ui.on('project-refresh-tree', (b) => spinWhile(b, () => Promise.all([loadTree(), loadGit(true)])));
    ui.on('project-new-file', () => S.index && openNewFile());
    ui.on('project-upload', () => $('[data-p-file-input]').click());
    ui.on('project-image-close', () => viewer.current?.close());
    ui.on('project-view-open', () => openViewer());

    const mqs = [matchMedia('(max-width: 767px)'), matchMedia('(min-width: 1920px)')];

    const reuse = (prev, id) => {
        S = fresh(prev.el, id);
        S.mode = prev.mode;
        const p = project();
        const title = $('[data-p-title]');
        if (!p || !title) return render();
        S.tier = prev.tier;
        S.panels = prev.panels;
        setDrawer(false);
        title.textContent = p.name;
        title.dataset.tip = p.dir;
        const list = $('[data-p-tree-list]');
        list.replaceChildren();
        $('[data-p-pane="file"]').outerHTML = filePaneHtml();
        $('[data-p-pane="chat"]').hidden = false;
        fill();
    };

    views.project = {
        imageUrl,

        compose() {
            if (!S) return;
            if (S.pane !== 'chat') showPane('chat');
            views.chat.focus();
        },

        snippets() {
            if (!S) return;
            if (S.pane !== 'chat') showPane('chat');
            views.chat.snippets();
        },

        togglePane() {
            if (S?.selected) switchPane(S.pane === 'chat' ? 'file' : 'chat');
        },

        mount(el, params) {
            const prev = shelved;
            shelved = null;
            poll = setInterval(() => {
                if (document.visibilityState === 'visible') refreshGit();
            }, 60000);
            document.addEventListener('ui-overlay-close', gitCatchUp);
            document.addEventListener('dragenter', onDragEnter);
            document.addEventListener('dragover', onDragOver);
            document.addEventListener('dragleave', onDragLeave);
            document.addEventListener('drop', onDrop);
            document.addEventListener('keydown', onKey);
            mqs.forEach((q) => q.addEventListener('change', onMedia));
            if (prev?.el === el && prev.tier === tierOf()) {
                reuse(prev, params[0] || '');
                return;
            }
            S = fresh(el, params[0] || '');
            render();
        },

        swap(params) {
            const prev = S;
            remember();
            holds.forEach((release) => release());
            prev.sheet?.close();
            reuse(prev, params[0] || '');
        },

        async update() {
            if (!S) return;
            const p = project();
            const showing = !!$('[data-project]');
            if (!p || !showing) {
                if (!p && !showing) return;
                render();
                return;
            }
            renderSession();
            loadGit();
            const cur = S;
            const selected = S.selected;
            const shown = !!selected && !!rowOf(selected);
            await loadTree();
            if (S !== cur || !$('[data-project]')) return;
            if (!S.selected) return;
            const node = await findNode(S.selected);
            if (S !== cur) return;
            if (!node || node.type === 'dir') return openFile(defaultPath(), S.pane === 'file');
            if (!shown || S.selected !== selected) markSelected();
            await refreshFile();
        },

        unmount() {
            remember();
            document.removeEventListener('ui-overlay-close', gitCatchUp);
            document.removeEventListener('dragenter', onDragEnter);
            document.removeEventListener('dragover', onDragOver);
            document.removeEventListener('dragleave', onDragLeave);
            document.removeEventListener('drop', onDrop);
            document.removeEventListener('keydown', onKey);
            mqs.forEach((q) => q.removeEventListener('change', onMedia));
            clearInterval(poll);
            holds.forEach((release) => release());
            viewer.current?.close();
            reader.close();
            pausePlayer();
            $('[data-p-page]')?.remove();
            views.chat.unmount();
            S.sheet?.close();
            shelved = $('[data-project]') ? { el: S.el, tier: S.tier, panels: S.panels, mode: S.mode } : null;
            S = null;
        },
    };
})();
