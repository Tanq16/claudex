const views = {};
const CONCEALED = ['pointer-events-none', '[content-visibility:hidden]', '[&_*]:[animation-play-state:paused]!'];

const store = {
    state: null,
};

const projects = {
    find: (id) => store.state?.projects.find((p) => p.id === id),
    name: (id) => id.slice(id.indexOf('~') + 1),
    root: (p) => store.state.roots.find((r) => r.id === p.root).path,
    link: (id) => `#/project/${encodeURIComponent(id)}`,
    label(p, among) {
        const same = among.filter((x) => x !== p && x.name === p.name).map(projects.root);
        if (!same.length) return p.name;
        const path = projects.root(p);
        const folder = (x) => x.split('/').pop();
        return `${p.name} (${same.some((x) => folder(x) === folder(path)) ? path : folder(path)})`;
    },
};

const app = {
    current: null,
    params: [],
    me: null,
    next: '',
    shelf: null,
    stripKey: '',
    lastProject: '',

    async start() {
        ui.initDelegation();
        ui.initSliders();
        ui.initSeek();
        ui.tooltip.init();
        ui.initScrollObserver();
        ui.cursor.init();
        ui.caret.init();
        shortcuts.init();
        const files = (e) => e.dataTransfer?.types.includes('Files');
        window.addEventListener('dragenter', (e) => {
            if (files(e)) ui.cursor.show(false);
        });
        window.addEventListener('dragover', (e) => {
            if (!files(e) || e.defaultPrevented) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'none';
        });
        window.addEventListener('drop', (e) => {
            if (files(e)) e.preventDefault();
        });
        // WebKit ignores overscroll-behavior for history swipes (webkit.org/b/240183) and starts one only from a wheel event the page leaves unhandled.
        if ('GestureEvent' in window) document.addEventListener('wheel', (e) => {
            if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
            for (let n = e.target; n instanceof Element; n = n.parentElement) {
                const room = e.deltaX < 0 ? n.scrollLeft > 0 : n.scrollWidth - n.clientWidth - n.scrollLeft > 1;
                if (room && /auto|scroll/.test(getComputedStyle(n).overflowX)) return;
            }
            e.preventDefault();
        }, { passive: false });
        app.renderNav();
        new ResizeObserver(app.fitSessions).observe(document.getElementById('nav-sessions').parentElement);
        document.fonts.ready.then(app.fitSessions);
        let held = false;
        const dropCaret = () => {
            const picked = getSelection();
            // While a page is hidden or inert, Chromium searches all of it for a visible caret position on every frame that changes anything.
            if (!held && (app.shelf || ui.modal.stack.length) && picked.type === 'Caret' && !document.activeElement.matches(TEXT_FIELD)) picked.removeAllRanges();
        };
        document.addEventListener('selectionchange', dropCaret);
        document.addEventListener('pointerdown', () => { held = true; }, true);
        for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => {
            held = false;
            dropCaret();
        }, true);
        window.addEventListener('hashchange', () => app.route());
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'visible') return;
            if (app.current !== 'dashboard') app.refresh();
            if (app.me) dictation.load();
        });
        window.addEventListener('pageshow', (e) => {
            if (e.persisted && app.current !== 'dashboard') app.refresh();
        });
        try {
            await app.signedIn();
        } catch (err) {
            if (err.status !== 401) ui.toast(err.message, { kind: 'error' });
        }
    },

    async signedIn() {
        app.me = await api.auth.me();
        live.start();
        dictation.load();
        if (location.pathname === views.mcp.CALLBACK) {
            await views.mcp.finish(location.href);
            history.replaceState(null, '', '/#/settings/mcp');
            app.next = '';
        }
        const target = app.next || location.hash;
        app.next = '';
        if (/^#\/(project|settings|terminal)\b/.test(target)) await app.refresh();
        app.go(/^#\/(setup|login|code)\b/.test(target) ? '#/' : target);
    },

    async signedOut({ remember = true } = {}) {
        app.me = null;
        live.stop();
        if (app.current === 'auth') return;
        app.next = remember ? location.hash : '';
        for (const m of [...ui.modal.stack]) m.close();
        let pending = false;
        try {
            ({ pending } = await api.auth.setupStatus());
        } catch {}
        app.go(pending ? '#/setup' : '#/login');
    },

    async load(branches) {
        store.state = await api.state(branches);
        app.renderNav();
        document.dispatchEvent(new CustomEvent('store-change'));
    },

    async refresh() {
        if (!app.me) return;
        try {
            await app.load();
        } catch (err) {
            ui.toast(err.message, { kind: 'error' });
        }
        views[app.current]?.update?.();
    },

    async act(label, fn, { success, refresh = true, fail } = {}) {
        try {
            const result = await fn();
            if (success) ui.toast(typeof success === 'function' ? success(result) : success, { kind: 'success' });
            if (refresh) await app.refresh();
            return { ok: true, result };
        } catch (err) {
            if (fail) fail(err);
            else ui.toast(`${label} failed: ${err.message}`, { kind: 'error' });
            if (refresh) await app.refresh();
            return { ok: false, error: err };
        }
    },

    route() {
        const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
        const gate = ['setup', 'login', 'code'].includes(parts[0]);
        if (!app.me && !gate) return app.signedOut();
        if (app.me && gate) return app.go('#/');
        const name = gate ? 'auth' : { project: 'project', settings: 'settings', terminal: 'terminal' }[parts[0]] || 'dashboard';
        document.querySelector('body > header').hidden = gate;
        ui.popover.close();
        ui.tooltip.hide();
        viewer.current?.close();
        if (name === 'project') app.lastProject = parts[1];
        if (name === app.current && views[name].swap) {
            app.params = parts.slice(1);
            views[name].swap(app.params);
            app.renderNav();
            return;
        }
        views[app.current]?.unmount?.();
        const leaving = app.current;
        app.current = name;
        app.params = gate ? parts : parts.slice(1);
        const old = document.getElementById('view');
        let el = old.cloneNode(false);
        el.inert = false;
        if (name === 'project' && app.shelf) {
            el = app.shelf;
            app.shelf = null;
            el.id = 'view';
            el.classList.remove(...CONCEALED);
            el.removeAttribute('style');
            old.remove();
        } else if (leaving === 'project' && !gate) {
            const r = old.getBoundingClientRect();
            old.after(el);
            old.removeAttribute('id');
            old.classList.add(...CONCEALED);
            Object.assign(old.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
            app.shelf = old;
            getSelection().removeAllRanges();
        } else {
            old.replaceWith(el);
            if (gate) {
                app.shelf?.remove();
                app.shelf = null;
            }
        }
        views[name].mount(el, app.params);
        app.renderNav();
        ui.icons(el);
        ui.modal.shield();
    },

    go(hash) {
        if (location.hash === hash) app.route();
        else location.hash = hash;
    },

    renderNav() {
        const links = [
            { name: 'dashboard', hash: '#/', icon: 'layout-dashboard', label: 'Dashboard' },
            { name: 'terminal', hash: '#/terminal', icon: 'square-terminal', label: 'Terminal' },
            { name: 'settings', hash: '#/settings', icon: 'settings-2', label: 'Settings' },
        ];
        const navLinks = document.getElementById('nav-links');
        ui.redraw(navLinks, links.map((l) => {
            const on = app.current === l.name;
            return `<a href="${l.hash}" draggable="false" class="flex h-9 items-center gap-2 rounded-full px-4 text-sm whitespace-nowrap transition-colors max-sm:px-3 ${ui.cls.focus} ${on ? 'bg-control text-strong' : 'text-hint hover:text-strong'}" ${on ? 'aria-current="page"' : `data-tip="${l.label}" data-tip-collapse data-tip-side="bottom"`}>
                <i data-icon="${l.icon}" class="size-4 ${on ? 'text-lead' : ''}"></i><span data-label class="${on ? 'max-sm:hidden' : 'max-xl:hidden'}">${l.label}</span></a>`;
        }).join(''));
        app.renderSessions();
        ui.cursor.resolveAt();
    },

    strip() {
        return (store.state?.projects ?? []).filter((p) => p.active && !live.summary[p.id]?.scheduled).sort((a, b) => b.lastActive - a.lastActive);
    },

    lastChat: () => projects.find(app.lastProject) ?? app.strip()[0],

    renderSessions() {
        const here = app.current === 'project' ? app.params[0] : null;
        const recent = app.strip();
        app.stripKey = recent.map((p) => p.id).join('\n');
        ui.redraw(document.getElementById('nav-sessions'), recent.map((p, rank) => ({ p, rank, label: projects.label(p, recent) })).sort((a, b) => a.label.localeCompare(b.label)).map(({ p, rank, label }) => {
            const on = p.id === here;
            return `<span aria-hidden="true" class="h-4 w-px shrink-0 bg-line"></span><a href="${ui.esc(projects.link(p.id))}" draggable="false" data-rank="${rank}" data-tip="${ui.esc(label)}" data-tip-truncate class="max-w-48 shrink-0 truncate rounded-md px-3 text-sm leading-9 transition-colors ${ui.cls.focus} ${on ? 'text-strong' : 'text-hint hover:text-strong'}" ${on ? 'aria-current="page"' : ''}>${ui.esc(label)}</a>`;
        }).join(''));
        app.fitSessions();
    },

    fitSessions() {
        const nav = document.getElementById('nav-sessions');
        const tabs = [...nav.querySelectorAll('a')];
        for (const n of nav.children) n.hidden = false;
        let room = nav.parentElement.clientWidth;
        const ranked = tabs.map((a) => ({ a, width: a.getBoundingClientRect().width + 1 })).sort((x, y) => x.a.dataset.rank - y.a.dataset.rank);
        const cut = ranked.findIndex(({ width }) => (room -= width) < 0);
        const shown = new Set(ranked.slice(0, cut < 0 ? ranked.length : cut).map(({ a }) => a));
        const first = tabs.find((a) => shown.has(a));
        for (const a of tabs) {
            a.hidden = !shown.has(a);
            a.previousElementSibling.hidden = a.hidden || a === first;
        }
    },
};

ui.on('app-home', () => {
    if (app.current === 'dashboard') views.dashboard.load();
    else app.go('#/');
});
ui.on('new-session', () => views.newSession.open());
document.addEventListener('live-summary', () => {
    if (app.strip().map((p) => p.id).join('\n') !== app.stripKey) app.renderSessions();
});
const column = {
    confined: localStorage.getItem('claudex.column') === 'confined',
    cls: () => (column.confined ? 'max-w-4xl' : 'max-w-full'),
    toggle() {
        column.confined = !column.confined;
        try { localStorage.setItem('claudex.column', column.confined ? 'confined' : 'full'); } catch {}
        document.querySelectorAll('[data-column]').forEach((n) => {
            n.classList.toggle('max-w-4xl', column.confined);
            n.classList.toggle('max-w-full', !column.confined);
        });
        document.querySelectorAll('[data-action="column-toggle"]').forEach((b) => b.setAttribute('aria-pressed', String(column.confined)));
    },
};
ui.on('column-toggle', () => column.toggle());

const viewer = {
    current: null,

    divider: '<span class="mx-1 h-5 w-px bg-line"></span>',

    bar: (title, tools = '', close = 'viewer-close') => `<div class="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center gap-2 p-3 *:pointer-events-auto">
        <span class="flex h-10 min-w-0 items-center rounded-full bg-control px-4 max-sm:hidden"><span data-tip="${ui.esc(title)}" data-tip-truncate class="truncate text-sm text-strong">${ui.esc(title)}</span></span>
        ${tools ? `<span class="ml-auto flex h-10 shrink-0 items-center gap-0.5 rounded-full bg-control p-1">${tools}</span>` : '<span class="ml-auto"></span>'}
        ${ui.iconButton('x', { tip: 'Close', variant: 'secondary', action: close })}
    </div>`,

    open(html, { ground = 'bg-well', cls = '', onClose } = {}) {
        viewer.current?.close();
        const el = document.createElement('section');
        el.className = `fixed inset-0 z-50 ${ground} ${cls}`;
        el.innerHTML = html;
        ui.layer().appendChild(el);
        ui.icons(el);
        return viewer.enter(el, () => el.remove(), onClose);
    },

    enter(el, leave, onClose) {
        const entry = {
            el,
            dismissible: true,
            close() {
                if (viewer.current !== entry) return;
                viewer.current = null;
                ui.tooltip.hide();
                leave();
                ui.modal.drop(entry, onClose);
            },
        };
        ui.modal.push(entry);
        viewer.current = entry;
        return entry;
    },

    expand(el, onClose) {
        viewer.current?.close();
        el.dataset.full = '';
        return viewer.enter(el, () => { delete el.dataset.full; }, onClose);
    },

    image(src, title, close, ground = 'dark bg-ground') {
        return viewer.open(`<img src="${ui.esc(src)}" alt="${ui.esc(title)}" class="max-h-full max-w-full object-contain">${viewer.bar(title, '', close)}`, { ground, cls: 'flex items-center justify-center' });
    },
};

const PDFJS = '/static/js/pdfjs';

const readerTools = (full) => {
    const tool = (icon, tip, action) => ui.iconButton(icon, { tip, size: 'sm', variant: full ? 'inset' : 'ghost', action });
    const divider = full ? viewer.divider : '';
    return `<input name="reader-page" data-reader-page inputmode="numeric" autocomplete="off" aria-label="Page number" class="h-8 w-12 rounded-full ${full ? 'bg-raised' : 'bg-control'} text-center text-sm text-strong tabular-nums outline-none transition-shadow focus:ring-2 focus:ring-focus pointer-coarse:text-[16px]">
        <span data-reader-count class="px-1.5 text-xs whitespace-nowrap tabular-nums text-hint">/ 0</span>${divider}
        <span class="flex items-center gap-0.5 ${full ? '' : 'max-sm:hidden'}">${tool('zoom-out', 'Zoom out', 'reader-zoom-out')}${tool('move-horizontal', 'Fit to width', 'reader-fit')}${tool('zoom-in', 'Zoom in', 'reader-zoom-in')}</span>${divider}
        ${tool('external-link', "Open in the browser's viewer", 'reader-open')}`;
};

const readerBody = (pad) => `
    <div data-reader-container data-scroll tabindex="-1" class="absolute inset-0 overflow-auto overscroll-contain outline-none"><div class="pdfViewer ${pad}"></div></div>
    <div data-reader-loading class="pointer-events-none absolute inset-0 grid place-items-center text-hint">${ui.spinner('size-6')}</div>`;

const reader = {
    modules: null,
    view: null,
    task: null,
    seq: 0,
    pinch: 1,
    abort: null,
    observer: null,
    host: null,
    full: false,

    load() {
        reader.modules ||= (async () => {
            const css = ui.load(`${PDFJS}/web/pdf_viewer.css`);
            const lib = await import(`${PDFJS}/build/pdf.min.mjs`);
            lib.GlobalWorkerOptions.workerSrc = `${PDFJS}/build/pdf.worker.min.mjs`;
            const viewer = await import(`${PDFJS}/web/pdf_viewer.mjs`);
            await css;
            return { lib, viewer };
        })().catch((err) => {
            reader.modules = null;
            throw err;
        });
        return reader.modules;
    },

    async open(root, src, title, start = 1) {
        reader.close();
        const seq = reader.seq;
        reader.host = { root, src, title };
        const container = root.querySelector('[data-reader-container]');
        const loading = root.querySelector('[data-reader-loading]');
        const page = root.querySelector('[data-reader-page]');
        reader.abort = new AbortController();
        const { signal } = reader.abort;
        loading.innerHTML = ui.spinner('size-6');
        ui.icons(loading);
        loading.hidden = false;
        try {
            const { lib, viewer } = await reader.load();
            if (seq !== reader.seq) return;
            const eventBus = new viewer.EventBus();
            const linkService = new viewer.PDFLinkService({ eventBus, externalLinkTarget: viewer.LinkTarget.BLANK, externalLinkRel: 'noopener noreferrer' });
            const pdfViewer = new viewer.PDFViewer({ container, viewer: container.firstElementChild, eventBus, linkService, removePageBorders: true, annotationEditorMode: lib.AnnotationEditorType.DISABLE });
            linkService.setViewer(pdfViewer);
            eventBus.on('pagesinit', () => {
                pdfViewer.currentScaleValue = ui.media.mobile() ? 'page-width' : 'auto';
                container.scrollTop = 0;
                if (start > 1) pdfViewer.currentPageNumber = start;
                loading.hidden = true;
            });
            eventBus.on('pagechanging', ({ pageNumber }) => { if (document.activeElement !== page) page.value = String(pageNumber); });
            eventBus.on('scalechanging', ({ presetValue }) => reader.renderFit(root, presetValue));
            new lib.TouchManager({
                container,
                isPinchingDisabled: () => !pdfViewer.pdfDocument,
                onPinching: (origin, prev, dist) => {
                    reader.pinch *= dist / prev;
                    const scale = pdfViewer.currentScale;
                    if (Math.round(scale * reader.pinch * 100) === Math.round(scale * 100)) return;
                    pdfViewer.updateScale({ scaleFactor: reader.pinch, origin, drawingDelay: 400 });
                    reader.pinch = 1;
                },
                onPinchEnd: () => { reader.pinch = 1; },
                signal,
            });
            reader.observer = new ResizeObserver(() => {
                const v = reader.view;
                if (v === pdfViewer && v.pdfDocument && container.checkVisibility() && ['auto', 'page-width', 'page-fit'].includes(v.currentScaleValue)) {
                    // PDF.js does not refit on resize; assigning the same preset recomputes it for the new width.
                    v.currentScaleValue = v.currentScaleValue;
                }
            });
            reader.observer.observe(container);
            reader.view = pdfViewer;
            reader.task = lib.getDocument({ url: src, wasmUrl: `${PDFJS}/wasm/` });
            const doc = await reader.task.promise;
            if (seq !== reader.seq) return;
            pdfViewer.setDocument(doc);
            linkService.setDocument(doc);
            root.querySelector('[data-reader-count]').textContent = `/ ${doc.numPages}`;
            page.value = '1';
        } catch (err) {
            if (seq !== reader.seq) return;
            loading.innerHTML = ui.empty({ icon: 'file-x', title: `Could not open ${title}`, hint: ui.esc(err.message) });
            ui.icons(loading);
        }

        page.addEventListener('focus', () => page.select(), { signal });
        page.addEventListener('keydown', (e) => { if (e.key === 'Enter') page.blur(); }, { signal });
        page.addEventListener('change', () => {
            const v = reader.view;
            if (!v?.pdfDocument) return;
            const n = Math.round(Number(page.value));
            if (n >= 1 && n <= v.pagesCount) v.currentPageNumber = n;
            page.value = String(v.currentPageNumber);
        }, { signal });
    },

    openFull(src, title) {
        const back = reader.host && { ...reader.host, page: reader.view?.currentPageNumber || 1 };
        reader.full = true;
        const v = viewer.open(`${readerBody('pt-16 pb-3')}${viewer.bar(title, readerTools(true), 'reader-close')}`, {
            onClose: () => {
                const page = reader.view?.currentPageNumber || 1;
                reader.full = false;
                reader.close();
                const inline = back?.root.isConnected && back.root.querySelector('[data-reader-container]');
                if (inline?.checkVisibility()) reader.open(back.root, back.src, back.title, back.src === src ? page : back.page);
            },
        });
        reader.open(v.el, src, title, back?.src === src ? back.page : 1);
    },

    renderFit(root, preset) {
        const b = root.querySelector('[data-action="reader-fit"]');
        const width = preset === 'page-width';
        b.innerHTML = `<i data-icon="${width ? 'move-vertical' : 'move-horizontal'}" class="size-4"></i>`;
        b.dataset.tip = width ? 'Fit page' : 'Fit to width';
        b.setAttribute('aria-label', b.dataset.tip);
        ui.icons(b);
    },

    close() {
        reader.seq++;
        reader.abort?.abort();
        reader.abort = null;
        reader.observer?.disconnect();
        reader.observer = null;
        reader.view?.setDocument(null);
        reader.view = null;
        reader.task?.destroy();
        reader.task = null;
        reader.host = null;
    },
};
ui.on('reader-zoom-in', () => reader.view?.increaseScale());
ui.on('reader-zoom-out', () => reader.view?.decreaseScale());
ui.on('reader-fit', () => {
    if (reader.view) reader.view.currentScaleValue = reader.view.currentScaleValue === 'page-width' ? 'page-fit' : 'page-width';
});
ui.on('reader-open', () => reader.host && window.open(reader.host.src, '_blank', 'noopener'));
ui.on('reader-close', () => viewer.current?.close());

const shortcuts = {
    list: [
        { keys: ['/'], label: 'Focus the composer', match: (e) => e.code === 'Slash' && !e.shiftKey && !e.altKey, run: () => views.project.compose() },
        { keys: ['alt', 'F'], label: 'Find a file or folder', typing: true, match: (e) => e.code === 'KeyF' && e.altKey && !e.shiftKey, run: () => ui.actions['project-find']() },
        { keys: ['alt', 'C'], label: 'Switch between chat and preview', typing: true, match: (e) => e.code === 'KeyC' && e.altKey && !e.shiftKey, run: () => views.project.togglePane() },
        { keys: ['alt', '/'], label: 'Start or stop dictating', typing: true, when: () => dictation.enabled(), match: (e) => e.code === 'Slash' && e.altKey && !e.shiftKey, run: () => views.chat.footer()?.querySelector('[data-action="dictation-toggle"]:not([disabled])')?.click() },
        { keys: ['alt', 'L'], label: 'Open prompts and playbooks', typing: true, match: (e) => e.code === 'KeyL' && e.altKey && !e.shiftKey, run: () => views.project.snippets() },
        { keys: ['alt', 'T'], label: 'Open the terminal', typing: true, match: (e) => e.code === 'KeyT' && e.altKey && !e.shiftKey, run: () => app.go('#/terminal') },
        { keys: ['alt', 'C'], label: 'Switch to chat from terminal', page: 'terminal', typing: true, when: () => app.lastChat(), match: (e) => e.code === 'KeyC' && e.altKey && !e.shiftKey, run: () => app.go(projects.link(app.lastChat().id)) },
        { keys: ['?'], label: 'Show keyboard shortcuts', match: (e) => e.code === 'Slash' && e.shiftKey && !e.altKey, run: () => shortcuts.open() },
    ],
    alt: /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌥' : 'Alt',

    active: () => shortcuts.list.filter((s) => !s.when || s.when()),

    open() {
        const rows = shortcuts.active().map((s) => `<li class="flex h-10 items-center justify-between gap-4 px-1 text-sm text-body"><span>${ui.esc(s.label)}</span><span class="flex shrink-0 gap-1">${ui.kbd(s.keys.map((k) => (k === 'alt' ? shortcuts.alt : k)))}</span></li>`).join('');
        ui.modal.open({ title: 'Keyboard shortcuts', icon: 'command', size: 'sm', body: `<ul class="flex flex-col pb-2">${rows}</ul>` });
    },

    find(e) {
        if (e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || !app.me) return;
        if (ui.modal.stack.length || ui.popover.current || viewer.current) return;
        return shortcuts.list.find((s) => (s.page ?? 'project') === app.current && s.match(e) && (s.typing || !e.target.matches?.(TEXT_FIELD)) && (!s.when || s.when()));
    },

    init() {
        document.addEventListener('keydown', (e) => {
            const s = shortcuts.find(e);
            if (!s) return;
            e.preventDefault();
            s.run();
        });
    },
};
ui.on('app-shortcuts', () => shortcuts.open());

const fmt = {
    tokens(n) {
        if (n < 1000) return String(n);
        if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0).replace(/\.0$/, '')}k`;
        return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
    },
    dur(ms) {
        const s = Math.max(0, Math.round(ms / 1000));
        if (s < 60) return `${s}s`;
        if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
        return `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, '0')}m`;
    },
    ms(ms) {
        return ms < 1000 ? `${Math.round(ms)}ms` : fmt.dur(ms);
    },
    time(epochSec) {
        return new Date(epochSec * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    },
    day(epochSec) {
        return new Date(epochSec * 1000).toLocaleDateString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    },
    when(ms) {
        const d = new Date(ms);
        const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        return d.toDateString() === new Date().toDateString() ? `at ${time}` : `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
    },
    plural(n, word) {
        return `${n} ${word}${n === 1 ? '' : 's'}`;
    },
    holds: (p) => [p.skills && fmt.plural(p.skills, 'skill'), p.rules && 'rules'].filter(Boolean).join(' + ') || 'Empty',
};

