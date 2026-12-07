views.schedule = (() => {
    const when = (ms) => {
        const d = new Date(ms);
        return d.toDateString() === new Date().toDateString() ? fmt.time(ms / 1000) : fmt.day(ms / 1000);
    };

    const patternText = (t) => (t.pattern === 'goal' ? 'Goal' : t.pattern === 'interval' ? `Every ${fmt.plural(t.every, 'minute')}` : `Cron <span class="font-mono">${ui.esc(t.cron)}</span>`);

    const statusHtml = (name, t, turn) => {
        if (!t) return '';
        let now = '';
        if (t.paused) now = t.reason ? `<span class="text-peach">${ui.esc(t.reason)}</span>` : '';
        else if (t.step > 0 && t.step <= t.reset.length) now = `Reset step ${t.step} of ${t.reset.length}: <span class="font-mono">${ui.esc(t.reset[t.step - 1])}</span>`;
        else if (t.nextAt && !turn) now = `Next send ${when(t.nextAt)}`;
        else now = 'Working';
        const who = `data-project="${ui.esc(name)}"`;
        const row = (label, value) => `<dt class="text-overlay1">${label}</dt><dd class="min-w-0 text-subtext1">${value}</dd>`;
        const body = `<div class="flex flex-col gap-3 px-2">
            <p class="line-clamp-2 text-sm wrap-anywhere text-text">${ui.esc(t.prompt)}</p>
            <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
                ${row('Pattern', patternText(t))}
                ${row('Runs', `<span class="tabular-nums">${t.runs} / ${t.maxRuns}</span>`)}
                ${now ? row('Now', now) : ''}
            </dl>
            <div class="flex flex-wrap gap-2">
                ${t.paused ? ui.button('Resume', { icon: 'play', size: 'sm', action: 'schedule-resume', attrs: who }) : ui.button('Pause', { icon: 'pause', size: 'sm', action: 'schedule-pause', attrs: who })}
                ${ui.button('Stop', { icon: 'square', size: 'sm', variant: 'danger', action: 'schedule-stop', attrs: who })}
            </div>
        </div>`;
        return ui.section('Scheduled task', body, t.paused ? ui.status('Paused') : ui.status('Running', 'green', { pulse: true }));
    };

    const lines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);

    const open = (name, task) => {
        const t = task || { pattern: 'goal', prompt: '', every: 30, cron: '', maxRuns: 20, threshold: 60, reset: ['/compact'] };
        const kind = t.pattern === 'goal' ? 'goal' : 'repeat';
        const timing = t.pattern === 'cron' ? 'cron' : 'interval';
        const editing = !!task;
        const m = ui.modal.open({
            title: editing ? 'Edit scheduled task' : 'Schedule a task',
            icon: 'calendar-clock',
            subtitle: ui.esc(name),
            body: `<form id="schedule-form" novalidate class="grid gap-4 pt-1 sm:grid-cols-2">
                <div class="sm:col-span-2">${ui.field('Pattern', ui.segmented({ name: 's-kind', value: kind, full: true, options: [{ value: 'goal', label: 'Goal', icon: 'target' }, { value: 'repeat', label: 'Repeat', icon: 'repeat' }] }), { group: true })}</div>
                <div data-for="repeat" class="sm:col-span-2">${ui.field('Timing', ui.segmented({ name: 's-timing', value: timing, full: true, options: [{ value: 'interval', label: 'Interval', icon: 'timer' }, { value: 'cron', label: 'Cron', icon: 'calendar-days' }] }), { group: true })}</div>
                <div class="sm:col-span-2">${ui.field('Prompt', ui.textarea({ name: 's-prompt', rows: 4, value: t.prompt, placeholder: 'Text, a slash command, or a skill', attrs: 'autofocus' }), { hint: `<span data-for="goal">Sent inside an instruction to reply <span class="font-mono">TASK ENDED</span> once the goal is met.</span>` })}</div>
                <div data-for="interval">${ui.field('Interval', ui.number({ name: 's-every', value: t.every || 30, min: 1, unit: 'minutes' }), { hint: 'Counted from the end of each turn' })}</div>
                <div data-for="cron">${ui.field('Cron', ui.input({ name: 's-cron', value: t.cron, placeholder: '0 9 * * 1-5', mono: true }), { hint: 'Five fields, local time' })}</div>
                ${ui.field('Run cap', ui.number({ name: 's-runs', value: t.maxRuns, min: 1, max: 1000 }))}
                ${ui.field('Context reset', ui.number({ name: 's-threshold', value: t.threshold, min: 10, max: 95, unit: '%' }))}
                <div class="sm:col-span-2">${ui.field('Reset steps', ui.textarea({ name: 's-reset', rows: 3, mono: true, value: t.reset.join('\n') }), { hint: 'One command per line, each its own turn' })}</div>
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button(editing ? 'Save' : 'Start', { icon: editing ? 'check' : 'play', variant: 'primary', type: 'submit', attrs: 'form="schedule-form"' })}`,
        });
        const form = m.el.querySelector('form');
        const sync = () => {
            const k = ui.value(form, 's-kind');
            const tm = ui.value(form, 's-timing');
            form.querySelectorAll('[data-for]').forEach((el) => {
                const f = el.dataset.for;
                el.hidden = f === 'goal' ? k !== 'goal' : k !== 'repeat' || (f !== 'repeat' && f !== tm);
            });
        };
        sync();
        m.el.addEventListener('ui-change', sync);
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
        m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const field = (n) => form.querySelector(`[data-name="${n}"]`);
            const k = ui.value(form, 's-kind');
            const pattern = k === 'goal' ? 'goal' : ui.value(form, 's-timing');
            const req = {
                pattern,
                prompt: field('s-prompt').value.trim(),
                every: pattern === 'interval' ? Number(field('s-every').value) : 0,
                cron: pattern === 'cron' ? field('s-cron').value.trim() : '',
                maxRuns: Number(field('s-runs').value),
                threshold: Number(field('s-threshold').value),
                reset: lines(field('s-reset').value),
            };
            if (!req.prompt) return ui.invalid(field('s-prompt'), 'Write a prompt');
            if (pattern === 'cron' && !req.cron) return ui.invalid(field('s-cron'), 'Write a cron expression');
            try {
                await api.setSchedule(name, req);
            } catch (err) {
                ui.toast(`Scheduling failed: ${err.message}`, { tone: 'red', icon: 'circle-alert' });
                return;
            }
            m.close();
            ui.toast(editing ? 'Scheduled task saved' : 'Scheduled task started', { tone: 'green', icon: 'circle-check' });
        });
    };

    const act = (verb, call) => async (b) => {
        try {
            await call(b.dataset.project);
        } catch (err) {
            ui.toast(`${verb} failed: ${err.message}`, { tone: 'red', icon: 'circle-alert' });
        }
    };
    const stop = act('Stop', api.stopSchedule);

    ui.on('schedule-pause', act('Pause', api.pauseSchedule));
    ui.on('schedule-resume', act('Resume', api.resumeSchedule));
    ui.on('schedule-stop', async (b) => {
        const yes = await ui.confirm({ title: 'Stop the scheduled task?', icon: 'square', danger: true, confirmLabel: 'Stop task', message: 'The task ends. A turn already running keeps going.' });
        if (yes) stop(b);
    });

    return { open, statusHtml };
})();
