views.snippets = (() => {
    let cache = null;

    const KINDS = {
        text: { icon: 'scroll-text', tone: 'lavender', label: 'Prompt' },
        sequence: { icon: 'list-ordered', tone: 'teal', label: 'Playbook' },
    };
    const kindOf = (s) => (s.prompts ? 'sequence' : 'text');
    const flat = (text) => text.replace(/\s+/g, ' ');
    const step = (n) => `<span class="grid size-6 shrink-0 place-items-center rounded-full bg-teal/15 font-mono text-[11px] text-teal tabular-nums">${n}</span>`;

    const load = async () => {
        try {
            return cache = await api.snippets();
        } catch (err) {
            if (err.status !== 401) ui.toast(`Loading the saved prompts failed: ${err.message}`, { kind: 'error' });
            return null;
        }
    };

    const select = (name, value, list) => ui.select({
        name,
        value,
        placeholder: 'Pick a prompt or playbook',
        searchable: list.length > 7,
        options: list.map((s) => ({ value: s.id, label: s.title, hint: s.prompts ? fmt.plural(s.prompts.length, 'prompt') : flat(s.text).slice(0, 80), icon: KINDS[kindOf(s)].icon })),
    });

    const edit = (snippet, done, start = 'text') => {
        let kind = snippet ? kindOf(snippet) : start;
        let prompts = snippet?.prompts ? [...snippet.prompts] : [snippet?.text || ''];
        const m = ui.modal.open({
            title: !snippet ? 'New prompt or playbook' : kind === 'text' ? 'Edit prompt' : 'Edit playbook',
            icon: snippet ? 'pencil' : 'plus',
            body: `<form id="snippet-form" novalidate class="grid gap-4 pt-1">
                ${snippet ? '' : ui.segmented({ name: 'kind', value: kind, full: true, options: Object.entries(KINDS).map(([value, k]) => ({ value, label: k.label, icon: k.icon })) })}
                ${ui.field('Title', ui.input({ name: 'title', value: snippet?.title || '', placeholder: 'Review the diff', attrs: 'autofocus' }))}
                <div data-snippet-content></div>
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button(snippet ? 'Save' : 'Add', { icon: 'check', variant: 'primary', type: 'submit', attrs: 'form="snippet-form"' })}`,
        });
        const form = m.el.querySelector('form');
        const content = form.querySelector('[data-snippet-content]');
        const field = (n) => form.querySelector(`[data-name="${n}"]`);
        const read = () => content.querySelectorAll('textarea').forEach((t, i) => { prompts[i] = t.value; });
        const promptHtml = (text, i) => `<li><div role="group" aria-label="Prompt ${i + 1}" class="flex flex-col gap-2 ${ui.cls.tile} p-2">
            <div class="flex items-center gap-0.5 pl-1"><span class="flex-1">${step(i + 1)}</span>
                ${ui.iconButton('arrow-up', { tip: 'Move up', size: 'sm', disabled: i === 0, attrs: `data-prompt-move="-1" data-index="${i}"` })}
                ${ui.iconButton('arrow-down', { tip: 'Move down', size: 'sm', disabled: i === prompts.length - 1, attrs: `data-prompt-move="1" data-index="${i}"` })}
                ${ui.iconButton('trash-2', { tip: 'Remove', size: 'sm', variant: 'danger', disabled: prompts.length === 1, attrs: `data-prompt-remove data-index="${i}"` })}
            </div>
            ${ui.textarea({ name: `prompt-${i}`, rows: 3, value: text, placeholder: 'Text, a slash command, or a skill', attrs: `aria-label="Prompt ${i + 1}"` })}
        </div></li>`;
        const draw = (focus) => {
            content.innerHTML = kind === 'text'
                ? ui.field('Prompt', ui.textarea({ name: 'text', rows: 8, value: prompts[0], placeholder: 'The prompt to insert' }))
                : `<div class="flex flex-col gap-2"><span class="${ui.cls.label} px-1">Prompts</span><ol class="flex flex-col gap-2">${prompts.map(promptHtml).join('')}</ol><span>${ui.button('Add prompt', { icon: 'plus', size: 'sm', attrs: 'data-prompt-add' })}</span></div>`;
            ui.icons(content);
            if (focus !== undefined) field(`prompt-${focus}`).focus();
            ui.cursor.resolveAt();
        };
        draw();
        m.el.addEventListener('ui-change', (e) => {
            if (e.detail.name !== 'kind') return;
            read();
            kind = e.detail.value;
            draw();
        });
        m.el.addEventListener('click', (e) => {
            const b = e.target.closest('button');
            if (!b || b.disabled) return;
            const i = Number(b.dataset.index);
            if (b.hasAttribute('data-close')) return m.close();
            if (b.hasAttribute('data-prompt-add')) {
                read();
                prompts.push('');
                draw(prompts.length - 1);
            } else if (b.hasAttribute('data-prompt-remove')) {
                read();
                prompts.splice(i, 1);
                draw(Math.min(i, prompts.length - 1));
            } else if (b.dataset.promptMove) {
                read();
                const to = i + Number(b.dataset.promptMove);
                [prompts[i], prompts[to]] = [prompts[to], prompts[i]];
                draw(to);
            }
        });
        m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            read();
            const title = field('title').value.trim();
            if (!title) {
                ui.invalid(field('title'), 'Write a title');
                return field('title').focus();
            }
            const filled = (kind === 'text' ? prompts.slice(0, 1) : prompts).map((p) => p.trim()).filter(Boolean);
            if (!filled.length) {
                const first = field(kind === 'text' ? 'text' : 'prompt-0');
                ui.invalid(first, kind === 'text' ? 'Write the prompt' : 'Write at least one prompt');
                return first.focus();
            }
            const body = kind === 'text' ? { title, text: filled[0] } : { title, prompts: filled };
            const r = await ui.submit(m, () => (snippet ? api.updateSnippet(snippet.id, body) : api.addSnippet(body)), { prompts: 'prompt-0' });
            if (r.ok) done(r.result);
        });
    };

    const rowHtml = (s, i) => {
        const k = KINDS[kindOf(s)];
        const lead = s.prompts ? `<span class="text-subtext0">${fmt.plural(s.prompts.length, 'prompt')}</span> · ${ui.esc(flat(s.prompts[0]))}` : ui.esc(flat(s.text));
        return `<li role="option" aria-selected="false" data-index="${i}" class="flex items-center gap-3 rounded-2xl p-2 text-sm aria-selected:bg-surface0">
            ${ui.tile(k.icon, k.tone, 'sm')}
            <span class="min-w-0 flex-1"><span class="block ${ui.cls.rowText} text-text">${ui.esc(s.title)}</span><span class="block truncate text-xs text-overlay1">${lead}</span></span>
            ${ui.iconButton('ellipsis', { tip: 'Actions', size: 'sm', variant: 'inset', attrs: 'data-snippet-menu aria-haspopup="menu" aria-expanded="false"' })}
        </li>`;
    };

    const previewHtml = (s, notice) => {
        const seq = Boolean(s.prompts);
        const body = seq
            ? `<ol class="flex flex-col">${s.prompts.map((p, i) => `<li class="group/step relative flex gap-3 pb-5 last:pb-0"><span class="absolute top-7 bottom-1 left-3 w-px -translate-x-1/2 bg-surface1 group-last/step:hidden"></span>${step(i + 1)}<p class="min-w-0 flex-1 text-sm leading-6 whitespace-pre-wrap wrap-anywhere text-subtext1">${ui.esc(p)}</p></li>`).join('')}</ol>`
            : `<p class="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-subtext1">${ui.esc(s.text)}</p>`;
        return `<h3 class="shrink-0 px-5 pt-4 pb-3 font-display text-[16px] font-medium wrap-anywhere text-text">${ui.esc(s.title)}</h3>
            <div data-scroll class="min-h-0 flex-1 overflow-y-auto px-5 pb-4">${body}</div>
            ${seq && notice ? `<div class="shrink-0 px-4 pt-1">${notice}</div>` : ''}
            <footer class="flex shrink-0 items-center justify-between gap-3 p-3 pl-5"><span class="min-w-0 truncate text-xs text-overlay1">${s.uses ? `Used ${fmt.plural(s.uses, 'time')} · ${ui.timeAgo(s.usedAt)}` : 'Not used yet'}</span>${ui.button(seq ? 'Send playbook' : 'Insert', { icon: seq ? 'play' : 'corner-down-right', variant: 'primary', size: 'sm', attrs: 'data-snippet-pick' })}</footer>`;
    };

    const open = ({ insert, run, notice }) => {
        let list = cache;
        let failed = '';
        let hits = [];
        let active = 0;
        let kind = 'all';
        const m = ui.modal.open({
            title: 'Prompts and Playbooks',
            icon: 'scroll-text',
            size: 'lg',
            body: `<div class="flex h-[min(68dvh,34rem)] flex-col gap-3 pt-1">
                <div class="flex flex-wrap items-center gap-2"><span class="min-w-0 flex-1">${ui.search({ name: 'find-snippet', placeholder: 'Search prompts and playbooks', attrs: 'autofocus' })}</span><span data-snippet-kinds class="flex min-w-0 max-sm:order-last max-sm:basis-full empty:hidden"></span>${ui.iconButton('plus', { tip: 'New prompt or playbook', variant: 'secondary', attrs: 'data-snippet-add' })}</div>
                <div data-snippet-panes class="grid min-h-0 flex-1 gap-2 data-split:md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                    <ul role="listbox" aria-label="Prompts and playbooks" data-scroll="lane" class="min-h-0 overflow-y-auto"></ul>
                    <section data-snippet-preview aria-label="Preview" class="hidden min-h-0 min-w-0 flex-col ${ui.cls.well} in-data-split:md:flex"></section>
                </div>
            </div>`,
        });
        const input = m.el.querySelector('input');
        const box = m.el.querySelector('[role="listbox"]');
        const panes = m.el.querySelector('[data-snippet-panes]');
        const preview = m.el.querySelector('[data-snippet-preview]');
        const kinds = m.el.querySelector('[data-snippet-kinds]');
        const filter = () => {
            const q = input.value.trim();
            const shown = (list || []).filter((s) => kind === 'all' || kindOf(s) === kind);
            hits = !q ? shown : shown.map((s) => {
                const title = ui.fuzzy(q, s.title);
                return { s, score: title >= 0 ? title + 1000 : ui.fuzzy(q, s.text || s.prompts.join('\n')) };
            }).filter((x) => x.score >= 0).sort((a, b) => b.score - a.score).map((x) => x.s);
            active = Math.min(active, Math.max(0, hits.length - 1));
        };
        const mark = () => {
            box.querySelectorAll('[data-index]').forEach((li) => li.setAttribute('aria-selected', String(Number(li.dataset.index) === active)));
            box.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
            panes.toggleAttribute('data-split', hits.length > 0);
            preview.innerHTML = hits[active] ? previewHtml(hits[active], notice) : '';
            ui.icons(preview);
        };
        const drawKinds = () => {
            const n = (k) => list?.filter((s) => kindOf(s) === k).length ?? 0;
            kinds.innerHTML = list?.length ? ui.segmented({ name: 'snippet-kind', value: kind, options: [{ value: 'all', label: 'All', count: list.length }, { value: 'text', label: 'Prompts', count: n('text') }, { value: 'sequence', label: 'Playbooks', count: n('sequence') }] }) : '';
        };
        const draw = () => {
            const add = ui.button('New prompt or playbook', { icon: 'plus', size: 'sm', attrs: 'data-snippet-add' });
            if (!list) {
                box.innerHTML = `<li class="h-full">${failed ? ui.empty({ icon: 'circle-alert', title: 'Saved prompts did not load', hint: ui.esc(failed) }) : `<span class="flex h-full items-center justify-center gap-2 text-sm text-overlay1">${ui.spinner()}Loading</span>`}</li>`;
            } else if (!hits.length) {
                box.innerHTML = `<li class="h-full">${input.value.trim()
                    ? ui.empty({ icon: 'search-x', title: 'No matches' })
                    : kind === 'sequence'
                        ? ui.empty({ icon: 'list-ordered', title: 'No playbooks yet', hint: 'A playbook sends its prompts one after another, each when the turn before it ends.', action: add })
                        : ui.empty({ icon: 'scroll-text', title: 'Nothing saved yet', hint: 'Save a prompt to insert, or a playbook of prompts to send in order.', action: add })}</li>`;
            } else {
                box.innerHTML = hits.map(rowHtml).join('');
            }
            ui.icons(box);
            mark();
            ui.cursor.resolveAt();
        };
        const take = (next) => {
            cache = list = next;
            filter();
            if (!m.el.isConnected) return;
            drawKinds();
            draw();
        };
        const choose = (s) => {
            if (!s) return;
            m.close();
            if (s.prompts) return run(s);
            insert(s.text);
            api.useSnippet(s.id).then((next) => { cache = next; }).catch((err) => ui.toast(`Counting the prompt's use failed: ${err.message}`, { kind: 'error' }));
        };
        const saved = (next) => {
            take(next);
            input.focus();
        };
        const remove = async (s) => {
            const yes = await ui.confirm({ title: `Delete ${s.title}?`, icon: 'trash-2', danger: true, confirmLabel: 'Delete', message: 'It is removed from every device.' });
            if (!yes) return input.focus();
            try {
                saved(await api.deleteSnippet(s.id));
            } catch (err) {
                ui.toast(`Delete failed: ${err.message}`, { kind: 'error' });
            }
        };
        const actions = (b, s) => ui.menu(b, [
            s.prompts ? { icon: 'play', label: 'Send', onSelect: () => choose(s) } : { icon: 'corner-down-right', label: 'Insert', onSelect: () => choose(s) },
            { icon: 'pencil', label: 'Edit', onSelect: () => edit(s, saved) },
            { icon: 'trash-2', label: 'Delete', danger: true, onSelect: () => remove(s) },
        ]);
        const show = (i) => {
            if (i === active) return;
            active = i;
            mark();
        };
        input.addEventListener('input', () => {
            active = 0;
            filter();
            draw();
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); show(Math.max(0, Math.min(hits.length - 1, active + 1))); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); show(Math.max(0, active - 1)); }
            else if (e.key === 'Enter') { e.preventDefault(); choose(hits[active]); }
        });
        box.addEventListener('mousemove', (e) => {
            const li = e.target.closest('[data-index]');
            if (li) show(Number(li.dataset.index));
        });
        m.el.addEventListener('ui-change', (e) => {
            if (e.detail.name !== 'snippet-kind') return;
            kind = e.detail.value;
            active = 0;
            filter();
            draw();
        });
        m.el.addEventListener('click', (e) => {
            if (e.target.closest('[data-snippet-add]')) return edit(null, saved, kind === 'sequence' ? 'sequence' : 'text');
            if (e.target.closest('[data-snippet-pick]')) return choose(hits[active]);
            const li = e.target.closest('[data-index]');
            if (!li) return;
            const s = hits[Number(li.dataset.index)];
            const menu = e.target.closest('[data-snippet-menu]');
            if (menu) actions(menu, s);
            else choose(s);
        });
        filter();
        drawKinds();
        draw();
        api.snippets().then(take).catch((err) => {
            if (list) return ui.toast(`Refreshing the saved prompts failed: ${err.message}`, { kind: 'error' });
            failed = err.message;
            if (m.el.isConnected) draw();
        });
    };

    return { open, load, select, none: "Save one with the chat's Prompts and Playbooks button to send it instead." };
})();