ICONS.antigravity = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 180 180"><path fill="currentColor" d="M144.248 149.062C151.748 154.688 162.998 150.938 152.685 140.625C121.748 110.625 128.31 28.125 89.8727 28.125C51.4352 28.125 57.9977 110.625 27.0602 140.625C15.8102 151.875 27.9977 154.688 35.4977 149.062C64.5602 129.375 62.6852 94.6875 89.8727 94.6875C117.06 94.6875 115.185 129.375 144.248 149.062Z"/></svg>';

const agent = {
    agy: (p) => p.agent === 'antigravity',
    multi: () => (store.state?.accounts.length ?? 0) > 1,
    account: (p) => store.state?.accounts.find((a) => a.dir === p.account),
    icon: (p) => (agent.agy(p) ? 'antigravity' : 'fa-claude'),
    n: (p) => (agent.agy(p) || !agent.multi() ? 0 : agent.account(p)?.n || 0),
    label(p) {
        const n = agent.n(p);
        return agent.agy(p) ? 'Antigravity' : n ? `Account ${n}` : 'Claude';
    },
    tip(p) {
        const n = agent.n(p);
        return agent.agy(p) ? 'Antigravity' : n ? `Claude account ${n}, ${agent.account(p).label}` : 'Claude';
    },
    sizes: {
        tile: { box: 'size-10 rounded-2xl [&>svg]:size-5', sup: '-top-1 -right-2 text-[11px]' },
        sm: { box: 'size-8 [&>svg]:size-4', sup: 'top-0.5 right-0 text-[11px]' },
        xs: { box: 'size-4 [&>svg]:size-4', sup: '-top-1.5 -right-2 text-[11px]' },
    },
    mark(p, { size = 'xs', tone = 'lead', cls = '', tip = agent.tip(p) } = {}) {
        const n = agent.n(p);
        const s = agent.sizes[size];
        const num = n ? `<span class="absolute ${s.sup} font-semibold leading-none tabular-nums">${n}</span>` : '';
        return `<span ${tip ? `data-tip="${ui.esc(tip)}"` : ''} class="relative inline-flex ${s.box} ${size === 'tile' ? ui.tone.chip(tone) : ''} shrink-0 items-center justify-center ${cls}"><i data-icon="${agent.icon(p)}"></i>${num}</span>`;
    },
};

