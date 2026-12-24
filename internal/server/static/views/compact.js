views.compact = (() => {
    const icon = 'carets-to-axis-horizontal';
    let opening = false;

    const options = (list) => list.map((x) => ({
        value: x.id,
        label: x.title,
        hint: x.prompts ? fmt.plural(x.prompts.length, 'prompt') : x.text.replace(/\s+/g, ' ').slice(0, 80),
        icon: views.snippets.kind(x).icon,
    }));

    const open = async (p) => {
        if (opening) return;
        opening = true;
        let list;
        try {
            list = await api.snippets();
        } catch (err) {
            if (err.status !== 401) ui.toast(`Loading the snippets failed: ${err.message}`, { kind: 'error' });
            return;
        } finally {
            opening = false;
        }
        const now = p.compact;
        let on = Boolean(now && !now.off);
        const picked = list.some((x) => x.id === now?.snippet) ? now.snippet : '';
        const m = ui.modal.open({
            title: 'Auto-compaction',
            icon,
            subtitle: ui.esc(p.name),
            size: 'sm',
            body: `<form id="compact-form" novalidate class="flex flex-col gap-4 pt-1">
                <span class="-mx-3 block">${ui.switch({ name: 'compact-on', label: 'Compact automatically', hint: 'When a turn ends with the context at or above the limit', checked: on })}</span>
                <div data-compact-fields class="flex flex-col gap-4" ${on ? '' : 'hidden'}>
                    ${ui.field('Context limit', ui.number({ name: 'threshold', value: now?.threshold ?? 60, min: 10, max: 95, step: 5, unit: '%' }))}
                    ${ui.field('Send', ui.segmented({ name: 'send', value: picked ? 'snippet' : 'command', full: true, options: [{ value: 'command', label: 'Command', icon: 'terminal' }, { value: 'snippet', label: 'Snippet', icon: 'scroll-text', disabled: !list.length }] }), { group: true, hint: list.length ? '' : "Add a snippet with the chat's Snippets button to send it instead." })}
                    <div data-send="command" ${picked ? 'hidden' : ''}>${ui.field('Command', ui.textarea({ name: 'command', rows: 3, value: now?.command || '/compact', placeholder: '/compact' }), { hint: 'Add instructions after /compact to say what to keep.' })}</div>
                    <div data-send="snippet" ${picked ? '' : 'hidden'}>${ui.field('Snippet', ui.select({ name: 'snippet', value: picked, placeholder: 'Pick a snippet', options: options(list), searchable: list.length > 7 }), { hint: 'Replaces /compact. A sequence sends each of its prompts in turn.' })}</div>
                </div>
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Save', { icon: 'check', variant: 'primary', type: 'submit', attrs: 'form="compact-form"' })}`,
        });
        const form = m.el.querySelector('form');
        const field = (n) => form.querySelector(`[data-name="${n}"]`);
        const refuse = (n, message) => {
            ui.invalid(field(n), message);
            field(n).focus();
        };
        m.el.addEventListener('ui-change', (e) => {
            const { name, value } = e.detail;
            if (name === 'compact-on') {
                on = value;
                form.querySelector('[data-compact-fields]').hidden = !on;
            } else if (name === 'send') form.querySelectorAll('[data-send]').forEach((el) => { el.hidden = el.dataset.send !== value; });
            else if (name === 'snippet') ui.invalid(field('snippet'));
        });
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
        m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const threshold = Number(field('threshold').value);
            const send = ui.value(form, 'send');
            const value = ui.value(form, send);
            if (on && !threshold) return refuse('threshold', 'Pick a limit between 10% and 95%');
            if (on && send === 'snippet' && !value) return refuse('snippet', 'Pick a snippet');
            const r = await ui.submit(m, () => (on ? api.setCompaction(p.name, { threshold, [send]: value }) : api.stopCompaction(p.name)));
            if (!r.ok) return;
            ui.toast(on ? `${p.name} compacts at ${threshold}%` : `Auto-compaction is off for ${p.name}`, { kind: 'success' });
            app.refresh();
        });
    };

    return { icon, open };
})();
