views.schedule = (() => {
    const cadence = (t) => (t.hours ? `Every ${fmt.plural(t.hours, 'hour')}` : `${fmt.plural(t.every, 'minute')} after each turn`);

    const statusHtml = (t, turn) => {
        if (!t) return '';
        let now = 'Working';
        if (t.step > 0 && t.step <= t.reset.length) now = `Reset step ${t.step} of ${t.reset.length}: <span class="font-mono">${ui.esc(t.reset[t.step - 1])}</span>`;
        else if (t.nextAt && !turn) now = `Next send ${fmt.when(t.nextAt)}`;
        const row = (label, value) => `<dt class="text-overlay1">${label}</dt><dd class="min-w-0 text-subtext1">${value}</dd>`;
        const body = `<div class="flex flex-col gap-3 px-2">
            <p class="line-clamp-2 text-sm wrap-anywhere text-text">${ui.esc(t.prompt)}</p>
            <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
                ${row('Interval', cadence(t))}
                ${row('Runs', `<span class="tabular-nums">${t.hours ? t.runs : `${t.runs} / ${t.maxRuns}`}</span>`)}
                ${row('Now', now)}
            </dl>
        </div>`;
        return ui.section('Scheduled task', body, ui.status('Running', 'green', { pulse: true }));
    };

    const lines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);
    const two = (n) => String(n).padStart(2, '0');

    const open = (name, prompt, sent) => {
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
                <div data-for="repeat" class="sm:col-span-2">${ui.field('Interval', ui.number({ name: 'every', value: 30, min: 1, unit: 'minutes' }), { hint: 'Counted from the end of each turn' })}</div>
                <div data-for="hours">${ui.field('Every', ui.number({ name: 'hours', value: 24, min: 1, max: 168, unit: 'hours' }), { hint: 'Runs now, then on the hour' })}</div>
                <div data-for="repeat">${ui.field('Run cap', ui.number({ name: 'maxRuns', value: 20, min: 1, max: 1000 }))}</div>
                <div data-for="repeat hours">${ui.field('Context reset', ui.number({ name: 'threshold', value: 60, min: 10, max: 95, unit: '%' }))}</div>
                <div data-for="repeat hours" class="sm:col-span-2">${ui.field('Reset steps', ui.textarea({ name: 'reset', rows: 3, mono: true, value: '/compact' }), { hint: 'One command per line, each its own turn' })}</div>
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
            const req = { prompt: text, threshold: Number(field('threshold').value), reset: lines(field('reset').value) };
            if (ui.value(form, 's-kind') === 'hours') {
                req.hours = Number(field('hours').value);
                if (!(req.hours >= 1)) {
                    ui.invalid(field('hours'), 'Pick at least 1 hour');
                    return field('hours').focus();
                }
            } else Object.assign(req, { every: Number(field('every').value), maxRuns: Number(field('maxRuns').value) });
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
