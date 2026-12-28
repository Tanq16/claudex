views.dictation = (() => {
    const VERBS = { engine: 'Downloading the speech engine', model: 'Downloading', check: 'Checking' };
    const WORKING = Object.keys(VERBS);
    const PAGE = 50;

    let changed = () => {};
    let source = null;
    let pick = '';
    let speeds = {};
    let past = null;
    let pastError = '';
    let pastAt = -1;
    let shown = PAGE;
    let more = null;
    const opened = new Set();

    const esc = ui.esc;
    const heading = (title, count, extra = '') => `<header class="flex min-h-8 items-center gap-2 pl-1">
        <h3 class="flex-1 ${ui.cls.label}">${title}${count ? ` <span class="tabular-nums text-overlay0">${count}</span>` : ''}</h3>${extra}
    </header>`;
    const region = (key, html, cls = '') => `<div data-scroll="lane" data-scroll-key="dictation-${key}" class="-mr-3.5 lg:min-h-0 lg:flex-1 lg:overflow-y-auto ${cls}">${html}</div>`;
    const size = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
    const shape = (v) => JSON.stringify(v && { ...v, models: v.models.map((m) => ({ ...m, done: 0, total: 0 })) });

    const measure = (v) => {
        const now = performance.now();
        const next = {};
        for (const m of v.models.filter((x) => WORKING.includes(x.state))) {
            const old = speeds[m.id];
            if (old?.state !== m.state || m.done < old.done) next[m.id] = { state: m.state, done: m.done, at: now, rate: 0 };
            else if (now - old.at < 900) next[m.id] = old;
            else {
                const rate = ((m.done - old.done) * 1000) / (now - old.at);
                next[m.id] = { state: m.state, done: m.done, at: now, rate: old.rate ? old.rate * 0.7 + rate * 0.3 : rate };
            }
        }
        speeds = next;
    };

    const progress = (root) => {
        for (const m of dictation.view()?.models || []) {
            const card = root.querySelector(`[data-speech-job="${CSS.escape(m.id)}"]`);
            if (!card) continue;
            const { rate = 0 } = speeds[m.id] || {};
            const known = m.state !== 'check' && m.total > 0;
            ui.jobSet(card, {
                pct: known ? Math.min(100, ((m.done || 0) / m.total) * 100) : null,
                amount: known ? `${size(m.done || 0)} / ${size(m.total)}` : '',
                rate: known && rate ? `${(rate / 1e6).toFixed(1)} MB/s` : '',
                eta: known && rate ? fmt.dur(((m.total - (m.done || 0)) / rate) * 1000) : '',
            });
        }
    };

    const take = (next) => {
        const same = shape(next) === shape(dictation.view());
        measure(next);
        dictation.set(next);
        if (source && next.enabled && next.recorded !== pastAt) loadPast(next.recorded);
        if (!same) changed();
        else if (app.current === 'settings') progress(document.getElementById('view'));
    };

    const act = async (label, fn, success) => {
        const r = await app.act(label, fn, { success, refresh: false });
        if (r.ok) take(r.result);
        return r;
    };

    const chosen = (v) => v.models.find((m) => m.id === pick) || v.models.find((m) => m.selected) || v.models[0];

    const standing = (m) => {
        if (m.selected) return 'In use';
        if (m.state === 'ready') return 'Downloaded';
        if (m.state === 'failed') return 'Download failed';
        if (WORKING.includes(m.state)) return 'Downloading';
        return m.size ? size(m.size) : 'Not downloaded';
    };

    const picker = (v) => {
        const m = chosen(v);
        const attrs = `data-id="${esc(m.id)}"`;
        const working = WORKING.includes(m.state);
        const remove = m.state === 'ready' || m.custom ? ui.iconButton('trash-2', { tip: 'Remove', variant: 'danger', action: 'speech-remove', attrs }) : '';
        const action = working
            ? ui.iconButton('x', { tip: 'Cancel download', action: 'speech-cancel', attrs })
            : m.state === 'ready'
                ? (m.selected ? '' : ui.button('Use', { action: 'speech-use', attrs }))
                : ui.button(m.state === 'failed' ? 'Try again' : 'Download', { icon: m.state === 'failed' ? 'rotate-cw' : 'download', variant: 'primary', action: 'speech-download', attrs });
        const field = (key, cls = '') => `<span data-job-${key} class="empty:hidden ${cls}"></span>`;
        const about = working
            ? `<p data-speech-job="${esc(m.id)}" class="flex min-h-4 items-center gap-2 px-1 font-mono text-xs tabular-nums text-overlay1">${ui.spinner('size-3.5 shrink-0 text-blue')}<span class="font-sans">${VERBS[m.state]}</span><span data-job-bar hidden class="w-32 shrink">${ui.meter(0, 'blue', 'h-1.5')}</span>${field('pct', 'text-subtext0')}${field('amount')}${field('rate')}${field('eta')}</p>`
            : m.error
                ? `<p role="alert" class="px-1 text-xs wrap-anywhere ink-red">${esc(m.error)}</p>`
                : `<p class="px-1 text-xs text-overlay1">${esc([m.note, m.size && size(m.size), m.state === 'ready' && !m.dictionary && 'Ignores your dictionary'].filter(Boolean).join(' · '))}</p>`;
        const using = v.models.find((x) => x.selected);
        return `<div class="flex items-center gap-2">
                <span class="min-w-0 flex-1">${ui.select({ name: 'speech-model', value: m.id, options: v.models.map((x) => ({ value: x.id, label: x.name, hint: [standing(x), x.note].filter(Boolean).join(' · ') })) })}</span>
                ${action}${remove}
            </div>
            ${about}
            <p class="px-1 text-xs text-overlay1">${using ? `In use: <span class="text-text">${esc(using.name)}</span>` : 'No model in use yet'}</p>`;
    };

    const addModel = () => {
        const m = ui.modal.open({
            title: 'Add a model',
            icon: 'link-2',
            size: 'sm',
            body: `<form id="speech-link-form" novalidate class="flex flex-col gap-4 pt-1">
                ${ui.field('Hugging Face link', ui.input({ name: 'url', placeholder: 'https://huggingface.co/…/model.gguf', mono: true, attrs: 'autofocus inputmode="url"' }), { hint: 'A GGUF file that transcribe.cpp supports' })}
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Download', { icon: 'download', variant: 'primary', type: 'submit', attrs: 'form="speech-link-form"' })}`,
        });
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
        m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
        m.el.querySelector('form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const before = new Set(dictation.view().models.map((x) => x.url));
            const r = await ui.submit(m, () => api.addSpeechModel(m.el.querySelector('[data-name="url"]').value));
            if (!r.ok) return;
            pick = r.result.models.find((x) => !before.has(x.url))?.id ?? pick;
            take(r.result);
        });
    };

    const wordRow = (w) => {
        const attrs = `data-word="${esc(w.word)}"`;
        return `<li class="flex items-center gap-1 rounded-2xl py-1 pr-1 pl-3 transition-colors hover:bg-surface0/50">
            <div class="min-w-0 flex-1">
                <p class="text-sm wrap-anywhere text-text">${esc(w.word)}</p>
                ${w.note ? `<p class="text-xs wrap-anywhere text-overlay1">${esc(w.note)}</p>` : ''}
            </div>
            ${ui.iconButton('pencil', { tip: 'Edit', size: 'sm', action: 'dictation-word-edit', attrs })}
            ${ui.iconButton('trash-2', { tip: 'Remove', size: 'sm', variant: 'danger', action: 'dictation-word-remove', attrs })}
        </li>`;
    };

    const loadPast = async (at) => {
        pastAt = at;
        try {
            const next = await api.dictationHistory();
            if (pastAt !== at) return;
            past = next;
            pastError = '';
        } catch (err) {
            if (pastAt !== at) return;
            pastError = err.message;
        }
        changed();
    };

    const pastRow = (e) => {
        const open = opened.has(e.at);
        return `<li class="${ui.cls.row} px-3 py-2">
            <p data-past-text class="text-sm whitespace-pre-line wrap-anywhere text-subtext0 ${open ? '' : 'line-clamp-3'}">${esc(e.text)}</p>
            <div class="flex min-h-8 items-center gap-2 text-xs text-overlay1 tabular-nums">
                <span class="-ml-2">${ui.iconButton('copy', { tip: 'Copy', size: 'sm', action: 'dictation-past-copy', attrs: `data-name="past-copy-${esc(e.at)}"` })}</span>
                <span class="flex-1">${fmt.plural(e.words, 'word')} · ${fmt.dur(e.seconds * 1000)}</span>
                <span data-past-fold ${open ? '' : 'hidden'}>${foldButton(e.at, open)}</span>
            </div>
        </li>`;
    };

    const foldButton = (at, open) => ui.button(open ? 'Show less' : 'Show more', { size: 'sm', variant: 'ghost', action: 'dictation-past-fold', attrs: `data-name="past-${esc(at)}" data-at="${esc(at)}" aria-expanded="${open}"` });

    const measurePast = (rows) => {
        const long = rows.map((li) => {
            const text = li.querySelector('[data-past-text]');
            return !text.classList.contains('line-clamp-3') || text.scrollHeight > text.clientHeight + 1;
        });
        rows.forEach((li, i) => { li.querySelector('[data-past-fold]').hidden = !long[i]; });
    };

    const pastStats = () => {
        if (!past?.totals.dictations || pastError) return '';
        const { words, seconds } = past.totals;
        const stats = [['Words', words.toLocaleString()], ['Talk time', fmt.dur(seconds * 1000)], ['Average', `${Math.round((words * 60) / seconds)} wpm`]];
        return `<dl class="grid shrink-0 grid-cols-3 gap-2">${stats.map(([label, value]) => `<div class="${ui.cls.tile} min-w-0 px-3 py-2"><dt class="text-xs text-overlay1">${label}</dt><dd class="font-display text-lg text-text tabular-nums">${value}</dd></div>`).join('')}</dl>`;
    };

    const pastBody = () => {
        if (pastError) return `<p role="alert" class="px-3 text-sm wrap-anywhere ink-red">${esc(pastError)}</p>`;
        if (!past) return `<p class="flex justify-center py-6 text-overlay1">${ui.spinner('size-5')}</p>`;
        if (!past.entries.length) return ui.empty({ icon: 'mic', title: 'No dictations yet', fill: false });
        const older = past.older ? `<p class="px-3 py-2 text-xs wrap-anywhere text-overlay1">Older dictations are in <span class="font-mono">${esc(past.older)}</span></p>` : '';
        return `<ul data-past class="flex flex-col">${past.entries.slice(0, shown).map(pastRow).join('')}</ul><div data-past-end class="h-px"></div>${older}`;
    };

    const mount = (root) => {
        progress(root);
        more?.disconnect();
        const list = root.querySelector('[data-past]');
        if (!list) return;
        measurePast([...list.children]);
        if (shown >= past.entries.length) return;
        more = new IntersectionObserver(([e]) => {
            if (!e.isIntersecting) return;
            const from = list.children.length;
            list.insertAdjacentHTML('beforeend', past.entries.slice(from, from + PAGE).map(pastRow).join(''));
            shown = list.children.length;
            measurePast([...list.children].slice(from));
            if (shown >= past.entries.length) more.disconnect();
        }, { scrollMargin: '0px 0px 600px 0px' });
        more.observe(root.querySelector('[data-past-end]'));
    };

    const actions = () => (dictation.view() ? ui.toggle({ name: 'dictation-enabled', label: 'Enable dictation', checked: dictation.enabled() }) : '');

    const body = () => {
        const v = dictation.view();
        if (!v) return `<p class="flex flex-1 items-center justify-center py-10 text-overlay1">${ui.spinner('size-5')}</p>`;
        if (!v.enabled) return ui.empty({ icon: 'mic', title: 'Dictation is off', hint: 'Turn it on to add a mic to the message box' });
        const add = `${v.wispr ? ui.button('Import from Wispr Flow', { icon: 'import', size: 'sm', variant: 'ghost', collapse: true, action: 'dictation-import' }) : ''}${ui.button('Add word', { icon: 'plus', size: 'sm', action: 'dictation-word-add' })}`;
        return `<div class="grid gap-6 lg:min-h-80 lg:flex-1 lg:grid-cols-2 lg:grid-rows-[minmax(0,1fr)]">
            <div class="flex min-w-0 flex-col gap-6">
                <section class="flex shrink-0 flex-col gap-2">
                    ${heading('Speech model', 0, ui.button('Add model', { icon: 'plus', size: 'sm', action: 'speech-add' }))}
                    ${picker(v)}
                </section>
                <section class="flex flex-col gap-2 lg:min-h-0 lg:flex-1">
                    ${heading('Dictionary', v.words.length, add)}
                    ${region('words', v.words.length ? `<ul class="flex flex-col">${v.words.map(wordRow).join('')}</ul>` : ui.empty({ icon: 'book-marked', title: 'No words yet', hint: 'Add the names and terms that dictation gets wrong.', fill: false }))}
                </section>
            </div>
            <section class="flex min-w-0 flex-col gap-2">
                ${heading('History', past?.totals.dictations.toLocaleString())}
                ${pastStats()}
                ${region('past', pastBody(), '-ml-2')}
            </section>
        </div>`;
    };

    const edit = ({ word = '', note = '', heard = '', saved } = {}) => {
        const guess = heard ? `often heard as "${heard}"` : '';
        const m = ui.modal.open({
            title: word ? `Edit ${word}` : 'Add to dictionary',
            icon: word ? 'pencil' : 'book-plus',
            size: 'sm',
            body: `<form id="dictation-word-form" novalidate class="flex flex-col gap-4 pt-1">
                ${ui.field('Word', ui.input({ name: 'word', value: word || heard, placeholder: 'kubectl', attrs: 'autofocus autocapitalize="off"' }), { hint: heard ? 'Type the right spelling' : '' })}
                ${ui.field('Note', ui.input({ name: 'note', value: note || guess, placeholder: 'often heard as "cube control"' }), { hint: 'How it is misheard, or what it means. Only the cleanup model reads it.' })}
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button(word ? 'Save' : 'Add word', { icon: 'check', variant: 'primary', type: 'submit', attrs: 'form="dictation-word-form"' })}`,
        });
        const value = (name) => m.el.querySelector(`[data-name="${name}"]`).value.trim();
        if (heard) m.el.querySelector('[data-name="word"]').select();
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
        m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
        m.el.querySelector('form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const next = { was: word, word: value('word'), note: value('note') };
            if (heard && next.word === heard && next.note === guess) next.note = '';
            const r = await ui.submit(m, () => api.saveDictationWord(next));
            if (!r.ok) return;
            take(r.result);
            saved?.(next.word);
            if (!word) ui.toast(`Added ${next.word} to the dictionary`, { kind: 'success' });
        });
    };

    const follow = (on) => {
        if (!on) {
            source?.close();
            source = null;
            speeds = {};
            pastAt = -1;
            shown = PAGE;
            opened.clear();
            more?.disconnect();
            return;
        }
        if (source) return;
        const es = new EventSource('/api/dictation/events');
        source = es;
        es.addEventListener('dictation', (e) => { if (source === es) take(JSON.parse(e.data)); });
        es.addEventListener('error', () => {
            if (source !== es || es.readyState !== EventSource.CLOSED) return;
            source = null;
            setTimeout(async () => {
                if (source || app.current !== 'settings' || app.params[0] !== 'dictation') return;
                try {
                    take(await api.dictation());
                } catch {
                    if (!app.me) return;
                }
                follow(true);
            }, 3000);
        });
    };

    document.addEventListener('ui-change', async (e) => {
        if (e.detail.name === 'dictation-enabled') {
            const r = await act(e.detail.value ? 'Turning dictation on' : 'Turning dictation off', () => api.enableDictation(e.detail.value));
            if (!r.ok) changed();
            return;
        }
        if (e.detail.name !== 'speech-model') return;
        pick = e.detail.value;
        const m = dictation.view().models.find((x) => x.id === pick);
        if (m?.state === 'ready' && !m.selected) act('Switching the model', () => api.pickSpeechModel(m.id));
        else changed();
    });

    ui.on('speech-add', addModel);
    ui.on('speech-download', (b) => act('Download', () => api.downloadSpeechModel(b.dataset.id)));
    ui.on('speech-cancel', (b) => act('Cancel', () => api.cancelSpeechModel(b.dataset.id)));
    ui.on('speech-use', (b) => act('Switching the model', () => api.pickSpeechModel(b.dataset.id)));
    ui.on('speech-remove', async (b) => {
        const m = dictation.view().models.find((x) => x.id === b.dataset.id);
        const yes = await ui.confirm({ title: `Remove ${m.name}?`, icon: 'trash-2', danger: true, confirmLabel: 'Remove', message: m.state === 'ready' ? 'Deletes the downloaded model. You can download it again.' : 'Takes the model out of this list.' });
        if (yes) act('Remove', () => api.removeSpeechModel(m.id), `Removed ${m.name}`);
    });
    ui.on('dictation-word-add', () => edit());
    ui.on('dictation-word-edit', (b) => edit(dictation.view().words.find((w) => w.word === b.dataset.word)));
    ui.on('dictation-word-remove', (b) => act('Remove', () => api.removeDictationWord(b.dataset.word)));
    ui.on('dictation-import', async () => {
        const r = await app.act('Import', () => api.importDictationWords(), { success: ({ added }) => (added ? `Added ${fmt.plural(added, 'word')}` : 'Every Wispr Flow word is already here'), refresh: false });
        if (r.ok) take(r.result.view);
    });

    ui.on('dictation-past-fold', (b) => {
        const { at } = b.dataset;
        const open = !opened.delete(at);
        if (open) opened.add(at);
        const li = b.closest('li');
        li.querySelector('[data-past-text]').classList.toggle('line-clamp-3', !open);
        b.setAttribute('aria-expanded', String(open));
        b.querySelector('span').textContent = open ? 'Show less' : 'Show more';
        ui.cursor.resolveAt();
    });

    ui.on('dictation-past-copy', (b) => ui.copy(b.closest('li').querySelector('[data-past-text]').textContent, b));

    window.addEventListener('resize', () => {
        const list = document.querySelector('[data-past]');
        if (list) measurePast([...list.children]);
    });

    return { actions, body, edit, follow, mount, onChange: (fn) => { changed = fn; } };
})();
