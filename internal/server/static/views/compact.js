views.compact = (() => {
    const icon = 'carets-to-axis-horizontal';
    let opening = false;

    const options = (list) => [
        { value: '', label: '/compact', hint: 'The default', icon },
        ...list.map((x) => ({
            value: x.id,
            label: x.title,
            hint: x.prompts ? fmt.plural(x.prompts.length, 'prompt') : x.text.replace(/\s+/g, ' ').slice(0, 80),
            icon: views.snippets.kind(x).icon,
        })),
    ];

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
        const m = ui.modal.open({
            title: 'Auto-compaction',
            icon,
            subtitle: ui.esc(p.name),
            size: 'sm',
            body: `<form id="compact-form" novalidate class="flex flex-col gap-4 pt-1">
                <span class="-mx-3 block">${ui.switch({ name: 'compact-on', label: 'Compact automatically', hint: 'When a turn ends with the context at or above the limit', checked: Boolean(now) })}</span>
                <div data-compact-fields class="flex flex-col gap-4" ${now ? '' : 'hidden'}>
                    ${ui.field('Context limit', ui.number({ name: 'threshold', value: now?.threshold ?? 60, min: 10, max: 95, step: 5, unit: '%' }))}
                    ${ui.field('Send', ui.select({ name: 'snippet', value: list.some((x) => x.id === now?.snippet) ? now.snippet : '', options: options(list), searchable: list.length > 7 }), { hint: 'A text snippet sends as one prompt, and a sequence sends each of its prompts in turn.' })}
                </div>
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Save', { icon: 'check', variant: 'primary', type: 'submit', attrs: 'form="compact-form"' })}`,
        });
        const form = m.el.querySelector('form');
        let on = Boolean(now);
        m.el.addEventListener('ui-change', (e) => {
            if (e.detail.name !== 'compact-on') return;
            on = e.detail.value;
            form.querySelector('[data-compact-fields]').hidden = !on;
        });
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
        m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const threshold = Number(form.querySelector('[data-name="threshold"]').value);
            if (on && !threshold) return ui.invalid(form.querySelector('[data-name="threshold"]'), 'Pick a limit between 10% and 95%');
            const r = await ui.submit(m, () => (on ? api.setCompaction(p.name, threshold, ui.value(form, 'snippet')) : api.stopCompaction(p.name)));
            if (!r.ok) return;
            ui.toast(on ? `${p.name} compacts at ${threshold}%` : `Auto-compaction is off for ${p.name}`, { kind: 'success' });
            app.refresh();
        });
    };

    return { icon, open };
})();
