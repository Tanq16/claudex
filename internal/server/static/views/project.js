(() => {
    let S = null;
    let poll = 0;
    let shelved = null;
    const holds = new Set();
    const memory = new Map();

    const tierOf = () => (ui.media.mobile() ? 'mobile' : ui.media.wide() ? 'wide' : 'laptop');
    const project = () => store.state?.projects.find((p) => p.name === S.name);
    const running = (p) => p.active || views.chat.state(p.name) === 'exited';
    const accountOf = (dir) => store.state?.accounts.find((a) => a.dir === dir);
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
            const more = (n) => {
                tbody.insertAdjacentHTML('beforeend', t.data.slice(shown, shown + n).map((r) => csv.row(r, t)).join(''));
                shown += n;
                if (shown >= t.data.length) io.disconnect();
            };
            const io = new IntersectionObserver(([e]) => {
                if (e.isIntersecting) more(csv.page);
            }, { root: body, rootMargin: '0px 0px 600px 0px' });
            io.observe(body.querySelector('[data-csv-end]'));
            body.csvAll = () => {
                if (shown < t.data.length) more(t.data.length - shown);
            };
        },
    };

    const tables = new WeakMap();
    const sepOf = (path) => (/\.tsv$/i.test(path) ? '\t' : /\.csv$/i.test(path) ? ',' : '');
    const tableOf = (f) => {
        if (!tables.has(f)) tables.set(f, csv.read(f.content, sepOf(f.path)));
        return tables.get(f);
    };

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
            const subs = await Promise.all(paths.map((p) => api.tree(cur.name, p).catch(() => ({ children: [] }))));
            paths.forEach((p, i) => graft(index, index.get(p), subs[i]));
        }
    };

    const loadDir = async (path) => {
        const cur = S;
        try {
            const sub = await api.tree(cur.name, path);
            const node = cur.index.get(path);
            if (S !== cur || !node?.lazy) return;
            graft(cur.index, node, sub);
            if (cur.expanded.has(path)) setExpanded(path, true);
            [...cur.expanded].filter((p) => p.startsWith(`${path}/`) && cur.index.get(p)?.lazy).forEach(loadDir);
        } catch (err) {
            ui.toast(`Loading ${path} failed: ${err.message}`, { tone: 'red', icon: 'circle-alert' });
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

    const primary = (p, size) => (running(p)
        ? [
            busyButton('restart', 'Restart', { icon: 'rotate-cw', action: 'project-restart', size }),
            busyButton('stop', 'Stop', { icon: 'square', variant: 'danger', action: 'project-stop', size }),
        ]
        : [
            busyButton('continue', 'Continue', { icon: 'play', variant: 'primary', action: 'project-continue', size }),
            busyButton('new', 'New', { icon: 'plus', action: 'project-new', size }),
        ]).join('');

    const railActions = (p) => {
        const b = (key, icon, tip, action, variant = 'ghost') => ui.iconButton(S.busy === key ? 'loader-circle' : icon, { tip, action, variant, spin: S.busy === key, disabled: !!S.busy });
        return running(p)
            ? b('restart', 'rotate-cw', 'Restart', 'project-restart') + b('stop', 'square', 'Stop', 'project-stop', 'danger')
            : b('continue', 'play', 'Continue', 'project-continue') + b('new', 'plus', 'New session', 'project-new');
    };

    const actionStrip = (p, kind) => {
        const agy = p.agent === 'antigravity';
        const act = (key, icon, label, action, { tip = label, toggle = false, pressed, disabled = !!S.busy } = {}) => (kind === 'rail'
            ? ui.iconButton(key && S.busy === key ? 'loader-circle' : icon, { tip, action, variant: toggle ? 'toggle' : 'ghost', pressed, spin: !!key && S.busy === key, disabled })
            : busyButton(key, label, { icon, action, size: kind === 'side' ? 'sm' : 'md', variant: toggle ? 'toggle' : 'secondary', pressed, disabled, tip: disabled && tip !== label ? tip : '' }));
        const task = views.chat.schedule(p.name);
        const scheduling = kind === 'rail' && p.active
            ? ui.iconButton('calendar-clock', { tip: task ? (task.paused ? 'Edit schedule' : 'Scheduled task running') : 'Schedule', action: 'project-schedule', pressed: !!task && !task.paused, disabled: !!S.busy })
            : '';
        return [
            kind === 'rail' ? railActions(p) : primary(p, kind === 'side' ? 'sm' : 'md'),
            scheduling,
            kind === 'sheet' ? '' : act(null, 'fold-horizontal', 'Narrow', 'column-toggle', { tip: 'Narrow column', toggle: true, pressed: column.confined, disabled: false }),
            agy ? '' : act('connectors', 'cable', 'Connectors', 'project-connectors', { tip: p.active ? 'Connectors' : 'Connectors need a running session', toggle: true, pressed: !!p.connectors, disabled: !!S.busy || !p.active }),
            act(null, 'clipboard-copy', 'Copy', 'project-copy-session', { tip: 'Copy session' }),
            act(null, 'square-terminal', 'Command', 'project-shell'),
            kind === 'rail' && store.state.presets.length ? act('presets', 'layers', 'Apply presets', 'project-presets') : '',
            kind === 'rail' && p.cleanable ? ui.iconButton(S.busy === 'clean' ? 'loader-circle' : 'brush-cleaning', { tip: 'Clean', action: 'project-clean', variant: 'danger', spin: S.busy === 'clean', disabled: !!S.busy }) : '',
        ].join('');
    };

    const detailsHtml = (p) => {
        const acc = accountOf(p.account);
        const agy = p.agent === 'antigravity';
        const busy = !!S.busy;
        const row = (icon, label, value) => `<dt data-tip="${label}" class="flex h-6 items-center text-overlay1"><i data-icon="${icon}" class="size-4"></i><span class="sr-only">${label}</span></dt><dd class="min-w-0 text-subtext1">${value}</dd>`;
        const actionRow = (key, icon, label, action, danger = false) => `
            <li><button type="button" data-action="${action}" ${busy ? 'disabled' : ''} class="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left text-sm transition-colors disabled:opacity-40 ${danger ? 'text-red hover:bg-red/10' : 'text-subtext0 hover:bg-surface0/50 hover:text-text'} ${ui.cls.focus}">
                <i data-icon="${S.busy === key ? 'loader-circle' : icon}" class="size-4 shrink-0 ${S.busy === key ? 'animate-spin' : ''}"></i>
                <span class="min-w-0 flex-1">${label}</span>
            </button></li>`;
        const state = views.chat.state(p.name);
        const task = views.chat.schedule(p.name);
        const rows = [
            p.active && !(task && !task.paused) ? actionRow('schedule', 'calendar-clock', task ? 'Edit schedule' : 'Schedule', 'project-schedule') : '',
            store.state.presets.length ? actionRow('presets', 'layers', 'Apply presets', 'project-presets') : '',
            p.cleanable ? actionRow('clean', 'brush-cleaning', 'Clean', 'project-clean', true) : '',
        ].join('');
        return `
            <section>
                <dl class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 px-2 pt-1 text-sm">
                    ${row('activity', 'Status', state ? live.stateChip(state) : p.active ? ui.status('Active', 'green', { pulse: true }) : ui.status('Inactive'))}
                    ${row('clock', 'Started', p.active && p.startedAt ? ui.timeAgo(p.startedAt) : 'Not running')}
                    ${row('history', 'Last active', ui.timeAgo(p.lastActive))}
                    ${agy ? row('bot', 'Agent', 'Antigravity') : row('user-round', 'Account', acc ? `<span class="block truncate">${ui.esc(acc.label)}</span><span class="block truncate font-mono text-xs text-overlay1">${ui.esc(acc.dir)}</span>` : ui.esc(p.account))}
                    ${row('folder', 'Path', `<span class="block break-all font-mono text-xs">${ui.esc(p.dir)}</span>`)}
                </dl>
            </section>
            <div data-p-live class="flex flex-col gap-6 empty:hidden"></div>
            ${rows ? `<ul class="flex flex-col gap-0.5">${rows}</ul>` : ''}`;
    };

    const renderSession = () => {
        const p = project();
        if (!p) return;
        const paint = (el, html) => {
            if (!el) return;
            el.innerHTML = html;
            ui.icons(el);
        };
        const shut = S.panels.details?.collapsed;
        if (!shut) paint($('[data-p-strip]'), actionStrip(p, 'side'));
        paint($('[data-p-rail-actions]'), actionStrip(p, 'rail'));
        paint($('[data-p-bar]'), `
            ${ui.iconButton('folder-tree', { tip: 'Files', action: 'project-toggle-tree' })}
            <div class="flex min-w-0 flex-1 items-center gap-2 px-1">
                <h1 class="truncate font-display text-2xl text-text">${ui.esc(p.name)}</h1>
                <span data-tip="${p.active ? 'Active' : 'Inactive'}" class="size-2 shrink-0 rounded-full ${p.active ? 'bg-green' : 'bg-overlay0'}"></span>
            </div>`);
        paint($('[data-p-bar-actions]'), ui.iconButton('info', { tip: 'Session details', action: 'project-toggle-details' }));
        if (!shut) paint($('[data-p-details-body]'), detailsHtml(p));
        if (S.sheet?.el.isConnected) paint(S.sheet.el.querySelector('[data-p-sheet]'), `<div class="text-center leading-none text-balance *:m-0.5 *:align-middle">${actionStrip(p, 'sheet')}</div>${detailsHtml(p)}`);
        views.chat.paintLive();
        ui.cursor.resolveAt();
    };

    const treeRow = (c) => {
        const pad = `style="padding-left:${(c.path.split('/').length - 1) * 14 + 8}px"`;
        const selected = c.path === S.selected ? 'data-selected' : '';
        const base = `group flex h-8 w-full items-center gap-2 rounded-xl pr-2 text-left text-sm text-subtext0 transition-colors hover:bg-surface0/50 ${ui.cls.focus} data-selected:bg-surface0 data-selected:text-text data-drop:bg-mauve/15 data-drop:text-mauve ${c.ignored ? 'opacity-60' : ''}`;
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
        if (show) showPane('file');
        else renderPaneSwitch();
        expandTo(path);
        markSelected();
        if (S.tier === 'mobile') setDrawer(false);
        S.loading = true;
        renderViewerHeader();
        const cur = S;
        try {
            const f = await api.file(S.name, path);
            if (S !== cur || S.selected !== path) return;
            S.file = f;
        } catch (err) {
            if (S !== cur || S.selected !== path) return;
            S.file = { path, error: err.message };
        }
        S.loading = false;
        renderViewer(true);
    };

    const openViewer = () => {
        const f = S.file;
        if (!f || f.error) return;
        if (f.kind === 'image') {
            viewer.open(`<img src="${ui.esc(f.url)}" alt="${ui.esc(f.path)}" class="max-h-full max-w-full object-contain">${viewer.bar(f.path, '', 'project-image-close')}`, { cls: 'flex items-center justify-center' });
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
        if (f.kind === 'binary' || f.kind === 'image' || f.kind === 'pdf') return fmtSize(f.size || 0);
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
        const textual = ok && (f.kind === 'markdown' || f.kind === 'code');
        const table = textual && f.kind === 'code' && !!sepOf(f.path);
        const rendered = ((ok && f.kind === 'markdown') || table) && S.mode === 'rendered';
        const modes = f?.kind === 'markdown' ? [['Rendered', 'eye']] : table ? [['Table', 'sheet']] : [];
        const media = ok && (f.kind === 'image' || f.kind === 'pdf');
        header.innerHTML = `
            <nav data-p-crumbs aria-label="Path" class="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">${crumbs(S.selected || '')}</nav>
            <p class="flex shrink-0 items-center gap-2 text-xs whitespace-nowrap text-overlay1">${S.loading ? '<i data-icon="loader-circle" class="size-3.5 animate-spin"></i>' : ''}<span data-p-meta class="hidden sm:inline">${ui.esc(fileMeta(f))}</span></p>
            ${ok && modes.length ? ui.segmented({ name: 'project-mode', value: S.mode, options: [{ value: 'rendered', label: modes[0][0], icon: modes[0][1], compact: true }, { value: 'source', label: 'Source', icon: 'code', compact: true }] }) : ''}
            ${textual && !rendered ? ui.iconButton('wrap-text', { tip: 'Wrap lines', size: 'sm', pressed: wrapLines.on, action: 'project-wrap' }) : ''}
            ${rendered && !table ? `<span data-p-contents hidden>${ui.iconButton('list', { tip: 'Contents', size: 'sm', action: 'project-contents' })}</span>` : ''}
            ${textual ? ui.iconButton('copy', { tip: 'Copy file contents', action: 'project-copy-file', size: 'sm' }) : ''}
            ${ok && f.kind === 'pdf' ? `<span class="flex shrink-0 items-center gap-0.5">${readerTools(false)}</span>` : ''}
            ${media ? `<span data-p-full ${f.kind === 'image' ? 'hidden' : ''}>${ui.iconButton('maximize-2', { tip: 'Full screen', size: 'sm', action: 'project-view-open' })}</span>` : ''}`;
        ui.icons(header);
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

    const symlinkNotice = (f, resolved, node, pending) => notice({
        icon: 'link-2',
        tone: 'text-teal',
        title: `${ui.esc(f.path.split('/').pop())} is a symlink`,
        detail: `<p class="flex max-w-full items-center gap-2 rounded-full bg-surface0 px-4 py-1.5 font-mono text-sm text-subtext1"><i data-icon="arrow-right" class="size-4 shrink-0 text-overlay1"></i><span class="truncate">${ui.esc(f.target)}</span></p>`,
        action: node
            ? ui.button(node.type === 'dir' ? `Reveal ${resolved}/` : `Open ${resolved}`, { icon: node.type === 'dir' ? 'folder-open' : 'file-text', variant: 'primary', action: 'project-open-target', attrs: `data-path="${ui.esc(resolved)}"` })
            : pending ? ui.spinner('size-5 text-overlay1') : '<p class="text-sm text-overlay1">The target is outside the project or missing.</p>',
    });

    const scroller = (inner) => `<div data-p-scroller data-scroll class="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-b-3xl">${inner}</div>`;

    const renderMarkdown = async (content, f, current) => {
        content.innerHTML = `
            <div class="flex min-h-0 flex-1">
                <div data-p-scroller data-p-doc data-scroll class="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto rounded-bl-3xl px-5 py-6 md:px-10 md:py-8 3xl:px-16 3xl:py-12">
                    <article data-p-markdown class="markdown-body w-full"></article>
                </div>
                <div data-p-outline-wrap class="flex min-h-0 max-w-0 shrink-0 overflow-hidden pl-3 opacity-0 transition-[max-width,opacity] duration-300 ease-out">
                    <nav data-p-outline aria-label="Outline" class="flex min-h-0 flex-col pt-6 md:pt-8 3xl:pt-12"></nav>
                </div>
            </div>`;
        const article = content.querySelector('[data-p-markdown]');
        await md.render(article, f.content);
        if (!current()) return false;
        article.querySelectorAll('img[src]').forEach((img) => {
            const src = img.getAttribute('src');
            if (/^([a-z]+:|\/)/i.test(src)) return;
            img.src = api.rawUrl(S.name, resolvePath(dirname(f.path), src));
        });
        article.querySelectorAll('a[href^="http"]').forEach((a) => {
            a.target = '_blank';
            a.rel = 'noopener';
        });
        article.querySelectorAll(':scope > *').forEach((n) => {
            n.dataset.column = '';
            n.classList.add('mx-auto', 'transition-[max-width]', 'duration-300', 'ease-out', column.cls());
        });
        S.headings = [...article.querySelectorAll('h1, h2, h3')];
        buildOutline(content);
        content.querySelector('[data-p-doc]').addEventListener('scroll', spy, { passive: true });
        return true;
    };

    const buildOutline = (content) => {
        const nav = content.querySelector('[data-p-outline]');
        if (S.headings.length < 3) return;
        const depth = (h) => Number(h.tagName[1]);
        const minDepth = Math.min(...S.headings.map(depth));
        const indent = (h) => (depth(h) - minDepth) * 12 + 12;
        nav.innerHTML = `
            <h3 class="${ui.cls.label} mb-2 flex shrink-0 items-center gap-2 px-3"><i data-icon="list-tree" class="size-3.5"></i>On this page</h3>
            <ul data-scroll class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto pr-3 pb-3">${S.headings.map((h, i) => `
                <li><button type="button" data-action="project-outline" data-index="${i}" style="padding-left:${indent(h)}px" class="flex min-h-8 w-full items-center rounded-xl py-1.5 pr-3 text-left text-sm text-overlay1 transition-colors hover:bg-surface0/50 hover:text-text data-active:bg-surface0 data-active:text-text data-active:hover:bg-surface0 ${ui.cls.focus}"><span data-tip="${ui.esc(h.textContent)}" data-tip-truncate class="${ui.cls.rowText}">${ui.esc(h.textContent)}</span></button></li>`).join('')}
            </ul>`;
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.font = '14px Inter';
        const widest = Math.max(...S.headings.map((h) => indent(h) + ctx.measureText(h.textContent).width));
        ui.sidebar(nav, { key: 'project.outline', min: 160, max: 320, initial: Math.round(Math.min(320, Math.max(160, widest + 32))), side: 'right' });
        renderOutline(true);
    };

    const renderOutline = (instant = false) => {
        const wrap = $('[data-p-outline-wrap]');
        if (!wrap) return;
        const nav = wrap.firstElementChild;
        const show = S.headings.length > 2 && wrap.parentElement.clientWidth - nav.offsetWidth - 12 >= 680;
        if (instant) wrap.style.transition = 'none';
        wrap.classList.toggle('max-w-0', !show);
        wrap.classList.toggle('opacity-0', !show);
        wrap.classList.toggle('max-w-96', show);
        wrap.inert = !show;
        const contents = $('[data-p-contents]');
        if (contents) contents.hidden = show || S.headings.length < 3;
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
        if (!S.selected || !f) {
            content.innerHTML = scroller(ui.empty({ icon: 'file-search', title: S.tree ? 'Nothing selected' : 'Loading files', hint: S.tree ? 'Pick a file from the tree.' : '' }));
        } else if (f.error) {
            content.innerHTML = scroller(notice({ icon: 'file-x-2', tone: 'text-red', title: 'Could not open this file', detail: `<p class="text-sm text-overlay1">${ui.esc(f.error)}</p>`, action: ui.button('Try again', { icon: 'rotate-cw', size: 'sm', action: 'project-reload-file' }) }));
        } else if (f.kind === 'symlink') {
            const resolved = resolvePath(dirname(f.path), f.target);
            const node = onDisk(resolved);
            content.innerHTML = scroller(symlinkNotice(f, resolved, node, !node));
            if (!node) {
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
        } else if (f.kind === 'binary') {
            const node = S.index.get(f.path);
            const [icon] = node ? fileIcon(node) : ['file-box'];
            content.innerHTML = scroller(notice({
                icon,
                tone: 'text-overlay1',
                title: 'No preview',
                detail: `<p class="text-sm text-overlay1"><span class="font-mono text-subtext1">${ui.esc(f.path.split('/').pop())}</span> · ${fmtSize(f.size || 0)}</p>`,
            }));
        } else if (f.kind === 'markdown' && S.mode === 'rendered') {
            if (!(await renderMarkdown(content, f, current))) return;
        } else if (f.kind === 'code' && sepOf(f.path) && S.mode === 'rendered') {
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
        renderViewerBody(resetScroll).catch((err) => ui.toast(`Preview failed: ${err.message}`, { tone: 'red', icon: 'circle-alert' }));
        ui.cursor.resolveAt();
    };

    const resolvePath = (base, rel) => {
        const out = base ? base.split('/') : [];
        for (const part of rel.split('/')) {
            if (part === '..') out.pop();
            else if (part && part !== '.') out.push(part);
        }
        return out.join('/');
    };

    const loadTree = () => {
        const cur = S;
        const seq = ++cur.treeSeq;
        cur.treeLoad = (async () => {
            try {
                const tree = await api.tree(cur.name);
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
                ui.toast(`Loading files failed: ${err.message}`, { tone: 'red', icon: 'circle-alert' });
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
            const g = await api.git(S.name, latest);
            if (S !== cur) return;
            S.git = g;
            if (!treeHidden()) renderGit();
        } catch {}
    };

    const treeHidden = () => !!S.panels.tree?.collapsed;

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
        loadGit(true);
    };

    const setDrawer = (open) => {
        if (S.tier !== 'mobile') return;
        S.drawer = open;
        const aside = $('[data-p-tree]');
        const scrim = $('[data-p-scrim]');
        if (!aside) return;
        aside.style.transform = open ? '' : 'translateX(calc(-100% - 1.5rem))';
        scrim.hidden = !open;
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
            host.innerHTML = ui.segmented({ name: 'project-pane', value: S.pane, full: kind === 'side', vertical: kind === 'rail', ground: kind === 'bar' || kind === 'rail', options: kind === 'bar' ? options.map((o) => ({ ...o, compact: true })) : options });
            ui.icons(host);
        });
    };

    const showPane = (which) => {
        const from = S.pane;
        if (from === 'chat' && which !== 'chat') views.chat.saveScroll();
        S.pane = which;
        S.el.querySelectorAll('[data-p-pane]').forEach((el) => { el.hidden = el.dataset.pPane !== which; });
        if (which === 'chat' && from !== 'chat') views.chat.restoreScroll();
        if (which === 'file' && S.stale != null) renderViewer(S.stale);
        if (which === 'file' && S.file?.kind === 'pdf' && !reader.full && reader.host?.root !== S.el && $('[data-p-content] [data-reader-container]')) reader.open(S.el, S.file.url, S.file.path);
        renderPaneSwitch();
        if (from !== which) finder.retarget();
    };

    const mountCenter = () => {
        views.chat.mount($('[data-p-pane="chat"]'), S.name, { onSession: renderSession, onTurnEnd: turnEnded, onFileChange: treeSoon }, S.restore?.chat);
        renderPaneSwitch();
        const content = $('[data-p-content]');
        content.addEventListener('click', markdownLinks);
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
                    <aside data-p-tree aria-label="Files" class="${treeCls}" ${mobile ? 'style="transform:translateX(calc(-100% - 1.5rem))"' : ''}>
                        <header class="flex h-14 shrink-0 items-center gap-0.5 pr-2 md:h-16 ${mobile ? 'pl-5' : 'pl-2'}">
                            ${mobile ? '' : panelBtn('panel-left-close', 'Hide files', 'project-toggle-tree')}
                            <h2 data-p-title data-tip="${ui.esc(p.dir)}" class="min-w-0 flex-1 truncate px-1 font-display text-[16px] font-medium text-text">${ui.esc(p.name)}</h2>
                            ${mobile ? panelBtn('x', 'Close', 'project-drawer-close') : ''}
                        </header>
                        <div class="flex shrink-0 flex-wrap items-center justify-center gap-1 pb-3 ${mobile ? 'px-5' : 'px-2'}">
                            ${[['search', 'Find a file or folder', 'project-find'], ['file-plus', 'New file', 'project-new-file'], ['upload', 'Upload files', 'project-upload'], ['chevrons-down-up', 'Collapse all', 'project-collapse']].map(([icon, tip, action]) => ui.iconButton(icon, { tip, action, size: 'sm' })).join('')}
                        </div>
                        <section data-p-git aria-label="Git" class="flex shrink-0 flex-col gap-0.5 px-2 pb-2 empty:hidden"></section>
                        <ul role="tree" data-p-tree-list data-scroll="lane" class="min-h-0 flex-1 overflow-y-auto px-2 pb-3"></ul>
                    </aside>
                    <section data-p-center class="relative flex min-w-0 flex-1 flex-col rounded-3xl bg-mantle data-rail-left:ml-14 data-rail-right:mr-14">${centerHtml()}</section>
                    ${mobile ? '' : `
                    <aside data-p-details aria-label="Session details" class="ml-4 flex flex-col rounded-3xl bg-mantle">
                        <header class="flex h-14 min-w-64 shrink-0 items-center gap-1 pr-2 pl-3 md:h-16">
                            <div data-p-pane-switch="side" class="min-w-0 flex-1"></div>
                            ${panelBtn('panel-right-close', 'Hide session details', 'project-toggle-details')}
                        </header>
                        <div data-p-strip class="min-w-64 shrink-0 pr-11 pb-3 pl-3 text-center leading-none text-balance *:m-0.5 *:align-middle"></div>
                        <section data-scroll="lane" class="min-h-0 min-w-64 flex-1 overflow-y-auto px-3 pb-5"><div data-p-details-body class="flex flex-col gap-6"></div></section>
                        <footer class="min-w-64 shrink-0 px-3 pb-3">
                            <button type="button" data-action="app-shortcuts" class="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left text-sm text-subtext0 transition-colors hover:bg-surface0/50 hover:text-text ${ui.cls.focus}"><i data-icon="command" class="size-4 shrink-0"></i><span class="min-w-0 flex-1">Show shortcuts</span></button>
                        </footer>
                    </aside>
                    ${rail('right', '-ml-10', `${ui.iconButton('panel-right-open', { tip: 'Show session details', action: 'project-toggle-details' })}<div data-p-pane-switch="rail" class="my-1 empty:hidden"></div><div data-p-rail-actions class="flex flex-col items-center gap-1"></div><div data-p-rail-limits class="mt-1 flex flex-col items-center gap-1 empty:hidden"></div><div class="mt-auto pb-2 md:pb-3">${ui.iconButton('command', { tip: 'Keyboard shortcuts', action: 'app-shortcuts' })}</div>`)}`}
                </div>
                <input type="file" multiple hidden data-p-file-input>
                <div data-p-drop aria-hidden="true" class="pointer-events-none absolute inset-0 z-50 hidden items-end justify-center rounded-3xl bg-mauve/10 pb-10 [animation:fade-in_.12s_ease-out]">
                    <p class="flex items-center gap-3 rounded-full bg-mauve py-3 pl-5 pr-6 text-sm font-medium text-crust"><i data-icon="cloud-upload" class="size-5"></i><span>Drop to upload into <span data-p-drop-target class="font-mono"></span></span></p>
                </div>
            </section>`;
    };

    const render = () => {
        finder.close();
        views.chat.unmount(true);
        S.tier = tierOf();
        S.panels = {};
        S.sheet?.close();
        const p = project();
        if (!p) {
            S.el.innerHTML = `<section class="h-full rounded-3xl bg-mantle">${ui.empty({
                icon: 'folder-x',
                title: `No project named ${S.name}`,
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
            const details = $('[data-p-details]');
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
            S.panels.details = ui.sidebar(details, { key: `project.details.${S.tier}`, min: 280, max: 560, initial: S.tier === 'wide' ? 400 : 330, side: 'right', collapsed: S.tier === 'laptop' });
            S.panels.details.onToggle = (c) => {
                rail('right', details, c);
                if (!c) renderSession();
            };
            rail('right', details, S.panels.details.collapsed);
        }
        $('[data-p-file-input]').addEventListener('change', (e) => {
            const files = [...e.target.files];
            e.target.value = '';
            if (files.length) upload(S.folder, files);
        });
        $('[data-p-tree-list]').addEventListener('keydown', treeKeys);
        root.addEventListener('ui-change', (e) => {
            if (e.detail.name === 'project-pane') showPane(e.detail.value);
            if (e.detail.name !== 'project-mode') return;
            S.mode = e.detail.value;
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
        if (S.tree && !m) {
            renderViewer(false);
            showPane(S.pane);
            return;
        }
        renderViewer(true);
        loadTree();
    };

    const remember = () => {
        if (S.name) memory.set(S.name, { expanded: new Set(S.expanded), chat: views.chat.scrollMark(), tree: S.tree, index: S.index });
    };

    const fresh = (el, name) => {
        const m = memory.get(name);
        return {
            el,
            name,
            tier: null,
            tree: m?.tree ?? null,
            index: m?.index ?? new Map(),
            expanded: new Set(m?.expanded),
            selected: null,
            folder: '',
            file: null,
            mode: 'rendered',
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

    const markdownLinks = async (e) => {
        const a = e.target.closest('.markdown-body a[href]');
        if (!a) return;
        const href = a.getAttribute('href');
        if (/^[a-z]+:/i.test(href)) return;
        e.preventDefault();
        if (href.startsWith('#')) {
            document.getElementById(href.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
        }
        const target = resolvePath(dirname(S.selected), href.split('#')[0]);
        const cur = S;
        const node = await findNode(target);
        if (S !== cur) return;
        if (!node) return ui.toast(`${target} is not in this project`, { icon: 'file-x-2' });
        if (node.type === 'dir') revealDir(target);
        else openFile(target);
    };

    const showDrop = (folder) => {
        const overlay = $('[data-p-drop]');
        if (!overlay) return;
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

    const FIND_MAX = 5000;

    const finder = {
        el: null,
        input: null,
        target: null,
        ranges: [],
        at: -1,
        watch: null,
        frame: 0,
        jump: false,
        pdf: false,
        back: null,

        searchable() {
            if (S.pane === 'chat') return true;
            const f = S.file;
            return !!f && !f.error && ['markdown', 'code', 'pdf'].includes(f.kind);
        },

        targetOf() {
            if (S.pane === 'chat') return views.chat.findIn();
            const content = $('[data-p-content]');
            return content && {
                watch: content,
                pdf: () => S.file?.kind === 'pdf' && !S.file.error,
                scroller: () => content.querySelector('[data-p-scroller]'),
                roots: () => {
                    const table = content.querySelector('[data-csv-body]');
                    if (table) {
                        table.csvAll();
                        return table.querySelectorAll('th > span, td > span');
                    }
                    return content.querySelector('[data-p-markdown]')?.children || content.querySelectorAll('[data-code] code > span');
                },
            };
        },

        open() {
            if (!finder.searchable()) return ui.toast('Nothing to search in this preview', { icon: 'search-x' });
            const t = finder.targetOf();
            if (!t) return;
            if (!finder.el) {
                finder.back = document.activeElement;
                $('[data-p-center]').insertAdjacentHTML('beforeend', `
                    <div data-p-find role="search" class="absolute top-3 right-3 z-20 flex w-[min(24rem,calc(100%-1.5rem))] items-center gap-0.5 rounded-full bg-surface0 py-1 pr-1 pl-4 transition-shadow focus-within:ring-2 focus-within:ring-mauve/40 data-[pane=file]:top-15 [animation:pop-in_.12s_ease-out]">
                        <i data-icon="search" class="size-4 shrink-0 text-overlay1"></i>
                        <input type="search" name="find" spellcheck="false" autocomplete="off" aria-label="Find" class="min-w-0 flex-1 bg-transparent px-2 py-1 text-sm text-text placeholder:text-overlay0 outline-none pointer-coarse:text-[16px] [&::-webkit-search-cancel-button]:appearance-none">
                        <span data-p-find-count class="shrink-0 px-1 text-xs whitespace-nowrap text-overlay1 tabular-nums"></span>
                        ${ui.iconButton('chevron-up', { tip: 'Previous match', size: 'sm', variant: 'inset', action: 'project-find-prev' })}
                        ${ui.iconButton('chevron-down', { tip: 'Next match', size: 'sm', variant: 'inset', action: 'project-find-next' })}
                        ${ui.iconButton('x', { tip: 'Close', size: 'sm', variant: 'inset', action: 'project-find-close' })}
                    </div>`);
                finder.el = $('[data-p-find]');
                finder.input = finder.el.querySelector('input');
                ui.icons(finder.el);
                finder.input.addEventListener('input', () => finder.soon(true));
                finder.input.addEventListener('keydown', (e) => {
                    if (e.key === 'Escape') {
                        e.preventDefault();
                        finder.close();
                    } else if (e.key === 'Enter') {
                        e.preventDefault();
                        finder.step(e.shiftKey ? -1 : 1);
                    }
                });
            }
            finder.bind(t);
            finder.input.focus();
            finder.input.select();
        },

        bind(t) {
            finder.unbind();
            finder.target = t;
            finder.el.dataset.pane = S.pane;
            finder.input.placeholder = S.pane === 'chat' ? 'Find in chat' : 'Find in file';
            finder.watch = new MutationObserver((records) => {
                if (t.pdf() ? finder.pdf : t.relevant && !records.some((r) => t.relevant(r.target.nodeType === Node.ELEMENT_NODE ? r.target : r.target.parentElement))) return;
                finder.soon(false);
            });
            finder.watch.observe(t.watch, { childList: true, subtree: true, characterData: true });
            finder.run(true);
        },

        unbind() {
            finder.watch?.disconnect();
            finder.watch = null;
            finder.pdf = false;
            finder.unpdf();
            finder.ranges = [];
            finder.at = -1;
            CSS.highlights?.delete('find');
            CSS.highlights?.delete('find-current');
        },

        unpdf() {
            if (!reader.onFind) return;
            reader.onFind = null;
            reader.findClose();
        },

        retarget() {
            if (!finder.el) return;
            const t = finder.searchable() && finder.targetOf();
            if (t) finder.bind(t);
            else finder.close();
        },

        soon(jump) {
            finder.jump ||= jump;
            if (finder.frame) return;
            finder.frame = requestAnimationFrame(() => {
                finder.frame = 0;
                const j = finder.jump;
                finder.jump = false;
                if (finder.el) finder.run(j);
            });
        },

        count(text) {
            finder.el.querySelector('[data-p-find-count]').textContent = text;
        },

        run(jump) {
            const t = finder.target;
            const q = finder.input.value;
            finder.pdf = t.pdf();
            if (finder.pdf) {
                finder.ranges = [];
                finder.paint();
                finder.count('');
                reader.onFind = ({ current, total }, state) => finder.el && finder.count(total ? `${current}/${total}` : state === 1 && finder.input.value ? 'No results' : '');
                if (q) reader.find(q);
                else reader.findClose();
                return;
            }
            finder.unpdf();
            const sc = t.scroller();
            const from = finder.ranges[finder.at]?.getBoundingClientRect().top ?? sc?.getBoundingClientRect().top ?? 0;
            const ranges = [];
            const needle = q.toLowerCase();
            if (needle) {
                for (const root of t.roots()) {
                    const nodes = [];
                    let text = '';
                    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
                    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
                        if (!n.data) continue;
                        nodes.push([n, text.length]);
                        text += n.data;
                    }
                    const low = text.toLowerCase();
                    const hay = low.length === text.length ? low : text;
                    let k = 0;
                    for (let i = hay.indexOf(needle); i >= 0 && ranges.length < FIND_MAX; i = hay.indexOf(needle, i + needle.length)) {
                        while (k + 1 < nodes.length && nodes[k + 1][1] <= i) k++;
                        let j = k;
                        while (j + 1 < nodes.length && nodes[j + 1][1] < i + needle.length) j++;
                        const r = new Range();
                        r.setStart(nodes[k][0], i - nodes[k][1]);
                        r.setEnd(nodes[j][0], i + needle.length - nodes[j][1]);
                        ranges.push(r);
                    }
                    if (ranges.length >= FIND_MAX) break;
                }
            }
            finder.ranges = ranges;
            if (jump || finder.at < 0) finder.at = ranges.length ? finder.nearest(from) : -1;
            else finder.at = Math.min(finder.at, ranges.length - 1);
            finder.paint();
            if (jump) finder.bring();
        },

        nearest(from) {
            const r = finder.ranges;
            let lo = 0;
            let hi = r.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (r[mid].getBoundingClientRect().top < from - 1) lo = mid + 1;
                else hi = mid;
            }
            return lo < r.length ? lo : 0;
        },

        step(d) {
            const t = finder.target;
            if (!t) return;
            if (t.pdf()) {
                if (finder.input.value) reader.find(finder.input.value, true, d < 0);
                return;
            }
            const n = finder.ranges.length;
            if (!n) return;
            finder.at = (finder.at + d + n) % n;
            finder.paint();
            finder.bring();
        },

        paint() {
            const n = finder.ranges.length;
            if (window.Highlight) {
                const all = new Highlight();
                finder.ranges.forEach((r) => all.add(r));
                const cur = new Highlight();
                if (n) cur.add(finder.ranges[finder.at]);
                cur.priority = 1;
                CSS.highlights.set('find', all);
                CSS.highlights.set('find-current', cur);
            }
            if (!finder.target.pdf()) finder.count(finder.input.value ? (n ? `${finder.at + 1}/${n}${n >= FIND_MAX ? '+' : ''}` : 'No results') : '');
        },

        bring() {
            const r = finder.ranges[finder.at];
            const sc = finder.target.scroller();
            if (!r || !sc) return;
            const a = r.getBoundingClientRect();
            const b = sc.getBoundingClientRect();
            if (a.top < b.top + 56 || a.bottom > b.bottom - 16) sc.scrollTop += a.top - b.top - b.height / 3;
            if (a.left < b.left || a.right > b.right) sc.scrollLeft += a.left - b.left - b.width / 3;
        },

        close() {
            if (!finder.el) return;
            cancelAnimationFrame(finder.frame);
            finder.frame = 0;
            finder.jump = false;
            finder.unbind();
            finder.el.remove();
            finder.el = finder.input = finder.target = null;
            const back = finder.back;
            finder.back = null;
            if (back?.isConnected && document.activeElement === document.body) back.focus({ preventScroll: true });
        },
    };

    const onMedia = () => {
        if (tierOf() !== S.tier) {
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
        card.className = 'pointer-events-auto w-full rounded-2xl bg-mantle p-3 ring-1 ring-surface0 md:w-136 [animation:toast-in_.18s_ease-out]';
        ui.toastHost().prepend(card);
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
                setTimeout(() => ui.fade(card), 3500);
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
        const cur = S;
        const name = S.name;
        const job = uploadJob(files, folder);
        const release = hold(ui.cursor.progress);
        const send = (overwrite) => api.upload(name, folder, files, { overwrite, onProgress: job.progress });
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
        if (S === cur) openFile(folder ? `${folder}/${files[0].name}` : files[0].name);
    };

    const runBusy = async (key, label, fn, opts) => {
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

    const restart = () => {
        const p = project();
        return runBusy('restart', 'Restart', () => api.restart(p.name), { success: `Restarted ${p.name} with --continue` });
    };

    const setConnectors = async (on) => {
        const p = project();
        const yes = await ui.confirm({ title: `Turn Connectors ${on ? 'on' : 'off'}?`, icon: on ? 'cable' : 'unplug', message: 'The session restarts with --continue to pick up the change.', confirmLabel: 'Restart now' });
        if (!yes) return;
        runBusy('connectors', 'Connectors', () => api.setConnectors(p.name, on), { success: `Connectors ${on ? 'on' : 'off'}, restarted ${p.name} with --continue` });
    };

    const offerRestart = async (what) => {
        const p = project();
        if (!p?.active) return;
        const yes = await ui.confirm({ title: 'Restart to apply?', icon: 'rotate-cw', message: `${what} The running session only picks this up after a restart, which continues the same conversation.`, confirmLabel: 'Restart now' });
        if (yes) restart();
    };


    const clearInvalid = (m) => m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });

    const openNewFile = () => {
        const dirs = [...S.index.values()].filter((n) => n.type === 'dir').map((n) => ({ value: n.path, label: n.path ? `${n.path}/` : '/ (project root)', icon: n.path ? 'folder' : 'folder-git-2' }));
        const m = ui.modal.open({
            title: 'New file',
            icon: 'file-plus',
            subtitle: ui.esc(S.name),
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
            if (!name) return ui.invalid(nameInput, 'Enter a file name');
            if (name.includes('/')) return ui.invalid(nameInput, 'Pick the folder above; the name cannot contain a slash');
            const path = folder ? `${folder}/${name}` : name;
            if (onDisk(path)) return ui.invalid(nameInput, `${path} already exists`);
            m.close();
            const cur = S;
            const r = await app.act('Create file', () => api.createFile(S.name, path, content), { success: `Created ${path}` });
            if (r.ok && S === cur) openFile(path);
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
        const name = S.name;
        let status;
        try {
            status = await api.presetStatus(name);
        } catch (err) {
            ui.toast(`Apply presets failed: ${err.message}`, { tone: 'red', icon: 'circle-alert' });
            return;
        }
        if (S?.name !== name) return;
        const presets = store.state.presets;
        const order = [];
        const code = (t) => `<span class="font-mono text-text">${ui.esc(t)}</span>`;
        const presetRow = (x) => ui.checkbox({ name: `preset:${x.name}`, label: x.name, hint: x.description, numbered: true, mono: true, attrs: `data-preset="${ui.esc(x.name)}"` });
        const exclude = !status.git
            ? ['folder-x', 'Not a git repository, so there is no exclude file']
            : status.excluded ? ['eye-off', `The claudex block is in ${code('.git/info/exclude')}`] : ['eye', `No claudex block in ${code('.git/info/exclude')}`];
        const existing = status.existing;
        const m = ui.modal.open({
            title: 'Apply presets',
            icon: 'layers',
            subtitle: ui.esc(name),
            body: `<div class="flex flex-col gap-5 pt-1">
                <section class="flex flex-col gap-2">
                    <h3 class="${ui.cls.label} px-1">In the folder</h3>
                    ${existing.length
                        ? `<ul class="${ui.cls.well} flex flex-col gap-1 px-4 py-3 font-mono text-xs text-subtext1">${existing.map((e) => `<li class="flex min-w-0 items-center gap-1.5 wrap-anywhere">${ui.esc(e.path)}${e.target ? `<i data-icon="arrow-right" class="size-3 shrink-0 text-overlay0"></i><span class="text-overlay1">${ui.esc(e.target)}</span>` : ''}</li>`).join('')}</ul>`
                        : `<p class="px-1 text-sm text-overlay1">None of the paths presets write exist yet.</p>`}
                    <p class="flex items-center gap-2 px-1 text-sm text-subtext0"><i data-icon="${exclude[0]}" class="size-4 shrink-0 text-overlay1"></i><span class="min-w-0">${exclude[1]}</span></p>
                    ${existing.length ? ui.choices({ name: 'apply-existing', value: 'preserve', columns: 2, options: [
                        { value: 'preserve', label: 'Preserve', icon: 'archive', hint: 'Zip them into .agents/old-ai-files-<time>.zip' },
                        { value: 'discard', label: 'Discard', icon: 'trash-2', hint: 'Delete them' },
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
            m.close();
            const r = await runBusy('presets', 'Apply presets', () => api.applyPresets(name, picked, choice));
            if (!r.ok) return;
            const { renamed, archive } = r.result;
            const parts = [`Applied ${picked.join(', ')}`];
            if (archive) parts.push(`old files in ${archive}`);
            if (renamed.length) parts.push(`renamed ${renamed.map((x) => `${x.skill} from ${x.preset} to ${x.as}`).join(', ')}`);
            ui.toast(parts.join('; '), { tone: 'green', icon: 'circle-check', timeout: renamed.length || archive ? 9000 : 3500 });
            offerRestart('The instruction files, skills, and .mcp.json changed.');
        });
    };

    const clean = async () => {
        const code = (t) => `<span class="font-mono text-text">${t}</span>`;
        const yes = await ui.confirm({
            title: `Clean ${S.name}?`,
            icon: 'brush-cleaning',
            danger: true,
            confirmLabel: 'Clean',
            message: `Deletes ${['AGENTS.md', 'CLAUDE.md', '.agents/skills/', '.claude/skills/', '.mcp.json'].map(code).join(', ')}, and the claudex block in ${code('.git/info/exclude')}.`,
        });
        if (yes) runBusy('clean', 'Clean', () => api.clean(S.name), { success: `Cleaned ${S.name}` });
    };

    ui.on('project-back', () => app.go('#/'));
    ui.on('project-continue', () => views.newSession.open({ name: S.name, continue: true }));
    ui.on('project-new', () => views.newSession.open({ name: S.name }));
    ui.on('project-copy-session', (b) => ui.menu(b, [
        { icon: 'tags', label: 'Copy with tags', hint: 'Each message starts with [user] or [agent]', onSelect: () => views.chat.copySession(S.name, true) },
        { icon: 'clipboard-copy', label: 'Copy without tags', hint: 'Messages separated by blank lines', onSelect: () => views.chat.copySession(S.name, false) },
    ]));
    ui.on('project-shell', () => views.shell.open(S.name));
    ui.on('project-connectors', () => setConnectors(!project().connectors));
    ui.on('project-restart', restart);
    ui.on('project-stop', async () => {
        const p = project();
        const message = `Stops the ${p.agent === 'antigravity' ? 'agy' : 'claude'} process, its turn, and its background tasks. The conversation stays on disk, so Continue picks it up later.`;
        const yes = await ui.confirm({ title: `Stop ${p.name}?`, icon: 'square', danger: true, confirmLabel: 'Stop session', message });
        if (!yes) return;
        const r = await runBusy('stop', 'Stop', () => api.stop(p.name), { success: `Stopped ${p.name}` });
        if (r.ok) app.go('#/');
    });
    ui.on('project-presets', openPresets);
    ui.on('project-schedule', () => {
        const task = views.chat.schedule(S.name);
        if (!task || task.paused) return views.schedule.open(S.name, task);
        if (S.tier !== 'mobile' && S.panels.details.collapsed) ui.actions['project-toggle-details']();
    });
    ui.on('project-clean', clean);
    ui.on('project-toggle-tree', () => {
        if (S.tier === 'mobile') return setDrawer(!S.drawer);
        S.panels.tree.toggle();
        $(S.panels.tree.collapsed ? '[data-p-rail="left"] button' : '[data-p-tree] header button')?.focus({ preventScroll: true });
    });
    ui.on('project-drawer-close', () => setDrawer(false));
    ui.on('project-toggle-details', () => {
        if (S.tier === 'mobile') {
            const p = project();
            S.sheet = ui.modal.open({ title: p.name, icon: 'info', body: '<div data-p-sheet class="flex flex-col gap-6 pb-2"></div>', onClose: () => { if (S) S.sheet = null; } });
            renderSession();
            return;
        }
        S.panels.details.toggle();
        $(S.panels.details.collapsed ? '[data-p-rail="right"] button' : '[data-p-details] [data-action="project-toggle-details"]')?.focus({ preventScroll: true });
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
        doc.scrollTo({ top: doc.scrollTop + h.getBoundingClientRect().top - doc.getBoundingClientRect().top - 24, behavior: 'smooth' });
    };
    ui.on('project-outline', (el) => goHeading(S.headings[Number(el.dataset.index)]));
    ui.on('project-contents', (b) => ui.menu(b, S.headings.map((h) => ({ icon: h.tagName === 'H3' ? 'corner-down-right' : 'hash', label: h.textContent, onSelect: () => goHeading(h) }))));
    ui.on('project-wrap', (b) => wrapLines.toggle(b));
    ui.on('project-copy-file', (b) => S.file?.content !== undefined && ui.copy(S.file.content, b));
    ui.on('project-reload-file', () => openFile(S.selected));
    ui.on('project-find', () => S.index && openFind());
    ui.on('project-new-file', () => S.index && openNewFile());
    ui.on('project-upload', () => $('[data-p-file-input]').click());
    ui.on('project-find-prev', () => finder.step(-1));
    ui.on('project-find-next', () => finder.step(1));
    ui.on('project-find-close', () => finder.close());
    ui.on('project-image-close', () => viewer.current?.close());
    ui.on('project-view-open', () => openViewer());

    const mqs = [matchMedia('(max-width: 767px)'), matchMedia('(min-width: 1920px)')];

    const reuse = (prev, name) => {
        finder.close();
        S = fresh(prev.el, name);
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
        list.scrollTop = 0;
        $('[data-p-pane="file"]').outerHTML = filePaneHtml();
        $('[data-p-pane="chat"]').hidden = false;
        fill();
    };

    views.project = {
        find: () => S && finder.open(),

        compose() {
            if (!S) return;
            if (S.pane !== 'chat') showPane('chat');
            views.chat.focus();
        },

        mount(el, params) {
            const prev = shelved;
            shelved = null;
            poll = setInterval(() => {
                if (document.visibilityState !== 'visible' || treeHidden()) return;
                loadGit(true);
            }, 60000);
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
            try {
                const f = await api.file(S.name, S.selected);
                if (S !== cur || S.selected !== f.path) return;
                if (f.content !== S.file?.content || f.target !== S.file?.target || f.size !== S.file?.size || S.file?.error) {
                    S.file = f;
                    renderViewer(false);
                }
            } catch {}
        },

        unmount() {
            finder.close();
            remember();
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
            views.chat.unmount();
            S.sheet?.close();
            shelved = $('[data-project]') ? { el: S.el, tier: S.tier, panels: S.panels, mode: S.mode } : null;
            S = null;
        },
    };
})();
