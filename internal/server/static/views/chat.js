views.chat = (() => {
    const TOOLS = {
        Bash: ['terminal', (i) => i.command],
        Read: ['file-text', (i) => i.file_path],
        Edit: ['file-pen-line', (i) => i.file_path],
        MultiEdit: ['file-pen-line', (i) => i.file_path],
        Write: ['file-plus', (i) => i.file_path],
        NotebookEdit: ['notebook-pen', (i) => i.notebook_path],
        Glob: ['folder-search', (i) => i.pattern],
        Grep: ['search', (i) => i.pattern],
        WebFetch: ['globe', (i) => i.url],
        WebSearch: ['globe', (i) => i.query],
        ToolSearch: ['search', (i) => i.query],
        Skill: ['sparkles', (i) => i.skill || i.command],
        TaskStop: ['circle-stop', (i) => i.task_id || i.shell_id],
        Monitor: ['activity', (i) => i.description || i.command],
    };
    const PATH_TOOLS = new Set(['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
    const HIDDEN = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TodoWrite', 'AskUserQuestion', 'ExitPlanMode']);
    const AGENT_TOOLS = new Set(['Agent', 'Task']);
    const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash']);
    const CONTEXT_TONES = { system_prompt: 'blue', system_tools: 'sapphire', mcp_tools: 'teal', custom_agents: 'pink', memory_files: 'peach', skills: 'yellow', messages: 'mauve', compact_buffer: 'overlay0' };
    const AGENT_TONES = ['sapphire', 'teal', 'pink', 'lavender'];
    const EFFORTS = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
    const MODES = [
        { value: 'default', label: 'Ask', icon: 'shield-question' },
        { value: 'acceptEdits', label: 'Accept edits', icon: 'file-pen-line' },
        { value: 'plan', label: 'Plan', icon: 'list-todo' },
        { value: 'auto', label: 'Auto', icon: 'zap' },
        { value: 'bypassPermissions', label: 'Bypass', icon: 'shield-off' },
    ];
    const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
    const LIVE = new Set(['idle', 'running', 'requires_action']);
    const BUSY = new Set(['running', 'requires_action']);
    const CATCH_UP_MAX = 300;
    const OLDER_BATCH = 20;
    const PARK_CAP = 7;
    const USER_KINDS = [['<command-name>', 'command'], ['<command-message>', 'command'], ['<local-command-stdout>', 'stdout'], ['<local-command-caveat>', 'hidden'], ['<system-reminder>', 'hidden'], ['<task-notification>', 'notification'], ['[Request interrupted', 'interrupt']];
    const ENDED = { completed: ['Done', 'neutral'], stopped: ['Stopped', 'peach'], killed: ['Stopped', 'peach'] };
    const TASK_KINDS = {
        local_agent: ['bot', 'Agent'],
        local_bash: ['terminal', 'Background command'],
        local_workflow: ['workflow', 'Workflow'],
    };

    let C = null;
    const parked = new Map();
    const drafts = new Map();
    const draftKey = (name) => `claudex.draft.${name}`;
    const draftOf = (name) => {
        if (!drafts.has(name)) drafts.set(name, { files: [], focus: null });
        return drafts.get(name);
    };
    const boxes = new Map();
    const boxKey = (name) => `claudex.queue.${name}`;
    const TAB = (() => {
        let id = `${Date.now()}${Math.random()}`;
        try {
            id = sessionStorage.getItem('claudex.tab') || id;
            sessionStorage.setItem('claudex.tab', id);
        } catch {}
        return id;
    })();
    const loadBox = (raw, mine = new Map()) => {
        let stored = {};
        try {
            stored = JSON.parse(raw) || {};
        } catch {}
        const items = (stored.items || []).map((x) => (x.tab === TAB && mine.get(x.id)) || { id: x.id, text: x.text, tab: x.tab, files: [] }).filter((x) => x.text || x.files.length);
        return { items, held: !!stored.held };
    };
    const boxOf = (name) => {
        if (!boxes.has(name)) {
            let raw = null;
            try {
                raw = localStorage.getItem(boxKey(name));
            } catch {}
            boxes.set(name, { ...loadBox(raw), armed: false, waiting: false, sending: false, next: null, timer: 0 });
        }
        return boxes.get(name);
    };

    const $ = (sel) => C.foot.querySelector(sel);
    const ts = (m) => Date.parse(m?.timestamp) || 0;
    const ansi = (t) => String(t ?? '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
    const rise = () => (C.replaying ? '' : '[animation:rise-in_.2s_ease-out]');
    const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : '');
    const modeLabel = (v) => MODES.find((m) => m.value === v)?.label || v;
    const slug = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const shortModel = (m) => String(m || '').replace(/^claude-/, '');
    const isLive = () => LIVE.has(C?.snap?.state);
    const binary = () => (store.state?.projects.find((p) => p.name === C?.name)?.agent === 'antigravity' ? 'agy' : 'claude');

    const shortPath = (p) => {
        const s = String(p ?? '');
        const i = s.indexOf(`/${C.name}/`);
        return i >= 0 ? s.slice(i + C.name.length + 2) : s;
    };

    const toolArg = (block) => {
        const [, arg] = TOOLS[block.name] || [null, (i) => Object.values(i || {}).find((v) => typeof v === 'string')];
        const v = arg(block.input || {}) ?? '';
        return PATH_TOOLS.has(block.name) ? shortPath(v) : String(v);
    };

    const paint = (target, html) => {
        const el = typeof target === 'string' ? $(target) : target;
        if (!el || el._html === html) return el;
        const hovered = ui.cursor.on && el.matches(':hover');
        el._html = html;
        ui.redraw(el, html);
        if (hovered) resolveCursor();
        return el;
    };

    const morphChildren = (a, b) => a.childNodes.length === b.childNodes.length && [...a.childNodes].every((n, i) => morph(n, b.childNodes[i]));

    const morph = (a, b) => {
        if (a.nodeName !== b.nodeName) return false;
        if (a.nodeType === Node.TEXT_NODE) {
            if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue;
            return true;
        }
        if (a.nodeType === Node.ELEMENT_NODE) {
            for (const { name, value } of b.attributes) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
            for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
        }
        return morphChildren(a, b);
    };

    const patch = (el, html) => {
        if (el._html === html) return;
        const t = document.createElement('template');
        t.innerHTML = html;
        ui.icons(t.content);
        if (!morphChildren(el, t.content)) return paint(el, html);
        el._html = html;
    };

    let resolving = 0;
    const resolveCursor = () => {
        resolving ||= requestAnimationFrame(() => {
            resolving = 0;
            ui.cursor.resolveAt();
        });
    };

    const parseId = (id) => {
        const i = id.lastIndexOf(':');
        return [id.slice(0, i), Number(id.slice(i + 1))];
    };

    const transcript = () => ({
        rows: new Map(),
        running: new Set(),
        agents: new Map(),
        groups: new Map(),
        workflows: new Map(),
        tasks: new Map(),
        approvals: new Map(),
        group: null,
        unfolded: [],
        older: [],
        turn: { start: 0, tools: 0, interrupted: null },
        turnState: '',
        activity: '',
        thinking: 0,
        lastTs: 0,
    });

    const html = () => `
        <div data-chat-scroller data-scroll="lane" class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4">
            <ol data-chat-log data-column class="mx-auto flex w-full flex-col gap-4 py-4 transition-[max-width] duration-300 ease-out data-status:pb-13 ${column.cls()}"></ol>
        </div>
        <footer class="shrink-0 px-3 pb-3 sm:px-4">
            <div data-column class="relative mx-auto w-full transition-[max-width] duration-300 ease-out ${column.cls()}">
                <div data-chat-status class="peer pointer-events-none absolute inset-x-0 bottom-full z-10 mb-2 flex items-center gap-2 text-xs *:pointer-events-auto"></div>
                <span data-chat-jump hidden class="absolute bottom-full left-1/2 z-10 mb-2 flex -translate-x-1/2 rounded-full bg-mantle peer-[:not(:empty)]:mb-11 [animation:fade-in_.15s_ease-out]"></span>
                <div data-chat-banner class="mb-2 empty:hidden"></div>
                <ul data-chat-outbox hidden class="mb-2 flex flex-col gap-1"></ul>
                <form data-chat-composer novalidate data-cursor="text" class="cursor-text rounded-3xl bg-surface0/50 p-2 transition-shadow focus-within:ring-2 focus-within:ring-mauve/40 data-drag:ring-2 data-drag:ring-mauve/40">
                    <div data-chat-files hidden class="flex flex-wrap items-center gap-2 px-2 pt-2 pb-1"></div>
                    <div data-chat-task-info class="empty:hidden"></div>
                    <textarea name="prompt" data-chat-input data-scroll rows="1" autocomplete="off" placeholder="Message, or / for commands" class="block max-h-48 w-full resize-none field-sizing-content bg-transparent px-3 py-1.5 text-sm leading-relaxed text-text placeholder:text-overlay0 outline-none disabled:cursor-not-allowed pointer-coarse:text-[16px]"></textarea>
                    <div data-chat-dictation class="empty:hidden"></div>
                    <div class="@container flex items-center gap-1.5 pt-2">
                        <span data-chat-options class="sm:hidden"></span>
                        <span data-chat-model class="min-w-0 max-sm:hidden"></span>
                        <span data-chat-effort class="max-sm:hidden"></span>
                        <span data-chat-mode class="max-sm:hidden"></span>
                        <span data-chat-task class="whitespace-nowrap empty:hidden @max-2xl:[&_button]:w-8 @max-2xl:[&_button]:px-0 @max-2xl:[&_[data-label]]:hidden"></span>
                        <span class="flex-1"></span>
                        <span data-chat-word class="empty:hidden"></span>
                        <span data-chat-ring></span>
                        <span data-chat-snippets></span>
                        <span data-chat-schedule></span>
                        <span data-chat-mic class="empty:hidden"></span>
                        <span data-chat-send></span>
                    </div>
                </form>
            </div>
        </footer>`;

    const reveal = (t) => {
        if (ui.caret.field === t) return;
        ui.caret.reveal(t, ui.caret.measure(t));
    };

    const conceal = (pane, on) => CONCEALED.forEach((k) => pane.classList.toggle(k, on));

    function mount(deck, name, hooks = {}, kept = null) {
        unmount();
        const saved = parked.get(name);
        if (saved) {
            parked.delete(name);
            resume(saved, deck, hooks, kept);
            return;
        }
        const pane = document.createElement('div');
        pane.className = 'absolute inset-0 flex flex-col';
        pane.innerHTML = html();
        deck.append(pane);
        C = {
            name,
            deck,
            pane,
            hooks,
            log: pane.querySelector('[data-chat-log]'),
            scroller: pane.querySelector('[data-chat-scroller]'),
            input: pane.querySelector('[data-chat-input]'),
            foot: pane.querySelector(':scope > footer'),
            timers: new Set(),
            queue: [],
            pumping: false,
            epoch: '',
            seq: 0,
            loaded: false,
            snap: null,
            init: null,
            history: [],
            events: [],
            replaying: false,
            dismissed: 0,
            initRetry: null,
            stateKey: null,
            tailing: new Set(),
            stick: kept == null,
            top: 0,
            upAt: 0,
            glidedAt: 0,
            kept,
            ...transcript(),
        };
        C.log.innerHTML = `<li data-chat-empty class="flex items-center justify-center gap-2 py-16 text-sm text-overlay1">${ui.spinner()}Loading the conversation</li>`;
        try {
            C.input.value = localStorage.getItem(draftKey(name)) || '';
        } catch {}
        C.input.addEventListener('input', () => {
            saveDraft();
            slash.update();
            reveal(C.input);
        });
        C.input.addEventListener('paste', (e) => {
            const files = [...(e.clipboardData?.files || [])];
            if (!files.length) return;
            e.preventDefault();
            addImages(files);
        });
        const form = pane.querySelector('[data-chat-composer]');
        form.addEventListener('mousedown', (e) => {
            if (e.target === C.input || C.input.disabled || e.target.closest('button, a, input, [role]')) return;
            e.preventDefault();
            C.input.focus();
        });
        form.addEventListener('dragover', (e) => {
            if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            form.dataset.drag = '';
        });
        form.addEventListener('dragleave', (e) => {
            if (!form.contains(e.relatedTarget)) delete form.dataset.drag;
        });
        form.addEventListener('drop', (e) => {
            delete form.dataset.drag;
            const files = [...(e.dataTransfer?.files || [])];
            if (!files.length) return;
            e.preventDefault();
            addImages(files);
        });
        C.input.addEventListener('keydown', (e) => {
            if (slash.keys(e)) return;
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                submit();
            }
        });
        C.input.addEventListener('blur', () => setTimeout(() => slash.close(), 150));
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            submit();
        });
        pane.addEventListener('ui-change', onPicker);
        C.scroller.addEventListener('scroll', onScroll, { passive: true });
        let touchY = 0;
        C.scroller.addEventListener('wheel', (e) => { if (e.deltaY < 0) scrolledUp(); }, { passive: true });
        C.scroller.addEventListener('touchstart', (e) => { touchY = e.touches[0].clientY; }, { passive: true });
        C.scroller.addEventListener('touchmove', (e) => { if (e.touches[0].clientY > touchY) scrolledUp(); }, { passive: true });
        C.scroller.addEventListener('keydown', (e) => { if (['ArrowUp', 'PageUp', 'Home', ' ', 'Tab'].includes(e.key)) C.upAt = performance.now(); });
        pane.addEventListener('pointermove', (e) => { if (e.buttons) C.upAt = performance.now(); });
        C.resize = new ResizeObserver(() => {
            if (!C) return;
            fillOlder();
            if (!atEnd()) keepDown();
            jump();
        });
        C.added = new MutationObserver(collectTimers);
        ui.icons(pane);
        run();
        renderComposer();
        renderStatus();
        renderFiles();
        renderOutbox();
        refocus();
        live.watch(name, onLive);
    }

    const run = () => {
        C.resize.observe(C.scroller);
        C.resize.observe(C.log);
        C.added.observe(C.log, { childList: true, subtree: true });
        C.ticker = setInterval(tick, 1000);
        C.poller = setInterval(pollTails, 2000);
    };

    const refocus = () => {
        const d = draftOf(C.name);
        if (!d.focus) return;
        C.input.focus();
        C.input.setSelectionRange(...d.focus);
        d.focus = null;
    };

    const resume = (saved, deck, hooks, kept) => {
        C = saved;
        C.hooks = hooks;
        C.stateKey = null;
        if (C.deck !== deck) {
            C.deck = deck;
            deck.append(C.pane);
        }
        conceal(C.pane, false);
        C.pane.querySelectorAll('[data-column]').forEach((n) => {
            n.classList.toggle('max-w-4xl', column.confined);
            n.classList.toggle('max-w-full', !column.confined);
        });
        C.kept = kept;
        C.stick = kept == null;
        land();
        run();
        renderFiles();
        applySnapshot(C.snap);
        refocus();
        live.watch(C.name, onLive, C.epoch ? `${C.epoch}:${C.seq}` : '');
    };

    const park = (c) => {
        if (!c.ready || !keepable().has(c.name)) {
            c.pane.remove();
            return;
        }
        conceal(c.pane, true);
        if (c.drain) {
            cancelAnimationFrame(c.drain.frame);
            clearTimeout(c.drain.timer);
            c.drain = null;
        }
        c.queue = [];
        parked.set(c.name, c);
        prune();
    };

    const keepable = () => new Set(app.strip().slice(0, PARK_CAP).map((p) => p.name));

    const prune = () => {
        const keep = keepable();
        for (const [name, c] of parked) {
            if (keep.has(name)) continue;
            c.pane.remove();
            parked.delete(name);
        }
    };

    function unmount(remount = false) {
        if (!C) return;
        if (remount && document.activeElement === C.input) draftOf(C.name).focus = [C.input.selectionStart, C.input.selectionEnd];
        clearInterval(C.ticker);
        clearInterval(C.poller);
        C.resize.disconnect();
        C.added.disconnect();
        slash.close();
        C.options?.close();
        park(C);
        C = null;
        live.unwatch();
    }

    const onLive = (name, data, id) => {
        if (!C) return;
        C.queue.push({ name, data, id });
        drainSoon();
    };

    const drainSoon = () => {
        if (C.drain) return;
        const cur = C;
        const run = () => {
            cancelAnimationFrame(cur.drain.frame);
            clearTimeout(cur.drain.timer);
            cur.drain = null;
            if (cur === C) pump();
        };
        C.drain = { frame: requestAnimationFrame(run), timer: setTimeout(run, 100) };
    };

    const pump = async () => {
        if (!C || C.pumping) return;
        const cur = C;
        cur.pumping = true;
        const began = performance.now();
        while (cur === C && cur.queue.length) {
            if (performance.now() - began > 12) {
                drainSoon();
                break;
            }
            const item = cur.queue.shift();
            try {
                if (item.name === 'reset') await applyReset(item.data, item.id);
                else if (item.name === 'session') applySnapshot(item.data);
                else if (item.name === 'thinking') system.thinking_tokens(item.data);
                else if (accept(item.id)) {
                    record(item);
                    dispatch(item);
                    if (C.loaded && C.snap?.state === 'exited') settle();
                    if (item.data?.type === 'result') {
                        boxOf(C.name).waiting = false;
                        flush(C.name);
                        C.hooks.onTurnEnd?.();
                    }
                }
            } catch (err) {
                console.error(err);
            }
        }
        cur.pumping = false;
    };

    const accept = (id) => {
        if (!id) return true;
        const [epoch, seq] = parseId(id);
        if (epoch !== C.epoch || seq <= C.seq) return false;
        C.seq = seq;
        return true;
    };

    const record = (ev) => {
        if (ev.data?.type === 'conversation_reset') {
            C.history = [];
            C.events = [];
        }
        C.events.push(ev);
    };

    const dispatch = (item) => {
        if (item.name === 'approval') resolveApproval(item.data);
        else if (item.name === 'message') handle(item.data);
    };

    const breathe = () => globalThis.scheduler?.yield?.() ?? new Promise((r) => setTimeout(r));

    const catchUp = (data, id) => {
        const events = data.events || [];
        if (!C.loaded || !data.session || !id || parseId(id)[0] !== C.epoch) return false;
        if (events.length && parseId(events[0].id)[1] > C.seq + 1) return false;
        if (events.length && parseId(events.at(-1).id)[1] - C.seq > CATCH_UP_MAX) return false;
        C.init = data.init || C.init;
        C.snap = data.session;
        C.backlog = true;
        for (const ev of events) {
            if (!accept(ev.id)) continue;
            record(ev);
            safe(() => dispatch({ name: ev.event, data: ev.data }));
        }
        C.backlog = false;
        for (const raw of C.snap.pending || []) {
            if (!C.approvals.has(raw.request_id)) safe(() => approval(raw));
        }
        applySnapshot(C.snap);
        return true;
    };

    const applyReset = async (data, id) => {
        if (!data.session && !C.epoch && C.loaded) {
            applySnapshot(null);
            return;
        }
        if (catchUp(data, id)) return;
        const cur = C;
        cur.ready = false;
        let history = [];
        let failed = '';
        try {
            const [h] = await Promise.all([api.history(C.name), md.ready()]);
            history = h.messages || [];
        } catch (err) {
            failed = err.message;
        }
        if (cur !== C) return;
        const before = C.loaded ? C.older : null;
        Object.assign(C, transcript());
        C.epoch = data.session && id ? parseId(id)[0] : '';
        C.seq = 0;
        C.init = data.init || null;
        C.snap = data.session || null;
        C.history = history;
        C.events = (data.events || []).filter((ev) => accept(ev.id));
        const shown = C.log;
        const built = shown.cloneNode(false);
        C.log = built;
        C.replaying = true;
        let mark = performance.now();
        const replay = async (list) => {
            for (const ev of list) {
                safe(() => dispatch({ name: ev.event, data: ev.data }));
                if (document.visibilityState !== 'visible' || performance.now() - mark < 12) continue;
                await breathe();
                if (cur !== C) return false;
                mark = performance.now();
            }
            return true;
        };
        const agy = binary() === 'agy';
        const next = C.events.find((ev) => ['user', 'assistant', 'result'].includes(ev.data?.type))?.data;
        if (!(await replay(withResults(history.map((m) => ({ event: 'message', data: m })), next && !startsTurn(next))))) return;
        settle();
        if (!(await replay(agy ? withResults(C.events, isLive() && C.snap.state !== 'idle') : C.events))) return;
        for (const raw of C.snap?.pending || []) {
            if (!C.approvals.has(raw.request_id)) safe(() => approval(raw));
        }
        closeGroup();
        C.replaying = false;
        C.loaded = true;
        if (failed) built.insertAdjacentHTML('afterbegin', `<li>${ui.empty({ icon: 'history', title: 'The history did not load', hint: ui.esc(failed), action: ui.button('Retry', { size: 'sm', icon: 'rotate-cw', action: 'chat-history-retry' }), fill: false })}</li>`);
        else if (!built.children.length) built.innerHTML = emptyHtml();
        ui.icons(built);
        if (before && C.pane.checkVisibility()) C.kept = placeOf([...before, ...shown.children]);
        C.log = built.cloneNode(false);
        C.log.className = shown.className;
        shown.replaceWith(C.log);
        C.resize.unobserve(shown);
        C.resize.observe(C.log);
        C.added.disconnect();
        C.added.observe(C.log, { childList: true, subtree: true });
        applySnapshot(C.snap);
        C.older = [...built.children];
        attach(C.older.splice(C.kept == null ? -OLDER_BATCH : 0));
        const s = C.scroller;
        s.scrollTop = s.scrollHeight;
        fillOlder();
        land();
        C.ready = true;
    };

    const ended = '<i data-icon="circle-minus" class="size-3.5 text-overlay0"></i>';

    const settle = () => {
        for (const wf of C.workflows.values()) {
            if (!wf.done) {
                wf.done = true;
                paint(wf.el.querySelector('[data-wf-state]'), ui.chip('Ended'));
                paint(wf.el.querySelector('[data-wf-stop]'), '');
                wf.el.removeAttribute('data-live-task');
            }
            const body = wf.el.querySelector('[data-wf-body]');
            const spins = body.querySelectorAll('.animate-spin');
            if (!spins.length) continue;
            spins.forEach((n) => { n.parentElement.innerHTML = ended; });
            body.querySelectorAll('[data-start]').forEach((n) => n.remove());
            ui.icons(body);
        }
        for (const t of C.tasks.values()) if (t.card) bgDone(t.card, 'stopped');
        for (const a of C.agents.values()) if (!a.done) agentDone(a, { status: 'completed' });
        endRows(ended);
    };

    const endRows = (icon) => {
        for (const row of C.running) {
            const spin = row.el.querySelector('[data-state] .animate-spin');
            if (spin) spin.parentElement.innerHTML = icon;
            row.el.querySelector('[data-meta] [data-start]')?.remove();
            ui.icons(row.el);
        }
        C.running.clear();
    };

    const safe = (fn) => {
        try {
            fn();
        } catch (err) {
            console.error(err);
        }
    };

    const emptyHtml = () => `<li data-chat-empty>${ui.empty({ icon: 'messages-square', title: 'No messages yet', fill: false })}</li>`;

    const applySnapshot = (snap) => {
        if (!C) return;
        C.snap = snap;
        if (C.loaded && snap?.state === 'exited') settle();
        if (snap && !C.init && LIVE.has(snap.state) && C.initRetry !== C.epoch) {
            C.initRetry = C.epoch;
            live.reconnect(true);
        }
        renderComposer();
        renderStatus();
        renderBanner();
        renderOutbox();
        paintLive();
        observe(C.name);
        const key = [C.loaded, snap?.state, snap?.model, snap?.effort, snap?.permissionMode, !!C.init].join(':');
        if (key !== C.stateKey) {
            C.stateKey = key;
            C.hooks.onSession?.();
        }
    };

    const handle = (m) => {
        if (!m || typeof m !== 'object') return;
        const t = ts(m);
        if (t) C.lastTs = t;
        if (m.type === 'assistant') assistant(m);
        else if (m.type === 'user') user(m);
        else if (m.type === 'result') result(m);
        else if (m.type === 'system') system[m.subtype]?.(m);
        else if (m.type === 'control_request') approval(m);
        else if (m.type === 'conversation_reset') conversationReset();
        else if (m.type === 'tool_progress') toolProgress(m);
    };

    const atEnd = () => {
        const s = C.scroller;
        return s.scrollHeight - s.scrollTop - s.clientHeight < 2;
    };

    const jump = () => {
        const el = $('[data-chat-jump]');
        el.hidden = !C.loaded || C.stick || atEnd();
        if (!el.hidden) paint(el, ui.button(C.snap?.state === 'requires_action' ? 'Needs your answer' : 'Latest', { icon: 'arrow-down', variant: 'primary', size: 'sm', action: 'chat-jump' }));
    };

    const placeOf = (rows) => {
        if (C.stick || atEnd()) return null;
        const edge = C.scroller.getBoundingClientRect().top;
        const row = rows.findIndex((li) => li.isConnected && li.getBoundingClientRect().bottom > edge);
        if (row < 0) return null;
        const msg = rows.slice(0, row + 1).findLast((li) => li.dataset.msg)?.dataset.msg;
        const after = msg ? row - rows.findIndex((li) => li.dataset.msg === msg) : row;
        return { msg, after, by: edge - rows[row].getBoundingClientRect().top };
    };

    const land = () => {
        if (!C.loaded || !C.pane.checkVisibility()) return;
        const s = C.scroller;
        const at = C.kept;
        const back = at?.msg ? C.older.findIndex((li) => li.dataset.msg === at.msg) : 0;
        if (at && back >= 0) attach(C.older.splice(back));
        const rows = [...C.log.children];
        const from = at?.msg ? rows.findIndex((li) => li.dataset.msg === at.msg) : 0;
        const li = at && from >= 0 ? rows[from + at.after] : null;
        if (li) s.scrollTop += li.getBoundingClientRect().top - s.getBoundingClientRect().top + Math.min(at.by, li.offsetHeight);
        else {
            C.unfolded.splice(0).forEach(fold);
            s.scrollTop = s.scrollHeight;
        }
        C.stick = !li;
        C.kept = null;
        C.top = s.scrollTop;
        jump();
    };

    const attach = (rows) => {
        C.log.prepend(...rows);
        rows.forEach((li) => md.mermaid(li));
    };

    const fillOlder = () => {
        const s = C.scroller;
        if (C.replaying || !C.older.length || !s.clientHeight || s.scrollTop >= s.clientHeight) return;
        const fromEnd = s.scrollHeight - s.scrollTop;
        while (C.older.length && s.scrollHeight - fromEnd < s.clientHeight) attach(C.older.splice(-OLDER_BATCH));
        s.scrollTop = s.scrollHeight - fromEnd;
    };

    const inLog = (li) => C.log.contains(li) || C.older.includes(li);

    const scrolledUp = () => {
        C.upAt = performance.now();
        if (!C.stick || C.upAt - C.glidedAt > 100) return;
        C.stick = false;
        C.scroller.scrollTo({ top: C.scroller.scrollTop, behavior: 'instant' });
        jump();
    };

    const onScroll = () => {
        if (!C) return;
        const s = C.scroller;
        if (s.scrollTop < C.top && !atEnd() && performance.now() - Math.max(C.upAt, ui.keyedAt) < 1000) C.stick = false;
        if (C.stick && s.scrollTop > C.top) C.glidedAt = performance.now();
        fillOlder();
        C.top = s.scrollTop;
        jump();
    };

    const keepDown = () => {
        if (C.replaying || !C.stick) return;
        if (document.visibilityState !== 'visible') {
            C.scroller.scrollTop = C.scroller.scrollHeight;
            return;
        }
        if (C.downFrame) return;
        const cur = C;
        cur.downFrame = requestAnimationFrame(() => {
            cur.downFrame = 0;
            if (C !== cur || !C.stick) return;
            if (!atEnd()) C.glidedAt = performance.now();
            C.scroller.scrollTo({ top: C.scroller.scrollHeight, behavior: 'smooth' });
        });
    };

    const follow = () => {
        C.stick = true;
        C.upAt = 0;
        C.unfolded.splice(0).forEach(fold);
        keepDown();
        jump();
    };

    const append = (markup) => {
        if (C.log.firstElementChild?.hasAttribute('data-chat-empty')) C.log.firstElementChild.remove();
        const tpl = document.createElement('template');
        tpl.innerHTML = markup.trim();
        const node = C.log.appendChild(tpl.content.firstElementChild);
        ui.icons(node);
        keepDown();
        return node;
    };

    const closeGroup = () => {
        const g = C.group;
        C.group = null;
        if (!g || g.querySelectorAll('[data-tool-row]').length < 3) return;
        if (!C.replaying && !C.stick && g.getBoundingClientRect().top < C.scroller.getBoundingClientRect().bottom) C.unfolded.push(g);
        else fold(g);
    };

    const fold = (g) => {
        const head = g.querySelector('[data-group-head]');
        head.classList.remove('hidden');
        head.classList.add('flex');
        head.querySelector('[data-group-count]').textContent = fmt.plural(g.querySelectorAll('[data-tool-row]').length, 'tool call');
        const body = g.querySelector('[data-group-body]');
        body.classList.add('hidden');
        g._rows = document.createDocumentFragment();
        g._rows.append(...body.children);
    };

    const notice = (icon, text, tone = 'overlay1') => {
        closeGroup();
        return append(`<li class="flex items-center gap-3 text-xs text-${tone} ${rise()}"><span class="h-px flex-1 bg-surface0"></span><i data-icon="${icon}" class="size-3.5 shrink-0"></i><span class="max-w-4/5 text-center wrap-anywhere">${ui.esc(text)}</span><span class="h-px flex-1 bg-surface0"></span></li>`);
    };

    const thumbs = (urls, cls = '') => (urls.length ? `<div class="flex flex-wrap gap-2 ${cls}">${urls.map((u) => `<button type="button" data-action="chat-image" data-src="${ui.esc(u)}" class="group relative overflow-hidden rounded-2xl bg-base ${ui.cls.focus}"><img src="${ui.esc(u.startsWith('/api/images/') ? `${u}?thumb` : u)}" alt="" loading="lazy" class="h-36 w-auto max-w-full object-contain"><span class="absolute right-2 bottom-2 flex size-7 items-center justify-center rounded-full bg-crust/70 text-text backdrop-blur-sm ${ui.cls.reveal}"><i data-icon="maximize-2" class="size-3.5"></i></span></button>`).join('')}</div>` : '');

    const sourceUrls = (content, type) => (Array.isArray(content) ? content.filter((b) => b.type === type && b.source?.type === 'url' && b.source.url).map((b) => b.source.url) : []);
    const imageUrls = (content) => sourceUrls(content, 'image');

    const docLinks = (urls) => (urls.length ? `<div class="flex flex-wrap justify-end gap-2">${urls.map((u) => ui.button('PDF', { icon: 'file-text', size: 'sm', action: 'chat-doc', attrs: `data-href="${ui.esc(u)}"` })).join('')}</div>` : '');

    const userBubble = (text, images = [], docs = []) => {
        closeGroup();
        C.turn.interrupted = null;
        C.turn.tools = 0;
        const li = append(`<li data-user class="group flex items-end justify-end gap-1 ${rise()}">
            ${ui.iconButton('copy', { tip: 'Copy', size: 'sm', action: 'chat-copy-prompt' })}
            <div class="flex max-w-5/6 min-w-0 flex-col items-end gap-2">${text ? '<div class="min-w-0 max-w-full rounded-3xl rounded-br-lg bg-surface0 px-4 py-2.5"><div class="markdown-body user-md"></div></div>' : ''}${thumbs(images, 'justify-end')}${docLinks(docs)}</div>
        </li>`);
        li.dataset.text = text;
        if (text) md.render(li.querySelector('.user-md'), text, { breaks: true, literal: true });
        keepDown();
    };

    const commandPrompt = (text) => {
        const tag = (name) => text.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]?.trim() || '';
        const name = tag('command-name') || `/${tag('command-message')}`;
        return [name, tag('command-args')].filter(Boolean).join(' ');
    };

    const userKind = (t) => USER_KINDS.find(([start]) => t.startsWith(start))?.[1] || 'prompt';

    const prompt = (text, images, m, docs = []) => {
        const t = text.trimStart();
        const kind = userKind(t);
        if (kind === 'command') return userBubble(commandPrompt(t));
        if (kind === 'stdout') return commandTile(t.replace(/<\/?local-command-stdout>/g, '').trim());
        if (kind === 'hidden') return;
        if (kind === 'notification') {
            const summary = t.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]?.trim();
            return notice('bell', summary || 'A background task finished');
        }
        if (kind === 'interrupt') return interrupted();
        if (m.isCompactSummary) return notice('shrink', 'Conversation compacted');
        userBubble(text, images, docs);
    };

    const interrupted = () => {
        endRows('<i data-icon="circle-x" class="size-3.5 text-red"></i>');
        C.turn.interrupted = notice('octagon-x', 'Interrupted', 'red');
    };

    const user = (m) => {
        if (m.isSynthetic || m.isReplay) return;
        const content = m.message?.content;
        if (m.parent_tool_use_id) {
            if (Array.isArray(content)) content.filter((c) => c.type === 'tool_result').forEach((c) => toolResult(m, c));
            return;
        }
        if (typeof content === 'string') return prompt(content, [], m);
        if (!Array.isArray(content)) return;
        const results = content.filter((c) => c.type === 'tool_result');
        results.forEach((c) => toolResult(m, c));
        if (results.length) return;
        const text = textOf(content);
        const images = imageUrls(content);
        const docs = sourceUrls(content, 'document');
        if (text || images.length || docs.length) prompt(text, images, m, docs);
    };

    const assistant = (m) => {
        const blocks = m.message?.content || [];
        if (m.message?.model === '<synthetic>' && m.local_command_run) return localCommand(m);
        for (const block of blocks) {
            if (m.parent_tool_use_id) agentBlock(m.parent_tool_use_id, block, m);
            else if (block.type === 'thinking' || block.type === 'redacted_thinking') thinking(m, block);
            else if (block.type === 'text') text(m, block);
            else if (block.type === 'tool_use') toolUse(m, block);
        }
    };

    const thinking = (m, block) => {
        closeGroup();
        const secs = ((m.thinking_duration_ms || 0) / 1000).toFixed(1);
        const has = block.thinking?.trim();
        const label = m.thinking_duration_ms ? `Thought for ${secs}s` : 'Thought';
        append(`<li class="${rise()}">
            <button type="button" ${has ? 'data-action="chat-detail"' : 'disabled'} class="group flex items-center gap-2 rounded-full py-1 pr-3 text-xs text-overlay1 transition-colors enabled:hover:text-text ${ui.cls.focus}">
                <i data-icon="brain" class="size-3.5"></i>${label}${has ? '<i data-icon="chevron-right" class="size-3.5 transition-transform group-aria-expanded:rotate-90"></i>' : ''}
            </button>
            ${has ? `<p data-detail class="mt-1 hidden border-l-2 border-surface0 pl-4 text-sm leading-relaxed whitespace-pre-wrap text-overlay1 italic">${ui.esc(block.thinking)}</p>` : ''}
        </li>`);
        C.activity = '';
        C.thinking = 0;
        renderStatus();
    };

    const text = (m, block) => {
        if (!block.text?.trim()) return;
        closeGroup();
        const id = m.message?.id || m.uuid || '';
        const last = C.log.lastElementChild;
        if (id && last?.dataset.msg === id && last.dataset.text !== undefined) {
            last.dataset.text += `\n\n${block.text}`;
            md.render(last.querySelector('article'), last.dataset.text);
        } else {
            const li = append(`<li data-msg="${ui.esc(id)}" class="${rise()}"><article class="markdown-body chat-reply"></article></li>`);
            li.dataset.text = block.text;
            md.render(li.querySelector('article'), block.text);
        }
        keepDown();
    };

    const toolUse = (m, block) => {
        C.turn.tools += 1;
        if (AGENT_TOOLS.has(block.name)) return agentStart(m, block);
        if (block.name === 'Workflow') return workflowStart(m, block);
        if (HIDDEN.has(block.name)) return;
        if (!C.group) {
            C.group = append(`<li class="${rise()}">
                <button type="button" data-group-head data-action="chat-group" class="group mb-1 hidden items-center gap-2 rounded-full py-1 pr-3 text-xs text-overlay1 transition-colors hover:text-text ${ui.cls.focus}"><i data-icon="wrench" class="size-3.5"></i><span data-group-count></span><i data-icon="chevron-right" class="size-3.5 transition-transform group-aria-expanded:rotate-90"></i></button>
                <ul data-group-body class="flex flex-col"></ul>
            </li>`);
        }
        const start = ts(m) || Date.now();
        const body = C.group.querySelector('[data-group-body]');
        body.insertAdjacentHTML('beforeend', toolRow(block, false, start));
        const el = body.lastElementChild;
        ui.icons(el);
        const row = { el, block, start };
        C.rows.set(block.id, row);
        C.running.add(row);
        C.activity = block.name === 'Bash' ? block.input?.description || 'Running a command' : `${block.name} ${toolArg(block)}`.trim();
        renderStatus();
        keepDown();
    };

    const toolRow = (block, nested, start) => {
        const [icon] = TOOLS[block.name] || ['wrench'];
        const value = toolArg(block);
        return `<li data-tool-row data-tool="${ui.esc(block.id)}">
            <button type="button" data-action="chat-detail" class="group flex ${nested ? 'h-7' : 'h-8'} w-full items-center gap-2.5 rounded-xl px-2 text-left text-sm transition-colors hover:bg-surface0/50 ${ui.cls.focus}">
                <i data-icon="${icon}" class="size-3.5 shrink-0 text-overlay1"></i>
                <span class="shrink-0 font-medium text-subtext1">${ui.esc(block.name)}</span>
                <span data-tip="${ui.esc(block.input?.description || value)}" ${block.input?.description ? '' : 'data-tip-truncate'} class="min-w-0 flex-1 truncate font-mono text-xs text-overlay1">${ui.esc(value)}</span>
                <span data-meta class="flex shrink-0 items-center gap-2 text-xs text-overlay1 tabular-nums">${block.name === 'Bash' ? `<span data-start="${start}"></span>` : ''}</span>
                <span data-state class="flex w-10 shrink-0 items-center justify-end gap-1 text-xs text-overlay0 tabular-nums">${ui.spinner('size-3.5 text-overlay1')}</span>
            </button>
            <div data-detail class="hidden pt-1 pb-2 pl-8"></div>
        </li>`;
    };

    const well = (content, cls = 'max-h-72') => `<pre data-scroll data-scroll-cue class="rounded-2xl bg-base ${cls} overflow-auto p-3 font-mono text-xs leading-relaxed text-subtext0">${content}</pre>`;

    const diff = (hunks) => {
        const rows = hunks.flatMap((h) => {
            let n = h.newStart;
            return (h.lines || []).map((l) => {
                const k = l[0];
                const tone = k === '+' ? 'bg-green/10 text-green' : k === '-' ? 'bg-red/10 text-red' : 'text-subtext0';
                const num = k === '-' ? '' : n++;
                return `<span class="select-none px-2 text-right text-overlay0 tabular-nums">${num}</span><span class="${tone} px-2 whitespace-pre">${ui.esc(l.slice(1)) || ' '}</span>`;
            });
        }).join('');
        return `<div data-scroll data-scroll-cue class="max-h-72 overflow-auto rounded-2xl bg-base py-2 font-mono text-xs leading-relaxed"><div class="grid min-w-max grid-cols-[auto_1fr]">${rows}</div></div>`;
    };

    const toolResult = (m, c) => {
        const agent = C.agents.get(c.tool_use_id);
        if (agent) return agentResult(agent, m, c);
        const row = C.rows.get(c.tool_use_id);
        if (!row) return;
        C.running.delete(row);
        const r = m.tool_use_result && typeof m.tool_use_result === 'object' ? m.tool_use_result : {};
        const { block, el } = row;
        if (FILE_TOOLS.has(block.name) && !C.replaying && !C.backlog) C.hooks.onFileChange?.();
        const state = el.querySelector('[data-state]');
        const meta = el.querySelector('[data-meta]');
        const detail = el.querySelector('[data-detail]');
        const end = ts(m);
        const dur = end && row.start ? end - row.start : 0;
        const contentText = textOf(c.content);
        state.innerHTML = c.is_error ? '<i data-icon="circle-x" class="size-3.5 text-red"></i>' : dur >= 1000 ? fmt.dur(dur) : '<i data-icon="check" class="size-3.5 text-overlay0"></i>';
        meta.innerHTML = '';
        if (block.name === 'Bash') {
            const out = [r.stdout, r.stderr].filter(Boolean).join('\n') || contentText;
            detail.innerHTML = well(`<span class="text-mauve">$</span> <span class="text-text">${ui.esc(block.input?.command)}</span>${out ? `\n${ui.esc(ansi(out))}` : ''}`);
        } else if (!c.is_error && (block.name === 'Edit' || block.name === 'MultiEdit' || (block.name === 'Write' && r.structuredPatch?.length))) {
            const lines = (r.structuredPatch || []).flatMap((h) => h.lines || []);
            const add = lines.filter((l) => l.startsWith('+')).length;
            const del = lines.filter((l) => l.startsWith('-')).length;
            meta.innerHTML = `<span class="text-green">+${add}</span>${del ? `<span class="text-red">-${del}</span>` : ''}`;
            detail.innerHTML = diff(r.structuredPatch || []);
        } else if (!c.is_error && block.name === 'Write') {
            const lines = String(block.input?.content || '').replace(/\n$/, '').split('\n');
            meta.innerHTML = `<span class="text-green">+${lines.length}</span>`;
            detail.innerHTML = diff([{ newStart: 1, lines: lines.map((l) => `+${l}`) }]);
        } else if (!c.is_error && block.name === 'Read' && r.file) {
            if (r.file.numLines) meta.innerHTML = `<span>${fmt.plural(r.file.numLines, 'line')}</span>`;
        } else if (contentText) {
            detail.innerHTML = well(ui.esc(ansi(contentText)), 'max-h-56');
        }
        const images = imageUrls(c.content);
        if (!images.length && r.file?.url) images.push(r.file.url);
        if (images.length) el.insertAdjacentHTML('beforeend', thumbs(images, 'pt-1 pb-2 pl-8'));
        if (!detail.innerHTML) el.querySelector('button').removeAttribute('data-action');
        ui.icons(el);
        if (!m.parent_tool_use_id) C.activity = waiting();
        renderStatus();
        keepDown();
    };

    const toolProgress = (m) => {
        if (m.parent_tool_use_id || !m.tool_name) return;
        const row = C.rows.get(m.tool_use_id);
        if (row?.block.name === 'Bash') C.activity = row.block.input?.description || 'Running a command';
        renderStatus();
    };

    const agentStart = (m, block) => {
        const id = m.message?.id || block.id;
        let group = C.groups.get(id);
        if (!group || !inLog(group)) {
            closeGroup();
            group = append(`<li class="${rise()}"><section class="rounded-3xl bg-surface0/50 p-2">
                <header class="flex items-center gap-2 px-2 pt-1 pb-2 text-xs text-overlay1"><i data-icon="bot" class="size-3.5"></i><span data-agent-count></span></header>
                <ul data-agents class="flex flex-col gap-1"></ul>
            </section></li>`);
            C.groups.set(id, group);
        }
        const list = group.querySelector('[data-agents]');
        const tone = AGENT_TONES[list.children.length % AGENT_TONES.length];
        const input = block.input || {};
        list.insertAdjacentHTML('beforeend', `<li data-agent="${ui.esc(block.id)}">
            <button type="button" data-action="chat-detail" class="group flex w-full items-center gap-3 rounded-2xl px-2 py-2 text-left transition-colors hover:bg-surface0/50 ${ui.cls.focus}">
                ${ui.tile('bot', tone, 'sm')}
                <span class="min-w-0 flex-1"><span class="flex items-center gap-2"><span class="${ui.cls.rowText} text-sm text-text">${ui.esc(input.description || 'Agent')}</span><span class="shrink-0 text-xs text-overlay0 max-sm:hidden">${ui.esc(input.subagent_type || '')}</span></span><span data-activity class="block truncate font-mono text-xs text-overlay1">Starting</span></span>
                <span data-agent-meta class="flex shrink-0 items-center gap-2 text-xs text-overlay1 tabular-nums"><span data-start="${ts(m) || Date.now()}"></span></span>
                <span data-state class="flex w-5 shrink-0 justify-end">${ui.spinner(`size-4 text-${tone}`)}</span>
            </button>
            <div data-detail class="hidden pb-2 sm:pl-13"><ul data-nested class="flex flex-col"></ul><div data-summary class="markdown-body chat-tile mt-2 rounded-2xl bg-surface0/50 px-4 py-3 empty:hidden"></div></div>
        </li>`);
        const el = list.lastElementChild;
        ui.icons(el);
        C.agents.set(block.id, { el, group, tone, done: false });
        group.querySelector('[data-agent-count]').textContent = fmt.plural(list.children.length, 'agent');
        group.setAttribute('data-live-task', '');
        C.activity = waiting();
        renderStatus();
        keepDown();
    };

    const runningAgents = (group) => [...C.agents.values()].filter((a) => a.group === group && !a.done).length;

    const waiting = () => {
        const left = [...C.agents.values()].filter((a) => !a.done).length;
        return left ? `Waiting on ${fmt.plural(left, 'agent')}` : '';
    };

    const agentBlock = (parent, block, m) => {
        const a = C.agents.get(parent);
        if (!a || block.type !== 'tool_use') return;
        const start = ts(m) || Date.now();
        const nested = a.el.querySelector('[data-nested]');
        nested.insertAdjacentHTML('beforeend', toolRow(block, true, start));
        const el = nested.lastElementChild;
        ui.icons(el);
        const row = { el, block, start };
        C.rows.set(block.id, row);
        C.running.add(row);
        a.el.querySelector('[data-activity]').textContent = `${block.name} ${toolArg(block)}`.trim();
    };

    const agentResult = (a, m, c) => {
        const r = m.tool_use_result && typeof m.tool_use_result === 'object' ? m.tool_use_result : {};
        if (c.is_error) return agentDone(a, { status: 'failed', summary: textOf(c.content) });
        if (r.status === 'completed' || r.totalDurationMs !== undefined) {
            return agentDone(a, { status: 'completed', tools: r.totalToolUseCount, tokens: r.totalTokens, ms: r.totalDurationMs, summary: textOf(r.content) || textOf(c.content) });
        }
        if (!a.done) a.el.querySelector('[data-activity]').textContent = 'Running in the background';
    };

    const agentDone = (a, { status, tools, tokens, ms, summary }) => {
        a.done = true;
        const icon = status === 'completed' ? '<i data-icon="check" class="size-4 text-overlay0"></i>' : status === 'stopped' || status === 'killed' ? '<i data-icon="circle-stop" class="size-4 text-peach"></i>' : '<i data-icon="circle-x" class="size-4 text-red"></i>';
        a.el.querySelector('[data-state]').innerHTML = icon;
        const parts = [];
        if (tools !== undefined) parts.push(`<span class="max-sm:hidden">${fmt.plural(tools, 'tool')}</span>`);
        if (tokens) parts.push(`<span class="max-sm:hidden">${fmt.tokens(tokens)}</span>`);
        if (ms) parts.push(`<span>${fmt.dur(ms)}</span>`);
        a.el.querySelector('[data-agent-meta]').innerHTML = parts.join('');
        const first = String(summary || '').trim();
        if (first) {
            a.el.querySelector('[data-activity]').textContent = first.split('\n')[0];
            md.render(a.el.querySelector('[data-summary]'), first);
        } else if (status === 'completed') {
            a.el.querySelector('[data-activity]').textContent = 'Done';
        }
        ui.icons(a.el);
        if (!runningAgents(a.group)) a.group.removeAttribute('data-live-task');
        C.activity = waiting();
        renderStatus();
    };

    const workflowTitle = (script = '') => script.match(/description\s*:\s*['"`]([^'"`]+)/)?.[1] || script.match(/name\s*:\s*['"`]([^'"`]+)/)?.[1] || 'Workflow';

    const workflowStart = (m, block) => {
        closeGroup();
        const start = ts(m) || Date.now();
        const li = append(`<li data-workflow="${ui.esc(block.id)}" data-live-task class="${rise()}"><section class="rounded-3xl bg-surface0/50 p-3">
            <header class="flex items-center gap-3 px-1">
                ${ui.tile('workflow', 'lavender', 'sm')}
                <span class="min-w-0 flex-1"><span data-wf-title data-tip="${ui.esc(workflowTitle(block.input?.script))}" data-tip-truncate class="block ${ui.cls.rowText} text-sm text-text">${ui.esc(workflowTitle(block.input?.script))}</span><span data-wf-sub class="block truncate font-mono text-xs text-overlay1">Starting</span></span>
                <span data-wf-state class="flex shrink-0 items-center gap-2 text-xs text-overlay1 tabular-nums">${ui.status('Running', 'green', { pulse: true })}<span data-start="${start}"></span></span>
                <span data-wf-stop></span>
            </header>
            <div data-wf-body class="mt-2 flex flex-col gap-2 empty:hidden"></div>
        </section></li>`);
        C.workflows.set(block.id, { el: li, done: false });
        keepDown();
    };

    const workflowTask = (wf, m) => {
        if (m.description) {
            const title = wf.el.querySelector('[data-wf-title]');
            title.textContent = title.dataset.tip = m.description;
        }
        if (m.workflow_name) wf.el.querySelector('[data-wf-sub]').textContent = m.workflow_name;
        if (!wf.done) paint(wf.el.querySelector('[data-wf-stop]'), ui.iconButton('square', { tip: 'Stop workflow', size: 'sm', variant: 'danger', action: 'chat-task-stop', attrs: `data-task="${ui.esc(m.task_id)}"` }));
    };

    const workflowProgress = (wf, progress) => {
        if (!Array.isArray(progress) || !progress.length) return;
        const phases = progress.filter((p) => p.type === 'workflow_phase');
        const agents = progress.filter((p) => p.type === 'workflow_agent');
        const isFailed = (a) => ['failed', 'error', 'killed', 'stopped'].includes(a.state);
        const isEnded = (a) => a.state === 'done' || isFailed(a);
        const row = (a) => {
            const done = a.state === 'done';
            const failed = isFailed(a);
            const icon = done ? '<i data-icon="check" class="size-3.5 text-overlay0"></i>' : failed ? '<i data-icon="circle-x" class="size-3.5 text-red"></i>' : ui.spinner('size-3.5 text-lavender');
            const time = isEnded(a) ? (a.durationMs ? fmt.dur(a.durationMs) : '') : a.startedAt ? `<span data-start="${a.startedAt}"></span>` : '';
            return `<li class="flex items-center gap-3 rounded-2xl px-2 py-1.5"><span class="flex size-4 shrink-0 items-center justify-center">${icon}</span><span data-tip="${ui.esc(a.promptPreview || '')}" class="min-w-0 flex-1 ${ui.cls.rowText} text-sm text-subtext1">${ui.esc(a.label || `Agent ${a.index}`)}</span><span class="shrink-0 text-xs text-overlay0 max-sm:hidden">${ui.esc(shortModel(a.model))}</span>${done && a.tokens ? `<span class="shrink-0 text-xs text-overlay0 tabular-nums max-sm:hidden">${fmt.tokens(a.tokens)}</span>` : ''}<span class="w-14 shrink-0 text-right text-xs text-overlay1 tabular-nums">${time}</span></li>`;
        };
        const section = (title, list) => (list.length ? `<section>${title ? `<p class="${ui.cls.label} px-2 pt-1 pb-1">${ui.esc(title)}</p>` : ''}<ul class="flex flex-col">${list.map(row).join('')}</ul></section>` : '');
        const placed = new Set();
        const body = phases.map((ph) => {
            const list = agents.filter((a) => a.phaseIndex === ph.index);
            list.forEach((a) => placed.add(a));
            return section(ph.title, list);
        }).join('') + section('', agents.filter((a) => !placed.has(a)));
        paint(wf.el.querySelector('[data-wf-body]'), body).querySelectorAll('[data-start]').forEach((n) => write(n, fmt.dur(Date.now() - Number(n.dataset.start))));
        if (!wf.done) {
            const running = agents.filter((a) => !isEnded(a)).length;
            wf.el.querySelector('[data-wf-sub]').textContent = [fmt.plural(agents.length, 'agent'), running ? `${running} running` : '', phases.length > 1 ? fmt.plural(phases.length, 'phase') : ''].filter(Boolean).join(' · ');
        }
    };

    const workflowDone = (wf, m) => {
        wf.done = true;
        workflowProgress(wf, m.workflow_progress);
        const label = ENDED[m.status] || ['Failed', 'red'];
        paint(wf.el.querySelector('[data-wf-state]'), `${ui.chip(label[0], { tone: label[1] })}${m.usage?.duration_ms ? `<span>${fmt.dur(m.usage.duration_ms)}</span>` : ''}`);
        paint(wf.el.querySelector('[data-wf-stop]'), '');
        if (m.usage?.total_tokens) wf.el.querySelector('[data-wf-sub]').textContent = `${wf.el.querySelector('[data-wf-sub]').textContent.split(' · ')[0]} · ${fmt.tokens(m.usage.total_tokens)} tokens`;
        wf.el.removeAttribute('data-live-task');
    };

    const bgStart = (m) => {
        closeGroup();
        const command = C.rows.get(m.tool_use_id)?.block.input?.command || '';
        const li = append(`<li data-bg="${ui.esc(m.task_id)}" data-live-task class="${rise()}"><section class="rounded-2xl bg-surface0/50 p-3">
            <header class="flex items-center gap-3">
                ${ui.tile('terminal', 'green', 'sm')}
                <span class="min-w-0 flex-1"><span data-tip="${ui.esc(m.description || 'Background command')}" data-tip-truncate class="block ${ui.cls.rowText} text-sm text-text">${ui.esc(m.description || 'Background command')}</span><span data-tip="${ui.esc(command)}" data-tip-truncate class="block truncate font-mono text-xs text-overlay1">${ui.esc(command)}</span></span>
                <span data-bg-state class="flex shrink-0 items-center gap-2 text-xs text-overlay1 tabular-nums">${ui.status('Running', 'green', { pulse: true })}<span data-start="${C.lastTs || Date.now()}"></span></span>
                <span data-bg-stop>${ui.iconButton('square', { tip: 'Stop', size: 'sm', variant: 'danger', action: 'chat-task-stop', attrs: `data-task="${ui.esc(m.task_id)}"` })}</span>
            </header>
            <pre data-tail data-scroll class="mt-3 hidden max-h-40 overflow-auto rounded-2xl bg-surface0 p-3 font-mono text-xs leading-relaxed text-subtext0"></pre>
        </section></li>`);
        C.tasks.get(m.task_id).card = li;
    };

    const bgDone = (card, status) => {
        if (!card.hasAttribute('data-live-task')) return;
        card.removeAttribute('data-live-task');
        const label = ENDED[status] || ['Failed', 'red'];
        const start = Number(card.querySelector('[data-bg-state] [data-start]')?.dataset.start || 0);
        paint(card.querySelector('[data-bg-state]'), `${ui.chip(label[0], { tone: label[1] })}${start ? `<span>${fmt.dur((C.replaying ? C.lastTs : Date.now()) - start)}</span>` : ''}`);
        card.querySelector('[data-bg-stop]').remove();
        if (!C.replaying && isLive()) tail(card);
    };

    const tail = async (card) => {
        const id = card.dataset.bg;
        if (C.tailing.has(id)) return;
        C.tailing.add(id);
        const cur = C;
        try {
            const r = await api.taskOutput(C.name, id);
            if (cur !== C || !r?.output) return;
            const pre = card.querySelector('[data-tail]');
            const text = `${r.truncated ? '…\n' : ''}${ansi(r.output).replace(/\n$/, '')}`;
            if (pre.textContent === text) return;
            const stick = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
            pre.classList.remove('hidden');
            pre.textContent = text;
            if (stick) pre.scrollTop = pre.scrollHeight;
        } catch {} finally {
            cur.tailing.delete(id);
        }
    };

    const pollTails = () => {
        if (covered() || !isLive()) return;
        C.log.querySelectorAll(':scope > [data-bg][data-live-task]').forEach((card) => tail(card));
    };

    const commandTile = (body) => {
        if (!body.trim()) return;
        closeGroup();
        const li = append(`<li class="rounded-2xl bg-surface0/50 px-4 py-3 ${rise()}"><article class="markdown-body chat-tile"></article></li>`);
        md.render(li.querySelector('article'), ansi(body), { breaks: true, literal: true });
        keepDown();
    };

    const localCommand = (m) => {
        const u = m.context_usage;
        if (u) return contextCard({ total: u.total_tokens, max: u.raw_max_tokens || u.max_tokens, categories: u.categories || [] });
        commandTile(textOf(m.message?.content));
    };

    const usedCategories = (list, total) => {
        const used = (list || []).filter((x) => x.kind === 'used' || x.kind === 'buffer').map((x) => ({ ...x, key: x.id || slug(x.name) }));
        const since = total - used.reduce((n, x) => n + (x.kind === 'used' ? x.tokens : 0), 0);
        if (used.length && since > 0) {
            const messages = used.find((x) => x.key === 'messages');
            if (messages) messages.tokens += since;
            else used.push({ name: 'Messages', key: 'messages', kind: 'used', tokens: since });
        }
        return used.map((x) => ({ ...x, tone: CONTEXT_TONES[x.key] || 'overlay0' }));
    };

    const contextCard = ({ total, max, categories }) => {
        if (!max) return;
        closeGroup();
        const used = usedCategories(categories, total);
        append(`<li class="${rise()}"><section class="rounded-3xl bg-surface0/50 p-4">
            <header class="mb-3 flex items-baseline gap-2"><span class="font-display text-2xl text-text tabular-nums">${fmt.tokens(total)}</span><span class="text-sm text-overlay1">of ${fmt.tokens(max)}</span><span class="ml-auto text-sm text-overlay1 tabular-nums">${Math.round((total / max) * 100)}%</span></header>
            <span class="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-surface0">${used.map((x) => `<span class="h-full bg-${x.tone}" style="width:${Math.max(0.4, (x.tokens / max) * 100)}%"></span>`).join('')}</span>
            <dl class="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">${used.map((x) => `<div class="flex min-w-0 items-center gap-2">${ui.dot(x.tone)}<dt class="truncate text-overlay1">${ui.esc(x.name)}</dt><dd class="ml-auto text-subtext1 tabular-nums">${fmt.tokens(x.tokens)}</dd></div>`).join('')}</dl>
        </section></li>`);
        keepDown();
    };

    const replyText = (rows) => {
        const from = rows.findLastIndex((n) => n.hasAttribute('data-user') || n.hasAttribute('data-footer'));
        return rows.slice(from + 1).filter((n) => n.dataset.msg !== undefined && n.dataset.text).map((n) => n.dataset.text).join('\n\n');
    };

    const result = (m) => {
        closeGroup();
        const { interrupted, tools } = C.turn;
        C.turn.interrupted = null;
        C.turn.tools = 0;
        if (m.local_command) return;
        if (m.subtype !== 'success') {
            if (!interrupted) {
                const labels = { error_during_execution: 'The turn ended with an error', error_max_turns: 'Stopped at the turn limit', error_max_budget_usd: 'Stopped at the budget limit' };
                notice('octagon-x', labels[m.subtype] || 'The turn failed', 'red');
                return;
            }
            if (!replyText([...C.older, ...C.log.children])) return;
        } else if (m.num_turns === 0) return;
        const usage = m.usage || {};
        const tokens = (usage.output_tokens || 0) + (usage.input_tokens || 0);
        const footer = append(`<li data-footer class="group -mt-2 flex items-center gap-3 px-1 text-xs text-overlay0 tabular-nums">
            ${m.duration_ms ? `<span class="flex items-center gap-1"><i data-icon="clock" class="size-3"></i>${fmt.dur(m.duration_ms)}</span>` : ''}
            ${tools ? `<span class="flex items-center gap-1"><i data-icon="wrench" class="size-3"></i>${tools}</span>` : ''}
            ${tokens ? `<span class="flex items-center gap-1"><i data-icon="arrow-down" class="size-3"></i>${fmt.tokens(tokens)}</span>` : ''}
            ${ui.iconButton('copy', { tip: 'Copy reply', size: 'sm', action: 'chat-copy-reply' })}
        </li>`);
        if (interrupted && interrupted === footer.previousElementSibling) interrupted.before(footer);
    };

    const conversationReset = () => {
        closeGroup();
        const keep = [...C.older, ...C.log.children].filter((li) => li.hasAttribute('data-live-task'));
        C.older = [];
        C.log.innerHTML = '';
        C.stick = true;
        notice('eraser', 'New conversation');
        keep.forEach((li) => C.log.appendChild(li));
    };

    const system = {
        session_state_changed(m) {
            const prev = C.turnState;
            C.turnState = m.state;
            if (m.state === 'running' && prev !== 'running' && prev !== 'requires_action') {
                C.turn.start = C.replaying ? C.lastTs || Date.now() : Date.now();
                C.thinking = 0;
                C.activity = '';
            }
            if (m.state === 'idle') {
                C.activity = '';
                C.thinking = 0;
            }
            renderStatus();
        },
        thinking_tokens(m) {
            C.thinking = m.estimated_tokens || 0;
            if (C.activity === 'Thinking') return showThinking();
            C.activity = 'Thinking';
            renderStatus();
        },
        compact_boundary(m) {
            const meta = m.compact_metadata || {};
            notice('shrink', !meta.pre_tokens ? 'Compacted' : meta.post_tokens ? `Compacted ${fmt.tokens(meta.pre_tokens)} to ${fmt.tokens(meta.post_tokens)}` : `Compacted from ${fmt.tokens(meta.pre_tokens)}`);
        },
        task_started(m) {
            C.tasks.set(m.task_id, { description: m.description });
            if (m.task_type === 'local_bash' && m.is_backgrounded !== false) bgStart(m);
            const wf = C.workflows.get(m.tool_use_id);
            if (wf) workflowTask(wf, m);
        },
        task_progress(m) {
            const a = C.agents.get(m.tool_use_id);
            if (a && !a.done && m.description) a.el.querySelector('[data-activity]').textContent = m.description;
            const wf = C.workflows.get(m.tool_use_id);
            if (wf) workflowProgress(wf, m.workflow_progress);
        },
        task_notification(m) {
            const t = C.tasks.get(m.task_id);
            const a = C.agents.get(m.tool_use_id);
            if (a) agentDone(a, { status: m.status, tools: m.usage?.tool_uses, tokens: m.usage?.total_tokens, ms: m.usage?.duration_ms, summary: m.summary });
            const wf = C.workflows.get(m.tool_use_id);
            if (wf) workflowDone(wf, m);
            if (t?.card) {
                bgDone(t.card, m.status);
                notice(m.status === 'completed' ? 'circle-check' : 'circle-stop', `${t.description} ${m.status === 'killed' ? 'stopped' : m.status}`, m.status === 'completed' ? 'overlay1' : 'peach');
            }
            renderStatus();
        },
        background_tasks_changed(m) {
            const running = new Set((m.tasks || []).map((t) => t.task_id));
            for (const [id, t] of C.tasks) {
                if (t.card && !running.has(id)) bgDone(t.card, 'completed');
            }
        },
        local_command_output(m) {
            commandTile(String(m.content || ''));
        },
        informational(m) {
            notice(m.level === 'warning' ? 'triangle-alert' : 'info', ansi(m.content || m.message || ''), m.level === 'warning' ? 'peach' : 'overlay1');
        },
        api_retry(m) {
            notice('refresh-cw', `Retrying, attempt ${m.attempt} of ${m.max_retries}`, 'peach');
        },
        permission_denied(m) {
            notice('shield-x', `${m.tool_name || 'A tool'} was denied`, 'peach');
        },
        model_refusal_fallback(m) {
            notice('sparkles', m.fallback_model ? `Fell back to ${m.fallback_model}` : 'The model declined and fell back', 'peach');
        },
        session_writes_lost() {
            notice('triangle-alert', 'Some transcript writes were lost', 'peach');
        },
        commands_changed(m) {
            if (C.init && Array.isArray(m.commands)) C.init.commands = m.commands;
        },
    };

    const cardFrame = (id, icon, title, sub, body, footer) => `<li data-approval="${ui.esc(id)}" class="${rise()}"><section data-card class="rounded-3xl bg-yellow/10 p-4 transition-colors">
        <header class="mb-3 flex items-start gap-3">${ui.tile(icon, 'yellow', 'sm')}<div class="min-w-0 flex-1 pt-1.5"><h3 data-card-title class="text-sm font-medium text-text wrap-anywhere">${title}</h3>${sub}</div></header>
        <div data-card-body>${body}</div>
        <footer data-decide class="mt-3 flex flex-wrap items-center justify-end gap-2">${footer}</footer>
    </section></li>`;

    const requestMeta = (r) => {
        const rows = [];
        if (r.agent_id) {
            const t = C.tasks.get(r.agent_id);
            rows.push(['bot', t ? `Asked by subagent ${t.description}` : 'Asked by a subagent']);
        }
        if (r.mcp_server) rows.push(['plug', `MCP server ${r.mcp_server.name || r.mcp_server}`]);
        if (r.decision_reason) rows.push(['shield-alert', ansi(r.decision_reason)]);
        if (r.blocked_path) rows.push(['folder-lock', r.blocked_path, true]);
        if (r.expires_at) rows.push(['clock', `Will be denied ${fmt.when(r.expires_at)} if nobody answers`, false, 'data-expires']);
        return rows.length ? `<ul class="mt-3 flex flex-col gap-1.5">${rows.map(([icon, t, mono, attrs = '']) => `<li ${attrs} class="flex items-start gap-2 text-xs text-overlay1"><i data-icon="${icon}" class="mt-px size-3.5 shrink-0"></i><span class="min-w-0 wrap-anywhere ${mono ? 'font-mono' : ''}">${ui.esc(t)}</span></li>`).join('')}</ul>` : '';
    };

    const requestWell = (tool, input) => {
        const wrapped = (content) => well(content, 'max-h-56 whitespace-pre-wrap wrap-anywhere');
        if (tool === 'Bash') return wrapped(`<span class="text-mauve">$</span> <span class="text-text">${ui.esc(input.command)}</span>`);
        if (tool === 'Write') return `<p class="mb-2 truncate px-1 font-mono text-xs text-subtext1">${ui.esc(shortPath(input.file_path))}</p>${diff([{ newStart: 1, lines: String(input.content || '').replace(/\n$/, '').split('\n').map((l) => `+${l}`) }])}`;
        if (tool === 'Edit') return `<p class="mb-2 truncate px-1 font-mono text-xs text-subtext1">${ui.esc(shortPath(input.file_path))}</p>${diff([{ newStart: 1, lines: [...String(input.old_string || '').split('\n').map((l) => `-${l}`), ...String(input.new_string || '').split('\n').map((l) => `+${l}`)] }])}`;
        if (tool === 'WebFetch') return wrapped(`<span class="text-blue">${ui.esc(input.url)}</span>${input.prompt ? `\n${ui.esc(input.prompt)}` : ''}`);
        if (tool === 'Read') return wrapped(ui.esc(shortPath(input.file_path)));
        return wrapped(ui.esc(JSON.stringify(input, null, 2)));
    };

    const suggestion = (r) => {
        const list = r.permission_suggestions || [];
        if (!list.length || r.suppress_always_allow_rule) return null;
        const s = list[0];
        if (s.type === 'setMode') return { label: s.mode === 'acceptEdits' ? 'Allow, and accept edits this session' : `Allow, and switch to ${modeLabel(s.mode)}` };
        if (s.type === 'addDirectories') return { label: 'Allow, and add the directory', hint: (s.directories || []).join(', ') };
        if (s.type === 'addRules') {
            const rules = s.rules || [];
            const domain = rules.length === 1 && /^domain:/.test(rules[0].ruleContent || '') ? rules[0].ruleContent.slice(7) : '';
            return { label: domain ? `Always allow ${domain}` : 'Always allow', hint: rules.map((x) => (x.ruleContent ? `${x.toolName}(${x.ruleContent})` : x.toolName)).join(', ') };
        }
        return { label: 'Always allow' };
    };

    const approval = (m) => {
        const r = m.request || {};
        if (!m.request_id || C.approvals.has(m.request_id)) return;
        closeGroup();
        let card;
        if (r.subtype === 'elicitation') card = elicitationCard(m);
        else if (r.tool_name === 'AskUserQuestion') card = questionCard(m);
        else if (r.tool_name === 'ExitPlanMode') card = planCard(m);
        else card = actionCard(m);
        C.approvals.set(m.request_id, { el: card, request: m, resolved: false, busy: false });
        if (!C.replaying && C.stick) {
            keepDown();
            if (!r.default_to_no && document.activeElement !== C.input) card.querySelector('[data-focus]')?.focus({ preventScroll: true });
        }
    };

    const actionCard = (m) => {
        const r = m.request;
        const input = r.input || {};
        const title = r.title ? ui.esc(ansi(r.title)) : `Allow ${ui.esc(r.display_name || r.tool_name)}?`;
        const sub = r.description ? `<p class="mt-0.5 text-xs text-overlay1 wrap-anywhere">${ui.esc(ansi(r.description))}</p>` : '';
        const always = suggestion(r);
        const footer = `${ui.button('Deny', { variant: 'ghost', size: 'sm', attrs: 'data-decision="deny"' })}
            ${always ? ui.button(always.label, { size: 'sm', tip: always.hint || '', attrs: 'data-decision="always"' }) : ''}
            ${ui.button('Allow', { icon: 'check', variant: r.default_to_no ? 'secondary' : 'primary', size: 'sm', attrs: 'data-decision="allow" data-focus' })}`;
        const li = append(cardFrame(m.request_id, 'shield-question', title, sub, requestWell(r.tool_name, input) + requestMeta(r), footer));
        li.addEventListener('click', (e) => {
            const b = e.target.closest('[data-decision]');
            if (!b || b.disabled) return;
            const d = b.dataset.decision;
            if (d === 'deny') decide(m.request_id, { behavior: 'deny', message: 'The user denied this in ClaudeX.' });
            else if (d === 'always') decide(m.request_id, { behavior: 'allow', updatedPermissions: r.permission_suggestions });
            else decide(m.request_id, { behavior: 'allow' });
        });
        return li;
    };

    const planCard = (m) => {
        const r = m.request;
        const input = r.input || {};
        const always = suggestion(r);
        const body = `<div data-scroll class="max-h-112 overflow-y-auto rounded-2xl bg-base px-5 py-4"><article class="markdown-body chat-tile"></article></div>
            ${input.planFilePath ? `<p data-tip="${ui.esc(input.planFilePath)}" data-tip-truncate class="mt-2 truncate px-1 font-mono text-xs text-overlay1">${ui.esc(input.planFilePath)}</p>` : ''}
            <div data-plan-feedback hidden class="mt-3">${ui.textarea({ name: 'plan-feedback', rows: 3, placeholder: 'What should change in the plan?' })}</div>
            ${requestMeta(r)}`;
        const footer = `${ui.button('Keep planning', { variant: 'ghost', size: 'sm', attrs: 'data-plan="keep"' })}
            ${always ? ui.button(always.label.replace(/^Allow/, 'Approve'), { size: 'sm', attrs: 'data-plan="always"' }) : ''}
            ${ui.button('Approve', { icon: 'check', variant: 'primary', size: 'sm', attrs: 'data-plan="approve" data-focus' })}`;
        const li = append(cardFrame(m.request_id, 'list-checks', 'Approve the plan?', '', body, footer));
        md.render(li.querySelector('article'), String(input.plan || ''));
        li.addEventListener('click', (e) => {
            const b = e.target.closest('[data-plan]');
            if (!b || b.disabled) return;
            const box = li.querySelector('[data-plan-feedback]');
            if (b.dataset.plan === 'keep') {
                if (box.hidden) {
                    box.hidden = false;
                    b.querySelector('span').textContent = 'Send feedback';
                    box.querySelector('textarea').focus();
                    return;
                }
                const note = box.querySelector('textarea').value.trim();
                decide(m.request_id, { behavior: 'deny', message: note || 'Keep planning.' });
            } else if (b.dataset.plan === 'always') {
                decide(m.request_id, { behavior: 'allow', updatedInput: input, updatedPermissions: r.permission_suggestions });
            } else {
                decide(m.request_id, { behavior: 'allow', updatedInput: input });
            }
        });
        return li;
    };

    const questionCard = (m) => {
        const qs = m.request.input?.questions || [];
        const li = append(cardFrame(m.request_id, 'message-circle-question', ui.esc(qs[0]?.question || 'Question'), '', '', ''));
        li._q = { step: 0, focus: null, clicked: false, answers: qs.map(() => ({ picked: [], other: '', otherOn: false })) };
        drawQuestion(li, m);
        li.addEventListener('click', (e) => onQuestion(li, m, e));
        li.addEventListener('ui-change', (e) => onPick(li, m, e.detail));
        li.addEventListener('input', (e) => {
            if (!e.target.matches('[data-q-other-text]')) return;
            li._q.answers[li._q.step].other = e.target.value;
            drawQuestionFooter(li, m);
        });
        li.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.target.matches('[data-q-other-text]')) {
                e.preventDefault();
                li.querySelector('[data-q-act="next"], [data-q-act="submit"]')?.click();
            }
        });
        const preview = (e) => {
            const opt = e.target.closest?.('[data-card-body] [role="radio"], [data-card-body] [role="checkbox"]');
            if (!opt || opt.dataset.value === 'other' || li._q.focus === opt.dataset.value) return;
            li._q.focus = opt.dataset.value;
            drawPreview(li, m);
        };
        li.addEventListener('mouseover', preview);
        li.addEventListener('focusin', preview);
        return li;
    };

    const answered = (a) => a.picked.length > 0 || (a.otherOn && a.other.trim() !== '');
    const answerText = (a) => [...a.picked, ...(a.otherOn && a.other.trim() ? [a.other.trim()] : [])].join(', ');

    const checkTile = (o) => ui.checkbox({ name: `q-pick:${o.value}`, label: o.label, hint: o.hint, checked: o.on, card: true, attrs: `data-value="${o.value}"` });

    const drawQuestion = (li, m) => {
        const qs = m.request.input.questions;
        const st = li._q;
        const q = qs[st.step];
        const a = st.answers[st.step];
        const options = (q.options || []).map((o, i) => ({ value: String(i), label: o.label, hint: o.description, on: a.picked.includes(o.label) }));
        const other = { value: 'other', label: 'Other', hint: 'Type your own answer', on: a.otherOn };
        li.querySelector('[data-card-title]').textContent = q.question;
        const choices = q.multiSelect
            ? `<p class="mb-2 px-1 text-xs text-overlay1">Pick any that apply.</p><div class="grid grid-cols-1 gap-2 sm:grid-cols-2">${[...options, other].map(checkTile).join('')}</div>`
            : ui.choices({ name: 'q-answer', value: [...options, other].find((o) => o.on)?.value, columns: 2, options: [...options, other] });
        li.querySelector('[data-card-body]').innerHTML = `<div data-q-steps class="mb-3 flex flex-wrap gap-1.5 empty:hidden"></div>${choices}<input name="question-other" data-q-other-text hidden class="${ui.cls.input} mt-2" value="${ui.esc(a.other)}" placeholder="Your answer" spellcheck="true" autocomplete="off"><div data-q-preview class="mt-3 empty:hidden"></div>`;
        const radios = [...li.querySelectorAll('[data-card-body] [role="radio"]')];
        if (radios.length && !radios.some((r) => r.tabIndex === 0)) radios[0].tabIndex = 0;
        li.querySelector('[data-card-body] [role="radio"][tabindex="0"], [data-card-body] [role="checkbox"]')?.setAttribute('data-focus', '');
        drawAnswer(li, m);
        ui.icons(li);
    };

    const drawAnswer = (li, m) => {
        const qs = m.request.input.questions;
        const st = li._q;
        const a = st.answers[st.step];
        const steps = li.querySelector('[data-q-steps]');
        steps.innerHTML = qs.length > 1 ? qs.map((x, i) => `<button type="button" data-q-step="${i}" class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${ui.cls.focus} ${i === st.step ? 'bg-mauve/15 text-mauve' : 'bg-surface0 text-subtext0 hover:bg-surface1'}">${answered(st.answers[i]) ? '<i data-icon="check" class="size-3"></i>' : ''}${ui.esc(x.header || `Question ${i + 1}`)}</button>`).join('') : '';
        ui.icons(steps);
        li.querySelector('[data-q-other-text]').hidden = !a.otherOn;
        drawPreview(li, m);
        drawQuestionFooter(li, m);
    };

    const drawPreview = (li, m) => {
        const q = m.request.input.questions[li._q.step];
        const a = li._q.answers[li._q.step];
        const options = q.options || [];
        const o = li._q.focus === null ? options.find((x) => x.label === a.picked[0]) : options[Number(li._q.focus)];
        const host = li.querySelector('[data-q-preview]');
        if (host) host.innerHTML = o?.preview ? well(ui.esc(o.preview), 'max-h-64') : '';
    };

    const drawQuestionFooter = (li, m) => {
        const qs = m.request.input.questions;
        const st = li._q;
        const last = st.step === qs.length - 1;
        const footer = li.querySelector('[data-decide]');
        footer.innerHTML = `${ui.button('Dismiss', { variant: 'ghost', size: 'sm', attrs: 'data-q-act="dismiss"' })}
            ${st.step > 0 ? ui.button('Back', { variant: 'ghost', size: 'sm', icon: 'chevron-left', attrs: 'data-q-act="back"' }) : ''}
            ${last
                ? ui.button('Submit', { icon: 'check', variant: 'primary', size: 'sm', disabled: !st.answers.every(answered), attrs: 'data-q-act="submit"' })
                : ui.button('Next', { icon: 'chevron-right', size: 'sm', disabled: !answered(st.answers[st.step]), attrs: 'data-q-act="next"' })}`;
        ui.icons(footer);
    };

    const onPick = (li, m, { name, value }) => {
        const a = C.approvals.get(m.request_id);
        if (!a || a.resolved || a.busy) return;
        const qs = m.request.input.questions;
        const st = li._q;
        const options = qs[st.step].options || [];
        const ans = st.answers[st.step];
        const clicked = st.clicked;
        st.clicked = false;
        st.focus = null;
        if (name === 'q-answer') {
            ans.otherOn = value === 'other';
            ans.picked = ans.otherOn ? [] : [options[Number(value)].label];
            if (clicked && !ans.otherOn && st.step < qs.length - 1) {
                st.step += 1;
                return drawQuestion(li, m);
            }
        } else if (name?.startsWith('q-pick:')) {
            const key = name.slice('q-pick:'.length);
            const label = options[Number(key)]?.label;
            if (key === 'other') ans.otherOn = value;
            else ans.picked = value ? [...ans.picked, label] : ans.picked.filter((x) => x !== label);
        } else return;
        drawAnswer(li, m);
        if (clicked && ans.otherOn) li.querySelector('[data-q-other-text]')?.focus();
    };

    const onQuestion = (li, m, e) => {
        const a = C.approvals.get(m.request_id);
        if (!a || a.resolved || a.busy) return;
        const qs = m.request.input.questions;
        const st = li._q;
        st.clicked = Boolean(e.target.closest('[data-card-body] [role="radio"], [data-card-body] [role="checkbox"]'));
        const step = e.target.closest('[data-q-step]');
        const act = e.target.closest('[data-q-act]');
        if (step) st.step = Number(step.dataset.qStep);
        else if (act?.dataset.qAct === 'back') st.step -= 1;
        else if (act?.dataset.qAct === 'next') st.step += 1;
        else if (act?.dataset.qAct === 'dismiss') return decide(m.request_id, { behavior: 'deny', message: 'The user dismissed the question.' });
        else if (act?.dataset.qAct === 'submit') {
            const answers = Object.fromEntries(qs.map((x, i) => [x.question, answerText(st.answers[i])]));
            return decide(m.request_id, { behavior: 'allow', updatedInput: { ...m.request.input, answers } });
        } else return;
        st.focus = null;
        drawQuestion(li, m);
        li.querySelector('[data-q-other-text]:not([hidden])')?.focus();
    };

    const optionsOf = (p) => {
        const titled = p.oneOf || p.anyOf;
        if (Array.isArray(titled)) return titled.map((o) => ({ value: String(o.const), label: o.title || String(o.const) }));
        return Array.isArray(p.enum) ? p.enum.map((v, i) => ({ value: String(v), label: p.enumNames?.[i] || String(v) })) : null;
    };

    const picksOf = (p) => (p.type === 'array' ? optionsOf(p.items || {}) : null);

    const pickError = (p, count, required) => {
        if (!count) return required ? 'Required' : '';
        if (count < p.minItems) return `Pick at least ${p.minItems}`;
        return count > p.maxItems ? `Pick at most ${p.maxItems}` : '';
    };

    const elicitationCard = (m) => {
        const r = m.request;
        const id = m.request_id;
        const name = r.title || r.display_name || r.mcp_server_name || '';
        const title = ui.esc(ansi(name || 'MCP server'));
        const sub = name ? `<p class="mt-0.5 text-xs text-overlay1">${ui.esc(r.mcp_server_name && r.mcp_server_name !== name ? `MCP server ${r.mcp_server_name}` : 'MCP server')}</p>` : '';
        const show = (footer) => {
            const li = append(cardFrame(id, 'plug', title, sub, body, footer));
            const message = li.querySelector('[data-el-message]');
            if (message) md.render(message, ansi(r.message), { breaks: true, literal: true, untrusted: true }).then(() => C && keepDown());
            return li;
        };
        let body = r.message ? `<article data-el-message class="markdown-body chat-tile mb-3"><p class="whitespace-pre-wrap">${ui.esc(ansi(r.message))}</p></article>` : '';
        let footer;
        const link = ['http:', 'https:'].includes(URL.parse(r.url || '')?.protocol) ? r.url : '';
        if (r.mode === 'url') {
            if (link) body += `<a href="${ui.esc(link)}" target="_blank" rel="noopener noreferrer" class="block rounded-2xl bg-base px-4 py-3 font-mono text-xs wrap-anywhere text-blue hover:underline ${ui.cls.focus}">${ui.esc(link)}</a>`;
            else if (r.url) body += `<p class="rounded-2xl bg-base px-4 py-3 font-mono text-xs wrap-anywhere text-subtext0">${ui.esc(r.url)}</p>`;
            footer = `${ui.button('Decline', { variant: 'ghost', size: 'sm', attrs: 'data-el="decline"' })}${link ? ui.button('Open link', { icon: 'external-link', size: 'sm', attrs: 'data-el="open"' }) : ''}${ui.button('Done', { icon: 'check', variant: 'primary', size: 'sm', attrs: 'data-el="accept" data-focus' })}`;
        } else {
            const schema = r.requested_schema || {};
            const props = schema.properties || {};
            const order = r.property_order?.length ? r.property_order : Object.keys(props);
            const required = new Set(schema.required || []);
            const field = (key) => {
                const p = props[key] || {};
                const label = `${p.title || key}${required.has(key) ? ' *' : ''}`;
                const name = `el:${id}:${key}`;
                const options = optionsOf(p);
                const picks = picksOf(p);
                let control;
                if (picks) control = `<div data-name="${ui.esc(name)}" class="grid grid-cols-1 gap-2 sm:grid-cols-2">${picks.map((o) => ui.checkbox({ name: `${name}:${o.value}`, label: o.label, checked: !!p.default?.includes?.(o.value), card: true, attrs: `data-value="${ui.esc(o.value)}"` })).join('')}</div>`;
                else if (options) control = ui.select({ name, value: p.default !== undefined ? String(p.default) : '', placeholder: 'Choose', options });
                else if (p.type === 'boolean') control = `<span class="flex h-10 items-center">${ui.toggle({ name, checked: !!p.default, label })}</span>`;
                else if (p.type === 'number' || p.type === 'integer') control = ui.input({ name, value: p.default ?? '', attrs: 'inputmode="decimal"' });
                else control = ui.input({ name, type: p.format === 'email' ? 'email' : 'text', value: p.default ?? '' });
                const html = ui.field(label, control, { hint: ui.esc(p.description || ''), group: p.type === 'boolean' || !!picks, labelCls: 'text-sm text-text' });
                return picks ? `<div class="sm:col-span-2">${html}</div>` : html;
            };
            body += `<div class="grid gap-3 sm:grid-cols-2">${order.map(field).join('')}</div>`;
            footer = `${ui.button('Decline', { variant: 'ghost', size: 'sm', attrs: 'data-el="decline"' })}${ui.button('Submit', { icon: 'check', variant: 'primary', size: 'sm', attrs: 'data-el="accept" data-focus' })}`;
            const li = show(footer);
            li.addEventListener('click', (e) => {
                const b = e.target.closest('[data-el]');
                if (!b || b.disabled) return;
                if (b.dataset.el === 'decline') return decide(id, { action: 'decline' });
                const content = {};
                let invalid = null;
                for (const key of order) {
                    const p = props[key] || {};
                    const box = li.querySelector(`[data-name="${CSS.escape(`el:${id}:${key}`)}"]`);
                    if (picksOf(p)) {
                        const picked = [...box.querySelectorAll('[aria-checked="true"]')].map((c) => c.dataset.value);
                        const error = pickError(p, picked.length, required.has(key));
                        ui.invalid(box, error);
                        if (error) invalid ??= box.querySelector('button');
                        else if (picked.length) content[key] = picked;
                        continue;
                    }
                    const raw = ui.value(li, `el:${id}:${key}`);
                    let v = raw;
                    if (p.type === 'number' || p.type === 'integer') v = raw.trim() === '' ? undefined : Number(raw);
                    else if (p.type !== 'boolean' && raw === '') v = undefined;
                    if (Number.isNaN(v)) {
                        invalid ??= box;
                        if (box) ui.invalid(box, 'Enter a number');
                    } else if (v === undefined && required.has(key)) {
                        invalid ??= box;
                        if (box) ui.invalid(box, 'Required');
                    } else if (box) ui.invalid(box);
                    if (v !== undefined) content[key] = v;
                }
                if (invalid) invalid.focus();
                else decide(id, { action: 'accept', content });
            });
            return li;
        }
        const li = show(footer);
        li.addEventListener('click', (e) => {
            const b = e.target.closest('[data-el]');
            if (!b || b.disabled) return;
            if (b.dataset.el === 'open') return window.open(link, '_blank', 'noopener,noreferrer');
            decide(id, { action: b.dataset.el });
        });
        return li;
    };

    const setBusy = (el, on) => el.querySelectorAll('button, input, textarea').forEach((b) => { b.disabled = on; });

    const decide = async (id, payload) => {
        const a = C.approvals.get(id);
        if (!a || a.resolved || a.busy) return;
        a.busy = true;
        setBusy(a.el, true);
        const cur = C;
        try {
            await api.answer(C.name, id, payload);
            if (cur === C) resolveApproval({ request_id: id, response: payload });
        } catch (err) {
            if (cur !== C) return;
            a.busy = false;
            if (a.resolved) return;
            setBusy(a.el, false);
            if (/no such pending/i.test(err.message)) return;
            ui.toast(`Answer failed: ${err.message}`, { kind: 'error' });
        }
    };

    const outcome = (r, data) => {
        if (data.cancelled) return ['Withdrawn', 'neutral', 'undo-2'];
        const res = data.response || {};
        if (r.subtype === 'elicitation') return { accept: ['Submitted', 'green', 'check'], decline: ['Declined', 'red', 'x'] }[res.action] || ['Cancelled', 'neutral', 'x'];
        const allow = res.behavior === 'allow';
        if (r.tool_name === 'AskUserQuestion') return allow ? ['Answered', 'green', 'check'] : ['Dismissed', 'neutral', 'x'];
        if (r.tool_name === 'ExitPlanMode') return allow ? ['Approved', 'green', 'check'] : ['Kept planning', 'neutral', 'pencil'];
        if (data.expired) return ['Denied, no answer', 'neutral', 'clock'];
        if (!allow) return ['Denied', 'red', 'x'];
        const perms = res.updatedPermissions || [];
        if (perms[0]?.type === 'setMode' && perms[0].mode === 'acceptEdits') return ['Allowed, accepting edits', 'green', 'check'];
        return perms.length ? ['Always allowed', 'green', 'check-check'] : ['Allowed', 'green', 'check'];
    };

    const resolveApproval = (data) => {
        const a = C.approvals.get(data.request_id);
        if (!a || a.resolved) return;
        a.resolved = true;
        const r = a.request.request || {};
        const res = data.response || {};
        const card = a.el.querySelector('[data-card]');
        card.classList.replace('bg-yellow/10', 'bg-surface0/50');
        const [label, tone, icon] = outcome(r, data);
        const answers = r.tool_name === 'AskUserQuestion' ? res.updatedInput?.answers : null;
        if (answers) {
            const qs = r.input?.questions || [];
            a.el.querySelector('[data-card-title]').textContent = qs.length > 1 ? `${qs.length} questions` : qs[0]?.question || 'Question';
            a.el.querySelector('[data-card-body]').innerHTML = `<dl class="flex flex-col gap-2">${qs.map((q) => `<div class="flex flex-wrap items-baseline gap-2">${qs.length > 1 ? `<dt>${ui.chip(q.header || q.question)}</dt>` : ''}<dd class="min-w-0 text-sm text-text wrap-anywhere">${ui.esc(answers[q.question] ?? '')}</dd></div>`).join('')}</dl>`;
        } else if (r.tool_name === 'AskUserQuestion') {
            a.el.querySelector('[data-card-body]').classList.add('opacity-50');
        }
        const note = res.behavior === 'deny' && r.tool_name === 'ExitPlanMode' && res.message ? `<p class="mr-auto min-w-0 text-xs text-overlay1 italic wrap-anywhere">${ui.esc(res.message)}</p>` : '';
        a.el.querySelectorAll('[data-plan-feedback]').forEach((f) => { f.hidden = true; });
        a.el.querySelector('[data-expires]')?.remove();
        setBusy(a.el.querySelector('[data-card-body]'), true);
        const footer = a.el.querySelector('[data-decide]');
        footer.innerHTML = `${note}${ui.chip(label, { tone, icon })}`;
        ui.icons(a.el);
        ui.cursor.resolveAt();
    };

    const collectTimers = (records) => {
        for (const r of records) {
            for (const n of r.addedNodes) {
                if (n.nodeType !== Node.ELEMENT_NODE) continue;
                if (n.hasAttribute('data-start')) C.timers.add(n);
                for (const t of n.querySelectorAll('[data-start]')) C.timers.add(t);
            }
        }
    };

    const write = (n, text) => {
        if (n.textContent !== text) n.textContent = text;
    };

    const covered = () => !C || C.deck.hidden || ui.modal.stack.length > 0 || document.visibilityState !== 'visible';

    const tick = () => {
        if (covered()) return;
        const now = Date.now();
        collectTimers(C.added.takeRecords());
        for (const n of C.timers) {
            if (n.isConnected) write(n, fmt.dur(now - Number(n.dataset.start)));
            else C.timers.delete(n);
        }
        const t = $('[data-turn-elapsed]');
        if (t && C.turn.start) write(t, fmt.dur(now - C.turn.start));
        C.foot.querySelectorAll('[data-later-at]').forEach((n) => {
            const left = Number(n.dataset.laterAt) - now;
            write(n, left > 0 ? `in ${fmt.dur(left)}` : C.snap?.agents ? `Waiting for ${fmt.plural(C.snap.agents, 'agent')}` : 'Due');
        });
    };

    const saveDraft = (c = C) => {
        try {
            if (c.input.value) localStorage.setItem(draftKey(c.name), c.input.value);
            else localStorage.removeItem(draftKey(c.name));
        } catch {}
    };

    const isWord = (c) => Boolean(c) && !/\s/.test(c);
    const spaced = (v, from, to, text) => `${isWord(v[from - 1]) ? ' ' : ''}${text}${isWord(v[to]) ? ' ' : ''}`;

    const receive = (name, text) => {
        const c = C?.name === name ? C : parked.get(name);
        if (!c) {
            const saved = localStorage.getItem(draftKey(name)) || '';
            localStorage.setItem(draftKey(name), saved + spaced(saved, saved.length, saved.length, text));
            return false;
        }
        const t = c.input;
        const at = t.selectionEnd;
        const added = spaced(t.value, at, at, text);
        const shown = c === C && c.pane.checkVisibility();
        const near = document.activeElement === document.body || c.foot.contains(document.activeElement);
        if (shown && near && !t.disabled && !ui.media.mobile() && !ui.modal.stack.length && !ui.popover.current) {
            t.focus();
            t.setSelectionRange(at, at);
            document.execCommand('insertText', false, added);
            return true;
        }
        t.setRangeText(added, at, at, 'end');
        saveDraft(c);
        return shown;
    };

    const selectedWord = () => {
        const t = C?.input;
        if (!t || t.disabled || t.selectionStart === t.selectionEnd || !dictation.ready()) return '';
        const text = t.value.slice(t.selectionStart, t.selectionEnd).trim();
        return text.length <= 60 && !text.includes('\n') && text.split(/\s+/).length <= 4 ? text : '';
    };

    const renderWord = () => C && paint('[data-chat-word]', selectedWord() ? ui.iconButton('book-plus', { tip: 'Add to dictionary', variant: 'secondary', size: 'sm', action: 'chat-word' }) : '');

    const addWord = () => {
        const heard = selectedWord();
        if (!heard) return;
        const c = C;
        const from = c.input.value.indexOf(heard, c.input.selectionStart);
        views.dictation.edit({
            heard,
            saved(word) {
                if (word === heard || c.input.value.slice(from, from + heard.length) !== heard) return;
                c.input.setRangeText(word, from, from + heard.length, 'end');
                saveDraft(c);
            },
        });
    };

    const renderDictation = () => {
        if (!C) return;
        paint('[data-chat-mic]', dictation.micHtml(isLive() && !C.snap?.schedule));
        paint('[data-chat-dictation]', dictation.barHtml(C.name));
        dictation.tick();
        renderWord();
    };

    const addImages = (list) => {
        const images = list.filter((f) => IMAGE_TYPES.includes(f.type));
        if (images.length < list.length) ui.toast('Messages take PNG, JPEG, GIF, or WebP images. Upload other files from the file tree.', { kind: 'warning', icon: 'image-off' });
        if (!images.length) return;
        const d = draftOf(C.name);
        for (const file of images) d.files.push({ file, url: URL.createObjectURL(file) });
        renderFiles();
        C.input.focus();
    };

    const renderFiles = () => {
        const files = draftOf(C.name).files;
        const remove = (f, i, cls) => `<button type="button" data-action="chat-file-remove" data-index="${i}" aria-label="Remove ${ui.esc(f.file.name)}" class="grid place-items-center rounded-full text-overlay1 transition-colors hover:bg-surface2 hover:text-text ${ui.cls.focus} ${cls}"><i data-icon="x" class="size-3"></i></button>`;
        const el = paint('[data-chat-files]', files.map((f, i) => `<span data-tip="${ui.esc(f.file.name)}" class="relative"><img src="${ui.esc(f.url)}" alt="" class="size-14 rounded-xl bg-surface1 object-cover">${remove(f, i, 'absolute -top-1.5 -right-1.5 size-5 bg-surface1')}</span>`).join(''));
        el.hidden = !files.length;
    };

    const stateOf = (name) => (C?.name === name && C.loaded ? C.snap?.state : live.summary[name]?.state);
    const turnOf = (name) => !!(C?.name === name && C.loaded ? C.snap?.turn : live.summary[name]?.turn);
    const scheduledOf = (name) => (C?.name === name && C.loaded ? !!C.snap?.schedule : !!live.summary[name]?.scheduled);
    const sequencingOf = (name) => {
        if (C?.name !== name || !C.loaded) return Boolean(live.summary[name]?.sequencing);
        const head = C.snap?.sequences?.[0];
        return Boolean(C.snap?.settling || (head && !head.held));
    };

    const saveBox = (name) => {
        const b = boxOf(name);
        try {
            if (b.items.length) localStorage.setItem(boxKey(name), JSON.stringify({ held: b.held, items: b.items.map(({ id, text, tab }) => ({ id, text, tab })) }));
            else localStorage.removeItem(boxKey(name));
        } catch {}
        if (C?.name !== name) return;
        renderOutbox();
        renderComposer();
    };

    const observe = (name) => {
        const b = boxOf(name);
        const state = stateOf(name);
        if (turnOf(name)) b.waiting = false;
        if (state && state !== 'idle' && state !== 'exited') b.armed = true;
        flush(name);
    };

    const flush = (name) => {
        const b = boxOf(name);
        if (!b.items.length || b.held || !b.armed || b.waiting || !LIVE.has(stateOf(name)) || turnOf(name) || scheduledOf(name) || (sequencingOf(name) && !b.next)) return;
        const next = b.items.findIndex((x) => x.id === b.next);
        const i = next >= 0 ? next : b.items.findIndex((x) => x.tab === TAB);
        if (i < 0) return;
        const [item] = b.items.splice(i, 1);
        b.next = null;
        b.waiting = true;
        b.sending = true;
        clearTimeout(b.timer);
        saveBox(name);
        api.prompt(name, item.text, item.files.map((f) => f.file)).then(() => {
            item.files.forEach((f) => URL.revokeObjectURL(f.url));
            b.timer = setTimeout(() => {
                b.waiting = false;
                flush(name);
            }, 10000);
        }, (err) => {
            b.items.unshift(item);
            b.held = true;
            b.waiting = false;
            clearTimeout(b.timer);
            ui.toast(`Send failed: ${err.message}`, { kind: 'error' });
        }).finally(() => {
            b.sending = false;
            saveBox(name);
        });
    };

    const submit = () => {
        const text = C.input.value.trim();
        const d = draftOf(C.name);
        if ((!text && !d.files.length) || !isLive()) return;
        const b = boxOf(C.name);
        b.items.push({ id: `${Date.now()}${Math.random()}`, text, tab: TAB, files: d.files });
        b.held = false;
        b.armed = true;
        C.input.value = '';
        d.files = [];
        saveDraft();
        dictation.clear(C.name);
        renderFiles();
        slash.close();
        saveBox(C.name);
        follow();
        flush(C.name);
    };

    const sequenceHtml = (q, i, ok) => {
        const total = q.prompts.length;
        const next = q.prompts[q.sent];
        const working = !q.held && q.sent > 0;
        const waiting = i > 0 && !q.held;
        const agents = !i && !q.held && (next || q.unfinished) && !turnOf(C.name) ? C.snap.agents : 0;
        const resumable = q.held && ok && !turnOf(C.name);
        const button = (name, tip, action) => ui.iconButton(name, { tip, size: 'sm', action, attrs: `data-id="${ui.esc(q.id)}"` });
        const state = q.held ? ui.chip('Paused', { tone: 'peach' }) : agents ? ui.chip(`Waiting for ${fmt.plural(agents, 'agent')}`) : waiting || !q.sent ? ui.chip('Queued') : '';
        const bars = q.prompts.map((_, n) => `<span class="h-1 min-w-0 flex-1 rounded-full ${n >= q.sent ? 'bg-surface1' : q.unfinished && n === q.sent - 1 ? 'bg-peach' : working && n === q.sent - 1 ? 'animate-pulse bg-mauve in-[.light]:bg-mauve/75' : 'bg-mauve in-[.light]:bg-mauve/75'}"></span>`).join('');
        return `<li class="flex flex-col gap-1.5 rounded-2xl bg-surface0/50 pr-1 pl-3 text-sm ${waiting ? 'py-0.5' : 'pt-1 pb-2.5'}">
            <div class="flex min-h-8 items-center gap-2">
                <i data-icon="${q.compact ? views.compact.icon : 'list-ordered'}" class="size-3.5 shrink-0 text-overlay1"></i>
                <span class="min-w-0 ${ui.cls.rowText} text-text">${ui.esc(q.title)}</span>
                <span class="shrink-0 text-xs text-overlay1 tabular-nums">${waiting ? fmt.plural(total, 'prompt') : `${q.sent} of ${total}`}</span>
                ${state}
                <span class="ml-auto flex shrink-0">
                    ${resumable ? button('play', !q.unfinished ? `Resume with step ${q.sent + 1}` : q.sent ? `Resume step ${q.sent}` : 'Resume the stopped work', 'chat-sequence-resume') : ''}
                    ${resumable && q.unfinished && next ? button('skip-forward', q.sent ? 'Skip to next step' : 'Start with step 1', 'chat-sequence-skip') : ''}
                    ${agents && ok ? button('arrow-up', 'Send now', 'chat-sequence-resume') : ''}
                    ${q.task ? '' : button('x', next ? 'Drop the remaining prompts' : 'Remove', 'chat-sequence-remove')}
                </span>
            </div>
            ${waiting ? '' : `<div class="flex gap-1 pr-2">${bars}</div>`}
            ${q.unfinished ? `<p class="truncate pr-2 text-xs text-overlay1">${q.sent ? `Step ${q.sent} did not finish: <span class="text-subtext0">${ui.esc(q.prompts[q.sent - 1].replace(/\s+/g, ' '))}</span>` : 'The work stopped for compaction did not finish'}</p>` : ''}
            ${next && !waiting ? `<p class="truncate pr-2 text-xs text-overlay1">Next: <span class="text-subtext0">${ui.esc(next.replace(/\s+/g, ' '))}</span></p>` : ''}
        </li>`;
    };

    const renderOutbox = () => {
        if (!C) return;
        const b = boxOf(C.name);
        const paused = b.held || !b.armed;
        const ok = isLive();
        const later = (C.snap?.later || []).toSorted((x, y) => x.at - y.at);
        const timed = later.map((m) => `<li class="flex min-h-9 items-center gap-2 rounded-2xl bg-surface0/50 py-0.5 pr-1 pl-3 text-sm">
            <span data-tip="${m.held ? 'Overdue. Send it now or remove it' : `Sends ${fmt.when(m.at)}`}" class="flex shrink-0"><i data-icon="${m.held ? 'alarm-clock-off' : 'alarm-clock'}" class="size-3.5 ${m.held ? 'text-peach' : 'text-overlay1'}"></i></span>
            <span class="min-w-0 flex-1 ${ui.cls.rowText} text-subtext0">${ui.esc(m.title || m.text)}</span>
            ${m.prompts ? `<span class="shrink-0 text-xs text-overlay1 tabular-nums">${fmt.plural(m.prompts.length, 'prompt')}</span>` : ''}
            ${m.held ? ui.chip('Overdue', { tone: 'peach' }) : `<span data-later-at="${m.at}" class="shrink-0 text-xs text-overlay1 tabular-nums"></span>`}
            ${ok ? ui.iconButton('arrow-up', { tip: 'Send now', size: 'sm', action: 'chat-later-send', attrs: `data-id="${ui.esc(m.id)}"` }) : ''}
            ${ui.iconButton('x', { tip: 'Remove', size: 'sm', action: 'chat-later-remove', attrs: `data-id="${ui.esc(m.id)}"` })}
        </li>`).join('');
        const sequences = (C.snap?.sequences || []).filter((q) => !q.task || q.prompts.length > 1);
        const waits = !sequencingOf(C.name) ? 'Sends when the current turn ends' : C.snap?.settling || C.snap?.sequences?.[0]?.compact ? 'Sends after the compaction' : 'Sends when the playbook ends';
        const el = paint('[data-chat-outbox]', sequences.map((q, i) => sequenceHtml(q, i, ok)).join('') + b.items.map((x) => `<li class="flex min-h-9 items-center gap-2 rounded-2xl bg-surface0/50 py-0.5 pr-1 pl-3 text-sm">
            <span data-tip="${x.tab !== TAB ? 'Queued in another tab' : paused ? 'Held, sends with your next message' : waits}" class="flex shrink-0"><i data-icon="${paused || x.tab !== TAB ? 'pause' : 'clock'}" class="size-3.5 text-overlay1"></i></span>
            <span class="min-w-0 flex-1 ${ui.cls.rowText} text-subtext0">${ui.esc(x.text || x.files.map((f) => f.file.name).join(', '))}</span>
            ${x.files.length ? `<span class="flex shrink-0 items-center gap-1 text-xs text-overlay1 tabular-nums"><i data-icon="paperclip" class="size-3"></i>${x.files.length}</span>` : ''}
            ${ok ? ui.iconButton('arrow-up', { tip: 'Send now', size: 'sm', action: 'chat-outbox-send', attrs: `data-id="${ui.esc(x.id)}"` }) : ''}
            ${ui.iconButton('x', { tip: 'Remove', size: 'sm', action: 'chat-outbox-remove', attrs: `data-id="${ui.esc(x.id)}"` })}
        </li>`).join('') + timed);
        el.hidden = !b.items.length && !later.length && !sequences.length;
        tick();
    };

    const openSchedule = () => {
        if (!C) return;
        const name = C.name;
        if (draftOf(name).files.length) return ui.toast('Scheduling takes text only. Remove the images first.', { kind: 'warning', icon: 'image-off' });
        views.schedule.open({
            name,
            prompt: C.input.value.trim(),
            native: nativeOf(),
            sent(text) {
                if (C?.name !== name || C.input.value.trim() !== text) return;
                C.input.value = '';
                saveDraft();
                slash.close();
            },
        });
    };

    const nativeOf = () => C.snap?.nativeCompact ?? (C.snap?.context ? 0 : null);

    const openSnippets = () => {
        if (!C || C.input.disabled) return;
        const name = C.name;
        views.snippets.open({
            notice: views.compact.notice(name, nativeOf()),
            insert(text) {
                if (C?.name !== name || C.input.disabled) return;
                const t = C.input;
                const { selectionStart: a, selectionEnd: b, value: v } = t;
                t.focus();
                t.setSelectionRange(a, b);
                document.execCommand('insertText', false, spaced(v, a, b, text));
            },
            run(snippet) {
                if (C?.name === name) follow();
                api.sendSequence(name, snippet.id).catch((err) => ui.toast(`Sending ${snippet.title} failed: ${err.message}`, { kind: 'error' }));
            },
        });
    };

    const interrupt = async () => {
        if (!C) return;
        const b = boxOf(C.name);
        if (b.items.length) {
            b.held = true;
            saveBox(C.name);
        }
        try {
            await api.interrupt(C.name);
        } catch (err) {
            ui.toast(`Stop failed: ${err.message}`, { kind: 'error' });
        }
    };

    const stopTask = async (id) => {
        if (!C) return;
        try {
            await api.stopTask(C.name, id);
        } catch (err) {
            ui.toast(`Stop failed: ${err.message}`, { kind: 'error' });
        }
    };

    const onPicker = async (e) => {
        const map = { 'chat-model': ['model', api.setModel], 'chat-effort': ['effort', api.setEffort], 'chat-mode': ['permission mode', api.setPermissionMode] };
        const entry = map[e.detail.name];
        if (!entry || !C) return;
        const cur = C;
        try {
            await entry[1](C.name, e.detail.value);
        } catch (err) {
            ui.toast(`Changing the ${entry[0]} failed: ${err.message}`, { kind: 'error' });
            if (cur === C) {
                ['[data-chat-model]', '[data-chat-effort]', '[data-chat-mode]'].forEach((s) => { $(s)._html = ''; });
                if (C.options) optionsBody()._html = '';
                renderComposer();
            }
        }
    };

    const models = () => {
        const list = (C.init?.models || []).map((m) => ({ value: m.value, label: m.displayName || m.value, hint: m.description, efforts: m.supportedEffortLevels }));
        const cur = C.snap?.model || 'default';
        if (!list.some((m) => m.value === cur)) list.unshift({ value: cur, label: cur });
        return list;
    };

    const pickers = (ok, look = {}) => {
        const snap = C.snap;
        const list = models();
        const model = list.find((m) => m.value === (snap?.model || 'default'));
        const efforts = model?.efforts?.length ? model.efforts : Object.keys(EFFORTS);
        const attrs = ok ? '' : 'disabled';
        return {
            model: ui.select({ name: 'chat-model', value: snap?.model || 'default', icon: 'sparkles', options: list, attrs, ...look }),
            effort: ui.select({ name: 'chat-effort', value: snap?.appliedEffort || snap?.effort || '', placeholder: 'Effort', icon: 'gauge', options: efforts.map((v) => ({ value: v, label: EFFORTS[v] || v })), attrs, ...look }),
            mode: ui.select({ name: 'chat-mode', value: snap?.permissionMode || 'default', icon: modeIcon(), options: MODES, attrs, ...look }),
        };
    };

    const modeIcon = () => MODES.find((x) => x.value === (C.snap?.permissionMode || 'default'))?.icon || 'shield';

    const optionsBody = () => C.options.el.querySelector('[data-modal-body]');

    const renderOptions = (ok) => {
        const p = pickers(ok);
        patch(optionsBody(), `<div class="flex flex-col gap-4 pb-1">${ui.field('Model', p.model)}${ui.field('Effort', p.effort)}${ui.field('Permissions', p.mode)}</div>`);
    };

    const openOptions = () => {
        if (!C) return;
        const cur = C;
        cur.options = ui.modal.open({ title: 'Session options', icon: 'sliders-horizontal', size: 'sm', onClose: () => { cur.options = null; } });
        cur.options.el.addEventListener('ui-change', onPicker);
        renderComposer();
    };

    const renderComposer = () => {
        if (!C) return;
        const snap = C.snap;
        const locked = !!snap?.schedule;
        const ok = isLive() && !locked;
        const busy = BUSY.has(snap?.state);
        C.input.disabled = C.loaded && !ok;
        C.input.hidden = locked;
        paint('[data-chat-task-info]', views.schedule.statusHtml(snap?.schedule, snap?.turn, snap?.agents));
        C.input.placeholder = ok || !C.loaded ? 'Message, or / for commands' : snap?.state === 'starting' ? `Starting ${binary()}` : 'No session is running';
        const sending = boxOf(C.name).sending;
        const send = ui.iconButton(sending ? 'loader-circle' : 'arrow-up', { tip: snap?.turn ? 'Queue' : 'Send', variant: 'primary', size: 'sm', spin: sending, action: 'chat-send', disabled: !ok });
        paint('[data-chat-send]', busy ? `<span class="flex items-center gap-1.5">${ui.iconButton('square', { tip: 'Stop', variant: 'danger', size: 'sm', action: 'chat-interrupt' })}${send}</span>` : send);
        paint('[data-chat-snippets]', ui.iconButton('scroll-text', { tip: 'Prompts and Playbooks', variant: 'secondary', size: 'sm', action: 'chat-snippets', disabled: !ok }));
        paint('[data-chat-schedule]', ui.iconButton('calendar-clock', { tip: 'Schedule', variant: 'secondary', size: 'sm', action: 'chat-schedule', disabled: !ok }));
        paint('[data-chat-task]', locked ? ui.button('Stop scheduled task', { icon: 'square', variant: 'danger', size: 'sm', collapse: true, action: 'schedule-stop', attrs: `data-project="${ui.esc(C.name)}"` }) : '');
        const p = pickers(ok, { pill: true, size: 'sm', collapse: true });
        paint('[data-chat-model]', p.model);
        paint('[data-chat-effort]', p.effort);
        paint('[data-chat-mode]', p.mode);
        paint('[data-chat-options]', ui.iconButton(modeIcon(), { tip: 'Model, effort, and permissions', variant: 'secondary', size: 'sm', action: 'chat-options', disabled: !ok, attrs: 'data-name="chat-options" aria-haspopup="dialog"' }));
        if (C.options) renderOptions(ok);
        paint('[data-chat-ring]', ringHtml());
        renderDictation();
    };

    const ringHtml = () => {
        const c = C.snap?.context;
        if (!c?.maxTokens) return '';
        const pct = Math.round(c.percentage ?? (c.totalTokens / c.maxTokens) * 100);
        const r = 7;
        const len = 2 * Math.PI * r;
        return `<span data-tip="Context ${fmt.tokens(c.totalTokens)} of ${fmt.tokens(c.maxTokens)}" class="flex h-8 items-center gap-1.5 px-2 text-xs text-overlay1 tabular-nums"><svg viewBox="0 0 18 18" class="size-4 -rotate-90"><circle cx="9" cy="9" r="${r}" fill="none" stroke="var(--ctp-surface1)" stroke-width="2.5"/><circle cx="9" cy="9" r="${r}" fill="none" stroke="var(--ctp-${pct > 80 ? 'peach' : 'mauve'})" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="${(len * Math.max(pct, 2)) / 100} ${len}"/></svg>${pct}%</span>`;
    };

    const renderStatus = () => {
        if (!C || C.replaying || C.backlog) return;
        const snap = C.snap;
        const state = snap?.state;
        let left = '';
        let label = '';
        if (state === 'requires_action') {
            left = `${ui.dot('yellow', { pulse: true })}<span class="text-yellow">Waiting for approval</span>`;
        } else if (state === 'running') {
            if (!C.turn.start) C.turn.start = Date.now();
            label = snap.status === 'compacting' ? 'Compacting' : C.activity || 'Working';
            left = `${ui.spinner('size-3.5 shrink-0 text-mauve')}<span data-status-label class="min-w-0 truncate text-subtext0"></span>
                <span data-turn-elapsed class="shrink-0 text-overlay1 tabular-nums"></span>
                <span data-thinking hidden class="flex shrink-0 items-center gap-1 text-overlay1 tabular-nums"><i data-icon="arrow-down" class="size-3"></i><span></span></span>`;
        } else if (state === 'starting') {
            left = `${ui.spinner('size-3.5 shrink-0 text-overlay1')}<span class="text-overlay1">Starting ${binary()}</span>`;
        }
        if (state !== 'running' && state !== 'requires_action') C.turn.start = 0;
        const tasks = (snap?.tasks || []).filter((t) => !t.ambient);
        const pills = Object.entries(TASK_KINDS).map(([kind, [icon]]) => {
            const n = tasks.filter((t) => t.task_type === kind).length;
            return n ? `<button type="button" data-action="chat-tasks" aria-expanded="false" data-tip="${fmt.plural(n, TASK_KINDS[kind][1].toLowerCase())}" class="flex h-7 items-center gap-1.5 rounded-full bg-surface0 px-2.5 text-text transition-colors hover:bg-surface1 ${ui.cls.focus}">${kind === 'local_bash' ? ui.dot('green', { pulse: true }) : ''}<i data-icon="${icon}" class="size-3.5 text-overlay1"></i>${n}</button>` : '';
        }).join('');
        const status = left ? `<span class="flex h-7 min-w-0 items-center gap-2 rounded-full bg-surface0 px-3">${left}</span>` : '';
        const html = status + (pills ? `<span class="ml-auto flex shrink-0 items-center gap-1.5">${pills}</span>` : '');
        const labelEl = paint('[data-chat-status]', html)?.querySelector('[data-status-label]');
        if (labelEl) write(labelEl, label);
        if (C.log.hasAttribute('data-status') !== !!html) {
            C.log.toggleAttribute('data-status', !!html);
            if (html) keepDown();
        }
        jump();
        showThinking();
        tick();
    };

    const showThinking = () => {
        const el = $('[data-thinking]');
        if (!el) return;
        el.hidden = !C.thinking;
        el.lastElementChild.textContent = fmt.tokens(C.thinking);
    };

    const fiveHour = () => C.snap?.limits?.unifiedWindows?.five_hour;

    const renderBanner = () => {
        if (!C) return;
        const snap = C.snap;
        let body = '';
        if (!C.loaded) body = '';
        else if (!snap) {
            body = ui.banner({ tone: 'blue', icon: 'moon', body: 'No session is running. Continue the last conversation to chat here.', actions: ui.button('Continue', { icon: 'play', size: 'sm', variant: 'primary', action: 'chat-continue' }) });
        } else if (snap.state === 'exited') {
            const err = ansi(snap.exit?.stderr || snap.exit?.error || '').trim();
            body = ui.banner({
                tone: 'red',
                icon: 'circle-x',
                title: `${binary()} exited with code ${snap.exit?.code ?? '?'}`,
                body: err ? `<pre data-scroll class="mt-2 max-h-32 overflow-auto rounded-2xl bg-base p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-subtext0">${ui.esc(err.slice(-4000))}</pre>` : 'Restart continues the same conversation.',
                actions: ui.button('Restart', { icon: 'rotate-cw', size: 'sm', action: 'project-restart' }),
            });
        } else {
            const five = fiveHour();
            const level = five && ui.level(shareLeft(five));
            if (five && level !== 'ok' && C.dismissed !== five.resetsAt) {
                body = ui.banner({ tone: level === 'out' ? 'red' : 'peach', icon: 'gauge', body: `5-hour limit at <span class="font-medium text-text">${Math.round(shareLeft(five) * 100)}%</span> left${five.resetsAt ? `, resets ${fmt.time(five.resetsAt)}` : ''}`, actions: ui.iconButton('x', { tip: 'Dismiss', size: 'sm', action: 'chat-banner-dismiss' }) });
            }
        }
        paint('[data-chat-banner]', body);
    };

    const liveHtml = () => {
        const s = C?.snap;
        if (!s) return '';
        const c = s.context;
        const used = usedCategories(c?.categories, c?.totalTokens);
        const context = c?.maxTokens ? ui.section('Context', `<div class="px-2"><div class="mb-1.5 flex items-baseline justify-between text-xs"><span class="text-text tabular-nums">${fmt.tokens(c.totalTokens)} <span class="text-overlay1">/ ${fmt.tokens(c.maxTokens)}</span></span><span class="text-overlay1 tabular-nums">${Math.round(c.percentage ?? (c.totalTokens / c.maxTokens) * 100)}%</span></div>
            <span class="flex h-1.5 gap-px overflow-hidden rounded-full bg-surface0">${used.map((x) => `<span class="h-full bg-${x.tone}" style="width:${Math.max(0.5, (x.tokens / c.maxTokens) * 100)}%"></span>`).join('')}</span>
            <dl class="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">${used.map((x) => `<div class="flex min-w-0 items-center gap-1.5">${ui.dot(x.tone)}<dt class="truncate text-overlay1">${ui.esc(x.name)}</dt><dd class="ml-auto text-subtext0 tabular-nums">${fmt.tokens(x.tokens)}</dd></div>`).join('')}</dl></div>`) : '';
        const w = s.limits?.unifiedWindows || {};
        const out = s.limits?.exhausted;
        const exhausted = out ? `<p class="flex items-center gap-2 px-2 text-xs text-red"><i data-icon="circle-alert" class="size-3.5 shrink-0"></i>Quota exhausted${out.resetsAt ? `, resets ${fmt.day(out.resetsAt)}` : ''}</p>` : '';
        const failed = s.limits?.error ? `<p class="flex items-start gap-2 px-2 text-xs text-overlay1"><i data-icon="circle-alert" class="mt-px size-3.5 shrink-0"></i><span class="min-w-0 wrap-anywhere">Couldn't read usage: ${ui.esc(s.limits.error)}</span></p>` : '';
        const limits = w.five_hour || w.seven_day || out || failed ? ui.section('Limits', `<div class="flex flex-col gap-3">${exhausted}${failed}${limitBar('5-hour', w.five_hour, fmt.time, 'px-2')}${limitBar('Weekly', w.seven_day, fmt.day, 'px-2')}</div>`) : '';
        return `${context}${limits}`;
    };

    const LIMITS = [['five_hour', '5-hour', '5h', fmt.time], ['seven_day', 'Weekly', 'W', fmt.day]];

    const paintRings = () => {
        const w = C.snap?.limits?.unifiedWindows || {};
        const error = C.snap?.limits?.error;
        const shown = LIMITS.filter(([key]) => w[key]).map(([key, label, mark, when]) => {
            const left = shareLeft(w[key]);
            return { key, mark, left, tip: `${label} limit: ${Math.round(left * 100)}% left${w[key].resetsAt ? `, resets ${when(w[key].resetsAt)}` : ''}${error ? `. Not refreshed: ${error}` : ''}` };
        });
        if (!shown.length && error) shown.push({ key: 'error', tip: `Usage unavailable: ${error}` });
        const keys = shown.map((x) => x.key).join();
        document.querySelectorAll('[data-p-rail-limits]').forEach((host) => {
            if (host.dataset.keys !== keys) {
                host.dataset.keys = keys;
                host.innerHTML = shown.map((x) => (x.key === 'error'
                    ? `<span data-limit="error" data-tip="${ui.esc(x.tip)}" class="grid size-10 place-items-center text-overlay1"><i data-icon="gauge" class="size-4"></i></span>`
                    : `<span data-limit="${x.key}" data-tip="${ui.esc(x.tip)}" class="relative grid size-10 place-items-center">${ui.ring(x.left, { size: 'size-7', stroke: 2 })}<span class="absolute text-[11px] leading-none font-medium text-subtext0">${x.mark}</span></span>`)).join('');
                ui.icons(host);
                return;
            }
            for (const x of shown) {
                const span = host.querySelector(`[data-limit="${x.key}"]`);
                span.dataset.tip = x.tip;
                const arc = span.querySelector('[data-arc]');
                if (!arc) continue;
                arc.setAttribute('stroke-dashoffset', String(100 - x.left * 100));
                arc.dataset.level = ui.level(x.left);
            }
        });
    };

    const paintLive = () => {
        if (!C) return;
        const markup = liveHtml();
        document.querySelectorAll('[data-p-live]').forEach((el) => {
            if (!el.closest('[data-collapsed="true"]')) patch(el, markup);
        });
        paintRings();
    };

    const slash = {
        open: false,
        active: 0,
        items: [],

        token() {
            const { value, selectionStart: at, selectionEnd } = C.input;
            if (at !== selectionEnd || /\S/.test(value.charAt(at))) return null;
            const m = value.slice(0, at).match(/(?:^|\s)\/(\S*)$/);
            return m && { start: at - m[1].length - 1, end: at, q: m[1] };
        },

        update() {
            const t = slash.token();
            const commands = C.init?.commands || [];
            if (!t || !commands.length) return slash.close();
            const q = t.q;
            slash.items = (q ? commands.map((c) => ({ c, s: ui.fuzzy(q, c.name) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).map((x) => x.c) : commands).slice(0, 8);
            slash.active = Math.min(slash.active, Math.max(0, slash.items.length - 1));
            slash.draw();
        },

        draw() {
            const { items, active } = slash;
            const markup = items.length
                ? items.map((c, i) => `<li role="option" data-cmd="${ui.esc(c.name)}" data-index="${i}" aria-selected="${i === active}" class="flex cursor-pointer items-baseline gap-3 rounded-xl px-3 py-2 text-sm ${i === active ? 'bg-surface0 text-text' : 'text-subtext0'}"><span class="shrink-0 font-mono text-text">/${ui.esc(c.name)}</span>${c.argumentHint ? `<span class="shrink-0 font-mono text-xs text-overlay0 max-sm:hidden">${ui.esc(c.argumentHint)}</span>` : ''}<span class="min-w-0 flex-1 truncate text-xs text-overlay1">${ui.esc(c.description)}</span></li>`).join('')
                : '<li class="px-3 py-6 text-center text-sm text-overlay1">No matches</li>';
            const anchor = $('[data-chat-composer]');
            if (!slash.open) {
                const pop = ui.popover.open(anchor, '<ul role="listbox" data-slash class="flex flex-col"></ul>', { matchWidth: true, onClose: () => { slash.open = false; } });
                slash.open = true;
                slash.pop = pop;
                pop.addEventListener('mousedown', (e) => {
                    const li = e.target.closest('[data-cmd]');
                    if (!li) return;
                    e.preventDefault();
                    slash.choose(li.dataset.cmd);
                });
                pop.addEventListener('mousemove', (e) => {
                    const li = e.target.closest('[data-index]');
                    if (li && Number(li.dataset.index) !== slash.active) {
                        slash.active = Number(li.dataset.index);
                        slash.draw();
                    }
                });
            }
            slash.pop.querySelector('[data-slash]').innerHTML = markup;
            const r = anchor.getBoundingClientRect();
            const top = r.top - slash.pop.offsetHeight - 6;
            slash.pop.style.top = `${top > 8 ? top : r.bottom + 6}px`;
        },

        choose(name) {
            const t = slash.token();
            if (!t) return slash.close();
            C.input.focus();
            C.input.setSelectionRange(t.start, t.end + (C.input.value.charAt(t.end) === ' ' ? 1 : 0));
            document.execCommand('insertText', false, `/${name} `);
            slash.close();
        },

        close() {
            if (slash.open) ui.popover.close();
            slash.open = false;
            slash.active = 0;
        },

        keys(e) {
            if (!slash.open || !slash.items.length) return false;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const n = slash.items.length;
                slash.active = (slash.active + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
                slash.draw();
                return true;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
                const name = slash.items[slash.active].name;
                const t = slash.token();
                if (!t || (e.key === 'Enter' && t.q === name)) {
                    slash.close();
                    return false;
                }
                e.preventDefault();
                slash.choose(name);
                return true;
            }
            return false;
        },
    };

    const messageKind = (m) => {
        if (m?.type !== 'user' || m.parent_tool_use_id || m.isSynthetic || m.isReplay || m.isCompactSummary) return '';
        const content = m.message?.content;
        if (Array.isArray(content) && content.some((c) => c.type === 'tool_result')) return '';
        return userKind(textOf(content).trim());
    };

    const promptText = (m) => {
        const kind = messageKind(m);
        const t = textOf(m.message?.content).trim();
        if (kind === 'command') return commandPrompt(t);
        return kind === 'prompt' ? t : '';
    };

    const startsTurn = (m) => ['prompt', 'command', 'notification'].includes(messageKind(m));

    const withResults = (events, unfinished) => {
        const out = [];
        let turn = null;
        const end = () => {
            if (turn?.replied) {
                const usage = { input_tokens: 0, output_tokens: 0 };
                for (const u of turn.usage.values()) for (const k in usage) usage[k] += u[k] || 0;
                out.push({ event: 'message', data: { type: 'result', subtype: 'success', duration_ms: turn.usage.size ? turn.last - turn.start : 0, usage } });
            }
            turn = null;
        };
        for (const ev of events) {
            const m = ev.data;
            if (startsTurn(m)) {
                end();
                turn = { start: ts(m), last: ts(m), replied: false, usage: new Map() };
            } else if (m?.type === 'result') turn = null;
            else if (turn && messageKind(m) === 'interrupt') turn.last = ts(m);
            else if (turn && m?.type === 'assistant' && !m.parent_tool_use_id) {
                turn.last = ts(m);
                turn.replied ||= m.message.content.some((b) => b.type === 'text' && b.text.trim());
                if (m.message.usage) turn.usage.set(m.message.id, m.message.usage);
            }
            out.push(ev);
        }
        if (!unfinished) end();
        return out;
    };

    const conversationOf = (messages) => {
        let start = 0;
        messages.forEach((m, i) => { if (m?.type === 'conversation_reset') start = i + 1; });
        const out = [];
        const byId = new Map();
        for (const m of messages.slice(start)) {
            if (!m) continue;
            const p = promptText(m);
            if (p) {
                out.push({ role: 'user', text: p, slash: p.startsWith('/') });
                continue;
            }
            if (m.type !== 'assistant' || m.parent_tool_use_id || m.message?.model === '<synthetic>') continue;
            const t = (m.message?.content || []).filter((b) => b.type === 'text' && b.text?.trim()).map((b) => b.text).join('\n\n');
            if (!t) continue;
            const id = m.message?.id;
            const entry = id && byId.get(id);
            if (entry) entry.text += `\n\n${t}`;
            else {
                const e = { role: 'agent', text: t };
                out.push(e);
                if (id) byId.set(id, e);
            }
        }
        return out.filter((e, i) => !e.slash || out[i + 1]?.role === 'agent');
    };

    const heldMessages = () => [...C.history, ...C.events.filter((e) => (e.name || e.event) === 'message').map((e) => e.data)];

    async function copySession(name, tags) {
        let messages;
        if (C?.name === name && C.loaded) messages = heldMessages();
        else {
            try {
                messages = (await api.history(name)).messages || [];
            } catch (err) {
                return ui.toast(`Copy failed: ${err.message}`, { kind: 'error' });
            }
        }
        const items = conversationOf(messages);
        if (!items.length) return ui.toast('The conversation is empty', { icon: 'message-square-dashed' });
        await ui.copy(items.map((x) => (tags ? `[${x.role}]\n${x.text}` : x.text)).join('\n\n'));
        ui.toast('Copied to clipboard', { kind: 'success', icon: 'clipboard-check', timeout: 1800 });
    }

    ui.on('chat-history-retry', () => {
        if (!C) return;
        C.loaded = false;
        live.reconnect(true);
    });
    ui.on('chat-copy-prompt', (b) => ui.copy(b.closest('li').dataset.text, b));
    ui.on('chat-copy-reply', (b) => {
        const rows = [...C.older, ...C.log.children];
        ui.copy(replyText(rows.slice(0, rows.indexOf(b.closest('li')))), b);
    });
    ui.on('chat-detail', (b) => {
        const d = b.parentElement.querySelector(':scope > [data-detail]');
        if (!d) return;
        const open = d.classList.toggle('hidden') === false;
        b.setAttribute('aria-expanded', String(open));
    });
    ui.on('chat-group', (b) => {
        const g = b.parentElement;
        const body = g.querySelector('[data-group-body]');
        if (g._rows) {
            body.append(g._rows);
            g._rows = null;
        }
        const open = body.classList.toggle('hidden') === false;
        b.setAttribute('aria-expanded', String(open));
    });

    ui.on('chat-image', (b) => viewer.image(b.dataset.src, 'Image', 'chat-image-close'));
    ui.on('chat-image-close', () => viewer.current?.close());
    ui.on('chat-doc', (b) => {
        const url = URL.parse(b.dataset.href, location.href);
        if (['http:', 'https:'].includes(url?.protocol)) reader.openFull(url.href, 'PDF');
    });
    ui.on('chat-jump', () => C && follow());
    ui.on('chat-send', () => C && submit());
    ui.on('chat-file-remove', (b) => {
        if (!C) return;
        const [f] = draftOf(C.name).files.splice(Number(b.dataset.index), 1);
        if (f) URL.revokeObjectURL(f.url);
        renderFiles();
    });
    ui.on('chat-interrupt', () => interrupt());
    ui.on('chat-options', () => openOptions());
    ui.on('chat-schedule', () => openSchedule());
    ui.on('chat-snippets', () => openSnippets());
    ui.on('chat-word', addWord);
    ui.on('chat-outbox-send', (b) => {
        if (!C) return;
        const box = boxOf(C.name);
        const item = box.items.find((x) => x.id === b.dataset.id);
        if (item) item.tab = TAB;
        box.next = b.dataset.id;
        box.held = false;
        box.armed = true;
        saveBox(C.name);
        follow();
        if (!turnOf(C.name)) return flush(C.name);
        api.interrupt(C.name).catch((err) => ui.toast(`Stop failed: ${err.message}`, { kind: 'error' }));
    });
    ui.on('chat-later-send', async (b) => {
        if (!C) return;
        const name = C.name;
        const busy = turnOf(name);
        follow();
        try {
            await api.sendLaterNow(name, b.dataset.id);
        } catch (err) {
            return ui.toast(`Send failed: ${err.message}`, { kind: 'error' });
        }
        if (busy) api.interrupt(name).catch((err) => ui.toast(`Stop failed: ${err.message}`, { kind: 'error' }));
    });
    ui.on('chat-later-remove', (b) => {
        if (!C) return;
        api.removeLater(C.name, b.dataset.id).catch((err) => ui.toast(`Remove failed: ${err.message}`, { kind: 'error' }));
    });
    ui.on('chat-sequence-resume', (b) => {
        if (!C) return;
        api.resumeSequence(C.name, b.dataset.id).catch((err) => ui.toast(`Resume failed: ${err.message}`, { kind: 'error' }));
    });
    ui.on('chat-sequence-skip', (b) => {
        if (!C) return;
        api.skipSequence(C.name, b.dataset.id).catch((err) => ui.toast(`Skipping failed: ${err.message}`, { kind: 'error' }));
    });
    ui.on('chat-sequence-remove', (b) => {
        if (!C) return;
        api.removeSequence(C.name, b.dataset.id).catch((err) => ui.toast(`Remove failed: ${err.message}`, { kind: 'error' }));
    });
    ui.on('chat-outbox-remove', (b) => {
        if (!C) return;
        const box = boxOf(C.name);
        const i = box.items.findIndex((x) => x.id === b.dataset.id);
        if (i < 0) return;
        const [item] = box.items.splice(i, 1);
        item.files.forEach((f) => URL.revokeObjectURL(f.url));
        if (!box.items.length) box.held = false;
        saveBox(C.name);
    });
    document.addEventListener('live-summary', () => {
        Object.keys(live.summary).forEach(observe);
        prune();
    });
    document.addEventListener('store-change', prune);
    document.addEventListener('dictation-change', renderDictation);
    document.addEventListener('selectionchange', renderWord);
    for (const type of ['visibilitychange', 'ui-overlay-close']) {
        document.addEventListener(type, () => {
            tick();
            pollTails();
        });
    }
    window.addEventListener('storage', (e) => {
        const name = e.key?.startsWith(boxKey('')) ? e.key.slice(boxKey('').length) : '';
        const b = boxes.get(name);
        if (!b) return;
        b.items = loadBox(e.newValue, new Map(b.items.map((x) => [x.id, x]))).items;
        if (C?.name !== name) return;
        renderOutbox();
        renderComposer();
    });
    ui.on('chat-task-stop', (b) => stopTask(b.dataset.task));
    ui.on('chat-continue', () => C && views.newSession.open({ name: C.name, continue: true }));
    ui.on('chat-banner-dismiss', () => {
        if (!C) return;
        C.dismissed = fiveHour()?.resetsAt;
        renderBanner();
    });
    ui.on('chat-tasks', (b) => {
        const tasks = (C?.snap?.tasks || []).filter((t) => !t.ambient);
        if (!tasks.length) return;
        b.setAttribute('aria-expanded', 'true');
        ui.menu(b, tasks.map((t) => ({ icon: TASK_KINDS[t.task_type]?.[0] || 'circle-dot', label: t.description || t.task_id, hint: `${TASK_KINDS[t.task_type]?.[1] || 'Task'} · Stop`, onSelect: () => stopTask(t.task_id) })));
    });

    let findBarOpen = false;
    document.addEventListener('pointerdown', () => { findBarOpen = false; }, true);
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') {
            if (e.key !== 'Meta' && e.key !== 'Control') findBarOpen = (e.metaKey || e.ctrlKey) && e.code === 'KeyF';
            return;
        }
        if (findBarOpen) {
            findBarOpen = false;
            return;
        }
        if (!C || app.current !== 'project' || ui.modal.stack.length || ui.popover.current || viewer.current) return;
        if (!C.pane.checkVisibility() || (e.target !== document.body && !C.pane.contains(e.target))) return;
        if (!BUSY.has(C.snap?.state)) return;
        e.preventDefault();
        interrupt();
    }, true);

    return {
        mount,
        unmount,
        paintLive,
        copySession,
        modes: MODES,
        efforts: EFFORTS,
        saveScroll() {
            if (C?.loaded) C.kept = placeOf([...C.older, ...C.log.children]);
        },
        scrollMark() {
            if (!C) return null;
            if (!C.loaded || !C.pane.checkVisibility()) return C.kept;
            return placeOf([...C.older, ...C.log.children]);
        },
        restoreScroll() {
            if (!C) return;
            land();
            tick();
            pollTails();
        },
        state: (name) => stateOf(name) || null,
        snippets: openSnippets,
        footer: () => C?.foot,
        receive,
        focus() {
            if (C && !C.input.disabled) C.input.focus();
        },
    };
})();
