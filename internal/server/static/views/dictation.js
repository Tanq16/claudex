views.dictation = (() => {
    const VERBS = { engine: 'Downloading the speech engine for', model: 'Downloading', check: 'Checking' };
    const WORKING = Object.keys(VERBS);

    let changed = () => {};
    let source = null;
    let link = '';
    let rules = null;
    let speeds = {};

    const esc = ui.esc;
    const heading = (title, count, extra = '') => `<header class="flex min-h-8 items-center gap-2 pl-1">
        <h3 class="flex-1 ${ui.cls.label}">${title}${count ? ` <span class="tabular-nums text-overlay0">${count}</span>` : ''}</h3>${extra}
    </header>`;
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
        if (!same) changed();
        else if (app.current === 'settings') progress(document.getElementById('view'));
    };

    const act = async (label, fn, success) => {
        const r = await app.act(label, fn, { success, refresh: false });
        if (r.ok) take(r.result);
        return r;
    };

    const modelRow = (m) => {
        const attrs = `data-id="${esc(m.id)}"`;
        const remove = ui.iconButton('trash-2', { tip: 'Remove', size: 'sm', variant: 'danger', action: 'speech-remove', attrs });
        if (WORKING.includes(m.state)) {
            return `<li class="flex items-center gap-3 rounded-2xl bg-surface0/50 p-3 pl-4">
                <div data-speech-job="${esc(m.id)}" class="min-w-0 flex-1">${ui.job({ verb: VERBS[m.state], name: m.name })}</div>
                ${ui.iconButton('x', { tip: 'Cancel', size: 'sm', action: 'speech-cancel', attrs })}
            </li>`;
        }
        const state = m.state === 'ready'
            ? `${m.selected ? ui.status('In use', 'green') : ui.button('Use', { size: 'sm', action: 'speech-use', attrs })}${remove}`
            : `${ui.button(m.state === 'failed' ? 'Try again' : 'Download', { icon: m.state === 'failed' ? 'rotate-cw' : 'download', size: 'sm', variant: dictation.ready() ? 'secondary' : 'primary', action: 'speech-download', attrs })}${m.custom ? remove : ''}`;
        const facts = [m.size && size(m.size), m.state === 'ready' && (m.dictionary ? 'Uses your dictionary' : 'Ignores your dictionary, so only cleanup uses it')].filter(Boolean).join(' · ');
        return `<li class="flex flex-wrap items-center gap-3 rounded-2xl bg-surface0/50 p-3 pl-4">
            <div class="min-w-40 flex-1">
                <h4 class="text-sm font-medium wrap-anywhere text-text">${esc(m.name)}</h4>
                <p class="text-xs text-subtext0">${esc(m.note)}</p>
                ${facts ? `<p class="mt-0.5 text-xs text-overlay1 tabular-nums">${facts}</p>` : ''}
                ${m.error ? `<p role="alert" class="mt-1 text-xs wrap-anywhere text-red">${esc(m.error)}</p>` : ''}
            </div>
            <span class="ml-auto flex shrink-0 items-center gap-2">${state}</span>
        </li>`;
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

    const body = () => {
        const v = dictation.view();
        if (!v) return `<p class="flex flex-1 items-center justify-center py-10 text-overlay1">${ui.spinner('size-5')}</p>`;
        const add = `${v.wispr ? ui.button('Import from Wispr Flow', { icon: 'import', size: 'sm', variant: 'ghost', collapse: true, action: 'dictation-import' }) : ''}${ui.button('Add word', { icon: 'plus', size: 'sm', action: 'dictation-word-add' })}`;
        return `<div class="grid items-start gap-6 lg:grid-cols-2">
            <div class="flex min-w-0 flex-col gap-6">
                <section class="flex flex-col gap-2">
                    ${heading('Speech model')}
                    <ul class="flex flex-col gap-2">${v.models.map(modelRow).join('')}</ul>
                    <form data-speech-link novalidate class="mt-2 flex flex-col gap-2">
                        ${ui.field('Another model', `<span class="flex gap-2"><span class="min-w-0 flex-1">${ui.input({ name: 'url', value: link, placeholder: 'https://huggingface.co/…/model.gguf', mono: true, attrs: 'data-dictation-field inputmode="url"' })}</span>${ui.button('Download', { icon: 'download', type: 'submit' })}</span>`, { group: true, hint: 'A Hugging Face link to a GGUF file that transcribe.cpp supports' })}
                    </form>
                </section>
                <section class="flex flex-col gap-2">
                    ${heading('Cleanup rules')}
                    ${ui.textarea({ name: 'dictation-rules', value: rules ?? v.rules, rows: 5, placeholder: 'Write numbers as digits. Keep British spelling.', attrs: 'data-dictation-field aria-label="Cleanup rules"' })}
                    <div class="flex items-center gap-3 px-1"><p class="min-w-0 flex-1 text-xs text-overlay1">Added to the built-in rules that fix misheard words and punctuation</p>${ui.button('Save rules', { icon: 'check', size: 'sm', action: 'dictation-rules-save', disabled: rules === null || rules.trim() === v.rules })}</div>
                </section>
            </div>
            <section class="flex min-w-0 flex-col gap-2">
                ${heading('Dictionary', v.words.length, add)}
                ${v.words.length ? `<ul class="flex flex-col">${v.words.map(wordRow).join('')}</ul>` : ui.empty({ icon: 'book-marked', title: 'No words yet', hint: 'Add the names and terms that dictation gets wrong.', fill: false })}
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

    document.addEventListener('input', (e) => {
        if (!e.target.hasAttribute?.('data-dictation-field')) return;
        if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target);
        if (e.target.dataset.name === 'url') {
            link = e.target.value;
            return;
        }
        rules = e.target.value;
        document.querySelector('[data-action="dictation-rules-save"]').disabled = rules.trim() === dictation.view().rules;
    });

    document.addEventListener('submit', async (e) => {
        if (!e.target.matches('[data-speech-link]')) return;
        e.preventDefault();
        const input = e.target.querySelector('input');
        try {
            const next = await api.addSpeechModel(link);
            link = input.value = input.defaultValue = '';
            take(next);
        } catch (err) {
            if (err.status !== 401) ui.invalid(input, err.message[0].toUpperCase() + err.message.slice(1));
        }
    });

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
    ui.on('dictation-rules-save', async () => {
        const sent = rules;
        const r = await app.act('Save', () => api.setDictationRules(sent), { success: 'Cleanup rules saved', refresh: false });
        if (!r.ok) return;
        if (rules === sent) rules = null;
        take(r.result);
    });

    return { body, edit, follow, progress, onChange: (fn) => { changed = fn; } };
})();
