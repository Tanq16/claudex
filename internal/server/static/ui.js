const ui = {
    actions: {},
    selectOptions: {},
    loaded: {},

    esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    },

    icons(root = document) {
        root.querySelectorAll('i[data-icon]').forEach((i) => {
            const svg = ICONS[i.dataset.icon];
            if (!svg) return console.warn(`icon ${i.dataset.icon} is missing from the Makefile's icon lists`);
            const t = document.createElement('template');
            t.innerHTML = svg;
            const el = t.content.firstElementChild;
            for (const { name, value } of i.attributes) if (name !== 'data-icon') el.setAttribute(name, value);
            el.setAttribute('aria-hidden', 'true');
            i.replaceWith(el);
        });
    },

    load(...files) {
        return Promise.all(files.map((src) => (ui.loaded[src] ??= new Promise((resolve, reject) => {
            const tag = src.endsWith('.css')
                ? Object.assign(document.createElement('link'), { rel: 'stylesheet', href: src })
                : Object.assign(document.createElement('script'), { src });
            tag.onload = resolve;
            tag.onerror = () => {
                delete ui.loaded[src];
                tag.remove();
                reject(new Error(`${src} did not load`));
            };
            document.head.append(tag);
        }))));
    },

    on(name, fn) {
        ui.actions[name] = fn;
    },

    cls: {
        input: 'w-full rounded-2xl bg-control px-4 py-2.5 text-sm text-strong placeholder:text-hint outline-none transition-shadow focus:ring-2 focus:ring-focus aria-[invalid=true]:ring-2 aria-[invalid=true]:ring-danger-line pointer-coarse:text-[16px]',
        label: 'text-xs font-medium uppercase tracking-wide text-hint',
        group: 'px-3 pt-4 pb-1 text-[11px] font-medium uppercase tracking-wider text-hint',
        panel: 'rounded-3xl bg-panel',
        well: 'rounded-2xl bg-well',
        tile: 'rounded-2xl bg-tile',
        row: 'rounded-2xl transition-colors hover:bg-tile',
        focus: 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus',
        count: 'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 font-mono text-[11px] tabular-nums',
        rowText: 'truncate pointer-coarse:whitespace-normal pointer-coarse:wrap-break-word',
        reveal: 'opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100 max-md:opacity-100',
    },

    tone: {
        chip: (t) => (t === 'neutral' ? 'bg-control text-body' : `bg-${t}-soft text-${t}-text`),
        text: (t) => (t === 'neutral' ? 'text-strong' : `text-${t}-text`),
    },

    tracks: {
        panel: { track: 'bg-control', on: 'aria-checked:bg-raised', count: 'bg-raised' },
        ground: { track: 'bg-panel', on: 'aria-checked:bg-control', count: 'bg-control' },
    },

    initDelegation() {
        // WebKit bug 138816: iOS applies :active on touch only when a touchstart listener exists.
        document.addEventListener('touchstart', () => {}, { passive: true });
        document.addEventListener('pointerdown', () => { ui.parked = null; }, true);
        document.addEventListener('focusin', () => { ui.parked = null; }, true);

        document.addEventListener('click', (e) => {
            const control = e.target.closest('[data-ui]');
            if (control && !control.hasAttribute('disabled')) ui.handleControl(control, e);
            const trigger = e.target.closest('[data-action]');
            if (trigger && !trigger.hasAttribute('disabled')) {
                const fn = ui.actions[trigger.dataset.action];
                if (fn) {
                    e.preventDefault();
                    fn(trigger, e);
                }
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                ui.tooltip.hide();
                if (ui.popover.close()) return;
                if (ui.toasts.open) return ui.toasts.setOpen(false);
                const top = ui.modal.stack.at(-1);
                if (top && top.dismissible) top.close();
                return;
            }
            if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.target.matches?.('[data-number] input')) {
                e.preventDefault();
                ui.stepNumber(e.target, e.key === 'ArrowUp' ? 1 : -1);
                return;
            }
            const control = e.target.closest?.('[data-ui="radio"]');
            if (control && ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) {
                e.preventDefault();
                const radios = [...control.closest('[role="radiogroup"]').querySelectorAll('[role="radio"]:not([disabled])')];
                const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
                const next = radios[(radios.indexOf(control) + step + radios.length) % radios.length];
                next.focus();
                ui.handleControl(next, e);
            }
        });

        document.addEventListener('input', (e) => {
            if (e.target.matches('[data-number] input')) {
                const [whole, ...frac] = e.target.value.replace(/[^\d.]/g, '').split('.');
                const clean = `${/^\s*-/.test(e.target.value) ? '-' : ''}${whole}${frac.length ? `.${frac.join('')}` : ''}`;
                if (clean !== e.target.value) e.target.value = clean;
            }
            if (e.target.matches('input[data-name], textarea[data-name]')) ui.emit(e.target, e.target.value);
        });

        let pasted = '';
        // Chrome reads the clipboard again to insert a paste and inserts nothing if another app changed it since the event.
        document.addEventListener('paste', (e) => { pasted = e.clipboardData?.getData('text/plain') || ''; }, true);
        document.addEventListener('paste', (e) => {
            if (e.defaultPrevented || !pasted || e.target.readOnly || !e.target.matches?.('textarea, input:not([type]), input[type=text], input[type=search], input[type=url], input[type=email], input[type=tel], input[type=password]')) return;
            const field = e.target;
            const text = pasted;
            const landed = new AbortController();
            field.addEventListener('input', () => landed.abort(), { signal: landed.signal });
            setTimeout(() => {
                if (landed.signal.aborted) return;
                landed.abort();
                if (document.activeElement === field) document.execCommand('insertText', false, text);
            });
        });

        document.addEventListener('pointerdown', (e) => {
            const grip = e.target.closest('[data-ui="grip"]');
            if (!grip) return;
            const ta = grip.parentElement.querySelector('textarea');
            e.preventDefault();
            grip.setPointerCapture(e.pointerId);
            const y0 = e.clientY;
            const h0 = ta.offsetHeight;
            const move = (ev) => { ta.style.height = `${Math.max(80, h0 + ev.clientY - y0)}px`; };
            const up = () => {
                grip.removeEventListener('pointermove', move);
                grip.removeEventListener('pointerup', up);
                grip.removeEventListener('pointercancel', up);
            };
            grip.addEventListener('pointermove', move);
            grip.addEventListener('pointerup', up);
            grip.addEventListener('pointercancel', up);
        });
    },

    handleControl(control, e) {
        const kind = control.dataset.ui;
        if (kind === 'checkbox' || kind === 'switch') {
            const checked = control.getAttribute('aria-checked') !== 'true';
            control.setAttribute('aria-checked', String(checked));
            ui.emit(control, checked);
        } else if (kind === 'radio') {
            const group = control.closest('[role="radiogroup"]');
            group.querySelectorAll('[role="radio"]').forEach((r) => {
                r.setAttribute('aria-checked', String(r === control));
                r.tabIndex = r === control ? 0 : -1;
            });
            group.dataset.value = control.dataset.value;
            ui.emit(group, control.dataset.value);
        } else if (kind === 'select') {
            e.preventDefault();
            ui.openSelect(control);
        } else if (kind === 'date') {
            e.preventDefault();
            ui.openDate(control);
        } else if (kind === 'time') {
            e.preventDefault();
            ui.openTime(control);
        } else if (kind === 'step') {
            ui.stepNumber(control.closest('[data-number]').querySelector('input'), Number(control.dataset.step));
        } else if (kind === 'reveal') {
            const input = control.closest('.relative').querySelector('input');
            const show = input.type === 'password';
            input.type = show ? 'text' : 'password';
            control.innerHTML = `<i data-icon="${show ? 'eye-off' : 'eye'}" class="size-4"></i>`;
            control.dataset.tip = show ? 'Hide' : 'Show';
            ui.icons(control);
        }
    },

    emit(el, value) {
        el.dispatchEvent(new CustomEvent('ui-change', { bubbles: true, detail: { name: el.dataset.name, value } }));
    },

    value(root, name) {
        const el = root.querySelector(`[data-name="${name}"]`);
        if (!el) return undefined;
        const kind = el.dataset.ui;
        if (kind === 'checkbox' || kind === 'switch') return el.getAttribute('aria-checked') === 'true';
        if (['radiogroup', 'select', 'date', 'time'].includes(kind)) return el.dataset.value ?? '';
        if (el.matches('input, textarea')) return el.value;
        if (el.matches('[data-slider]')) return el.dataset.value.split(',').map(Number);
        return undefined;
    },

    button(label, { icon, iconRight, variant = 'secondary', size = 'md', action, attrs = '', disabled = false, collapse = false, spin = false, type = 'button', tip = '', pressed } = {}) {
        const variants = {
            primary: 'bg-lead-fill text-lead-on-fill hover:bg-lead-fill-hover',
            secondary: 'bg-control text-strong hover:bg-raised',
            toggle: 'bg-control text-strong hover:bg-raised aria-pressed:bg-lead-soft aria-pressed:text-lead-text aria-pressed:hover:bg-lead-soft-hover',
            ghost: 'text-body hover:bg-control hover:text-strong',
            danger: 'bg-danger-soft text-danger-text hover:bg-danger-soft-hover',
            success: 'bg-success-soft text-success-text hover:bg-success-soft-hover',
            'danger-solid': 'bg-danger-fill text-danger-on-fill hover:bg-danger-fill-hover',
        };
        const sizes = { sm: 'h-8 px-3 text-xs gap-1.5', md: 'h-10 px-4 text-sm gap-2', lg: 'h-12 px-6 text-sm gap-2' };
        const iconSize = size === 'sm' ? 'size-3.5' : 'size-4';
        const i = (name, extra = '') => `<i data-icon="${name}" class="${iconSize} shrink-0 ${extra}"></i>`;
        const labelHtml = collapse ? `<span data-label class="folded:hidden">${ui.esc(label)}</span>` : `<span>${ui.esc(label)}</span>`;
        const tipText = tip || (collapse ? label : '');
        const tipAttrs = `data-tip="${ui.esc(tipText)}" ${tip ? '' : 'data-tip-collapse'}`;
        const btn = `<button type="${type}" ${tipText && !disabled ? tipAttrs : ''} ${pressed === undefined ? '' : `aria-pressed="${pressed}"`} class="inline-flex shrink-0 items-center justify-center rounded-full font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${ui.cls.focus} ${collapse ? `${{ sm: 'folded:w-8', md: 'folded:w-10', lg: 'folded:w-12' }[size]} folded:px-0` : ''} ${variants[variant]} ${sizes[size]}" ${action ? `data-action="${action}"` : ''} ${disabled ? 'disabled' : ''} ${attrs}>${icon ? i(icon, spin ? 'animate-spin' : '') : ''}${labelHtml}${iconRight ? i(iconRight, '-mr-1 opacity-70') : ''}</button>`;
        return disabled && tipText ? `<span ${tipAttrs} class="inline-flex">${btn}</span>` : btn;
    },

    iconButton(icon, { tip = '', action, variant = 'ghost', size = 'md', attrs = '', spin = false, disabled = false, pressed } = {}) {
        const variants = {
            ghost: 'text-hint hover:bg-control hover:text-strong aria-pressed:bg-control aria-pressed:text-strong',
            inset: 'text-hint hover:bg-raised hover:text-strong aria-pressed:bg-raised aria-pressed:text-strong',
            secondary: 'bg-control text-strong hover:bg-raised',
            toggle: 'text-hint hover:bg-control hover:text-strong aria-pressed:bg-lead-soft aria-pressed:text-lead-text aria-pressed:hover:bg-lead-soft-hover',
            pin: 'text-hint hover:bg-control hover:text-strong aria-pressed:text-yellow aria-pressed:hover:text-yellow aria-pressed:[&>svg]:fill-current',
            primary: 'bg-lead-fill text-lead-on-fill hover:bg-lead-fill-hover',
            danger: 'text-danger hover:bg-danger-soft hover:text-danger-text',
        };
        const sizes = { sm: 'size-8', md: 'size-10' };
        const btn = `<button type="button" aria-label="${ui.esc(tip)}" ${disabled ? '' : `data-tip="${ui.esc(tip)}"`} ${pressed === undefined ? '' : `aria-pressed="${pressed}"`} class="inline-flex shrink-0 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${ui.cls.focus} ${variants[variant]} ${sizes[size]}" ${action ? `data-action="${action}"` : ''} ${disabled ? 'disabled' : ''} ${attrs}><i data-icon="${icon}" class="size-4 ${spin ? 'animate-spin' : ''}"></i></button>`;
        return disabled ? `<span data-tip="${ui.esc(tip)}" class="inline-flex">${btn}</span>` : btn;
    },

    chip(text, { tone = 'neutral', icon, mono = false, tip = '', remove } = {}) {
        return `<span ${tip ? `data-tip="${ui.esc(tip)}"` : ''} class="inline-flex max-w-full items-center gap-1.5 rounded-full select-none ${remove ? 'pr-1' : 'pr-2.5'} pl-2.5 py-1 text-xs font-medium ${ui.tone.chip(tone)} ${mono ? 'font-mono' : ''}">${icon ? `<i data-icon="${icon}" class="size-3 shrink-0"></i>` : ''}<span class="truncate">${ui.esc(text)}</span>${remove ? `<button type="button" aria-label="Remove ${ui.esc(text)}" data-action="${remove}" data-value="${ui.esc(text)}" class="-my-0.5 grid size-5 place-items-center rounded-full opacity-70 hover:bg-current/15 hover:opacity-100"><i data-icon="x" class="size-3"></i></button>` : ''}</span>`;
    },

    count(n, tone = 'neutral') {
        return `<span class="${ui.cls.count} ${ui.tone.chip(tone)}">${n}</span>`;
    },

    dot(tone = 'faint', { pulse = false } = {}) {
        return `<span class="inline-block size-2 shrink-0 rounded-full bg-${tone} ${pulse ? 'animate-pulse' : ''}"></span>`;
    },

    status(label, tone = 'neutral', { pulse = false } = {}) {
        return `<span class="inline-flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-medium ${ui.tone.chip(tone)}">${ui.dot(tone === 'neutral' ? 'faint' : tone, { pulse })}${ui.esc(label)}</span>`;
    },

    kbd(keys) {
        return keys.map((k) => `<kbd class="inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-raised px-1 font-mono text-[11px] text-body">${ui.esc(k)}</kbd>`).join('');
    },

    tile(icon, tone = 'lead', size = 'md') {
        const s = { sm: 'size-8 rounded-xl [&_svg]:size-4', md: 'size-10 rounded-2xl [&_svg]:size-5', lg: 'size-14 rounded-2xl [&_svg]:size-6' }[size];
        return `<span class="flex ${s} shrink-0 items-center justify-center ${ui.tone.chip(tone)}"><i data-icon="${icon}"></i></span>`;
    },

    spinner(cls = 'size-4') {
        return `<i data-icon="loader-circle" class="${cls} animate-spin"></i>`;
    },

    skeleton(cls = 'h-4 w-full') {
        return `<span class="block rounded-full bg-linear-to-r from-control from-25% via-raised via-50% to-control to-75% bg-[length:200%_100%] [animation:shimmer_1.4s_linear_infinite] ${cls}"></span>`;
    },

    meter(pct, tone = 'lead', h = 'h-2') {
        return `<span class="block ${h} overflow-hidden rounded-full bg-control"><span class="block h-full rounded-full bg-${tone} transition-[width] duration-300" style="width:${Math.max(0, Math.min(100, pct))}%"></span></span>`;
    },

    level: (left) => (left <= 0.1 ? 'out' : left <= 0.25 ? 'low' : 'ok'),

    ring(left, { size = 'size-[18px]', stroke = 2.5 } = {}) {
        return `<svg viewBox="0 0 20 20" aria-hidden="true" class="${size} shrink-0 -rotate-90"><circle cx="10" cy="10" r="${10 - stroke / 2 - 0.5}" fill="none" stroke-width="${stroke}" class="stroke-raised"/><circle data-arc data-level="${ui.level(left)}" cx="10" cy="10" r="${10 - stroke / 2 - 0.5}" fill="none" stroke-width="${stroke}" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${100 - left * 100}" class="stroke-strong transition-[stroke-dashoffset] duration-700 data-[level=low]:stroke-warning data-[level=out]:stroke-danger"/></svg>`;
    },

    job({ verb, name, context = '' }) {
        const field = (key, cls = '') => `<span data-job-${key} class="empty:hidden ${cls}"></span>`;
        return `<div data-job class="flex min-w-0 flex-col gap-1.5">
            <p class="flex min-w-0 items-center gap-2 text-sm"><i data-icon="loader-circle" class="size-4 shrink-0 animate-spin text-info"></i><span class="shrink-0 text-body">${ui.esc(verb)}</span><span class="truncate text-strong">${ui.esc(name)}</span>${context ? `<span class="shrink-0 text-xs text-hint">${ui.esc(context)}</span>` : ''}</p>
            <p class="flex flex-wrap items-center gap-x-3 gap-y-1 pl-6 font-mono text-xs tabular-nums text-hint"><span data-job-bar hidden class="w-40 shrink-0">${ui.meter(0, 'info', 'h-1.5')}</span>${field('pct', 'w-9 text-right text-body')}${field('amount')}${field('rate')}${field('eta')}</p>
        </div>`;
    },

    jobSet(el, { pct, amount = '', rate = '', eta = '' }) {
        const known = pct != null;
        el.querySelector('[data-job-bar]').hidden = !known;
        el.querySelector('[data-job-bar] > span > span').style.width = `${known ? pct : 0}%`;
        el.querySelector('[data-job-pct]').textContent = known ? `${Math.floor(pct)}%` : '';
        el.querySelector('[data-job-amount]').textContent = amount;
        el.querySelector('[data-job-rate]').textContent = rate;
        el.querySelector('[data-job-eta]').textContent = eta && `eta ${eta}`;
    },

    jobDone({ name, ok = true, detail = '' }) {
        return `<p class="flex min-w-0 items-center gap-2 text-sm"><i data-icon="${ok ? 'check' : 'x'}" class="size-4 shrink-0 ${ok ? 'text-success' : 'text-danger'}"></i><span class="truncate text-strong">${ui.esc(name)}</span><span class="${ok ? 'shrink-0 font-mono tabular-nums text-hint' : 'min-w-0 text-danger-text'} text-xs">${ui.esc(detail)}</span></p>`;
    },

    banner({ tone = 'info', icon = 'info', title = '', body = '', actions = '' }) {
        return `<div class="flex flex-wrap items-center gap-3 rounded-2xl bg-${tone}-faint p-4 text-sm">
            <div class="flex min-w-55 flex-1 items-start gap-3"><i data-icon="${icon}" class="mt-0.5 size-4 shrink-0 text-${tone}"></i>
            <div class="min-w-0 flex-1">${title ? `<p class="font-medium text-${tone}-text">${ui.esc(title)}</p>` : ''}${body ? `<div class="${title ? 'mt-0.5' : ''} text-body">${body}</div>` : ''}</div></div>
            ${actions ? `<div class="flex flex-wrap items-center gap-2 [&>.bg-control]:bg-raised [&>.bg-control]:ring-line [&>.bg-control:hover]:ring-1">${actions}</div>` : ''}
        </div>`;
    },

    section(title, body, aside = '') {
        return `<section><header class="mb-2 flex h-8 items-center gap-2 px-2"><h3 class="${ui.cls.label} flex-1">${title}</h3>${aside}</header>${body}</section>`;
    },

    disclosure(summary, body, { open = false, attrs = '' } = {}) {
        return `<details ${open ? 'open' : ''} class="group/d" ${attrs}>
            <summary class="flex list-none items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors hover:bg-tile ${ui.cls.focus} [&::-webkit-details-marker]:hidden"><i data-icon="chevron-right" class="size-4 shrink-0 text-hint transition-transform group-open/d:rotate-90"></i>${summary}</summary>
            ${body}
        </details>`;
    },

    field(label, control, { hint = '', group = false, labelCls = ui.cls.label } = {}) {
        const tag = group ? 'div' : 'label';
        return `<${tag} ${group ? `role="group" aria-label="${ui.esc(label)}"` : ''} class="flex min-w-0 flex-col gap-1.5"><span class="${labelCls} px-1">${ui.esc(label)}</span>${control}${hint ? `<span class="px-1 text-xs text-hint">${hint}</span>` : ''}</${tag}>`;
    },

    input({ name, value = '', placeholder = '', type = 'text', icon, mono = false, autocomplete = 'off', attrs = '' }) {
        const base = `<input type="${type}" name="${ui.esc(name)}" data-name="${ui.esc(name)}" value="${ui.esc(value)}" placeholder="${ui.esc(placeholder)}" spellcheck="${!mono}" autocomplete="${autocomplete}" class="${ui.cls.input} ${icon ? 'pl-10' : ''} ${type === 'password' ? 'pr-12' : ''} ${mono ? 'font-mono' : ''}" ${attrs}>`;
        if (!icon && type !== 'password') return base;
        return `<span class="relative flex">${icon ? `<i data-icon="${icon}" class="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-hint"></i>` : ''}${base}${type === 'password' ? `<span class="absolute inset-y-0 right-1 flex items-center">${ui.iconButton('eye', { tip: 'Show', size: 'sm', variant: 'inset', attrs: 'data-ui="reveal"' })}</span>` : ''}</span>`;
    },

    search({ name, placeholder = 'Search', value = '', shortcut, attrs = '' }) {
        return `<span class="relative flex"><i data-icon="search" class="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-hint"></i><input type="search" name="${ui.esc(name)}" data-name="${ui.esc(name)}" value="${ui.esc(value)}" placeholder="${ui.esc(placeholder)}" spellcheck="false" autocomplete="off" class="w-full rounded-full bg-control py-2.5 pr-4 pl-10 text-sm text-strong placeholder:text-hint outline-none transition-shadow focus:ring-2 focus:ring-focus pointer-coarse:text-[16px] [&::-webkit-search-cancel-button]:appearance-none" ${attrs}>${shortcut ? `<span class="pointer-events-none absolute top-1/2 right-3 flex -translate-y-1/2 gap-1 max-md:hidden">${ui.kbd(shortcut)}</span>` : ''}</span>`;
    },

    textarea({ name, value = '', placeholder = '', rows = 4, mono = false, attrs = '' }) {
        return `<span class="relative flex min-w-0">
            <textarea name="${ui.esc(name)}" data-name="${ui.esc(name)}" data-scroll rows="${rows}" spellcheck="${!mono}" placeholder="${ui.esc(placeholder)}" class="${ui.cls.input} min-h-20 resize-none pr-6 leading-relaxed ${mono ? 'font-mono' : ''}" ${attrs}>${ui.esc(value)}</textarea>
            <span data-ui="grip" aria-hidden="true" class="absolute right-0.5 bottom-0.5 flex size-6 cursor-ns-resize touch-none items-center justify-center text-hint transition-colors hover:text-hint"><svg viewBox="0 0 12 12" class="size-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M10.5 1.5 1.5 10.5M10.5 6.5l-4 4"/></svg></span>
        </span>`;
    },

    number({ name, value = 0, min, max, step = 1, unit = '' }) {
        return `<span data-number class="flex h-10 items-center rounded-2xl bg-control pr-1 focus-within:ring-2 focus-within:ring-focus">
            <input inputmode="decimal" name="${ui.esc(name)}" data-name="${ui.esc(name)}" value="${value}" ${min !== undefined ? `data-min="${min}"` : ''} ${max !== undefined ? `data-max="${max}"` : ''} data-step="${step}" spellcheck="false" autocomplete="off" class="w-full min-w-0 bg-transparent pl-4 text-sm text-strong tabular-nums outline-none pointer-coarse:text-[16px]">
            ${unit ? `<span class="pr-2 pl-1 text-xs text-hint">${ui.esc(unit)}</span>` : ''}
            <span class="flex h-8 flex-col">${[[1, 'chevron-up'], [-1, 'chevron-down']].map(([d, ic]) => `<button type="button" data-ui="step" data-step="${d}" tabindex="-1" aria-label="${d > 0 ? 'Increase' : 'Decrease'}" class="grid w-7 flex-1 place-items-center rounded-lg text-hint hover:bg-raised hover:text-strong"><i data-icon="${ic}" class="size-3.5"></i></button>`).join('')}</span>
        </span>`;
    },

    stepNumber(input, dir) {
        const { min, max, step } = input.dataset;
        const s = Number(step);
        let v = Math.round(((Number(input.value) || 0) + dir * s) / s) * s;
        if (min !== undefined) v = Math.max(Number(min), v);
        if (max !== undefined) v = Math.min(Number(max), v);
        input.value = v.toFixed((step.split('.')[1] || '').length);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    },

    invalid(input, message = '') {
        const field = input.closest('label, [role="group"]');
        field.querySelector('[data-error]')?.remove();
        input.setAttribute('aria-invalid', String(Boolean(message)));
        if (message) field.insertAdjacentHTML('beforeend', `<span data-error class="px-1 text-xs text-danger-text">${ui.esc(message)}</span>`);
    },

    checkbox({ name, label, hint = '', checked = false, disabled = false, card = false, numbered = false, mono = false, attrs = '' }) {
        const shape = card ? `${ui.cls.tile} p-3 hover:bg-control aria-checked:bg-lead-faint` : 'w-full rounded-2xl px-3 py-2.5 hover:bg-tile';
        const mark = numbered ? '' : '<i data-icon="check" class="size-3.5 scale-50 opacity-0 transition-all group-aria-checked:scale-100 group-aria-checked:opacity-100" stroke-width="3"></i>';
        return `<button type="button" role="checkbox" data-ui="checkbox" data-name="${ui.esc(name)}" aria-checked="${checked}" ${disabled ? 'disabled' : ''} class="group flex items-start gap-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${shape} ${ui.cls.focus}" ${attrs}>
            <span ${numbered ? 'data-order' : ''} class="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-lg bg-raised text-ground transition-colors ${numbered ? 'font-mono text-[11px] font-semibold tabular-nums group-aria-checked:bg-lead-fill group-aria-checked:text-lead-on-fill' : 'group-aria-checked:bg-lead'}">${mark}</span>
            <span class="min-w-0"><span class="block text-sm text-strong ${card ? 'font-medium' : ''} ${mono ? 'font-mono wrap-anywhere' : ''}">${ui.esc(label)}</span>${hint ? `<span class="${card ? 'mt-0.5 group-aria-checked:text-body' : ''} block text-xs text-hint">${ui.esc(hint)}</span>` : ''}</span>
        </button>`;
    },

    switch({ name, label, hint = '', checked = false, disabled = false }) {
        return `<button type="button" role="switch" data-ui="switch" data-name="${ui.esc(name)}" aria-checked="${checked}" ${disabled ? 'disabled' : ''} class="group flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors hover:bg-tile disabled:cursor-not-allowed disabled:opacity-50 ${ui.cls.focus}">
            <span class="min-w-0 flex-1"><span class="block text-sm text-strong">${ui.esc(label)}</span>${hint ? `<span class="block text-xs text-hint">${ui.esc(hint)}</span>` : ''}</span>
            <span class="flex h-6 w-11 shrink-0 items-center rounded-full bg-raised p-0.5 transition-colors group-aria-checked:bg-lead"><span class="size-5 rounded-full bg-strong transition-transform group-aria-checked:translate-x-5 group-aria-checked:bg-ground"></span></span>
        </button>`;
    },

    toggle({ name, checked = false, label, disabled = false }) {
        return `<button type="button" role="switch" data-ui="switch" data-name="${ui.esc(name)}" aria-checked="${checked}" aria-label="${ui.esc(label)}" ${disabled ? 'disabled' : ''} class="group flex h-6 w-11 shrink-0 items-center rounded-full bg-raised p-0.5 transition-colors aria-checked:bg-lead disabled:cursor-not-allowed disabled:opacity-50 ${ui.cls.focus}"><span class="size-5 rounded-full bg-strong transition-transform group-aria-checked:translate-x-5 group-aria-checked:bg-ground"></span></button>`;
    },

    segmented({ name, value, options, full = false, ground = false, vertical = false }) {
        const fill = ui.tracks[ground ? 'ground' : 'panel'];
        const track = vertical ? 'inline-flex flex-col' : full ? 'flex w-full' : 'inline-flex max-w-full overflow-x-auto';
        return `<span role="radiogroup" data-ui="radiogroup" data-name="${ui.esc(name)}" data-value="${ui.esc(value)}" class="${track} items-center gap-1 rounded-full ${fill.track} p-1">
            ${options.map((o) => {
                const on = o.value === value;
                const radio = `<button type="button" role="radio" data-ui="radio" data-value="${ui.esc(o.value)}" aria-checked="${on}" tabindex="${on ? 0 : -1}" ${vertical || o.compact ? `aria-label="${ui.esc(o.label)}" ${o.disabled ? '' : `data-tip="${ui.esc(o.label)}"`} ${o.compact ? 'data-tip-collapse' : ''}` : ''} ${o.disabled ? 'disabled' : ''} class="group flex ${full ? 'flex-1' : ''} min-w-0 items-center justify-center gap-2 whitespace-nowrap rounded-full ${vertical ? 'size-8' : 'px-3.5 py-1.5'} text-sm font-medium text-hint transition-colors hover:text-strong ${fill.on} aria-checked:text-strong disabled:cursor-not-allowed disabled:opacity-50 ${ui.cls.focus}">${o.icon ? `<i data-icon="${o.icon}" class="size-4 shrink-0 group-aria-checked:text-lead-text"></i>` : ''}${vertical ? '' : `<span ${o.compact ? 'data-label' : ''} class="truncate ${o.icon && o.compact ? 'folded:hidden' : ''}">${ui.esc(o.label)}</span>`}${o.count !== undefined ? `<span class="${ui.cls.count} ${fill.count} text-body group-aria-checked:bg-lead-soft group-aria-checked:text-strong">${o.count}</span>` : ''}</button>`;
                return vertical && o.disabled ? `<span data-tip="${ui.esc(o.label)}" class="inline-flex">${radio}</span>` : radio;
            }).join('')}
        </span>`;
    },

    choices({ name, value, options, columns = 1 }) {
        const grid = { 1: 'grid-cols-1', 2: 'grid-cols-1 sm:grid-cols-2', 3: 'grid-cols-1 sm:grid-cols-3' }[columns];
        return `<span role="radiogroup" data-ui="radiogroup" data-name="${ui.esc(name)}" data-value="${ui.esc(value)}" class="grid ${grid} gap-2">
            ${options.map((o) => {
                const on = o.value === value;
                return `<button type="button" role="radio" data-ui="radio" data-value="${ui.esc(o.value)}" aria-checked="${on}" tabindex="${on ? 0 : -1}" ${o.disabled ? 'disabled' : ''} class="group flex items-start gap-3 ${ui.cls.tile} p-3 text-left transition-colors hover:bg-control aria-checked:bg-lead-faint disabled:cursor-not-allowed disabled:opacity-50 ${ui.cls.focus}">
                    <span class="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-raised transition-colors group-aria-checked:bg-lead"><span class="size-2 scale-0 rounded-full bg-ground transition-transform group-aria-checked:scale-100"></span></span>
                    <span class="min-w-0"><span class="flex items-center gap-2 text-sm font-medium text-strong">${o.icon ? `<i data-icon="${o.icon}" class="size-4 text-hint group-aria-checked:text-lead"></i>` : ''}${ui.esc(o.label)}</span>${o.hint ? `<span class="mt-0.5 block text-xs text-hint group-aria-checked:text-body">${ui.esc(o.hint)}</span>` : ''}</span>
                </button>`;
            }).join('')}
        </span>`;
    },

    sliders: {},

    slider({ name, min = 0, max = 100, step = 1, value, gap = [0, Infinity], ticks = [], label = '', format = (v) => String(v) }) {
        const range = Array.isArray(value);
        const vals = range ? value : [value];
        ui.sliders[name] = { min, max, step, gap, format };
        const pct = (v) => ((v - min) / (max - min)) * 100;
        const handle = (v, i) => `<span role="slider" tabindex="0" data-handle="${i}" data-thumb aria-label="${ui.esc(label)}${range ? (i ? ' maximum' : ' minimum') : ''}" aria-valuemin="${min}" aria-valuemax="${max}" aria-valuenow="${v}" aria-valuetext="${ui.esc(format(v))}" class="group/h absolute top-1/2 z-10 size-4 -translate-x-1/2 -translate-y-1/2 cursor-grab rounded-full bg-strong transition-transform hover:scale-110 data-[active=true]:scale-110 data-[active=true]:cursor-grabbing ${ui.cls.focus}" style="left:${pct(v)}%"><span data-bubble class="pointer-events-none absolute bottom-full left-1/2 mb-2.5 -translate-x-1/2 rounded-xl bg-control px-2 py-1 font-mono text-xs whitespace-nowrap text-strong tabular-nums opacity-0 transition-opacity group-focus-visible/h:opacity-100 group-data-[active=true]/h:opacity-100">${ui.esc(format(v))}</span></span>`;
        const fill = range ? `left:${pct(vals[0])}%;right:${100 - pct(vals[1])}%` : `left:0;right:${100 - pct(vals[0])}%`;
        const tick = (t, i) => `<span class="absolute top-0 ${i === 0 ? '' : i === ticks.length - 1 ? '-translate-x-full' : '-translate-x-1/2'}" style="left:${pct(t)}%">${ui.esc(format(t))}</span>`;
        return `<div data-slider data-name="${ui.esc(name)}" data-value="${vals.join(',')}" class="touch-none px-2 select-none">
            <div data-track data-cursor="point" class="relative h-6 cursor-pointer">
                <span class="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-raised"></span>
                <span data-fill class="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-lead-chart" style="${fill}"></span>
                ${vals.map(handle).join('')}
            </div>
            ${ticks.length ? `<div class="relative h-4 font-mono text-[11px] text-hint tabular-nums">${ticks.map(tick).join('')}</div>` : ''}
        </div>`;
    },

    sliderSet(root, i, raw, { free = false } = {}) {
        const { min, max, step, gap: [near, far], format } = ui.sliders[root.dataset.name];
        const vals = root.dataset.value.split(',').map(Number);
        const range = vals.length === 2;
        const places = (String(step).split('.')[1] || '').length;
        const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
        const bound = (x) => clamp(x, range && i === 1 ? min + near : min, range && i === 0 ? max - near : max);
        const both = (x) => (!range ? [x] : i === 0 ? [x, clamp(vals[1], x + near, x + far)] : [clamp(vals[0], x - far, x - near), x]);
        const pos = bound(raw);
        const next = both(bound(Number((Math.round((pos - min) / step) * step + min).toFixed(places))));
        const at = (free ? both(pos) : next).map((x) => ((x - min) / (max - min)) * 100);
        const glide = free ? 'none' : 'left .2s cubic-bezier(.2,.8,.2,1), right .2s cubic-bezier(.2,.8,.2,1), transform .15s';
        const fill = root.querySelector('[data-fill]');
        fill.style.transition = glide;
        fill.style.left = range ? `${at[0]}%` : '0';
        fill.style.right = `${100 - at.at(-1)}%`;
        next.forEach((v, n) => {
            const h = root.querySelector(`[data-handle="${n}"]`);
            h.style.transition = glide;
            h.style.left = `${at[n]}%`;
            h.setAttribute('aria-valuenow', String(v));
            h.setAttribute('aria-valuetext', format(v));
            h.querySelector('[data-bubble]').textContent = format(v);
        });
        if (next.join(',') === root.dataset.value) return;
        root.dataset.value = next.join(',');
        ui.emit(root, range ? next : next[0]);
    },

    initSliders() {
        document.addEventListener('pointerdown', (e) => {
            const track = e.target.closest('[data-slider] [data-track]');
            if (!track || e.button !== 0) return;
            const root = track.closest('[data-slider]');
            const r = track.getBoundingClientRect();
            const { min, max } = ui.sliders[root.dataset.name];
            const at = (x) => min + Math.min(1, Math.max(0, (x - r.left) / r.width)) * (max - min);
            const vals = root.dataset.value.split(',').map(Number);
            const v = at(e.clientX);
            const onHandle = e.target.closest('[data-handle]');
            let i = onHandle ? Number(onHandle.dataset.handle) : 0;
            if (!onHandle && vals.length === 2) i = Math.abs(v - vals[0]) < Math.abs(v - vals[1]) || (vals[0] === vals[1] && v < vals[0]) ? 0 : 1;
            const h = root.querySelector(`[data-handle="${i}"]`);
            e.preventDefault();
            h.focus({ preventScroll: true });
            h.dataset.active = 'true';
            h.setPointerCapture(e.pointerId);
            ui.cursor.hold(h);
            const grab = onHandle ? at(e.clientX) - vals[i] : 0;
            let last = onHandle ? vals[i] : v;
            if (!onHandle) ui.sliderSet(root, i, v);
            const move = (ev) => {
                last = at(ev.clientX) - grab;
                ui.sliderSet(root, i, last, { free: true });
            };
            const up = () => {
                ui.sliderSet(root, i, last);
                h.dataset.active = 'false';
                h.removeEventListener('pointermove', move);
                h.removeEventListener('pointerup', up);
                h.removeEventListener('pointercancel', up);
            };
            h.addEventListener('pointermove', move);
            h.addEventListener('pointerup', up);
            h.addEventListener('pointercancel', up);
        });

        document.addEventListener('keydown', (e) => {
            const h = e.target.closest?.('[data-slider] [data-handle]');
            if (!h) return;
            const root = h.closest('[data-slider]');
            const { min, max, step } = ui.sliders[root.dataset.name];
            const i = Number(h.dataset.handle);
            const v = root.dataset.value.split(',').map(Number)[i];
            const next = { ArrowRight: v + step, ArrowUp: v + step, ArrowLeft: v - step, ArrowDown: v - step, PageUp: v + step * 10, PageDown: v - step * 10, Home: min, End: max }[e.key];
            if (next === undefined) return;
            e.preventDefault();
            ui.sliderSet(root, i, next);
        });
    },

    seek({ label = 'Seek', attrs = '', cls = '' } = {}) {
        return `<span data-seek data-cursor="point" class="group/seek relative -my-1.5 block h-4 w-full min-w-0 cursor-pointer touch-none select-none active:cursor-grabbing ${cls}">
            <input type="range" min="0" max="0" step="any" value="0" aria-label="${ui.esc(label)}" ${attrs} class="pointer-events-none absolute inset-0 size-full opacity-0">
            <span class="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-[var(--track,var(--c-raised))] group-has-focus-visible/seek:ring-2 group-has-focus-visible/seek:ring-focus"><span class="block h-full w-[var(--seek,0%)] bg-[var(--fill,var(--c-lead))]"></span></span>
            <span data-thumb class="absolute top-1/2 left-[var(--seek,0%)] size-3 -translate-x-1/2 -translate-y-1/2 cursor-grab active:cursor-grabbing"><span class="block size-full scale-0 rounded-full bg-strong transition-transform group-hover/seek:scale-100 group-has-focus-visible/seek:scale-100 group-data-[active=true]/seek:scale-100"></span></span>
        </span>`;
    },

    setSeek(range, value, max) {
        const root = range.parentElement;
        range.max = max;
        range.value = value;
        root.style.setProperty('--seek', `${max ? (value / max) * 100 : 0}%`);
        if (root.matches(':hover')) ui.cursor.resolveAt();
    },

    initSeek() {
        document.addEventListener('input', (e) => {
            if (e.target.matches('[data-seek] input')) ui.setSeek(e.target, Number(e.target.value), Number(e.target.max));
        });

        document.addEventListener('pointerdown', (e) => {
            const root = e.target.closest('[data-seek]');
            if (!root || e.button !== 0) return;
            const input = root.querySelector('input');
            const thumb = root.querySelector('[data-thumb]');
            const r = root.getBoundingClientRect();
            const t = thumb.getBoundingClientRect();
            const grab = thumb.contains(e.target) ? e.clientX - (t.left + t.width / 2) : 0;
            const move = (ev) => {
                input.value = ((ev.clientX - grab - r.left) / r.width) * input.max;
                input.dispatchEvent(new Event('input', { bubbles: true }));
            };
            const up = () => {
                root.dataset.active = 'false';
                root.removeEventListener('pointermove', move);
                root.removeEventListener('pointerup', up);
                root.removeEventListener('pointercancel', up);
                input.dispatchEvent(new Event('change', { bubbles: true }));
            };
            e.preventDefault();
            input.focus({ preventScroll: true, focusVisible: false });
            root.dataset.active = 'true';
            root.setPointerCapture(e.pointerId);
            ui.cursor.hold(thumb);
            move(e);
            root.addEventListener('pointermove', move);
            root.addEventListener('pointerup', up);
            root.addEventListener('pointercancel', up);
        });
    },

    clock(sec) {
        const t = Math.max(0, Math.floor(sec || 0));
        const h = Math.floor(t / 3600);
        const m = Math.floor(t / 60) % 60;
        const s = String(t % 60).padStart(2, '0');
        return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
    },

    select({ name, value = '', options, placeholder = 'Select', searchable = false, multiple = false, icon, pill = false, size = 'md', collapse = false, attrs = '' }) {
        const current = multiple ? ui.selectAll(options, value) : options.find((o) => o.value === value);
        ui.selectOptions[name] = { options, searchable, multiple, placeholder };
        const lead = current?.dot ? ui.dot(current.dot) : current?.icon ? `<i data-icon="${current.icon}" class="size-4 shrink-0 text-hint"></i>` : icon ? `<i data-icon="${icon}" class="size-4 shrink-0 text-hint"></i>` : '';
        const label = current ? current.label : placeholder;
        const sm = pill && size === 'sm';
        const shape = !pill ? 'w-full rounded-2xl gap-2.5 px-4 py-2.5 text-sm' : sm ? 'h-8 w-auto max-w-full rounded-full gap-1.5 px-3 text-xs' : 'h-10 w-auto max-w-full rounded-full gap-2.5 px-4 py-2.5 text-sm';
        const folded = collapse ? `folded:justify-center folded:px-0 ${sm ? 'folded:w-8' : 'folded:w-10'}` : '';
        const hide = collapse ? 'folded:hidden' : '';
        return `<button type="button" data-ui="select" data-name="${ui.esc(name)}" data-value="${ui.esc(multiple ? JSON.stringify(value) : value)}" ${collapse ? `data-tip="${ui.esc(label)}" data-tip-collapse` : ''} aria-haspopup="listbox" aria-expanded="false" class="flex ${shape} ${folded} items-center bg-control text-left transition-colors hover:bg-raised aria-expanded:bg-raised hover:[&_.text-hint]:text-body aria-expanded:[&_.text-hint]:text-body disabled:cursor-not-allowed disabled:opacity-50 ${ui.cls.focus} pointer-coarse:text-[16px]" ${attrs}>
            <span data-select-lead class="contents ${sm ? '[&_svg]:size-3.5' : ''}">${lead}</span>
            <span data-select-label ${collapse ? 'data-label' : ''} class="min-w-0 flex-1 truncate ${hide} ${current ? 'text-strong' : 'text-hint'}">${ui.esc(label)}</span>
            <i data-icon="chevrons-up-down" class="${sm ? 'size-3.5' : 'size-4'} shrink-0 text-hint ${hide}"></i>
        </button>`;
    },

    selectAll(options, values) {
        const chosen = options.filter((o) => values.includes(o.value));
        return chosen.length ? { label: chosen.map((o) => o.label).join(', ') } : null;
    },

    datePicker({ name, value = '', placeholder = 'Pick a date', pill = false, attrs = '' }) {
        return `<button type="button" data-ui="date" data-name="${ui.esc(name)}" data-value="${ui.esc(value)}" aria-haspopup="dialog" aria-expanded="false" class="flex ${pill ? 'h-10 w-auto rounded-full' : 'w-full rounded-2xl'} items-center gap-2.5 bg-control px-4 py-2.5 text-left text-sm transition-colors hover:bg-raised aria-expanded:bg-raised hover:[&_.text-hint]:text-body aria-expanded:[&_.text-hint]:text-body ${ui.cls.focus} pointer-coarse:text-[16px]" ${attrs}>
            <i data-icon="calendar" class="size-4 shrink-0 text-hint"></i>
            <span data-date-label data-placeholder="${ui.esc(placeholder)}" class="min-w-0 flex-1 truncate ${value ? 'text-strong' : 'text-hint'}">${value ? ui.fmtDate(value) : ui.esc(placeholder)}</span>
        </button>`;
    },

    fmtDate(v) {
        return new Date(`${v}T00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    },

    ymd(d) {
        const p = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    },

    openDate(button) {
        const value = button.dataset.value;
        let month = value ? new Date(`${value}T00:00`) : new Date();
        month = new Date(month.getFullYear(), month.getMonth(), 1);
        let view = 'days';
        let cursor = value || ui.ymd(new Date());
        button.setAttribute('aria-expanded', 'true');
        const pop = ui.popover.open(button, '', { width: 296, onClose: () => button.setAttribute('aria-expanded', 'false') });

        const draw = (at) => {
            const now = new Date();
            const today = ui.ymd(now);
            const chosen = button.dataset.value ? new Date(`${button.dataset.value}T00:00`) : null;
            const y = month.getFullYear();
            const first = y - 4;
            const cell = (label, attr, on, current) => `<button type="button" ${attr} class="h-15 rounded-2xl text-sm tabular-nums transition-colors ${ui.cls.focus} ${on ? 'bg-lead-fill font-medium text-lead-on-fill' : current ? 'text-lead-text hover:bg-control' : 'text-strong hover:bg-control'}">${label}</button>`;
            let title;
            let body;
            if (view === 'days') {
                const start = new Date(y, month.getMonth(), 1 - month.getDay());
                const days = Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
                const day = (d) => {
                    const v = ui.ymd(d);
                    const tone = v === button.dataset.value ? 'bg-lead-fill font-medium text-lead-on-fill'
                        : v === today ? 'text-lead-text hover:bg-control'
                        : d.getMonth() === month.getMonth() ? 'text-strong hover:bg-control' : 'text-hint hover:bg-control';
                    return `<button type="button" data-set="${v}" class="h-9 rounded-full text-sm tabular-nums transition-colors ${ui.cls.focus} ${tone}">${d.getDate()}</button>`;
                };
                title = month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
                body = `<div class="mb-1 grid grid-cols-7 text-center text-[11px] text-hint">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => `<span class="py-1">${d}</span>`).join('')}</div>
                    <div class="grid grid-cols-7 gap-0.5">${days.map(day).join('')}</div>`;
            } else if (view === 'months') {
                title = String(y);
                body = `<div class="grid grid-cols-3 gap-1">${Array.from({ length: 12 }, (_, m) => cell(new Date(y, m, 1).toLocaleDateString(undefined, { month: 'short' }), `data-month="${m}"`, chosen?.getFullYear() === y && chosen.getMonth() === m, now.getFullYear() === y && now.getMonth() === m)).join('')}</div>`;
            } else {
                title = `${first} to ${first + 11}`;
                body = `<div class="grid grid-cols-3 gap-1">${Array.from({ length: 12 }, (_, i) => cell(first + i, `data-year="${first + i}"`, chosen?.getFullYear() === first + i, now.getFullYear() === first + i)).join('')}</div>`;
            }
            const up = view !== 'years';
            const step = { days: 'month', months: 'year', years: 'decade' }[view];
            pop.innerHTML = `<div class="p-1.5">
                <div class="mb-2 flex items-center gap-1">
                    ${up ? `<button type="button" data-up class="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-full px-2 text-left font-display text-sm font-medium text-strong transition-colors hover:bg-control ${ui.cls.focus}"><span class="truncate">${title}</span><i data-icon="chevron-down" class="size-3.5 shrink-0 text-hint"></i></button>` : `<span class="flex-1 px-2 font-display text-sm font-medium text-strong">${title}</span>`}
                    ${ui.iconButton('chevron-left', { tip: `Previous ${step}`, size: 'sm', attrs: 'data-nav="-1"' })}${ui.iconButton('chevron-right', { tip: `Next ${step}`, size: 'sm', attrs: 'data-nav="1"' })}
                </div>
                <div data-cells>${body}</div>
                <div class="mt-2 flex justify-between">${ui.button('Clear', { variant: 'ghost', size: 'sm', attrs: 'data-set=""' })}${ui.button('Today', { variant: 'ghost', size: 'sm', attrs: `data-set="${today}"` })}</div>
            </div>`;
            ui.icons(pop);
            at ??= { days: `[data-set="${cursor}"]`, months: `[data-month="${month.getMonth()}"]`, years: `[data-year="${y}"]` }[view];
            pop.querySelector(at).focus({ preventScroll: true });
        };
        pop.addEventListener('keydown', (e) => {
            const row = view === 'days' ? 7 : 3;
            const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -row, ArrowDown: row }[e.key];
            const on = e.target.closest('[data-cells] button');
            if (!by || !on) return;
            e.preventDefault();
            if (view !== 'days') {
                const cells = [...on.parentElement.children];
                cells[cells.indexOf(on) + by]?.focus();
                return;
            }
            const [y, m, d] = on.dataset.set.split('-').map(Number);
            const next = new Date(y, m - 1, d + by);
            cursor = ui.ymd(next);
            month = new Date(next.getFullYear(), next.getMonth(), 1);
            draw();
        });
        pop.addEventListener('click', (e) => {
            const b = e.target.closest('button');
            if (!b) return;
            if (b.dataset.nav) {
                const n = Number(b.dataset.nav);
                const by = { days: [0, n], months: [n, 0], years: [12 * n, 0] }[view];
                month = new Date(month.getFullYear() + by[0], month.getMonth() + by[1], 1);
            } else if (b.hasAttribute('data-up')) view = view === 'days' ? 'months' : 'years';
            else if (b.dataset.month) {
                month = new Date(month.getFullYear(), Number(b.dataset.month), 1);
                view = 'days';
            } else if (b.dataset.year) {
                month = new Date(Number(b.dataset.year), month.getMonth(), 1);
                view = 'months';
            } else if (b.dataset.set !== undefined) {
                const v = b.dataset.set;
                button.dataset.value = v;
                const label = button.querySelector('[data-date-label]');
                label.textContent = v ? ui.fmtDate(v) : label.dataset.placeholder;
                label.classList.toggle('text-hint', !v);
                label.classList.toggle('text-strong', !!v);
                ui.popover.close();
                button.focus();
                ui.emit(button, v);
                return;
            } else return;
            cursor = ui.ymd(month);
            draw(b.dataset.nav && `[data-nav="${b.dataset.nav}"]`);
        });
        draw();
    },

    timePicker({ name, value = '', placeholder = 'Pick a time', hour12 = false, pill = false, attrs = '' }) {
        return `<button type="button" data-ui="time" data-name="${ui.esc(name)}" data-value="${ui.esc(value)}" data-hour12="${hour12}" aria-haspopup="dialog" aria-expanded="false" class="flex ${pill ? 'h-10 w-auto rounded-full' : 'w-full rounded-2xl'} items-center gap-2.5 bg-control px-4 py-2.5 text-left text-sm transition-colors hover:bg-raised aria-expanded:bg-raised hover:[&_.text-hint]:text-body aria-expanded:[&_.text-hint]:text-body ${ui.cls.focus} pointer-coarse:text-[16px]" ${attrs}>
            <i data-icon="clock" class="size-4 shrink-0 text-hint"></i>
            <span data-time-label data-placeholder="${ui.esc(placeholder)}" class="min-w-0 flex-1 truncate tabular-nums ${value ? 'text-strong' : 'text-hint'}">${value ? ui.fmtTime(value, hour12) : ui.esc(placeholder)}</span>
        </button>`;
    },

    fmtTime(v, hour12) {
        const [h, m] = v.split(':').map(Number);
        const mm = String(m).padStart(2, '0');
        return hour12 ? `${h % 12 || 12}:${mm} ${h < 12 ? 'AM' : 'PM'}` : `${String(h).padStart(2, '0')}:${mm}`;
    },

    parseTime(text) {
        const t = text.trim().toLowerCase().match(/^(\d{1,2})(?:[:.\s]?(\d{2}))?\s*([ap])?\.?\s*m?\.?$/);
        if (!t) return null;
        let h = Number(t[1]);
        const m = Number(t[2] || 0);
        if (t[3]) {
            if (h < 1 || h > 12) return null;
            h = (h % 12) + (t[3] === 'p' ? 12 : 0);
        }
        if (h > 23 || m > 59) return null;
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    },

    openTime(button) {
        const hour12 = button.dataset.hour12 === 'true';
        button.setAttribute('aria-expanded', 'true');
        const pop = ui.popover.open(button, '', { width: hour12 ? 276 : 236, onClose: () => button.setAttribute('aria-expanded', 'false') });
        const now = () => {
            const d = new Date();
            return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        };
        const parts = () => {
            const v = button.dataset.value;
            return v ? v.split(':').map(Number) : [null, null];
        };
        const set = (v, close) => {
            button.dataset.value = v;
            const label = button.querySelector('[data-time-label]');
            label.textContent = v ? ui.fmtTime(v, hour12) : label.dataset.placeholder;
            label.classList.toggle('text-hint', !v);
            label.classList.toggle('text-strong', !!v);
            ui.emit(button, v);
            if (close) {
                ui.popover.close();
                button.focus();
            } else draw(false);
        };
        const cell = (label, attr, on) => `<li><button type="button" ${attr} class="h-8 w-full rounded-xl font-mono text-sm tabular-nums transition-colors ${on ? 'bg-lead-fill font-medium text-lead-on-fill' : 'text-body hover:bg-control hover:text-strong'}">${label}</button></li>`;
        const col = (key, items) => `<ul data-col="${key}" data-scroll="lane" class="flex max-h-56 flex-col gap-0.5 overflow-y-auto overscroll-contain">${items}</ul>`;
        const draw = (first) => {
            const [h, m] = parts();
            const kept = first ? null : [...pop.querySelectorAll('[data-col]')].map((c) => c.scrollTop);
            const hours = hour12
                ? Array.from({ length: 12 }, (_, i) => i + 1).map((d) => cell(d, `data-h12="${d}"`, h !== null && (h % 12 || 12) === d)).join('')
                : Array.from({ length: 24 }, (_, d) => cell(String(d).padStart(2, '0'), `data-h="${d}"`, h === d)).join('');
            const mins = Array.from({ length: 60 }, (_, i) => i).map((d) => cell(String(d).padStart(2, '0'), `data-m="${d}"`, m === d)).join('');
            const half = hour12 ? col('ap', ['AM', 'PM'].map((p) => cell(p, `data-ap="${p}"`, h !== null && (h < 12) === (p === 'AM'))).join('')) : '';
            pop.innerHTML = `<div class="flex flex-col gap-2 p-1.5">
                <input name="${ui.esc(button.dataset.name)}-typed" data-typed spellcheck="false" autocomplete="off" placeholder="${hour12 ? '9:30 AM' : '09:30'}" value="${button.dataset.value ? ui.fmtTime(button.dataset.value, hour12) : ''}" class="${ui.cls.input} font-mono">
                <div class="grid ${hour12 ? 'grid-cols-3' : 'grid-cols-2'} gap-1">${col('h', hours)}${col('m', mins)}${half}</div>
                <div class="flex justify-between">${ui.button('Clear', { variant: 'ghost', size: 'sm', attrs: 'data-clear' })}${ui.button('Now', { variant: 'ghost', size: 'sm', attrs: 'data-now' })}</div>
            </div>`;
            ui.icons(pop);
            const cols = [...pop.querySelectorAll('[data-col]')];
            requestAnimationFrame(() => cols.forEach((c, i) => {
                const on = c.querySelector('.bg-lead-fill');
                if (kept) c.scrollTop = kept[i];
                else if (on) c.scrollTop = on.offsetTop - c.offsetTop - (c.clientHeight - on.offsetHeight) / 2;
            }));
            const typed = pop.querySelector('[data-typed]');
            if (first) requestAnimationFrame(() => typed.select());
            typed.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                const v = ui.parseTime(typed.value);
                if (v) set(v, true);
                else typed.setAttribute('aria-invalid', 'true');
            });
            typed.addEventListener('input', () => typed.removeAttribute('aria-invalid'));
        };
        pop.addEventListener('click', (e) => {
            const b = e.target.closest('button');
            if (!b) return;
            const [h, m] = parts();
            const hh = h ?? 9;
            const mm = m ?? 0;
            const fmt = (x, y) => `${String(x).padStart(2, '0')}:${String(y).padStart(2, '0')}`;
            if (b.dataset.h) set(fmt(Number(b.dataset.h), mm), false);
            else if (b.dataset.h12) set(fmt((Number(b.dataset.h12) % 12) + (h !== null && h >= 12 ? 12 : 0), mm), false);
            else if (b.dataset.ap) set(fmt((hh % 12) + (b.dataset.ap === 'PM' ? 12 : 0), mm), false);
            else if (b.dataset.m) set(fmt(hh, Number(b.dataset.m)), true);
            else if (b.hasAttribute('data-clear')) set('', true);
            else if (b.hasAttribute('data-now')) set(now(), true);
        });
        draw(true);
    },

    openSelect(button) {
        const name = button.dataset.name;
        const { options, searchable, multiple, placeholder } = ui.selectOptions[name] || { options: [] };
        const chosen = () => (multiple ? JSON.parse(button.dataset.value) : [button.dataset.value]);
        let query = '';
        let active = Math.max(0, options.findIndex((o) => chosen().includes(o.value)));
        button.setAttribute('aria-expanded', 'true');

        const filtered = () => (query ? options.map((o) => ({ o, s: ui.fuzzy(query, `${o.label} ${o.hint || ''}`) })).filter((x) => x.s >= 0).sort((a, b) => b.s - a.s).map((x) => x.o) : options);
        const tick = (on) => `<span class="flex size-5 shrink-0 items-center justify-center rounded-lg ${on ? 'bg-lead-fill text-lead-on-fill' : 'bg-raised'}">${on ? '<i data-icon="check" class="size-3.5"></i>' : ''}</span>`;
        const lead = (o) => (o.dot ? ui.dot(o.dot) : o.icon ? `<i data-icon="${o.icon}" class="size-4 shrink-0 text-hint"></i>` : '');

        const listHtml = () => {
            const items = filtered();
            if (!items.length) return '<li class="px-3 py-6 text-center text-sm text-hint">No matches</li>';
            return items.map((o, i) => {
                const selected = chosen().includes(o.value);
                return `<li role="option" aria-selected="${selected}" data-index="${i}" data-value="${ui.esc(o.value)}" class="flex items-center gap-3 rounded-xl px-3 py-2 text-sm ${i === active ? 'bg-control text-strong' : 'text-body'}">
                    ${multiple ? tick(selected) : lead(o)}
                    <span class="min-w-0 flex-1"><span class="block truncate">${ui.esc(o.label)}</span>${o.hint ? `<span class="block truncate text-xs text-hint">${ui.esc(o.hint)}</span>` : ''}</span>
                    ${o.tag ? ui.chip(o.tag, { tone: 'warning' }) : ''}
                    ${selected && !multiple ? '<i data-icon="check" class="size-4 shrink-0 text-lead"></i>' : ''}
                </li>`;
            }).join('');
        };

        const pop = ui.popover.open(button, `
            ${searchable ? `<span class="mb-1 block">${ui.search({ name: `${name}-search` })}</span>` : ''}
            <ul role="listbox" ${multiple ? 'aria-multiselectable="true"' : ''} data-scroll class="max-h-72 overflow-y-auto outline-none">${listHtml()}</ul>`, {
            matchWidth: true,
            onClose: () => button.setAttribute('aria-expanded', 'false'),
        });
        const list = pop.querySelector('ul');
        const search = pop.querySelector('input');
        const redraw = () => {
            list.innerHTML = listHtml();
            ui.icons(list);
            list.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
        };
        const toggle = (value) => {
            const next = chosen().includes(value) ? chosen().filter((v) => v !== value) : [...chosen(), value];
            button.dataset.value = JSON.stringify(next);
            const label = button.querySelector('[data-select-label]');
            const all = ui.selectAll(options, next);
            label.textContent = all?.label || placeholder;
            label.classList.toggle('text-strong', Boolean(all));
            label.classList.toggle('text-hint', !all);
            redraw();
            ui.emit(button, next);
        };
        const choose = (value) => {
            if (multiple) return toggle(value);
            const opt = options.find((o) => o.value === value);
            button.dataset.value = value;
            const label = button.querySelector('[data-select-label]');
            label.textContent = opt.label;
            label.classList.replace('text-hint', 'text-strong');
            if (button.hasAttribute('data-tip-collapse')) button.dataset.tip = opt.label;
            const l = button.querySelector('[data-select-lead]');
            if (opt.dot || opt.icon) { l.innerHTML = lead(opt); ui.icons(l); }
            ui.popover.close();
            button.focus();
            ui.emit(button, value);
        };
        list.addEventListener('mousemove', (e) => {
            const li = e.target.closest('[data-index]');
            if (li && Number(li.dataset.index) !== active) {
                active = Number(li.dataset.index);
                redraw();
            }
        });
        list.addEventListener('click', (e) => {
            const li = e.target.closest('[data-value]');
            if (li) choose(li.dataset.value);
        });
        const keys = (e) => {
            const items = filtered();
            if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(items.length - 1, active + 1); redraw(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); redraw(); }
            else if ((e.key === 'Enter' || (e.key === ' ' && !search)) && items[active]) { e.preventDefault(); choose(items[active].value); }
        };
        (search || list).addEventListener('keydown', keys);
        if (search) {
            search.addEventListener('input', (e) => {
                e.stopPropagation();
                query = search.value;
                active = 0;
                redraw();
            });
            search.focus();
        } else {
            list.tabIndex = -1;
            list.focus({ preventScroll: true });
        }
    },

    redraw(root, html) {
        const at = ui.focused(root);
        root.innerHTML = html;
        ui.icons(root);
        ui.refocus(at, root);
    },

    parked: null,

    focused(root) {
        const el = document.activeElement;
        if (root.contains(el)) return el;
        return el === document.body && ui.parked?.root === root ? ui.parked.el : null;
    },

    twin(el, root) {
        const by = el.hasAttribute('href') ? ['href'] : el.matches('input, textarea') ? ['name'] : el.dataset.action ? el.getAttributeNames().filter((n) => n.startsWith('data-') && !n.startsWith('data-tip')) : [];
        return by.length ? root.querySelector(el.localName + by.map((n) => `[${n}="${CSS.escape(el.getAttribute(n))}"]`).join('')) : null;
    },

    refocus(el, root = document) {
        if (!el) return;
        const from = el;
        if (!el.isConnected) {
            const name = el.closest('[data-name]')?.dataset.name;
            const to = ui.twin(el, root) || (name && root.querySelector(`[data-name="${CSS.escape(name)}"]`));
            if (to && el.selectionStart != null) to.setSelectionRange?.(el.selectionStart, el.selectionEnd, el.selectionDirection);
            el = to && (to.querySelector(`[role="radio"][aria-checked="true"], [data-handle="${el.dataset.handle}"]`) || to);
        }
        ui.parked = el?.disabled ? { el: from, root } : null;
        el?.focus?.({ preventScroll: true });
    },

    layer() {
        return document.fullscreenElement || document.querySelector('body > #layer-root');
    },

    theme: {
        name: () => document.documentElement.dataset.theme ?? 'taro',
        side: () => getComputedStyle(document.documentElement).colorScheme,

        set(name) {
            applyTheme(name);
            try { localStorage.setItem('claudex.theme', name); } catch {}
            window.dispatchEvent(new CustomEvent('themechange'));
        },

        picker: () => ui.select({ name: 'theme', value: ui.theme.name(), options: Object.entries(THEMES).map(([value, label]) => ({ value, label })), pill: true, attrs: 'aria-label="Theme"' }),
    },

    scheme(el) {
        return el.closest('.dark') ? 'dark' : '';
    },

    popover: {
        current: null,

        open(anchor, html, { matchWidth = false, align = 'start', onClose, width } = {}) {
            ui.popover.close();
            ui.tooltip.hide();
            const from = anchor.tabIndex < 0 ? document.activeElement : anchor;
            const el = document.createElement('div');
            el.className = `fixed z-[70] rounded-2xl bg-panel p-1.5 ring-1 ring-line [animation:pop-in_.12s_ease-out] ${ui.scheme(anchor)}`;
            el.innerHTML = html;
            ui.layer().appendChild(el);
            const r = anchor.getBoundingClientRect();
            const w = width || (matchWidth ? Math.max(r.width, 220) : el.offsetWidth);
            el.style.width = `${Math.min(w, innerWidth - 16)}px`;
            const place = () => {
                const left = align === 'end' ? r.right - el.offsetWidth : r.left;
                el.style.left = `${Math.max(8, Math.min(left, innerWidth - el.offsetWidth - 8))}px`;
                const below = r.bottom + 6;
                el.style.top = below + el.offsetHeight > innerHeight - 8 && r.top - el.offsetHeight - 6 > 8 ? `${r.top - el.offsetHeight - 6}px` : `${below}px`;
            };
            ui.icons(el);
            place();
            new ResizeObserver(place).observe(el);
            const outside = (e) => {
                if (!el.contains(e.target) && !anchor.contains(e.target)) ui.popover.close();
            };
            const listening = new AbortController();
            setTimeout(() => document.addEventListener('pointerdown', outside, { signal: listening.signal }), 0);
            window.addEventListener('blur', () => {
                if (document.activeElement.matches('iframe')) ui.popover.close();
            }, { signal: listening.signal });
            ui.popover.current = { el, close() {
                const held = document.activeElement === document.body || el.contains(document.activeElement);
                listening.abort();
                el.remove();
                onClose?.();
                if (held) ui.refocus(from);
            } };
            return el;
        },

        close() {
            if (!ui.popover.current) return false;
            const c = ui.popover.current;
            ui.popover.current = null;
            c.close();
            return true;
        },
    },

    tooltip: {
        el: null,
        timer: null,
        warmUntil: 0,
        target: null,
        watch: null,
        pointer: { x: 0, y: 0 },

        init() {
            document.addEventListener('pointermove', (e) => {
                ui.tooltip.pointer = { x: e.clientX, y: e.clientY };
            }, { passive: true });
            document.addEventListener('pointerover', (e) => {
                if (e.pointerType !== 'mouse') return;
                const t = e.target.closest('[data-tip]');
                if (t === ui.tooltip.target) return;
                if (!t) { ui.tooltip.hide(); return; }
                ui.tooltip.schedule(t);
            });
            document.addEventListener('pointerout', (e) => {
                const t = ui.tooltip.target;
                if (t && !t.contains(e.relatedTarget)) ui.tooltip.hide();
            });
            document.addEventListener('focusin', (e) => {
                const t = e.target.closest?.('[data-tip]');
                if (t && e.target.matches(':focus-visible')) ui.tooltip.show(t, false);
            });
            document.addEventListener('focusout', () => ui.tooltip.hide());
            document.addEventListener('pointerdown', () => ui.tooltip.hide(), true);
            document.addEventListener('scroll', (e) => {
                const t = ui.tooltip.target;
                if (t && (e.target === document || e.target.contains(t))) ui.tooltip.hide();
            }, { capture: true, passive: true });
        },

        schedule(t) {
            clearTimeout(ui.tooltip.timer);
            ui.tooltip.target = t;
            const delay = Date.now() < ui.tooltip.warmUntil ? 0 : 450;
            ui.tooltip.timer = setTimeout(() => ui.tooltip.show(t, true), delay);
        },

        show(t, atPointer) {
            clearTimeout(ui.tooltip.timer);
            ui.tooltip.watch?.disconnect();
            if (ui.tooltip.el) ui.tooltip.el.remove();
            if (ui.popover.current || !t.dataset.tip) return;
            if (t.hasAttribute('data-tip-collapse') && t.querySelector('[data-label]')?.checkVisibility()) return;
            if (t.hasAttribute('data-tip-truncate') && t.scrollWidth <= t.clientWidth && t.scrollHeight <= t.clientHeight) return;
            ui.tooltip.target = t;
            const el = document.createElement('div');
            el.setAttribute('role', 'tooltip');
            el.className = `pointer-events-none fixed z-[90] max-w-[min(32rem,calc(100vw-16px))] ${t.hasAttribute('data-tip-truncate') ? 'wrap-anywhere rounded-xl' : 'truncate rounded-full'} bg-ground px-2.5 py-1 text-xs text-strong ring-1 ring-line [animation:fade-in_.1s_ease-out] ${ui.scheme(t)}`;
            el.textContent = t.dataset.tip;
            ui.layer().appendChild(el);
            ui.tooltip.el = el;
            const r = t.getBoundingClientRect();
            const p = { ...ui.tooltip.pointer };
            const place = () => {
                if (atPointer) {
                    const w = el.offsetWidth;
                    const h = el.offsetHeight;
                    const left = p.x + 14 + w > innerWidth - 8 ? p.x - 14 - w : p.x + 14;
                    const top = p.y + 18 + h > innerHeight - 8 ? p.y - 12 - h : p.y + 18;
                    el.style.left = `${Math.max(8, left)}px`;
                    el.style.top = `${Math.max(8, top)}px`;
                    return;
                }
                const side = t.dataset.tipSide || 'top';
                const gap = 8;
                let top;
                let left;
                if (side === 'right' || side === 'left') {
                    top = r.top + r.height / 2 - el.offsetHeight / 2;
                    left = side === 'right' ? r.right + gap : r.left - el.offsetWidth - gap;
                } else {
                    left = r.left + r.width / 2 - el.offsetWidth / 2;
                    top = side === 'bottom' || r.top - el.offsetHeight - gap < 8 ? r.bottom + gap : r.top - el.offsetHeight - gap;
                }
                el.style.left = `${Math.max(8, Math.min(left, innerWidth - el.offsetWidth - 8))}px`;
                el.style.top = `${Math.max(8, top)}px`;
            };
            requestAnimationFrame(place);
            ui.tooltip.watch = new MutationObserver(() => {
                if (!t.dataset.tip) return ui.tooltip.hide();
                el.textContent = t.dataset.tip;
                place();
            });
            ui.tooltip.watch.observe(t, { attributes: true, attributeFilter: ['data-tip'] });
        },

        hide() {
            clearTimeout(ui.tooltip.timer);
            ui.tooltip.watch?.disconnect();
            if (ui.tooltip.el) {
                ui.tooltip.el.remove();
                ui.tooltip.el = null;
                ui.tooltip.warmUntil = Date.now() + 400;
            }
            ui.tooltip.target = null;
        },
    },

    menu(anchor, items, { align = 'end', width = 260 } = {}) {
        anchor.setAttribute('aria-expanded', 'true');
        const el = ui.popover.open(anchor, `<div data-scroll class="max-h-72 overflow-y-auto">${items.map((item, i) => (item === '-' ? '<span class="my-1 block h-px"></span>' : `
            <button type="button" ${item.checked === undefined ? 'role="menuitem"' : `role="menuitemradio" aria-checked="${item.checked}"`} data-menu-index="${i}" ${item.disabled ? 'disabled' : ''} class="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm outline-none transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${item.danger ? 'text-danger-text hover:bg-danger-soft focus-visible:bg-danger-soft' : 'text-body hover:bg-control hover:text-strong focus-visible:bg-control focus-visible:text-strong'}">
                ${item.icon ? `<i data-icon="${item.icon}" class="size-4 shrink-0"></i>` : ''}<span class="min-w-0 flex-1"><span class="block">${ui.esc(item.label)}</span>${item.hint ? `<span class="block text-xs text-hint">${ui.esc(item.hint)}</span>` : ''}</span>${item.keys ? `<span class="flex gap-1">${ui.kbd(item.keys)}</span>` : ''}${item.checked ? '<i data-icon="check" class="size-4 shrink-0 text-lead"></i>' : ''}
            </button>`)).join('')}</div>`, { align, width, onClose: () => anchor.setAttribute('aria-expanded', 'false') });
        el.addEventListener('click', (e) => {
            const b = e.target.closest('[data-menu-index]');
            if (!b) return;
            ui.popover.close();
            items[Number(b.dataset.menuIndex)].onSelect?.();
        });
        el.setAttribute('role', 'menu');
        const rows = [...el.querySelectorAll('[data-menu-index]:not([disabled])')];
        el.addEventListener('keydown', (e) => {
            if (e.key === 'Tab') return ui.popover.close();
            const at = rows.indexOf(document.activeElement);
            const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key];
            if (to === undefined) return;
            e.preventDefault();
            rows.at(to % rows.length)?.focus();
        });
        (rows.find((r) => r.ariaChecked === 'true') || rows[0])?.focus({ preventScroll: true });
        return el;
    },

    selected() {
        const s = getSelection();
        const range = s.rangeCount ? s.getRangeAt(0) : null;
        return range && !range.collapsed ? range : null;
    },

    modal: {
        stack: [],
        shut: [],

        push(entry) {
            entry.opener = document.activeElement;
            entry.picked = ui.selected();
            getSelection().removeAllRanges();
            ui.modal.stack.push(entry);
            ui.modal.shield();
            ui.cursor.wait();
        },

        drop(entry, onClose) {
            ui.modal.stack.splice(ui.modal.stack.indexOf(entry), 1);
            ui.modal.shield();
            ui.cursor.wait();
            onClose?.();
            ui.refocus(entry.opener);
            if (entry.picked && !entry.picked.collapsed) {
                getSelection().removeAllRanges();
                getSelection().addRange(entry.picked);
            }
            document.dispatchEvent(new Event('ui-overlay-close'));
        },

        shield() {
            ui.modal.shut.forEach((s) => { s.inert = false; });
            ui.modal.shut = [];
            for (let n = ui.modal.stack.at(-1)?.el; n && n !== document.body; n = n.parentElement) {
                for (const s of n.parentElement.children) if (s !== n && !['toasts', 'layer-root'].includes(s.id) && !s.inert) ui.modal.shut.push(Object.assign(s, { inert: true }));
            }
        },

        open({ title, icon, tone = 'lead', subtitle = '', body = '', footer = '', size = 'md', dismissible = true, onClose }) {
            ui.tooltip.hide();
            const sizes = { sm: 'md:max-w-md', md: 'md:max-w-2xl', lg: 'md:max-w-4xl', xl: 'md:max-w-6xl 3xl:max-w-[100rem]' };
            const root = document.createElement('div');
            root.className = 'fixed inset-0 z-50 flex items-end justify-center bg-scrim backdrop-blur-sm md:items-center md:p-6 [animation:fade-in_.15s_ease-out]';
            root.innerHTML = `
                <section role="dialog" aria-modal="true" class="flex max-h-[92dvh] w-full flex-col rounded-t-3xl bg-panel md:max-h-[86dvh] md:rounded-3xl ${sizes[size]} max-md:[animation:sheet-in_.2s_ease-out] md:[animation:pop-in_.15s_ease-out]">
                    <header class="flex shrink-0 items-center gap-3 px-5 pt-5 pb-3 md:px-6 md:pt-6">
                        ${icon ? `<span class="flex size-10 shrink-0 items-center justify-center rounded-full ${ui.tone.chip(tone)}"><i data-icon="${icon}" class="size-5"></i></span>` : ''}
                        <div class="min-w-0 flex-1"><h2 class="truncate font-display text-lg font-medium text-strong">${ui.esc(title)}</h2>${subtitle ? `<p class="truncate text-sm text-hint">${subtitle}</p>` : ''}</div>
                        ${dismissible ? ui.iconButton('x', { tip: 'Close', attrs: 'data-modal-close' }) : ''}
                    </header>
                    <div data-modal-body data-scroll class="min-h-0 flex-1 overflow-y-auto px-5 pb-4 md:px-6">${body}</div>
                    ${footer ? `<footer data-modal-footer class="flex shrink-0 flex-wrap items-center justify-end gap-2 px-5 py-4 md:px-6">${footer}</footer>` : ''}
                </section>`;
            ui.layer().appendChild(root);
            const entry = {
                el: root.firstElementChild,
                dismissible,
                close() {
                    if (!root.isConnected) return;
                    ui.popover.close();
                    ui.tooltip.hide();
                    root.remove();
                    ui.modal.drop(entry, onClose);
                },
            };
            ui.modal.push(entry);
            root.addEventListener('pointerdown', (e) => {
                if (e.target === root && dismissible) entry.close();
            });
            root.querySelector('[data-modal-close]')?.addEventListener('click', () => entry.close());
            ui.icons(root);
            root.querySelector('[autofocus]')?.focus();
            return entry;
        },
    },

    confirm({ title, message, details = '', size = 'sm', confirmLabel = 'Confirm', danger = false, icon = 'circle-help' }) {
        return new Promise((resolve) => {
            let answered = false;
            const m = ui.modal.open({
                title,
                icon,
                tone: danger ? 'danger' : 'lead',
                size,
                body: `<p class="text-sm leading-relaxed text-body">${message}</p>${details}`,
                footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-confirm="no"' })}${ui.button(confirmLabel, { variant: danger ? 'danger' : 'primary', attrs: 'data-confirm="yes"' })}`,
                onClose: () => { if (!answered) resolve(false); },
            });
            m.el.addEventListener('click', (e) => {
                const b = e.target.closest('[data-confirm]');
                if (!b) return;
                answered = true;
                m.close();
                resolve(b.dataset.confirm === 'yes');
            });
        });
    },

    formError(m, err, fields = {}) {
        if (err.status === 401) return;
        if (!m.el.isConnected) {
            ui.toast(err.message, { kind: 'error' });
            return;
        }
        const input = err.field && m.el.querySelector(`[data-name="${CSS.escape(fields[err.field] || err.field)}"]`);
        if (input) {
            ui.invalid(input, err.message);
            input.focus();
            return;
        }
        const body = m.el.querySelector('[data-modal-body]');
        body.insertAdjacentHTML('afterbegin', `<div data-form-error class="pb-4">${ui.banner({ tone: 'danger', icon: 'circle-alert', body: ui.esc(err.message) })}</div>`);
        ui.icons(body.firstElementChild);
        ui.caret.request();
    },

    async submit(m, send, fields) {
        const go = m.el.querySelector('[type="submit"], [data-submit]');
        const body = m.el.querySelector('[data-modal-body]');
        const at = ui.focused(m.el);
        m.el.querySelector('[data-form-error]')?.remove();
        go.disabled = true;
        body.inert = true;
        ui.cursor.busy(true, m);
        try {
            const result = await send();
            m.close();
            return { ok: true, result };
        } catch (err) {
            go.disabled = false;
            body.inert = false;
            if (document.activeElement === document.body) ui.refocus(at, m.el);
            ui.formError(m, err, fields);
            return { ok: false, error: err };
        } finally {
            ui.cursor.busy(false, m);
        }
    },

    toasts: {
        host: null,
        list: null,
        jobs: null,
        items: [],
        open: false,
        held: new Set(),
        kinds: {
            info: { tile: 'bg-raised text-strong', ring: 'ring-1 ring-line', icon: 'info', timeout: 3500 },
            success: { tile: 'bg-success-soft text-success-text', ring: 'ring-1 ring-success-line', icon: 'circle-check', timeout: 3500 },
            warning: { tile: 'bg-warning-soft text-warning-text', ring: 'ring-1 ring-warning-line', icon: 'triangle-alert', timeout: 5000 },
            error: { tile: 'bg-danger-soft text-danger-text', ring: 'ring-1 ring-danger-line', icon: 'circle-alert', timeout: 6000 },
            fatal: { tile: 'bg-danger-soft text-danger-text', ring: 'ring-2 ring-danger', icon: 'octagon-alert', timeout: 0 },
            action: { tile: 'bg-pending-soft text-pending-text', ring: 'ring-1 ring-pending-line', icon: 'bell-ring', timeout: 0 },
        },

        init() {
            const T = ui.toasts;
            const host = document.createElement('section');
            host.id = 'toasts';
            host.hidden = true;
            host.setAttribute('aria-label', 'Notifications');
            host.className = 'group/toasts pointer-events-none fixed inset-x-3 top-3 z-[80] flex flex-col-reverse [--rise:-1] md:inset-x-auto md:top-auto md:right-5 md:bottom-5 md:w-[28rem] md:flex-col md:[--rise:1] data-[open]:pointer-events-auto';
            host.innerHTML = `
                <div data-toast-jobs class="mt-2 flex md:mt-0 md:mb-2 flex-col gap-2 empty:hidden"></div>
                <header class="mt-2 hidden items-center gap-2 md:mt-0 md:mb-2 group-data-[many]/toasts:group-data-[open]/toasts:flex"><span data-toast-count class="rounded-full bg-control px-3 py-1.5 text-xs font-medium text-body ring-1 ring-line"></span><span class="ml-auto">${ui.button('Clear all', { size: 'sm', attrs: 'data-toast-clear' })}</span></header>
                <div class="relative">
                    <button type="button" data-toast-more class="pointer-events-auto absolute -top-2 -left-2 z-[100] hidden h-5 min-w-5 items-center justify-center rounded-full bg-raised px-1.5 font-mono text-[11px] text-strong tabular-nums ring-2 ring-ground group-data-[many]/toasts:flex group-data-[open]/toasts:hidden! ${ui.cls.focus}"></button>
                    <ol data-toast-list data-scroll class="relative transition-[height] duration-200 group-data-[open]/toasts:pointer-events-auto group-data-[open]/toasts:-m-0.5 group-data-[open]/toasts:flex group-data-[open]/toasts:max-h-[min(70dvh,40rem)] group-data-[open]/toasts:flex-col group-data-[open]/toasts:gap-2 group-data-[open]/toasts:overflow-y-auto group-data-[open]/toasts:p-0.5"></ol>
                </div>`;
            ui.layer().appendChild(host);
            T.host = host;
            T.list = host.querySelector('[data-toast-list]');
            T.jobs = host.querySelector('[data-toast-jobs]');
            new MutationObserver(() => T.show()).observe(T.jobs, { childList: true });
            host.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { T.held.add('hover'); T.setOpen(true); } });
            host.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { T.held.delete('hover'); T.setOpen(false); } });
            host.addEventListener('focusin', () => { T.held.add('focus'); T.setOpen(true); });
            host.addEventListener('focusout', (e) => {
                if (host.contains(e.relatedTarget)) return;
                T.held.delete('focus');
                T.setOpen(false);
            });
            host.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse' && !e.target.closest('button')) T.setOpen(!T.open); });
            host.addEventListener('click', (e) => {
                if (e.target.closest('[data-toast-clear]')) T.clear();
                else if (e.target.closest('[data-toast-more]')) T.setOpen(true);
            });
            document.addEventListener('pointerdown', (e) => { if (T.open && !host.contains(e.target)) T.setOpen(false); }, true);
            document.addEventListener('visibilitychange', () => T.resume());
        },

        add(li) {
            ui.toasts.list[ui.media.mobile() ? 'prepend' : 'append'](li);
        },

        show() {
            const T = ui.toasts;
            T.host.hidden = !T.items.length && !T.jobs.children.length;
        },

        job(card) {
            if (!ui.toasts.host) ui.toasts.init();
            ui.toasts.jobs.prepend(card);
        },

        paused: () => ui.toasts.held.size > 0 || ui.toasts.open || document.hidden,

        resume() {
            ui.toasts.items.forEach((t) => t.wait());
        },

        setOpen(on) {
            const T = ui.toasts;
            on = on && T.items.length > 1;
            if (T.open === on) return;
            T.open = on;
            T.host.toggleAttribute('data-open', on);
            T.layout();
            T.resume();
            if (on) T.list.scrollTop = ui.media.mobile() ? 0 : T.list.scrollHeight;
            if (on && document.activeElement === T.host.querySelector('[data-toast-more]')) T.items[0].li.querySelector('button').focus();
        },

        clear() {
            ui.toasts.dismiss(ui.toasts.items);
        },

        dismiss(entries) {
            const T = ui.toasts;
            const gone = entries.filter((t) => T.items.includes(t));
            if (!gone.length) return;
            const focused = gone.some((t) => t.li.contains(document.activeElement));
            T.items = T.items.filter((t) => !gone.includes(t));
            if (focused) T.items[0]?.li.querySelector('button').focus();
            const heights = T.open ? gone.map((t) => t.li.offsetHeight) : [];
            gone.forEach((t, i) => {
                clearTimeout(t.timer);
                Object.assign(t.li.style, { pointerEvents: 'none' }, T.open ? { height: `${heights[i]}px`, overflow: 'hidden' } : { opacity: '0', transform: 'translateY(calc(var(--rise) * 12px))' });
            });
            if (T.open) {
                T.list.getBoundingClientRect();
                gone.forEach((t) => Object.assign(t.li.style, { height: '0px', opacity: '0', [t.li.nextElementSibling ? 'marginBottom' : 'marginTop']: '-8px' }));
            }
            setTimeout(() => {
                gone.forEach((t) => t.li.remove());
                T.show();
            }, 200);
            if (!T.items.length) T.setOpen(false);
            T.layout();
        },

        layout() {
            const T = ui.toasts;
            const n = T.items.length;
            T.host.toggleAttribute('data-many', n > 1);
            T.host.querySelector('[data-toast-count]').textContent = `${n} notifications`;
            const more = T.host.querySelector('[data-toast-more]');
            more.textContent = `+${n - 1}`;
            more.setAttribute('aria-label', `Show ${n - 1} more`);
            const h = T.items[0]?.li.firstElementChild.offsetHeight || 0;
            T.items.forEach((t, i) => {
                const d = Math.min(i, 2);
                t.li.toggleAttribute('data-behind', !T.open && i > 0);
                Object.assign(t.li.style, T.open ? { position: '', inset: '', transform: '', opacity: '', height: '', zIndex: '' } : {
                    position: 'absolute',
                    inset: 'auto 0 0 0',
                    transform: d ? `translateY(calc(var(--rise) * ${-10 * d}px)) scale(${1 - 0.05 * d})` : '',
                    opacity: i > 2 ? '0' : '1',
                    height: i ? `${h}px` : '',
                    zIndex: String(n - i),
                });
            });
            T.list.style.height = T.open ? '' : `${h}px`;
        },
    },

    toast(message, { kind = 'info', icon, action, timeout } = {}) {
        const T = ui.toasts;
        if (!T.host) T.init();
        const same = T.items.find((t) => t.kind === kind && t.message === message);
        if (same) {
            same.bump();
            return same;
        }
        const k = T.kinds[kind];
        const wait = timeout ?? k.timeout;
        const closable = !wait || kind === 'error';
        const li = document.createElement('li');
        li.className = 'group/t pointer-events-auto origin-bottom md:origin-top transition-[transform,opacity,height,margin] duration-200 ease-out';
        li.innerHTML = `<div class="flex min-h-12 items-center gap-3 overflow-hidden rounded-2xl bg-control p-2 text-sm text-strong ${k.ring} [animation:toast-in_.18s_ease-out]">
            <span class="grid size-8 shrink-0 place-items-center rounded-xl transition-opacity group-data-[behind]/t:opacity-0 ${k.tile}"><i data-icon="${icon || k.icon}" class="size-4"></i></span>
            <span data-tip="${ui.esc(message)}" data-tip-truncate class="line-clamp-2 min-w-0 flex-1 transition-opacity group-data-[behind]/t:opacity-0">${ui.esc(message)}</span>
            <span data-toast-times hidden class="shrink-0 font-mono text-xs text-hint tabular-nums"></span>
            <span class="flex shrink-0 items-center gap-1 transition-opacity group-data-[behind]/t:opacity-0">
                ${action ? `<button type="button" data-toast-action class="h-8 rounded-full px-3 text-xs font-medium text-lead-text transition-colors hover:bg-raised hover:text-strong ${ui.cls.focus}">${ui.esc(action.label)}</button>` : ''}
                <span class="${closable ? '' : 'hidden group-data-[open]/toasts:inline-flex'}">${ui.iconButton('x', { tip: 'Dismiss', size: 'sm', variant: 'inset', attrs: 'data-toast-close' })}</span>
            </span>
        </div>`;
        const entry = {
            kind,
            message,
            li,
            count: 1,
            timer: 0,
            wait() {
                clearTimeout(entry.timer);
                if (wait && !T.paused()) entry.timer = setTimeout(entry.close, wait);
            },
            bump() {
                entry.count += 1;
                const times = li.querySelector('[data-toast-times]');
                times.textContent = `×${entry.count}`;
                times.hidden = false;
                T.items.splice(T.items.indexOf(entry), 1);
                T.items.unshift(entry);
                T.add(li);
                T.layout();
                entry.wait();
            },
            close() {
                T.dismiss([entry]);
            },
        };
        li.querySelector('[data-toast-action]')?.addEventListener('click', () => {
            entry.close();
            action.onClick?.();
        });
        li.querySelector('[data-toast-close]').addEventListener('click', () => entry.close());
        T.items.unshift(entry);
        T.add(li);
        T.show();
        ui.icons(li);
        T.layout();
        entry.wait();
        return entry;
    },

    qr: {
        encode(text) {
            const bytes = [...new TextEncoder().encode(text)];
            const ECC = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
            const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
            const raw = (v) => {
                let n = (16 * v + 128) * v + 64;
                if (v >= 2) {
                    const a = Math.floor(v / 7) + 2;
                    n -= (25 * a - 10) * a - 55;
                    if (v >= 7) n -= 36;
                }
                return n;
            };
            const capacity = (v) => Math.floor(raw(v) / 8) - ECC[v - 1] * BLOCKS[v - 1];
            const ver = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].find((v) => 4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= capacity(v) * 8);
            if (!ver) throw new Error('qr: text too long');
            const size = ver * 4 + 17;
            const ecc = ECC[ver - 1];
            const nb = BLOCKS[ver - 1];
            const total = Math.floor(raw(ver) / 8);
            const cap = capacity(ver);
            const bits = [];
            const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
            put(4, 4);
            put(bytes.length, ver < 10 ? 8 : 16);
            bytes.forEach((b) => put(b, 8));
            put(0, Math.min(4, cap * 8 - bits.length));
            put(0, (8 - (bits.length % 8)) % 8);
            const data = [];
            for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
            for (let pad = 0xec; data.length < cap; pad ^= 0xec ^ 0x11) data.push(pad);

            const mul = (x, y) => {
                let z = 0;
                for (let i = 7; i >= 0; i--) {
                    z = (z << 1) ^ ((z >>> 7) * 0x11d);
                    z ^= ((y >>> i) & 1) * x;
                }
                return z;
            };
            const div = Array(ecc).fill(0);
            div[ecc - 1] = 1;
            for (let i = 0, root = 1; i < ecc; i++, root = mul(root, 2)) {
                for (let j = 0; j < ecc; j++) {
                    div[j] = mul(div[j], root);
                    if (j + 1 < ecc) div[j] ^= div[j + 1];
                }
            }
            const rem = (d) => {
                const r = Array(ecc).fill(0);
                for (const b of d) {
                    const f = b ^ r.shift();
                    r.push(0);
                    div.forEach((c, i) => { r[i] ^= mul(c, f); });
                }
                return r;
            };
            const short = nb - (total % nb);
            const shortLen = Math.floor(total / nb);
            const blocks = [];
            for (let i = 0, k = 0; i < nb; i++) {
                const len = shortLen - ecc + (i < short ? 0 : 1);
                const d = data.slice(k, k + len);
                k += len;
                const e = rem(d);
                if (i < short) d.push(0);
                blocks.push(d.concat(e));
            }
            const words = [];
            for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen - ecc || j >= short) words.push(b[i]); });

            const m = Array.from({ length: size }, () => Array(size).fill(false));
            const fixed = Array.from({ length: size }, () => Array(size).fill(false));
            const set = (x, y, dark) => {
                m[y][x] = dark;
                fixed[y][x] = true;
            };
            const bit = (v, i) => ((v >>> i) & 1) === 1;
            for (let i = 0; i < size; i++) {
                set(6, i, i % 2 === 0);
                set(i, 6, i % 2 === 0);
            }
            for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
                for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
                    const x = cx + dx;
                    const y = cy + dy;
                    const d = Math.max(Math.abs(dx), Math.abs(dy));
                    if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
                }
            }
            if (ver > 1) {
                const n = Math.floor(ver / 7) + 2;
                const step = Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
                const pos = [6];
                for (let p = size - 7; pos.length < n; p -= step) pos.splice(1, 0, p);
                pos.forEach((x, i) => pos.forEach((y, j) => {
                    if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) return;
                    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
                }));
            }
            const fmt = 0x5412;
            for (let i = 0; i <= 5; i++) set(8, i, bit(fmt, i));
            set(8, 7, bit(fmt, 6));
            set(8, 8, bit(fmt, 7));
            set(7, 8, bit(fmt, 8));
            for (let i = 9; i < 15; i++) set(14 - i, 8, bit(fmt, i));
            for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(fmt, i));
            for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(fmt, i));
            set(8, size - 8, true);
            if (ver >= 7) {
                let r = ver;
                for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
                const v = (ver << 12) | r;
                for (let i = 0; i < 18; i++) {
                    const a = size - 11 + (i % 3);
                    const b = Math.floor(i / 3);
                    set(a, b, bit(v, i));
                    set(b, a, bit(v, i));
                }
            }
            let i = 0;
            for (let right = size - 1; right >= 1; right -= 2) {
                if (right === 6) right = 5;
                for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
                    const x = right - j;
                    const y = ((right + 1) & 2) === 0 ? size - 1 - v : v;
                    if (fixed[y][x]) continue;
                    const dark = i < words.length * 8 && bit(words[i >>> 3], 7 - (i & 7));
                    i++;
                    m[y][x] = dark !== ((x + y) % 2 === 0);
                }
            }
            return m;
        },

        render(host, text) {
            const m = ui.qr.encode(text);
            const n = m.length;
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            const node = (tag, attrs) => {
                const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
                for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
                svg.appendChild(el);
                return el;
            };
            svg.setAttribute('viewBox', `-4 -4 ${n + 8} ${n + 8}`);
            svg.setAttribute('role', 'img');
            svg.setAttribute('aria-label', 'QR code');
            svg.setAttribute('fill', 'currentColor');
            svg.style.display = 'block';
            svg.style.width = '100%';
            svg.style.height = '100%';
            const eyes = [[0, 0], [n - 7, 0], [0, n - 7]];
            const inEye = (x, y) => eyes.some(([ex, ey]) => x >= ex && x < ex + 7 && y >= ey && y < ey + 7);
            let d = '';
            for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m[y][x] && !inEye(x, y)) d += `M${x + 0.36} ${y + 0.06}h.28a.3.3 0 0 1 .3.3v.28a.3.3 0 0 1-.3.3h-.28a.3.3 0 0 1-.3-.3v-.28a.3.3 0 0 1 .3-.3z`;
            node('path', { d });
            for (const [x, y] of eyes) {
                node('rect', { x: x + 0.5, y: y + 0.5, width: 6, height: 6, rx: 1.6, fill: 'none', stroke: 'currentColor', 'stroke-width': 1 });
                node('rect', { x: x + 2, y: y + 2, width: 3, height: 3, rx: 0.9 });
            }
            host.replaceChildren(svg);
        },
    },

    empty({ icon, title, hint = '', action = '', fill = true }) {
        return `<div class="flex ${fill ? 'h-full' : ''} min-h-40 flex-col items-center justify-center gap-3 p-6 text-center">
            <span class="flex size-12 items-center justify-center rounded-full bg-control text-hint"><i data-icon="${icon}" class="size-5"></i></span>
            <p class="font-display text-[16px] text-strong">${ui.esc(title)}</p>
            ${hint ? `<p class="max-w-sm text-sm text-hint">${hint}</p>` : ''}
            ${action}
        </div>`;
    },

    fuzzy(query, text) {
        const q = query.toLowerCase().replace(/\s+/g, '');
        const t = text.toLowerCase();
        if (!q) return 0;
        const direct = t.indexOf(q);
        if (direct >= 0) return 1000 - direct;
        let score = 0;
        let ti = 0;
        let streak = 0;
        for (const c of q) {
            const found = t.indexOf(c, ti);
            if (found < 0) return -1;
            streak = found === ti ? streak + 1 : 0;
            score += 1 + streak * 2;
            ti = found + 1;
        }
        return score;
    },

    timeAgo(ts) {
        if (ts == null) return 'never';
        const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
        if (s < 60) return 'just now';
        const units = [['d', 86400], ['h', 3600], ['m', 60]];
        for (const [u, n] of units) if (s >= n) return `${Math.floor(s / n)}${u} ago`;
        return 'just now';
    },

    async copy(text, button) {
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            const ta = Object.assign(document.createElement('textarea'), { value: text });
            ta.style.cssText = 'position:fixed;opacity:0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
        }
        if (!button) return;
        button.dataset.tipIdle ??= button.dataset.tip ?? '';
        button.innerHTML = '<i data-icon="check" class="size-4 text-success-text"></i>';
        button.dataset.tip = 'Copied';
        ui.icons(button);
        clearTimeout(button._copied);
        button._copied = setTimeout(() => {
            button.innerHTML = '<i data-icon="copy" class="size-4"></i>';
            button.dataset.tip = button.dataset.tipIdle;
            ui.icons(button);
        }, 1500);
    },

    keyedAt: 0,

    fitBar(bar) {
        if (bar._fit) return;
        bar._fit = true;
        const fit = () => {
            delete bar.dataset.tight;
            const shown = [...bar.children].filter((c) => c.checkVisibility());
            const [a, z] = [shown[0], shown.at(-1)];
            if (shown.length > 1 && z.offsetTop >= a.offsetTop + a.offsetHeight) bar.dataset.tight = '';
        };
        new ResizeObserver(fit).observe(bar.parentElement);
        bar.addEventListener('ui-change', fit);
        document.fonts.ready.then(fit);
    },

    initScrollObserver() {
        document.addEventListener('keydown', (e) => {
            if (e.target === document.body) ui.keyedAt = performance.now();
        }, true);
        const each = (el) => (el.dataset.scroll === 'lane' ? ui.scrollbar(el) : el._scrollbar || ui.scrollSeen.observe(el));
        const attach = (root) => [['[data-scroll]', each], ['[data-bar]', ui.fitBar]].forEach(([sel, fn]) => {
            if (root.matches?.(sel)) fn(root);
            root.querySelectorAll?.(sel).forEach(fn);
        });
        const release = (el) => (typeof el._scrollbar === 'function' ? el._scrollbar() : ui.scrollSeen.unobserve(el));
        const detach = (root) => {
            if (root.matches('[data-scroll]')) release(root);
            root.querySelectorAll('[data-scroll]').forEach(release);
        };
        attach(document.body);
        new MutationObserver((records) => {
            for (const r of records) {
                r.addedNodes.forEach((n) => n.nodeType === 1 && n.isConnected && attach(n));
                r.removedNodes.forEach((n) => n.nodeType === 1 && !n.isConnected && detach(n));
            }
        }).observe(document.body, { childList: true, subtree: true });
    },

    scrollSeen: new IntersectionObserver((entries) => entries.forEach((e) => {
        if (!e.isIntersecting) return;
        ui.scrollSeen.unobserve(e.target);
        ui.scrollbar(e.target);
    })),

    scrollLane: 14,

    anchor(el) {
        if (!/(^|\s)(relative|absolute|fixed|sticky)(\s|$)/.test(el.className)) el.classList.add('relative');
    },

    scrollbar(el) {
        if (el._scrollbar) return;
        el._scrollbar = true;
        const host = el.parentElement;
        ui.anchor(el);
        ui.anchor(host);
        const thumb = (cls) => {
            const t = document.createElement('span');
            t.setAttribute('aria-hidden', 'true');
            t.dataset.thumb = '';
            t.className = `absolute z-20 rounded-full bg-faint opacity-0 transition-[opacity,width,height,background-color] duration-300 hover:bg-hint cursor-default ${cls}`;
            t.style.pointerEvents = 'none';
            host.appendChild(t);
            return t;
        };
        const ty = thumb('w-1.5 hover:w-2');
        const tx = thumb('h-1.5 hover:h-2');
        const grip = el.tagName === 'TEXTAREA' ? host.querySelector('[data-ui="grip"]') : null;
        const cue = el.hasAttribute('data-scroll-cue');
        let hideTimer;
        let dragging = null;
        let lane = -1;
        let tall = false;
        let wide = false;
        let track = [6, 6];
        let trackX = [6, 6];

        const fit = () => {
            const px = (node, prop) => parseFloat(getComputedStyle(node)[prop]) || 0;
            const want = el.dataset.scroll === 'lane' ? Math.max(0, ui.scrollLane - px(el, 'paddingRight')) : 0;
            if (want !== lane) {
                lane = want;
                el.style.borderRight = lane ? `${lane}px solid transparent` : '';
            }
            wide = ['auto', 'scroll'].includes(getComputedStyle(el).overflowX) && el.scrollWidth - el.clientWidth > 1;
            tall = el.scrollHeight - el.clientHeight > 1;
            for (const [prop, scrolls] of [['overscrollBehaviorX', wide], ['overscrollBehaviorY', tall]]) {
                const v = scrolls ? '' : 'auto';
                if (el.style[prop] !== v) el.style[prop] = v;
            }
            const above = el.offsetTop;
            const below = host.clientHeight - el.offsetTop - el.offsetHeight;
            const corner = Math.max(px(el, 'borderBottomRightRadius') / 2, px(host, 'borderBottomRightRadius') / 2 - below);
            track = [
                Math.max(6, px(el, 'borderTopRightRadius') / 2, px(host, 'borderTopRightRadius') / 2 - above),
                Math.max(6, corner, wide ? ui.scrollLane : 0, grip ? el.offsetTop + el.offsetHeight - grip.offsetTop + 4 : 0),
            ];
            trackX = [
                Math.max(6, px(el, 'borderBottomLeftRadius') / 2, px(host, 'borderBottomLeftRadius') / 2 - below),
                Math.max(6, corner, tall ? ui.scrollLane - lane : 0),
            ];
        };

        const place = () => {
            fit();
            ty.style.display = tall ? '' : 'none';
            tx.style.display = wide ? '' : 'none';
            if (tall) {
                const { scrollTop, scrollHeight, clientHeight } = el;
                const room = clientHeight - track[0] - track[1];
                const h = Math.max(28, (clientHeight / scrollHeight) * room);
                ty.style.right = `${host.clientWidth - el.offsetLeft - el.offsetWidth + 4}px`;
                ty.style.height = `${h}px`;
                ty.style.top = `${el.offsetTop + track[0] + (scrollTop / (scrollHeight - clientHeight)) * (room - h)}px`;
            }
            if (wide) {
                const { scrollLeft, scrollWidth, clientWidth } = el;
                const room = clientWidth - trackX[0] - trackX[1];
                const w = Math.max(28, (clientWidth / scrollWidth) * room);
                tx.style.bottom = `${host.clientHeight - el.offsetTop - el.offsetHeight + 4}px`;
                tx.style.width = `${w}px`;
                tx.style.left = `${el.offsetLeft + trackX[0] + (scrollLeft / (scrollWidth - clientWidth)) * (room - w)}px`;
                if (cue) {
                    tx.style.opacity = '1';
                    tx.style.pointerEvents = '';
                }
            }
            return tall || wide;
        };
        const hide = () => {
            if (dragging || ty.matches(':hover') || tx.matches(':hover')) return;
            for (const t of cue && wide ? [ty] : [ty, tx]) {
                t.style.opacity = '0';
                t.style.pointerEvents = 'none';
            }
        };
        const show = () => {
            if (!place()) return;
            for (const t of [ty, tx]) {
                t.style.opacity = '1';
                t.style.pointerEvents = '';
            }
            clearTimeout(hideTimer);
            hideTimer = setTimeout(hide, 900);
        };
        let queued = 0;
        const queue = () => {
            queued ||= requestAnimationFrame(() => {
                queued = 0;
                place();
            });
        };
        let touched = 0;
        const touch = () => { touched = performance.now(); };
        const off = new AbortController();
        const quiet = { passive: true, signal: off.signal };
        el.addEventListener('wheel', touch, quiet);
        el.addEventListener('touchmove', touch, quiet);
        el.addEventListener('touchend', touch, quiet);
        el.addEventListener('keydown', touch, { signal: off.signal });
        el.addEventListener('scroll', () => (dragging || performance.now() - Math.max(touched, ui.keyedAt) < 1000 ? show() : queue()), quiet);
        el.addEventListener('pointerenter', show, { signal: off.signal });
        el.addEventListener('pointermove', (e) => {
            const r = el.getBoundingClientRect();
            if (r.right - e.clientX < 16 || r.bottom - e.clientY < 16) show();
        }, { signal: off.signal });
        const resized = new ResizeObserver(() => place());
        resized.observe(el);
        if (cue) resized.observe(host);
        const mutated = new MutationObserver(queue);
        mutated.observe(el, { childList: true, subtree: true });
        el._scrollbar = () => {
            off.abort();
            resized.disconnect();
            mutated.disconnect();
            cancelAnimationFrame(queued);
            clearTimeout(hideTimer);
            ty.remove();
            tx.remove();
            delete el._scrollbar;
        };

        const drag = (t, vertical) => {
            t.addEventListener('pointerdown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                t.setPointerCapture(e.pointerId);
                dragging = vertical ? { at: e.clientY, from: el.scrollTop } : { at: e.clientX, from: el.scrollLeft };
            });
            t.addEventListener('pointermove', (e) => {
                if (!dragging) return;
                if (vertical) el.scrollTop = dragging.from + ((e.clientY - dragging.at) * (el.scrollHeight - el.clientHeight)) / (el.clientHeight - t.offsetHeight - track[0] - track[1]);
                else el.scrollLeft = dragging.from + ((e.clientX - dragging.at) * (el.scrollWidth - el.clientWidth)) / (el.clientWidth - t.offsetWidth - trackX[0] - trackX[1]);
            });
            t.addEventListener('pointerup', () => {
                dragging = null;
                show();
            });
            t.addEventListener('pointerleave', () => {
                clearTimeout(hideTimer);
                hideTimer = setTimeout(hide, 900);
            });
        };
        drag(ty, true);
        drag(tx, false);
        place();
    },

    sidebar(panel, { key, min = 200, max = 520, initial = 280, side = 'left', collapsed = false }) {
        const load = (k, fallback) => {
            try {
                const v = localStorage.getItem(`claudex.${key}.${k}`);
                return v === null ? fallback : JSON.parse(v);
            } catch {
                return fallback;
            }
        };
        const save = (k, v) => {
            try { localStorage.setItem(`claudex.${key}.${k}`, JSON.stringify(v)); } catch {}
        };
        const state = { width: load('width', initial), collapsed: load('collapsed', collapsed) };
        panel.style.flexShrink = '0';
        ui.anchor(panel);

        const handle = document.createElement('span');
        handle.setAttribute('role', 'separator');
        handle.setAttribute('aria-orientation', 'vertical');
        handle.dataset.tip = 'Drag to resize, double-click to reset';
        handle.className = `group/handle absolute inset-y-0 ${side === 'left' ? '-right-2.5' : '-left-2.5'} z-30 flex w-3 cursor-col-resize touch-none items-center justify-center`;
        handle.innerHTML = '<span class="h-10 w-1 rounded-full bg-raised opacity-0 transition-opacity group-hover/handle:opacity-100 group-active/handle:bg-lead group-active/handle:opacity-100"></span>';
        panel.appendChild(handle);

        let hide = 0;
        const apply = (animate) => {
            clearTimeout(hide);
            if (!state.collapsed && panel.style.display === 'none') {
                panel.style.display = '';
                // Reading offsetWidth lays the panel out at width 0 first, so the expand animates.
                if (animate) panel.offsetWidth;
            }
            panel.style.transition = animate ? 'width .2s ease, opacity .2s ease, margin .2s ease' : 'none';
            panel.style.width = state.collapsed ? '0px' : `${state.width}px`;
            panel.style.margin = state.collapsed ? '0' : '';
            panel.style.opacity = state.collapsed ? '0' : '1';
            panel.style.overflow = state.collapsed ? 'hidden' : '';
            panel.style.pointerEvents = state.collapsed ? 'none' : '';
            panel.inert = state.collapsed;
            panel.dataset.collapsed = String(state.collapsed);
            handle.style.display = state.collapsed ? 'none' : '';
            if (state.collapsed) {
                if (animate) hide = setTimeout(() => { panel.style.display = 'none'; }, 200);
                else panel.style.display = 'none';
            }
        };

        handle.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            handle.setPointerCapture(e.pointerId);
            const startX = e.clientX;
            const startW = state.width;
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            const move = (ev) => {
                const dx = (ev.clientX - startX) * (side === 'left' ? 1 : -1);
                state.width = Math.round(Math.min(max, Math.max(min, startW + dx)));
                apply(false);
            };
            const up = () => {
                handle.removeEventListener('pointermove', move);
                handle.removeEventListener('pointerup', up);
                document.body.style.cursor = '';
                document.body.style.userSelect = '';
                save('width', state.width);
            };
            handle.addEventListener('pointermove', move);
            handle.addEventListener('pointerup', up);
        });
        handle.addEventListener('dblclick', () => {
            state.width = initial;
            save('width', state.width);
            apply(true);
        });

        const ctl = {
            onToggle: null,
            get collapsed() { return state.collapsed; },
            toggle(force) {
                state.collapsed = typeof force === 'boolean' ? force : !state.collapsed;
                save('collapsed', state.collapsed);
                apply(true);
                ctl.onToggle?.(state.collapsed);
            },
        };
        apply(false);
        return ctl;
    },

    media: {
        mobile: () => matchMedia('(max-width: 767px)').matches,
        wide: () => matchMedia('(min-width: 1920px)').matches,
        touch: () => matchMedia('(pointer: coarse)').matches,
    },
};

