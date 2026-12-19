views.snippets = (() => {
    let cache = null;

    const edit = (snippet, done) => {
        const m = ui.modal.open({
            title: snippet ? 'Edit snippet' : 'New snippet',
            icon: snippet ? 'pencil' : 'plus',
            body: `<form id="snippet-form" novalidate class="grid gap-4 pt-1">
                ${ui.field('Title', ui.input({ name: 'title', value: snippet?.title || '', placeholder: 'Review the diff', attrs: 'autofocus' }))}
                ${ui.field('Text', ui.textarea({ name: 'text', rows: 6, value: snippet?.text || '', placeholder: 'The prompt to insert' }))}
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button(snippet ? 'Save' : 'Add snippet', { icon: 'check', variant: 'primary', type: 'submit', attrs: 'form="snippet-form"' })}`,
        });
        const form = m.el.querySelector('form');
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
        m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const field = (n) => form.querySelector(`[data-name="${n}"]`);
            const title = field('title').value.trim();
            const text = field('text').value.trim();
            if (!title) {
                ui.invalid(field('title'), 'Name the snippet');
                return field('title').focus();
            }
            if (!text) {
                ui.invalid(field('text'), "Write the snippet's text");
                return field('text').focus();
            }
            const r = await ui.submit(m, () => (snippet ? api.updateSnippet(snippet.id, title, text) : api.addSnippet(title, text)));
            if (r.ok) done(r.result);
        });
    };

    const open = (pick) => {
        let list = cache;
        let failed = '';
        let hits = [];
        let active = 0;
        const m = ui.modal.open({
            title: 'Snippets',
            icon: 'scroll-text',
            body: `<div class="flex flex-col gap-2 pt-1">
                <div class="flex items-center gap-2"><span class="min-w-0 flex-1">${ui.search({ name: 'find-snippet', placeholder: 'Search snippets', attrs: 'autofocus' })}</span>${ui.iconButton('plus', { tip: 'New snippet', variant: 'secondary', attrs: 'data-snippet-add' })}</div>
                <ul role="listbox" aria-label="Snippets" data-scroll="lane" class="h-80 overflow-y-auto"></ul>
            </div>`,
        });
        const input = m.el.querySelector('input');
        const box = m.el.querySelector('[role="listbox"]');
        const filter = () => {
            const q = input.value.trim();
            hits = !q ? list || [] : (list || []).map((s) => {
                const title = ui.fuzzy(q, s.title);
                return { s, score: title >= 0 ? title + 1000 : ui.fuzzy(q, s.text) };
            }).filter((x) => x.score >= 0).sort((a, b) => b.score - a.score).map((x) => x.s);
            active = Math.min(active, Math.max(0, hits.length - 1));
        };
        const mark = () => {
            box.querySelectorAll('[data-index]').forEach((li) => li.setAttribute('aria-selected', String(Number(li.dataset.index) === active)));
            box.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
        };
        const draw = () => {
            if (!list) {
                box.innerHTML = `<li class="h-full">${failed ? ui.empty({ icon: 'circle-alert', title: 'Snippets did not load', hint: ui.esc(failed) }) : `<span class="flex h-full items-center justify-center gap-2 text-sm text-overlay1">${ui.spinner()}Loading snippets</span>`}</li>`;
            } else if (!hits.length) {
                box.innerHTML = `<li class="h-full">${list.length
                    ? ui.empty({ icon: 'search-x', title: 'No matches' })
                    : ui.empty({ icon: 'scroll-text', title: 'No snippets yet', action: ui.button('New snippet', { icon: 'plus', size: 'sm', attrs: 'data-snippet-add' }) })}</li>`;
            } else {
                box.innerHTML = hits.map((s, i) => `<li role="option" aria-selected="false" data-index="${i}" class="flex items-center gap-2 rounded-xl py-1.5 pr-1.5 pl-3 text-sm text-subtext0 aria-selected:bg-surface0 aria-selected:text-text">
                    <span class="min-w-0 flex-1"><span class="block ${ui.cls.rowText}">${ui.esc(s.title)}</span><span class="block truncate text-xs text-overlay1">${ui.esc(s.text.replace(/\s+/g, ' '))}</span></span>
                    ${ui.iconButton('pencil', { tip: 'Edit', size: 'sm', variant: 'inset', attrs: 'data-snippet-edit' })}
                    ${ui.iconButton('trash-2', { tip: 'Delete', size: 'sm', variant: 'danger', attrs: 'data-snippet-delete' })}
                </li>`).join('');
            }
            ui.icons(box);
            mark();
        };
        const take = (next) => {
            cache = list = next;
            filter();
            if (m.el.isConnected) draw();
        };
        const choose = (i) => {
            const s = hits[i];
            if (!s) return;
            m.close();
            pick(s.text);
            api.useSnippet(s.id).then((next) => { cache = next; }).catch((err) => ui.toast(`Counting the snippet's use failed: ${err.message}`, { kind: 'error' }));
        };
        const saved = (next) => {
            take(next);
            input.focus();
        };
        const remove = async (s) => {
            const yes = await ui.confirm({ title: `Delete ${s.title}?`, icon: 'trash-2', danger: true, confirmLabel: 'Delete', message: 'The snippet is removed from every device.' });
            if (!yes) return input.focus();
            try {
                saved(await api.deleteSnippet(s.id));
            } catch (err) {
                ui.toast(`Delete failed: ${err.message}`, { kind: 'error' });
            }
        };
        input.addEventListener('input', () => {
            active = 0;
            filter();
            draw();
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.max(0, Math.min(hits.length - 1, active + 1)); mark(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); mark(); }
            else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
        });
        box.addEventListener('mousemove', (e) => {
            const li = e.target.closest('[data-index]');
            if (li && Number(li.dataset.index) !== active) {
                active = Number(li.dataset.index);
                mark();
            }
        });
        m.el.addEventListener('click', (e) => {
            if (e.target.closest('[data-snippet-add]')) return edit(null, saved);
            const li = e.target.closest('[data-index]');
            if (!li) return;
            const s = hits[Number(li.dataset.index)];
            if (e.target.closest('[data-snippet-edit]')) edit(s, saved);
            else if (e.target.closest('[data-snippet-delete]')) remove(s);
            else choose(Number(li.dataset.index));
        });
        filter();
        draw();
        api.snippets().then(take).catch((err) => {
            if (list) return ui.toast(`Refreshing snippets failed: ${err.message}`, { kind: 'error' });
            failed = err.message;
            if (m.el.isConnected) draw();
        });
    };

    return { open };
})();
