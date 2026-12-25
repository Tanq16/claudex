views.schedule = (() => {
    const cadence = (t) => (t.hours ? `Every ${fmt.plural(t.hours, 'hour')}` : `${fmt.plural(t.every, 'minute')} after each turn`);

    const statusHtml = (t, turn, agents) => {
        if (!t) return '';
        const now = turn ? 'Working' : agents ? `Waiting for ${fmt.plural(agents, 'agent')}` : t.nextAt ? `Next send ${fmt.when(t.nextAt)}` : 'Working';
        const runs = t.maxRuns ? `${t.runs} of ${fmt.plural(t.maxRuns, 'run')}` : fmt.plural(t.runs, 'run');
        return `<div class="flex flex-col gap-1 px-3 py-1.5">
            <p class="line-clamp-2 text-sm wrap-anywhere text-text">${ui.esc(t.prompt)}</p>
            <p class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-overlay1"><i data-icon="calendar-clock" class="size-3.5 shrink-0"></i><span>${cadence(t)}</span><span aria-hidden="true">·</span><span class="tabular-nums">${runs}</span><span aria-hidden="true">·</span><span class="min-w-0 wrap-anywhere text-subtext0">${now}</span></p>
        </div>`;
    };

    const two = (n) => String(n).padStart(2, '0');

    const open = (name, prompt, sent) => {
        const project = store.state?.projects.find((p) => p.name === name);
        const compacts = Boolean(project?.compact && !project.compact.off);
        const remedy = project?.agent === 'antigravity'
            ? "Turn it on from the project page before you start. Antigravity's own compaction waits until the context is full."
            : "Before you start, turn it on from the project page, or turn on Claude's own with <span class=\"font-mono\">autoCompactEnabled</span> in Settings > Config. With both off, a long task stops when the context fills up.";
        const soon = new Date(Date.now() + 3600000);
        const m = ui.modal.open({
            title: 'Schedule',
            icon: 'calendar-clock',
            subtitle: ui.esc(name),
            body: `<form id="schedule-form" novalidate class="grid gap-4 pt-1 sm:grid-cols-2">
                <div class="sm:col-span-2">${ui.field('Kind', ui.segmented({ name: 's-kind', value: 'once', full: true, options: [{ value: 'once', label: 'Single message', icon: 'alarm-clock', compact: true }, { value: 'repeat', label: 'Repeat', icon: 'repeat', compact: true }, { value: 'hours', label: 'Every N hours', icon: 'clock', compact: true }] }), { group: true })}</div>
                <div class="sm:col-span-2">${ui.field('Prompt', ui.textarea({ name: 'prompt', rows: 4, value: prompt, placeholder: 'Text, a slash command, or a skill', attrs: 'autofocus' }))}</div>
                <div data-for="once" class="sm:col-span-2">${ui.field('When', ui.segmented({ name: 's-when', value: '15', full: true, options: [{ value: '15', label: '15 min' }, { value: '60', label: '1 hour' }, { value: '180', label: '3 hours' }, { value: 'at', label: 'Pick', icon: 'calendar-clock' }] }), { group: true })}</div>
                <div data-for="at" class="sm:col-span-2">${ui.field('Date and time', `<div class="grid grid-cols-[1fr_8.5rem] gap-2">${ui.datePicker({ name: 's-date', value: ui.ymd(soon) })}${ui.timePicker({ name: 's-time', value: `${two(soon.getHours())}:${two(soon.getMinutes())}` })}</div>`, { group: true })}</div>
                <div data-for="repeat">${ui.field('Interval', ui.number({ name: 'every', value: 30, min: 1, unit: 'minutes' }), { hint: 'Counted from the end of each turn' })}</div>
                <div data-for="hours">${ui.field('Every', ui.number({ name: 'hours', value: 24, min: 1, max: 168, unit: 'hours' }), { hint: 'Runs now, then on the hour' })}</div>
                <div data-for="repeat">${ui.field('Run cap', ui.number({ name: 'repeatRuns', value: 20, min: 0, max: 1000, unit: 'runs' }), { hint: '0 means no cap' })}</div>
                <div data-for="hours">${ui.field('Run cap', ui.number({ name: 'hoursRuns', value: 0, min: 0, max: 1000, unit: 'runs' }), { hint: '0 means no cap' })}</div>
                ${compacts ? '' : `<div data-for="repeat hours" class="sm:col-span-2">${ui.banner({ tone: 'peach', icon: 'triangle-alert', body: `claudex's auto-compaction is off for this project. ${remedy}` })}</div>`}
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Schedule', { icon: 'calendar-clock', variant: 'primary', type: 'submit', attrs: 'form="schedule-form"' })}`,
        });
        const form = m.el.querySelector('form');
        const picker = form.querySelector('[data-name="s-date"]');
        const sync = () => {
            const kind = ui.value(form, 's-kind');
            const at = ui.value(form, 's-when') === 'at';
            form.querySelectorAll('[data-for]').forEach((el) => {
                const f = el.dataset.for;
                el.hidden = f === 'at' ? kind !== 'once' || !at : !f.split(' ').includes(kind);
            });
        };
        sync();
        m.el.addEventListener('ui-change', (e) => {
            sync();
            if (e.detail.name === 's-date' || e.detail.name === 's-time') ui.invalid(picker);
        });
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
        m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const field = (n) => form.querySelector(`[data-name="${n}"]`);
            const text = field('prompt').value.trim();
            if (!text) {
                ui.invalid(field('prompt'), 'Write a prompt');
                return field('prompt').focus();
            }
            if (ui.value(form, 's-kind') === 'once') {
                const when = ui.value(form, 's-when');
                let at = Date.now() + Number(when) * 60000;
                if (when === 'at') {
                    const date = ui.value(form, 's-date');
                    const time = ui.value(form, 's-time');
                    if (!date || !time) return ui.invalid(picker, 'Pick a date and a time');
                    at = new Date(`${date}T${time}`).getTime();
                    if (at <= Date.now()) return ui.invalid(picker, 'That time has passed');
                }
                const r = await ui.submit(m, () => api.sendLater(name, text, at));
                if (!r.ok) return;
                sent(text);
                ui.toast(`Sends ${fmt.when(at)}`, { kind: 'success', icon: 'alarm-clock' });
                return;
            }
            const kind = ui.value(form, 's-kind');
            const req = { prompt: text, maxRuns: Number(field(`${kind}Runs`).value) };
            if (kind === 'hours') {
                req.hours = Number(field('hours').value);
                if (!(req.hours >= 1)) {
                    ui.invalid(field('hours'), 'Pick at least 1 hour');
                    return field('hours').focus();
                }
            } else req.every = Number(field('every').value);
            const r = await ui.submit(m, () => api.setSchedule(name, req));
            if (!r.ok) return;
            sent(text);
            ui.toast('Scheduled task started', { kind: 'success' });
        });
    };

    ui.on('schedule-stop', async (b) => {
        const yes = await ui.confirm({ title: 'Stop the scheduled task?', icon: 'square', danger: true, confirmLabel: 'Stop task', message: 'The task ends. A turn already running keeps going.' });
        if (!yes) return;
        try {
            await api.stopSchedule(b.dataset.project);
        } catch (err) {
            ui.toast(`Stop failed: ${err.message}`, { kind: 'error' });
        }
    });

    return { open, statusHtml, cadence };
})();