const TEXT_FIELD = 'input:not([type]), input[type=text], input[type=search], input[type=email], input[type=url], input[type=tel], input[type=password], textarea, [contenteditable="true"], [contenteditable=""]';

Object.assign(ui, {
    cursor: {
        el: null,
        shape: null,
        on: false,
        x: 0,
        y: 0,
        cur: { x: 0, y: 0, w: 10, h: 10, r: 5 },
        goal: { x: 0, y: 0, w: 10, h: 10, r: 5 },
        state: 'dot',
        target: null,
        radius: 0,
        busyCount: 0,
        progressCount: 0,
        held: null,
        selecting: false,
        prose: null,
        hit: { x: NaN, y: NaN },
        lineHeight: 20,
        pressed: false,
        glideUntil: 0,
        glideFor: 180,
        scrolling: 0,
        settleFor: 120,
        movedAt: 0,
        rect: null,
        fontSize: 14,
        last: 0,
        frame: 0,
        masked: false,
        drawn: (() => { try { return localStorage.getItem('claudex.pointer') !== 'native'; } catch { return true; } })(),
        fine: matchMedia('(pointer: fine) and (hover: hover)'),
        calm: matchMedia('(prefers-reduced-motion: reduce)'),
        hiddenCls: ['cursor-none!', '[&_*]:cursor-none!'],
        targets: `[data-cursor], ${TEXT_FIELD}, button, a[href], [data-action], summary, [role="button"], [role="radio"], [role="checkbox"], [role="switch"], [role="option"], [role="menuitem"], [role="tab"], [data-tip]:has(> :disabled), [data-thumb], [data-ui="grip"], [role="separator"]`,

        init() {
            const el = document.createElement('div');
            el.setAttribute('aria-hidden', 'true');
            el.dataset.state = 'dot';
            el.className = 'group pointer-events-none fixed top-0 left-0 z-[100] opacity-0 will-change-transform transition-opacity duration-150 data-[on=true]:opacity-100';
            el.innerHTML = `
                <span data-cross class="absolute top-0 left-0 scale-50 opacity-0 transition duration-200 group-data-[state=crosshair]:scale-100 group-data-[state=crosshair]:opacity-100">
                    <span class="absolute -top-[0.75px] -left-[11px] h-[1.5px] w-[22px] rounded-full bg-strong ring-1 ring-ground"></span>
                    <span class="absolute -top-[11px] -left-[0.75px] h-[22px] w-[1.5px] rounded-full bg-strong ring-1 ring-ground"></span>
                </span>
                <svg viewBox="-12 -12 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round" class="absolute top-0 left-0 size-6 -translate-x-1/2 -translate-y-1/2 scale-50 opacity-0 transition duration-200 group-data-[state=resize-x]:rotate-90 group-data-[state=resize-x]:scale-100 group-data-[state=resize-x]:opacity-100 group-data-[state=resize-y]:scale-100 group-data-[state=resize-y]:opacity-100"><path d="M0 -8.5v17M-4 -4.5l4-4 4 4M-4 4.5l4 4 4-4" class="stroke-ground" stroke-width="4.5"/><path d="M0 -8.5v17M-4 -4.5l4-4 4 4M-4 4.5l4 4 4-4" class="stroke-strong" stroke-width="2"/></svg>
                <span data-shape class="absolute top-0 left-0 block -translate-x-1/2 -translate-y-1/2 bg-strong ring-[1.5px] ring-ground transition-[background-color,border-color,border-width,box-shadow] duration-200 group-data-[state=point]:border-2 group-data-[state=point]:border-strong group-data-[state=point]:bg-line-soft group-data-[state=snap]:bg-line-soft group-data-[state=snap]:ring-faint group-data-[state=snap]:[@media(max-resolution:1dppx)]:ring-1 group-data-[state=grab]:bg-line group-data-[state=grab]:group-data-[pressed=true]:bg-faint group-data-[state=text]:ring-1 group-data-[state=disabled]:border-2 group-data-[state=disabled]:border-hint group-data-[state=disabled]:bg-scrim group-data-[state=busy]:border-2 group-data-[state=busy]:border-line group-data-[state=busy]:bg-scrim"></span>
                <span data-pin class="absolute top-0 left-0 size-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-strong ring-1 ring-ground opacity-0 transition-opacity duration-200 group-data-[state=snap]:opacity-100 group-data-[state=grab]:opacity-100"></span>
                <span class="absolute top-0 left-0 h-[2px] w-[14px] -translate-x-1/2 -translate-y-1/2 -rotate-45 rounded-full bg-hint opacity-0 transition-opacity duration-200 group-data-[state=disabled]:opacity-100"></span>
                <span class="absolute top-0 left-0 size-6 -translate-x-1/2 -translate-y-1/2 opacity-0 transition-opacity duration-200 group-data-[state=busy]:opacity-100"><span class="block size-full group-data-[on=true]:group-data-[state=busy]:animate-spin rounded-full border-2 border-transparent border-t-lead"></span></span>
                <span data-badge class="absolute top-0 left-0"><span class="absolute top-2 left-2 grid size-4 scale-50 place-items-center rounded-full bg-ground opacity-0 ring-1 ring-line transition duration-200 group-data-[badge=progress]:scale-100 group-data-[badge=progress]:opacity-100 group-data-[badge=external]:scale-100 group-data-[badge=external]:opacity-100 group-data-[state=busy]:opacity-0!"><span class="absolute size-2.5 group-data-[on=true]:group-data-[badge=progress]:animate-spin rounded-full border-[1.5px] border-lead-line border-t-lead opacity-0 group-data-[badge=progress]:opacity-100"></span><svg viewBox="0 0 16 16" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="absolute size-2.5 stroke-strong opacity-0 group-data-[badge=external]:opacity-100"><path d="M5 11 11 5M6 5h5v5"/></svg></span></span>`;
            ui.layer().appendChild(el);
            ui.cursor.el = el;
            ui.cursor.shape = el.querySelector('[data-shape]');
            ui.cursor.pin = el.querySelector('[data-pin]');
            ui.cursor.badgeEl = el.querySelector('[data-badge]');

            document.addEventListener('pointermove', (e) => {
                const c = ui.cursor;
                if (e.pointerType !== 'mouse' || !c.drawn || !document.hasFocus() || e.target.matches('iframe')) return c.show(false);
                const moved = e.clientX !== c.x || e.clientY !== c.y;
                if (!moved && c.masked) return;
                c.mask(true);
                c.x = e.clientX;
                c.y = e.clientY;
                if (moved) {
                    c.movedAt = performance.now();
                    c.settle(e.target);
                }
                if (!c.on) {
                    c.resolve(e.target);
                    c.aim();
                    Object.assign(c.cur, c.goal);
                    c.paint();
                }
                c.show(true);
                c.request();
            }, { passive: true });
            document.addEventListener('pointerover', (e) => {
                if (e.pointerType !== 'mouse' || !ui.cursor.drawn) return;
                if (e.target.matches('iframe')) ui.cursor.show(false);
                else ui.cursor.resolve(e.target);
            });
            document.addEventListener('pointerout', (e) => {
                if (!e.relatedTarget) ui.cursor.leave();
            });
            document.addEventListener('pointerdown', (e) => {
                if (e.pointerType !== 'mouse' || !ui.cursor.drawn) return;
                ui.cursor.settle(e.target);
                ui.cursor.pressed = true;
                ui.cursor.el.dataset.pressed = 'true';
                if (ui.cursor.state === 'grab') ui.cursor.held = ui.cursor.target;
                ui.cursor.selecting = ui.cursor.state === 'text';
                ui.cursor.request();
            }, true);
            const release = () => {
                ui.cursor.pressed = false;
                ui.cursor.el.dataset.pressed = 'false';
                ui.cursor.held = null;
                ui.cursor.selecting = false;
                requestAnimationFrame(() => ui.cursor.resolveAt());
            };
            document.addEventListener('pointerup', release, true);
            document.addEventListener('pointercancel', release, true);
            document.addEventListener('scroll', (e) => ui.cursor.scrolled(e.target), { capture: true, passive: true });
            document.addEventListener('animationend', (e) => {
                if (e.target.contains(ui.cursor.target)) ui.cursor.resolveAt();
            }, true);
            document.addEventListener('keydown', (e) => {
                if (!ui.cursor.on) return;
                const typing = e.target.matches?.(TEXT_FIELD);
                if (typing && !e.metaKey && !e.ctrlKey && e.key.length === 1) ui.cursor.show(false);
                else if (e.key === 'Tab' || (!typing && ui.caret.moves.has(e.key))) ui.cursor.show(false);
            }, true);
            document.addEventListener('fullscreenchange', () => ui.layer().appendChild(el));
            window.addEventListener('blur', () => ui.cursor.leave());
            window.addEventListener('resize', () => ui.cursor.resolveAt());
            ui.cursor.fine.addEventListener('change', () => {
                if (!ui.cursor.fine.matches) ui.cursor.leave();
            });
        },

        show(on) {
            const c = ui.cursor;
            on = on && c.fine.matches;
            if (on === c.on) return;
            c.on = on;
            c.el.dataset.on = String(on);
        },

        mask(on) {
            const c = ui.cursor;
            on = on && c.fine.matches;
            if (on === c.masked) return;
            c.masked = on;
            c.hiddenCls.forEach((k) => document.body.classList.toggle(k, on));
        },

        leave() {
            ui.cursor.show(false);
            ui.cursor.mask(false);
        },

        set(drawn) {
            const c = ui.cursor;
            c.drawn = drawn;
            try { localStorage.setItem('claudex.pointer', drawn ? 'drawn' : 'native'); } catch {}
            if (!drawn) c.leave();
            ui.caret.attach(document.activeElement);
        },

        busy(on, dialog) {
            const c = ui.cursor;
            c.busyCount = Math.max(0, c.busyCount + (on ? 1 : -1));
            if (dialog) dialog.busy = on;
            c.wait();
        },

        waiting() {
            const top = ui.modal.stack.at(-1);
            return top ? Boolean(top.busy) : ui.cursor.busyCount > 0;
        },

        wait() {
            document.documentElement.toggleAttribute('data-busy', ui.cursor.waiting());
            ui.cursor.resolveAt();
        },

        progress(on) {
            const c = ui.cursor;
            c.progressCount = Math.max(0, c.progressCount + (on ? 1 : -1));
            c.badge();
        },

        badge() {
            const c = ui.cursor;
            c.el.dataset.badge = c.external ? 'external' : c.progressCount ? 'progress' : '';
        },

        hold(el) {
            const c = ui.cursor;
            c.held = el;
            c.resolve(el);
            c.request();
        },

        resolveAt() {
            const c = ui.cursor;
            if (!c.on) return;
            c.resolve(document.elementFromPoint(c.x, c.y));
            if (c.state === 'snap') c.rect = c.target.getBoundingClientRect();
            c.request();
        },

        scrolled(box) {
            const c = ui.cursor;
            if (!c.on) return;
            if (c.pressed || performance.now() - c.movedAt < c.settleFor) return c.resolveAt();
            if (box !== document) {
                const at = document.elementFromPoint(c.x, c.y);
                if (!(at?.matches('[data-thumb]') ? box.parentElement : box).contains(at)) return;
            }
            if (!c.scrolling && (c.state === 'snap' || c.state === 'grab')) c.enter('dot', null);
            clearTimeout(c.scrolling);
            c.scrolling = setTimeout(() => {
                c.scrolling = 0;
                c.resolveAt();
            }, c.settleFor);
        },

        settle(node) {
            const c = ui.cursor;
            if (!c.scrolling) return;
            clearTimeout(c.scrolling);
            c.scrolling = 0;
            c.resolve(node);
        },

        resolve(node) {
            const c = ui.cursor;
            if (c.selecting || c.scrolling) return;
            let state = 'dot';
            let target = null;
            c.prose = null;
            const el = node?.closest?.(c.targets);
            if (c.waiting()) state = 'busy';
            else if (c.held?.isConnected) {
                state = 'grab';
                target = c.held;
            } else if (el?.matches(':disabled, [aria-disabled="true"], :has(> :disabled)')) state = 'disabled';
            else if (el?.matches('[data-thumb]')) {
                state = 'grab';
                target = el;
            } else if (el?.matches('[data-ui="grip"]')) state = 'resize-y';
            else if (el?.matches('[role="separator"]')) state = el.getAttribute('aria-orientation') === 'horizontal' ? 'resize-y' : 'resize-x';
            else if (el?.dataset.cursor) {
                state = el.dataset.cursor;
                target = el;
            } else if (el?.matches(TEXT_FIELD)) {
                state = el.readOnly ? 'dot' : 'text';
                target = el;
            } else if (el) {
                const r = el.getBoundingClientRect();
                state = r.width <= 240 && r.height <= 64 ? 'snap' : 'point';
                target = el;
            } else if (node?.nodeType === Node.ELEMENT_NODE && c.selectable(node)) {
                const cs = getComputedStyle(node);
                c.prose = node;
                c.lineHeight = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
                target = c.textAt();
                if (target) state = 'text';
            }
            const external = Boolean(el?.matches('a[href]') && (el.target === '_blank' || el.origin !== location.origin));
            if (external !== c.external) {
                c.external = external;
                c.badge();
            }
            c.enter(state, target);
        },

        selectable(node) {
            for (let n = node; n && n !== document.documentElement; n = n.parentElement) {
                const cs = getComputedStyle(n);
                const v = cs.userSelect || cs.webkitUserSelect;
                if (v === 'none') return false;
                if (v === 'text' || v === 'all') return true;
            }
            return true;
        },

        textAt() {
            const c = ui.cursor;
            c.hit = { x: c.x, y: c.y };
            const p = document.caretPositionFromPoint?.(c.x, c.y);
            const r = p ? null : document.caretRangeFromPoint?.(c.x, c.y);
            const node = p ? p.offsetNode : r?.startContainer;
            const at = p ? p.offset : r?.startOffset;
            if (node?.nodeType !== Node.TEXT_NODE || !c.prose.contains(node)) return null;
            const range = document.createRange();
            for (const i of [at - 1, at]) {
                if (i < 0 || i >= node.length) continue;
                range.setStart(node, i);
                range.setEnd(node, i + 1);
                const b = range.getBoundingClientRect();
                if (b.width && c.x >= b.left && c.x <= b.right && Math.abs(c.y - (b.top + b.bottom) / 2) <= c.lineHeight - b.height / 2) return node.parentElement;
            }
            return null;
        },

        enter(state, target) {
            const c = ui.cursor;
            if (state === c.state && target === c.target) return;
            const hug = (s) => s === 'snap' || s === 'grab';
            if (hug(state)) c.radius = parseFloat(getComputedStyle(target).borderTopLeftRadius) || 8;
            if (state === 'snap') c.rect = target.getBoundingClientRect();
            if (state === 'text') c.fontSize = parseFloat(getComputedStyle(target.dataset.cursor === 'text' ? target.querySelector(ui.caret.drawable) ?? target : target).fontSize) || 14;
            if (hug(c.state) && !hug(state)) c.glideUntil = performance.now() + c.glideFor;
            c.state = state;
            c.target = target;
            c.el.dataset.state = state;
            c.request();
        },

        aim() {
            const c = ui.cursor;
            const g = c.goal;
            const k = c.pressed ? 0.8 : 1;
            g.x = c.x;
            g.y = c.y;
            if (c.held && c.target === c.held) {
                const r = c.held.getBoundingClientRect();
                g.x = r.left + r.width / 2;
                g.y = r.top + r.height / 2;
                g.w = r.width + 6;
                g.h = r.height + 6;
                g.r = Math.min(g.h / 2, c.radius + 3);
            } else if ((c.state === 'snap' || c.state === 'grab') && c.target?.isConnected) {
                const snap = c.state === 'snap';
                const r = snap ? c.rect : c.target.getBoundingClientRect();
                const pad = snap ? 4 : 3;
                const press = c.pressed && snap ? 0.96 : 1;
                const pull = snap ? 0.12 : 0;
                const cx = r.left + r.width / 2;
                const cy = r.top + r.height / 2;
                g.x = Math.round(cx + (c.x - cx) * pull);
                g.y = Math.round(cy + (c.y - cy) * pull);
                g.w = 2 * Math.round((r.width / 2 + pad) * press);
                g.h = 2 * Math.round((r.height / 2 + pad) * press);
                g.r = Math.min(g.h / 2, c.radius + pad);
            } else if (c.state === 'text') {
                g.w = 3;
                g.h = Math.round(c.fontSize * 1.4) * (c.pressed ? 0.9 : 1);
                g.r = 1.5;
            } else {
                const d = { point: 20, crosshair: 3, disabled: 22, busy: 24, 'resize-x': 0, 'resize-y': 0 }[c.state] ?? 10;
                g.w = g.h = d * (c.state === 'point' || c.state === 'dot' ? k : 1);
                g.r = g.w / 2;
            }
        },

        request() {
            const c = ui.cursor;
            if (!c.frame) c.frame = requestAnimationFrame((t) => c.tick(t));
        },

        tick(now) {
            const c = ui.cursor;
            c.frame = 0;
            const dt = c.last ? Math.min(64, now - c.last) : 16;
            c.last = now;
            if (c.prose && !c.selecting && !c.scrolling && (c.x !== c.hit.x || c.y !== c.hit.y)) {
                const t = c.textAt();
                c.enter(t ? 'text' : 'dot', t);
            }
            c.aim();
            const ease = (tau) => (tau <= 0 || c.calm.matches ? 1 : 1 - Math.exp(-dt / tau));
            const left = c.glideUntil - now;
            const kp = c.held ? 1 : c.state === 'snap' || c.state === 'grab' ? ease(45) : left > 0 ? ease((45 * left) / c.glideFor) : 1;
            const ks = ease(40);
            const a = c.cur;
            const g = c.goal;
            a.x += (g.x - a.x) * kp;
            a.y += (g.y - a.y) * kp;
            a.w += (g.w - a.w) * ks;
            a.h += (g.h - a.h) * ks;
            a.r += (g.r - a.r) * ks;
            const rest = Math.abs(g.x - a.x) + Math.abs(g.y - a.y) + Math.abs(g.w - a.w) + Math.abs(g.h - a.h) + Math.abs(g.r - a.r);
            if (rest > 0.2 || now < c.glideUntil) c.request();
            else {
                Object.assign(a, g);
                c.last = 0;
            }
            c.paint();
        },

        paint() {
            const c = ui.cursor;
            const a = c.cur;
            c.el.style.transform = `translate3d(${a.x}px, ${a.y}px, 0)`;
            c.shape.style.width = `${a.w}px`;
            c.shape.style.height = `${a.h}px`;
            c.shape.style.borderRadius = `${a.r}px`;
            c.pin.style.transform = `translate(${c.x - a.x}px, ${c.y - a.y}px)`;
            c.badgeEl.style.transform = `translate(${c.x - a.x}px, ${c.y - a.y}px)`;
        },
    },

    caret: {
        el: null,
        mirror: null,
        before: null,
        mark: null,
        after: null,
        prev: null,
        field: null,
        aim: null,
        next: null,
        last: -1,
        jump: false,
        follow: false,
        animating: false,
        frame: 0,
        at: { x: 0, y: 0 },
        watch: null,
        drawable: 'input:not([type]), input[type=text], input[type=password], input[type=search], input[type=email], input[type=url], input[type=tel], textarea:not(.xterm-helper-textarea)',
        moves: new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']),
        modifiers: new Set(['Shift', 'Meta', 'Control', 'Alt', 'AltGraph', 'CapsLock', 'Fn']),
        copied: ['boxSizing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontVariantNumeric', 'fontFeatureSettings', 'fontKerning', 'letterSpacing', 'wordSpacing', 'lineHeight', 'textTransform', 'textIndent', 'textAlign', 'tabSize'],

        init() {
            const k = ui.caret;
            k.el = document.createElement('div');
            k.el.setAttribute('aria-hidden', 'true');
            k.el.className = 'pointer-events-none fixed top-0 left-0 z-[95] w-[2.5px] rounded-full bg-lead opacity-0';
            k.mirror = document.createElement('div');
            k.mirror.setAttribute('aria-hidden', 'true');
            k.mirror.className = 'pointer-events-none invisible fixed top-0 -left-[9999px] overflow-hidden';
            k.before = document.createTextNode('');
            k.mark = document.createElement('span');
            k.mark.textContent = '\u200b';
            k.after = document.createTextNode('');
            k.mirror.append(k.before, k.mark, k.after);
            k.prev = document.createRange();
            ui.layer().append(k.el, k.mirror);

            document.addEventListener('focusin', (e) => k.attach(e.target));
            document.addEventListener('focusout', () => {
                if (document.activeElement !== k.field) k.last = -1;
                k.attach(null);
            });
            document.addEventListener('fullscreenchange', () => ui.layer().append(k.el, k.mirror));
            const q = () => k.request();
            k.watch = new ResizeObserver(q);
            document.addEventListener('selectionchange', q);
            document.addEventListener('input', (e) => {
                if (e.target === k.field) {
                    k.follow = true;
                    k.last = -1;
                    k.next = e.data?.endsWith(' ') ? { x: Infinity } : null;
                }
                k.request();
            }, true);
            document.addEventListener('keydown', (e) => {
                if (k.modifiers.has(e.key)) return;
                k.next = e.target === k.field ? k.heading(e) : null;
                if (e.target === k.field && k.moves.has(e.key)) k.follow = true;
                k.request();
            }, true);
            document.addEventListener('pointerdown', (e) => {
                const f = e.target;
                k.next = f.matches?.(k.drawable) ? { y: e.clientY - f.getBoundingClientRect().top + f.scrollTop } : null;
                if (f === k.field) k.aim = k.next;
            }, true);
            document.addEventListener('pointerup', (e) => {
                if (e.target === k.field) {
                    k.settle();
                    k.next = null;
                }
                k.request();
            }, true);
            document.addEventListener('scroll', (e) => {
                if (e.target === document || e.target.contains(k.field)) k.request();
            }, { capture: true, passive: true });
            const moving = (e) => {
                if (!e.target.contains(k.field)) return;
                k.animating = true;
                k.request();
            };
            document.addEventListener('animationstart', moving, true);
            document.addEventListener('transitionrun', moving, true);
            window.addEventListener('resize', q);
            k.attach(document.activeElement);
        },

        attach(f) {
            const k = ui.caret;
            if (k.field) k.field.style.caretColor = '';
            k.watch.disconnect();
            k.field = ui.cursor.drawn && f?.matches?.(k.drawable) && !f.readOnly && !f.disabled ? f : null;
            if (k.field) {
                k.field.style.caretColor = 'transparent';
                k.jump = true;
                k.animating = true;
                for (let n = k.field.parentElement; n && n !== document.body; n = n.parentElement) k.watch.observe(n);
            }
            k.request();
        },

        request() {
            const k = ui.caret;
            if (!k.field && k.el.style.opacity !== '1') return;
            if (!k.frame) k.frame = requestAnimationFrame(() => {
                k.frame = 0;
                k.place();
            });
        },

        heading(e) {
            const k = ui.caret;
            k.settle();
            if (e.key === 'End' || (e.key === 'ArrowRight' && e.metaKey)) return { x: Infinity };
            if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(e.key)) return null;
            return { x: Number.isFinite(k.aim?.x) ? k.aim.x : k.measure(k.field).x };
        },

        settle() {
            const k = ui.caret;
            const { selectionStart, selectionEnd } = k.field;
            if (selectionStart !== selectionEnd) {
                k.last = -1;
                k.aim = null;
            } else if (selectionEnd !== k.last) {
                k.last = selectionEnd;
                k.aim = k.next;
                k.next = null;
            }
        },

        lineEnd(start, box) {
            const k = ui.caret;
            k.settle();
            const at = k.last;
            if (!k.aim || at < 1 || k.field.value[at - 1] === '\n') return null;
            k.prev.setStart(k.before, at - 1);
            k.prev.setEnd(k.before, at);
            const end = k.prev.getBoundingClientRect();
            if (end.top + end.height / 2 > start.top) return null;
            const right = k.aim.x > (end.right + start.left) / 2 - box.left;
            const above = k.aim.y < (end.bottom + start.top) / 2 - box.top;
            return right || above ? end : null;
        },

        measure(f) {
            const k = ui.caret;
            const cs = getComputedStyle(f);
            const m = k.mirror;
            for (const p of k.copied) m.style[p] = cs[p];
            const area = f.tagName === 'TEXTAREA';
            m.style.width = cs.width;
            m.style.whiteSpace = area ? 'pre-wrap' : 'pre';
            m.style.overflowWrap = area ? 'break-word' : 'normal';
            const text = f.type === 'password' ? '•'.repeat(f.value.length) : f.value;
            const at = f.selectionEnd;
            const next = at < text.length && text[at] !== '\n' ? String.fromCodePoint(text.codePointAt(at)) : '';
            k.before.nodeValue = text.slice(0, at);
            k.mark.textContent = next || '\u200b';
            k.after.nodeValue = text.slice(at + next.length);
            const mr = m.getBoundingClientRect();
            const start = k.mark.getBoundingClientRect();
            const end = area && f === k.field ? k.lineEnd(start, mr) : null;
            const kr = end ?? start;
            const edge = mr.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
            return {
                x: (end ? Math.min(end.right, edge) : start.left) - mr.left - f.scrollLeft,
                y: area ? kr.top - mr.top - f.scrollTop : (f.offsetHeight - kr.height) / 2,
                h: kr.height,
            };
        },

        reveal(f, p) {
            const cs = getComputedStyle(f);
            const line = parseFloat(cs.lineHeight) || p.h;
            const y = p.y - f.clientTop;
            const top = y - (line - p.h) / 2;
            const bottom = y + (line + p.h) / 2 - f.clientHeight;
            const from = f.scrollTop;
            const first = top + from < parseFloat(cs.paddingTop) + line / 2;
            const last = f.scrollHeight - f.clientHeight - from - bottom < parseFloat(cs.paddingBottom) + line / 2;
            if (last) f.scrollTop = f.scrollHeight;
            else if (first) f.scrollTop = 0;
            else if (bottom > 0) f.scrollTop += Math.ceil(bottom);
            else if (top < 0) f.scrollTop += Math.floor(top);
            return { ...p, y: p.y - (f.scrollTop - from) };
        },

        place() {
            const k = ui.caret;
            const f = k.field;
            const follow = k.follow;
            k.follow = false;
            if (!f || !f.isConnected || f.selectionStart !== f.selectionEnd) {
                k.el.style.opacity = '0';
                return;
            }
            const r = f.getBoundingClientRect();
            const moved = r.left !== k.at.x || r.top !== k.at.y;
            k.at = { x: r.left, y: r.top };
            const p = follow && f.tagName === 'TEXTAREA' ? k.reveal(f, k.measure(f)) : k.measure(f);
            const dpr = devicePixelRatio || 1;
            const x = Math.round((r.left + p.x - 1.25) * dpr) / dpr;
            const y = Math.round((r.top + p.y) * dpr) / dpr;
            const hit = document.elementFromPoint(x + 1.25, y + p.h / 2);
            const seen = x >= r.left && x <= r.right - 2 && y >= r.top && y + p.h <= r.bottom + 1 && (hit === f || f.contains(hit));
            const calm = ui.cursor.calm.matches;
            k.el.style.transition = k.jump || moved || calm ? 'none' : 'transform 120ms cubic-bezier(0.25, 1, 0.4, 1), height 120ms cubic-bezier(0.25, 1, 0.4, 1)';
            k.el.style.height = `${p.h}px`;
            k.el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
            k.el.style.opacity = seen ? '1' : '0';
            k.jump = false;
            k.animating &&= document.getAnimations().some((a) => a.playState === 'running' && a.effect?.target?.contains(f) && a.effect.getComputedTiming().endTime !== Infinity);
            if (k.animating) k.request();
        },
    },
});
