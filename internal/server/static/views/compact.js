views.compact = (() => {
    const icon = 'carets-to-axis-horizontal';
    let opening = false;

    const agentOf = (p) => (p?.agent === 'antigravity' ? 'Antigravity' : 'Claude');

    const notice = (name, native) => {
        const p = store.state?.projects.find((x) => x.name === name);
        const agent = agentOf(p);
        const parts = [p?.compact && !p.compact.off && `at ${p.compact.threshold}% with claudex`, native && `at ${native}% with ${agent}`].filter(Boolean);
        if (parts.length) return `<p class="flex items-center gap-2 px-1 text-xs text-overlay1"><i data-icon="${icon}" class="size-3.5 shrink-0"></i><span>Compacts ${parts.join(', and ')}</span></p>`;
        if (native === null) return '';
        const other = agent === 'Claude' ? ', or turn on <span class="font-mono">autoCompactEnabled</span> in Settings > Config' : '';
        return ui.banner({ tone: 'peach', icon: 'triangle-alert', body: `Auto-compaction is off in claudex and in ${agent}, so long work stops when the context fills up. Turn it on from the project page${other}.` });
    };

    const zonesHtml = ([threshold, stopAt]) => `
        <p><span class="text-subtext0 tabular-nums">From ${threshold}%:</span> compacts once the turn and its subagents have finished.</p>
        <p><span class="text-subtext0 tabular-nums">From ${stopAt}%:</span> stops the turn and its subagents, compacts, then continues the work.</p>`;

    const open = async (p) => {
        if (opening) return;
        opening = true;
        const list = await views.snippets.load();
        opening = false;
        if (!list) return;
        const now = p.compact;
        const limits = [now?.threshold ?? 60, now?.stopAt ?? 70];
        const agent = agentOf(p);
        const net = agent === 'Claude' ? 'The claudex defaults also have Claude compact itself at 90%.' : 'claudex also has Antigravity compact itself at 90%.';
        let on = Boolean(now && !now.off);
        const picked = list.some((x) => x.id === now?.snippet) ? now.snippet : '';
        const m = ui.modal.open({
            title: 'Auto-compaction',
            icon,
            subtitle: ui.esc(p.name),
            size: 'sm',
            body: `<form id="compact-form" novalidate class="flex flex-col gap-4 pt-1">
                <span class="-mx-3 block">${ui.switch({ name: 'compact-on', label: 'Compact with claudex', hint: 'At the limits you pick, with your own command or playbook', checked: on })}</span>
                <p class="px-1 text-xs text-overlay1">${net} That safety net works whether this is on or off.</p>
                <div data-compact-fields class="flex flex-col gap-4" ${on ? '' : 'hidden'}>
                    <div class="flex flex-col gap-2">
                        ${ui.field('Context limits', ui.slider({ name: 'limits', label: 'Context limit', min: 10, max: 85, step: 5, gap: [5, 40], value: limits, ticks: [10, 25, 40, 55, 70, 85], format: (v) => `${v}%` }), { group: true })}
                        <div data-zones class="flex flex-col gap-1 px-1 text-xs text-overlay1">${zonesHtml(limits)}</div>
                    </div>
                    ${ui.field('Compact with', ui.segmented({ name: 'send', value: picked ? 'snippet' : 'command', full: true, options: [{ value: 'command', label: 'Command' }, { value: 'snippet', label: 'Prompt or playbook', disabled: !list.length }] }), { group: true, hint: list.length ? '' : views.snippets.none })}
                    <div data-send="command" ${picked ? 'hidden' : ''}>${ui.field('Command', ui.textarea({ name: 'command', rows: 3, value: now?.command || '/compact', placeholder: '/compact' }), { hint: 'Add instructions after /compact to say what to keep.' })}</div>
                    <div data-send="snippet" ${picked ? '' : 'hidden'}>${ui.field('Prompt or playbook', views.snippets.select('snippet', picked, list), { hint: 'Sent in place of /compact. claudex asks for stopped work to continue, so it needs no line for that.' })}</div>
                </div>
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Save', { icon: 'check', variant: 'primary', type: 'submit', attrs: 'form="compact-form"' })}`,
        });
        const form = m.el.querySelector('form');
        const field = (n) => form.querySelector(`[data-name="${n}"]`);
        m.el.addEventListener('ui-change', (e) => {
            const { name, value } = e.detail;
            if (name === 'limits') form.querySelector('[data-zones]').innerHTML = zonesHtml(value);
            else if (name === 'compact-on') {
                on = value;
                form.querySelector('[data-compact-fields]').hidden = !on;
            } else if (name === 'send') form.querySelectorAll('[data-send]').forEach((el) => { el.hidden = el.dataset.send !== value; });
            else if (name === 'snippet') ui.invalid(field('snippet'));
        });
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
        m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const [threshold, stopAt] = ui.value(form, 'limits');
            const send = ui.value(form, 'send');
            const value = ui.value(form, send);
            if (on && send === 'snippet' && !value) {
                ui.invalid(field('snippet'), 'Pick a prompt or playbook');
                return field('snippet').focus();
            }
            const r = await ui.submit(m, () => (on ? api.setCompaction(p.name, { threshold, stopAt, [send]: value }) : api.stopCompaction(p.name)));
            if (!r.ok) return;
            ui.toast(on ? `${p.name} compacts from ${threshold}%` : `Auto-compaction is off for ${p.name}`, { kind: 'success' });
            app.refresh();
        });
    };

    return { icon, open, notice };
})();
