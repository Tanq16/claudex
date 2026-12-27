views.schedule = (() => {
    const cadence = (t) => (t.hours ? `Every ${fmt.plural(t.hours, 'hour')}` : t.every ? `${fmt.plural(t.every, 'minute')} after each run` : 'Back to back');

    const statusHtml = (t, turn, agents) => {
        if (!t) return '';
        const now = turn ? 'Working' : agents ? `Waiting for ${fmt.plural(agents, 'agent')}` : t.nextAt ? `Next send ${fmt.when(t.nextAt)}` : 'Working';
        const runs = t.maxRuns ? `${t.runs} of ${fmt.plural(t.maxRuns, 'run')}` : fmt.plural(t.runs, 'run');
        return `<div class="flex flex-col gap-1 px-3 py-1.5">
            <p class="line-clamp-2 text-sm wrap-anywhere text-text">${ui.esc(t.title || t.prompt)}</p>
            <p class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-overlay1"><i data-icon="${t.prompts ? 'list-ordered' : 'calendar-clock'}" class="size-3.5 shrink-0"></i><span>${cadence(t)}</span><span aria-hidden="true">·</span><span class="tabular-nums">${runs}</span><span aria-hidden="true">·</span><span class="min-w-0 wrap-anywhere text-subtext0">${now}</span></p>
        </div>`;
    };

    let opening = false;

    const two = (n) => String(n).padStart(2, '0');

    const open = async ({ name, prompt, native, sent }) => {
        if (opening) return;
        opening = true;
        const list = await views.snippets.load();
        opening = false;
        if (!list) return;
        const notice = views.compact.notice(name, native);
        const soon = new Date(Date.now() + 3600000);
        const m = ui.modal.open({
            title: 'Schedule',
            icon: 'calendar-clock',
            subtitle: ui.esc(name),
            body: `<form id="schedule-form" novalidate class="grid gap-4 pt-1 sm:grid-cols-2">
                <div class="sm:col-span-2">${ui.field('Kind', ui.segmented({ name: 's-kind', value: 'once', full: true, options: [{ value: 'once', label: 'Once', icon: 'alarm-clock', compact: true }, { value: 'repeat', label: 'Repeat', icon: 'repeat', compact: true }, { value: 'hours', label: 'Every N hours', icon: 'clock', compact: true }] }), { group: true })}</div>
                <div class="sm:col-span-2">${ui.field('Send', ui.segmented({ name: 's-send', value: 'prompt', full: true, options: [{ value: 'prompt', label: 'Typed prompt', icon: 'pencil', compact: true }, { value: 'snippet', label: 'Prompt or playbook', icon: 'scroll-text', compact: true, disabled: !list.length }] }), { group: true, hint: list.length ? '' : views.snippets.none })}</div>
                <div data-send="prompt" class="sm:col-span-2">${ui.field('Prompt', ui.textarea({ name: 'prompt', rows: 4, value: prompt, placeholder: 'Text, a slash command, or a skill', attrs: 'autofocus' }))}</div>
                <div data-send="snippet" class="sm:col-span-2">${ui.field('Prompt or playbook', views.snippets.select('snippet', '', list), { hint: 'Each run sends a whole playbook. Later edits to it do not change this schedule.' })}</div>
                <div data-for="once" class="sm:col-span-2">${ui.field('When', ui.segmented({ name: 's-when', value: '15', full: true, options: [{ value: '15', label: '15 min' }, { value: '60', label: '1 hour' }, { value: '180', label: '3 hours' }, { value: 'at', label: 'Pick', icon: 'calendar-clock' }] }), { group: true })}</div>
                <div data-for="at" class="sm:col-span-2">${ui.field('Date and time', `<div class="grid grid-cols-[1fr_8.5rem] gap-2">${ui.datePicker({ name: 's-date', value: ui.ymd(soon) })}${ui.timePicker({ name: 's-time', value: `${two(soon.getHours())}:${two(soon.getMinutes())}` })}</div>`, { group: true })}</div>
                <div data-for="repeat">${ui.field('Interval', ui.number({ name: 'every', value: 30, min: 0, unit: 'minutes' }), { hint: 'From the end of each run. 0 sends back to back' })}</div>
                <div data-for="hours">${ui.field('Every', ui.number({ name: 'hours', value: 24, min: 1, max: 168, unit: 'hours' }), { hint: 'Runs now, then on the hour' })}</div>
                <div data-for="repeat">${ui.field('Run cap', ui.number({ name: 'repeatRuns', value: 20, min: 0, max: 1000, unit: 'runs' }), { hint: '0 means no cap' })}</div>
                <div data-for="hours">${ui.field('Run cap', ui.number({ name: 'hoursRuns', value: 0, min: 0, max: 1000, unit: 'runs' }), { hint: '0 means no cap' })}</div>
                ${notice ? `<div data-for="repeat hours" class="sm:col-span-2">${notice}</div>` : ''}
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
            form.querySelectorAll('[data-send]').forEach((el) => { el.hidden = el.dataset.send !== ui.value(form, 's-send'); });
        };
        sync();
        m.el.addEventListener('ui-change', (e) => {
            sync();
            if (e.detail.name === 's-date' || e.detail.name === 's-time') ui.invalid(picker);
            if (e.detail.name === 'snippet') ui.invalid(form.querySelector('[data-name="snippet"]'));
        });
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
        m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const field = (n) => form.querySelector(`[data-name="${n}"]`);
            const refuse = (n, message) => {
                ui.invalid(field(n), message);
                field(n).focus();
            };
            const saved = ui.value(form, 's-send') === 'snippet';
            const what = saved ? ui.value(form, 'snippet') : field('prompt').value.trim();
            if (!what) return saved ? refuse('snippet', 'Pick a prompt or playbook') : refuse('prompt', 'Write a prompt');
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
                const r = await ui.submit(m, () => api.sendLater(name, { [saved ? 'snippet' : 'text']: what, at }));
                if (!r.ok) return;
                if (!saved) sent(what);
                ui.toast(`Sends ${fmt.when(at)}`, { kind: 'success', icon: 'alarm-clock' });
                return;
            }
            const kind = ui.value(form, 's-kind');
            const req = { [saved ? 'snippet' : 'prompt']: what, maxRuns: Number(field(`${kind}Runs`).value) };
            if (kind === 'hours') {
                req.hours = Number(field('hours').value);
                if (!(req.hours >= 1)) return refuse('hours', 'Pick at least 1 hour');
            } else {
                if (!field('every').value) return refuse('every', 'Pick an interval');
                req.every = Number(field('every').value);
            }
            const r = await ui.submit(m, () => api.setSchedule(name, req));
            if (!r.ok) return;
            if (!saved) sent(what);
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