const LIST_CAP = 50;

const spinWhile = async (button, work) => {
    const svg = button.querySelector('svg');
    if (svg.classList.contains('animate-spin')) return;
    svg.classList.add('animate-spin');
    await Promise.allSettled([work(), new Promise((done) => setTimeout(done, 400))]);
    svg.classList.remove('animate-spin');
};

const moreRow = (rows) => (rows.length > LIST_CAP ? `<li class="px-3 py-3 text-center text-xs text-hint">${rows.length - LIST_CAP} more. Type to narrow the list.</li>` : '');

const shareLeft = (win) => Math.max(0, 1 - (win.utilization || 0));

const limitBar = (label, win, when, cls = '') => {
    if (!win) return '';
    const left = shareLeft(win);
    const pct = Math.round(left * 100);
    const tone = { out: 'danger', low: 'warning', ok: 'lead' }[ui.level(left)];
    return `<div class="${cls}"><div class="mb-1.5 flex items-baseline justify-between text-xs"><span class="text-body">${label}</span><span class="text-hint tabular-nums"><span class="text-strong">${pct}%</span> left${win.resetsAt ? ` · ${when(win.resetsAt)}` : ''}</span></div>${ui.meter(pct, tone, 'h-1.5')}</div>`;
};

const hcl = (h) => {
    const string = { scope: 'string', begin: /"/, end: /"/, contains: [h.BACKSLASH_ESCAPE, { begin: /\$\$\{|%%\{/ }] };
    const inside = [
        string,
        { scope: 'number', begin: /\b\d+(\.\d+)?([eE][-+]?\d+)?\b/ },
        { scope: 'variable', begin: /\b(var|local|module|data|each|count|self|path|terraform)(?=\.)/ },
        { scope: 'title.function', begin: /\b[A-Za-z_][\w:-]*(?=\()/ },
    ];
    const keywords = { keyword: 'for in if else endif endfor', literal: 'true false null', type: 'string number bool any' };
    const subst = { scope: 'subst', begin: /[$%]\{/, end: /\}/, keywords, contains: inside };
    string.contains.push(subst);
    return {
        aliases: ['tf', 'terraform', 'tfvars'],
        keywords,
        contains: [
            h.HASH_COMMENT_MODE,
            h.C_LINE_COMMENT_MODE,
            h.C_BLOCK_COMMENT_MODE,
            { begin: /<<-?(?=[A-Za-z_])/, starts: { contains: [h.END_SAME_AS_BEGIN({ scope: 'string', begin: /([A-Za-z_][\w-]*)/, end: /^[ \t]*([A-Za-z_][\w-]*)[ \t]*$/, contains: [subst] })] } },
            { scope: 'keyword', begin: /^[ \t]*[A-Za-z_][\w-]*(?=([ \t]+("[^"\n]*"|[A-Za-z_][\w-]*))*[ \t]*\{)/ },
            { scope: 'attr', begin: /[A-Za-z_][\w-]*(?=[ \t]*=(?![=>]))/ },
            ...inside,
        ],
    };
};

const md = {
    loading: null,

    ready() {
        md.loading ??= ui.load('/static/js/marked.umd.js', '/static/js/purify.min.js', '/static/js/highlight.min.js')
            .then(() => md.init())
            .catch((err) => {
                md.loading = null;
                throw err;
            });
        return md.loading;
    },

    slug(text) {
        return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)+/g, '');
    },

    init() {
        hljs.registerLanguage('hcl', hcl);
        const icons = { tip: 'lightbulb', info: 'info', danger: 'triangle-alert', warning: 'triangle-alert', note: 'sticky-note' };
        marked.use({
            renderer: {
                code({ text, lang }) {
                    if (lang === 'mermaid') return `<div class="mermaid" data-scroll data-scroll-cue>${ui.esc(text)}</div>`;
                    const language = hljs.getLanguage(lang) ? lang : 'plaintext';
                    return `<div class="group relative"><pre data-scroll data-scroll-cue><code class="hljs language-${language}">${ui.esc(text)}</code></pre></div>`;
                },
                checkbox({ checked }) {
                    return `<span role="checkbox" aria-checked="${checked}" aria-disabled="true" class="mr-2 inline-flex size-5 items-center justify-center rounded-lg align-top mt-[calc((1lh-1.25rem)/2)] ${checked ? 'bg-lead-fill text-lead-on-fill' : 'bg-raised'}">${checked ? '<i data-icon="check" class="size-3.5" stroke-width="3"></i>' : ''}</span>`;
                },
                html({ text, block }) {
                    if (!this.options.literal) return text;
                    return block ? `<p>${ui.esc(text.trim()).replace(/\n/g, '<br>')}</p>` : ui.esc(text);
                },
                image({ raw }) {
                    return this.options.untrusted ? ui.esc(raw) : false;
                },
                link(token) {
                    const { href, tokens } = token;
                    if (!this.options.untrusted) {
                        if (/^(?!(tel|sms|callto):)[^/:?#\s]+(:\d+(-\d+)?)+$/i.test(href)) token.href = `./${href}`;
                        return false;
                    }
                    const text = this.parser.parseInline(tokens);
                    const address = ui.esc(href);
                    return `<a href="${address}">${text}</a>${text === address ? '' : ` (${address})`}`;
                },
                heading({ tokens, depth }) {
                    const text = this.parser.parseInline(tokens);
                    return `<h${depth} id="${md.slug(text.replace(/<[^>]*>/g, ''))}">${text}</h${depth}>`;
                },
                blockquote(token) {
                    const body = this.parser.parse(token.tokens);
                    const match = token.text.match(/^\[!(TIP|NOTE|INFO|WARNING|DANGER)\]/i);
                    if (!match) return `<blockquote>${body}</blockquote>`;
                    const type = match[1].toLowerCase();
                    return `<div class="callout ${type}"><span class="callout-icon"><i data-icon="${icons[type]}"></i></span><div class="callout-content">${body.replace(/<p>\s*\[!\w+\]\s*/i, '<p>')}</div></div>`;
                },
            },
        });
    },

    async render(container, source, opts) {
        await md.ready();
        const doc = DOMPurify.sanitize(marked.parse(source, opts), { ALLOW_DATA_ATTR: false, ADD_ATTR: ['data-scroll', 'data-scroll-cue', 'data-icon'], FORBID_TAGS: ['form', 'style'], RETURN_DOM_FRAGMENT: true });
        md.images(doc, opts);
        md.pictures(doc);
        container.replaceChildren(doc);
        const copy = `<span class="absolute top-2 right-2 ${ui.cls.reveal}">${ui.iconButton('copy', { tip: 'Copy', size: 'sm', variant: 'secondary', attrs: 'data-action="md-copy"' })}</span>`;
        container.querySelectorAll('.group > pre > code[class*="language-"]').forEach((code) => {
            const language = code.className.split('language-')[1];
            if (language !== 'plaintext') {
                try {
                    code.innerHTML = hljs.highlight(code.textContent, { language }).value;
                } catch {}
            }
            code.parentElement.insertAdjacentHTML('afterend', copy);
        });
        container.querySelectorAll('table').forEach((table) => {
            const wrap = Object.assign(document.createElement('div'), { className: 'mb-6 overflow-x-auto' });
            wrap.dataset.scroll = '';
            wrap.dataset.scrollCue = '';
            wrap.dataset.table = '';
            table.replaceWith(wrap);
            wrap.appendChild(table);
        });
        container.querySelectorAll('a[href]').forEach((a) => {
            if (/^(https?:)?\/\//i.test(a.getAttribute('href'))) Object.assign(a, { target: '_blank', rel: 'noopener' });
        });
        md.mermaid(container);
        ui.icons(container);
    },

    images(root, { file, version } = {}) {
        const url = (src) => views.project.imageUrl(src, file, version);
        root.querySelectorAll('img').forEach((n) => {
            if (n.hasAttribute('src')) n.src = url(n.getAttribute('src'));
            if (file) return;
            n.loading = 'lazy';
            if (n.closest('a')) return;
            const opens = { role: 'button', tabindex: '0', 'data-action': 'chat-image', 'data-tip': 'Full screen' };
            for (const [name, value] of Object.entries(opens)) n.setAttribute(name, value);
            n.classList.add(...ui.cls.focus.split(' '));
            n.addEventListener('error', () => Object.keys(opens).forEach((name) => n.removeAttribute(name)), { once: true });
        });
        root.querySelectorAll('img[srcset], source[srcset]').forEach((n) => {
            n.srcset = n.srcset.replace(/([^\s,]\S*[^\s,]|[^\s,])([^,]*)/g, (_, src, size) => url(src) + size);
        });
    },

    pictures(root) {
        const theme = ui.theme.side();
        root.querySelectorAll('source[data-media], source[media*="prefers-color-scheme" i]').forEach((n) => {
            n.dataset.media ??= n.media;
            n.media = n.dataset.media.replace(/\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/gi, (_, want) => (want.toLowerCase() === theme ? '(min-width: 0)' : '(max-width: 0)'));
        });
    },

    mermaid(container) {
        if (!container.isConnected) return;
        container.querySelectorAll('.mermaid').forEach(md.queue);
    },

    queue(n) {
        n.dataset.src ??= n.textContent;
        n.removeAttribute('data-processed');
        n.removeAttribute('data-failed');
        n.textContent = n.dataset.src;
        md.seen.observe(n);
    },

    seen: new IntersectionObserver((entries) => entries.forEach((e) => {
        if (!e.isIntersecting) return;
        md.seen.unobserve(e.target);
        md.pending.push(e.target);
        md.drain();
    })),

    pending: [],
    draining: false,

    async drain() {
        if (md.draining) return;
        md.draining = true;
        try {
            await Promise.all([document.fonts.ready, ui.load('/static/js/mermaid.min.js')]);
            while (md.pending.length) {
                const n = md.pending.shift();
                if (!n.isConnected || n.hasAttribute('data-processed')) continue;
                const theme = ui.theme.name();
                mermaid.initialize(mermaidConfig());
                try {
                    await mermaid.run({ nodes: [n] });
                    md.fitting(n)?.();
                    md.fitter.observe(n);
                } catch {
                    if (!n.querySelector('svg')) md.fail(n, 'This diagram has a syntax error');
                }
                if (ui.theme.name() !== theme) md.queue(n);
                await new Promise((r) => setTimeout(r));
            }
        } catch {
            md.pending.splice(0).forEach((n) => md.fail(n, 'The diagram renderer did not load', true));
        } finally {
            md.draining = false;
        }
    },

    fail(n, text, retry = false) {
        n.dataset.failed = '';
        n.innerHTML = `<div class="flex min-h-24 flex-col items-center justify-center gap-3 text-center text-sm"><span class="flex items-center gap-2"><i data-icon="circle-alert" class="size-4 shrink-0 text-danger"></i>${ui.esc(text)}</span>${retry ? ui.button('Retry', { size: 'sm', icon: 'rotate-cw', action: 'md-retry' }) : ''}</div>`;
        ui.icons(n);
    },

    fitter: new ResizeObserver((entries) => entries.map((e) => md.fitting(e.target)).forEach((apply) => apply?.())),

    fitting(node) {
        const svg = node.querySelector(':scope > svg');
        if (!node.isConnected || !svg) {
            md.fitter.unobserve(node);
            return null;
        }
        const box = svg.viewBox.baseVal;
        if (!node.clientWidth || !box?.width) return null;
        const css = getComputedStyle(node);
        const room = node.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
        const scale = Math.max(0.6, Math.min(1, room / box.width));
        return () => {
            svg.style.maxWidth = 'none';
            svg.style.width = `${box.width * scale}px`;
            svg.style.height = `${box.height * scale}px`;
        };
    },
};
ui.on('md-copy', (b) => ui.copy(b.closest('.group').querySelector('code').textContent, b));
ui.on('md-retry', (b) => md.mermaid(b.closest('.markdown-body')));
window.addEventListener('themechange', () => {
    md.pictures(document.body);
    md.mermaid(document.body);
});

const themeColor = (name) => getComputedStyle(document.documentElement).getPropertyValue(`--c-${name}`).trim();
const hues = ['blue', 'purple', 'green', 'yellow', 'red', 'teal', 'orange', 'pink'];
const series = (names, make) => Object.fromEntries(names.flatMap((name, i) => make(name, i)));

const mermaidConfig = () => ({
    startOnLoad: false,
    theme: 'base',
    look: 'classic',
    layout: 'dagre',
    fontFamily: getComputedStyle(document.body).fontFamily,
    ...Object.fromEntries(['flowchart', 'sequence', 'gantt', 'pie', 'gitGraph', 'state', 'timeline', 'mindmap'].map((d) => [d, { useMaxWidth: false }])),
    themeCSS: `
        .taskText:not([class*="done"]) { fill: ${themeColor('blue-on-fill')} !important; }
        .taskText[class*="crit"] { fill: ${themeColor('red-on-fill')} !important; }
        .taskText[class*="active"] { fill: ${themeColor('purple-on-fill')} !important; }
        [id$="-sequencenumber"] { fill: ${themeColor('pink-fill')} !important; }
        .lineWrapper line { stroke: ${themeColor('hint')} !important; }
        .section-root circle, .section-root rect, .section-root path, .section-root polygon { fill: ${themeColor('blue-fill')} !important; }
        ${hues.map((name, i) => `.branchLabelBkg.label${i} { fill: ${themeColor(`${name}-fill`)} !important; }`).join(' ')}
    `,
    themeVariables: {
        darkMode: ui.theme.side() === 'dark',
        background: themeColor('well'),
        mainBkg: themeColor('control'),

        primaryColor: themeColor('control'),
        primaryTextColor: themeColor('strong'),
        primaryBorderColor: themeColor('blue'),
        secondaryColor: themeColor('raised'),
        secondaryTextColor: themeColor('strong'),
        secondaryBorderColor: themeColor('hint'),
        tertiaryColor: themeColor('control'),
        tertiaryTextColor: themeColor('strong'),
        tertiaryBorderColor: themeColor('raised'),

        lineColor: themeColor('blue'),
        arrowheadColor: themeColor('blue'),
        textColor: themeColor('strong'),
        titleColor: themeColor('purple-text'),
        noteBkgColor: themeColor('raised'),
        noteTextColor: themeColor('yellow-text'),
        noteBorderColor: themeColor('faint'),

        nodeBkg: themeColor('control'),
        nodeBorder: themeColor('blue'),
        clusterBkg: themeColor('panel'),
        clusterBorder: themeColor('faint'),
        defaultLinkColor: themeColor('blue'),
        edgeLabelBackground: themeColor('control'),
        nodeTextColor: themeColor('strong'),

        actorBkg: themeColor('control'),
        actorBorder: themeColor('blue'),
        actorTextColor: themeColor('strong'),
        actorLineColor: themeColor('faint'),
        signalColor: themeColor('pink'),
        signalTextColor: themeColor('strong'),
        labelBoxBkgColor: themeColor('raised'),
        labelBoxBorderColor: themeColor('faint'),
        labelTextColor: themeColor('strong'),
        loopTextColor: themeColor('yellow-text'),
        activationBorderColor: themeColor('purple'),
        activationBkgColor: themeColor('raised'),
        sequenceNumberColor: themeColor('pink-on-fill'),

        sectionBkgColor: themeColor('panel'),
        altSectionBkgColor: themeColor('well'),
        sectionBkgColor2: themeColor('ground'),
        taskBkgColor: themeColor('blue-fill'),
        taskBorderColor: themeColor('purple'),
        taskTextColor: themeColor('blue-on-fill'),
        taskTextLightColor: themeColor('blue-on-fill'),
        taskTextDarkColor: themeColor('strong'),
        taskTextOutsideColor: themeColor('strong'),
        taskTextClickableColor: themeColor('teal'),
        activeTaskBkgColor: themeColor('purple-fill'),
        activeTaskBorderColor: themeColor('pink'),
        doneTaskBkgColor: themeColor('raised'),
        doneTaskBorderColor: themeColor('faint'),
        critBkgColor: themeColor('red-fill'),
        critBorderColor: themeColor('red'),
        gridColor: themeColor('control'),
        todayLineColor: themeColor('red'),

        ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`pie${i + 1}`, themeColor(`${hues[i % hues.length]}-fill`)])),
        pieOpacity: 1,
        pieTitleTextColor: themeColor('strong'),
        pieSectionTextColor: themeColor(ui.theme.side() === 'dark' ? 'ground' : 'strong'),
        pieLegendTextColor: themeColor('strong'),
        pieStrokeColor: themeColor('well'),
        pieOuterStrokeColor: themeColor('control'),

        ...series(hues, (name, i) => [[`git${i}`, themeColor(name)], [`gitInv${i}`, themeColor('well')], [`gitBranchLabel${i}`, themeColor(`${name}-on-fill`)]]),
        commitLabelColor: themeColor('body'),
        commitLabelBackground: themeColor('well'),
        tagLabelColor: themeColor('yellow-on-fill'),
        tagLabelBackground: themeColor('yellow-fill'),
        tagLabelBorder: themeColor('orange'),

        labelBackgroundColor: themeColor('control'),
        rowOdd: themeColor('panel'),
        rowEven: themeColor('control'),

        ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`cScaleInv${i}`, themeColor('hint')])),
        cScale0: themeColor('control'), cScaleLabel0: themeColor('strong'),
        ...series(Array.from({ length: 11 }, (_, i) => hues[i % hues.length]), (name, i) => [[`cScale${i + 1}`, themeColor(`${name}-fill`)], [`cScaleLabel${i + 1}`, themeColor(`${name}-on-fill`)]]),
    },
});

document.addEventListener('DOMContentLoaded', () => app.start());
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
