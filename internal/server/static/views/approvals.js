views.approvals = ({ current, ansi, append, closeGroup, diff, keepDown, modeLabel, rise, shortPath, well }) => {
    const cardFrame = (id, icon, title, sub, body, footer) => `<li data-approval="${ui.esc(id)}" class="${rise()}"><section data-card class="rounded-3xl bg-pending-faint p-4 transition-colors">
        <header class="mb-3 flex items-start gap-3">${ui.tile(icon, 'pending', 'sm')}<div class="min-w-0 flex-1 pt-1.5"><h3 data-card-title class="text-sm font-medium text-strong wrap-anywhere">${title}</h3>${sub}</div></header>
        <div data-card-body>${body}</div>
        <footer data-decide class="mt-3 flex flex-wrap items-center justify-end gap-2">${footer}</footer>
    </section></li>`;

    const requestMeta = (r) => {
        const rows = [];
        if (r.agent_id) {
            const t = current().tasks.get(r.agent_id);
            rows.push(['bot', t ? `Asked by subagent ${t.description}` : 'Asked by a subagent']);
        }
        if (r.mcp_server) rows.push(['plug', `MCP server ${r.mcp_server.name || r.mcp_server}`]);
        if (r.decision_reason) rows.push(['shield-alert', ansi(r.decision_reason)]);
        if (r.blocked_path) rows.push(['folder-lock', r.blocked_path, true]);
        if (r.expires_at) rows.push(['clock', `Will be denied ${fmt.when(r.expires_at)} if nobody answers`, false, 'data-expires']);
        return rows.length ? `<ul class="mt-3 flex flex-col gap-1.5">${rows.map(([icon, t, mono, attrs = '']) => `<li ${attrs} class="flex items-start gap-2 text-xs text-hint"><i data-icon="${icon}" class="mt-px size-3.5 shrink-0"></i><span class="min-w-0 wrap-anywhere ${mono ? 'font-mono' : ''}">${ui.esc(t)}</span></li>`).join('')}</ul>` : '';
    };

    const requestWell = (tool, input) => {
        const wrapped = (content) => well(content, 'max-h-56 whitespace-pre-wrap wrap-anywhere');
        if (tool === 'Bash') return wrapped(`<span class="text-lead-text">$</span> <span class="text-strong">${ui.esc(input.command)}</span>`);
        if (tool === 'Write') return `<p class="mb-2 truncate px-1 font-mono text-xs text-body">${ui.esc(shortPath(input.file_path))}</p>${diff([{ newStart: 1, lines: String(input.content || '').replace(/\n$/, '').split('\n').map((l) => `+${l}`) }])}`;
        if (tool === 'Edit') return `<p class="mb-2 truncate px-1 font-mono text-xs text-body">${ui.esc(shortPath(input.file_path))}</p>${diff([{ newStart: 1, lines: [...String(input.old_string || '').split('\n').map((l) => `-${l}`), ...String(input.new_string || '').split('\n').map((l) => `+${l}`)] }])}`;
        if (tool === 'WebFetch') return wrapped(`<span class="text-info-text">${ui.esc(input.url)}</span>${input.prompt ? `\n${ui.esc(input.prompt)}` : ''}`);
        if (tool === 'Read') return wrapped(ui.esc(shortPath(input.file_path)));
        return wrapped(ui.esc(JSON.stringify(input, null, 2)));
    };

    const suggestion = (r) => {
        const list = r.permission_suggestions || [];
        if (!list.length || r.suppress_always_allow_rule) return null;
        const s = list[0];
        if (s.type === 'setMode') return { label: s.mode === 'acceptEdits' ? 'Allow, and accept edits this session' : `Allow, and switch to ${modeLabel(s.mode)}` };
        if (s.type === 'addDirectories') return { label: 'Allow, and add the directory', hint: (s.directories || []).join(', ') };
        if (s.type === 'addRules') {
            const rules = s.rules || [];
            const domain = rules.length === 1 && /^domain:/.test(rules[0].ruleContent || '') ? rules[0].ruleContent.slice(7) : '';
            return { label: domain ? `Always allow ${domain}` : 'Always allow', hint: rules.map((x) => (x.ruleContent ? `${x.toolName}(${x.ruleContent})` : x.toolName)).join(', ') };
        }
        return { label: 'Always allow' };
    };

    const approval = (m) => {
        const r = m.request || {};
        if (!m.request_id || current().approvals.has(m.request_id)) return;
        closeGroup();
        let card;
        if (r.subtype === 'elicitation') card = elicitationCard(m);
        else if (r.tool_name === 'AskUserQuestion') card = questionCard(m);
        else if (r.tool_name === 'ExitPlanMode') card = planCard(m);
        else card = actionCard(m);
        current().approvals.set(m.request_id, { el: card, request: m, resolved: false, busy: false });
        if (!current().replaying && current().stick) {
            keepDown();
            if (!r.default_to_no && document.activeElement !== current().input) card.querySelector('[data-focus]')?.focus({ preventScroll: true });
        }
    };

    const actionCard = (m) => {
        const r = m.request;
        const input = r.input || {};
        const title = r.title ? ui.esc(ansi(r.title)) : `Allow ${ui.esc(r.display_name || r.tool_name)}?`;
        const sub = r.description ? `<p class="mt-0.5 text-xs text-hint wrap-anywhere">${ui.esc(ansi(r.description))}</p>` : '';
        const always = suggestion(r);
        const footer = `${ui.button('Deny', { variant: 'ghost', size: 'sm', attrs: 'data-decision="deny"' })}
            ${always ? ui.button(always.label, { size: 'sm', tip: always.hint || '', attrs: 'data-decision="always"' }) : ''}
            ${ui.button('Allow', { icon: 'check', variant: r.default_to_no ? 'secondary' : 'primary', size: 'sm', attrs: 'data-decision="allow" data-focus' })}`;
        const li = append(cardFrame(m.request_id, 'shield-question', title, sub, requestWell(r.tool_name, input) + requestMeta(r), footer));
        li.addEventListener('click', (e) => {
            const b = e.target.closest('[data-decision]');
            if (!b || b.disabled) return;
            const d = b.dataset.decision;
            if (d === 'deny') decide(m.request_id, { behavior: 'deny', message: 'The user denied this in ClaudeX.' });
            else if (d === 'always') decide(m.request_id, { behavior: 'allow', updatedPermissions: r.permission_suggestions });
            else decide(m.request_id, { behavior: 'allow' });
        });
        return li;
    };

    const planCard = (m) => {
        const r = m.request;
        const input = r.input || {};
        const always = suggestion(r);
        const body = `<div data-scroll class="max-h-112 overflow-y-auto rounded-2xl bg-well px-5 py-4"><article class="markdown-body chat-tile"></article></div>
            ${input.planFilePath ? `<p data-tip="${ui.esc(input.planFilePath)}" data-tip-truncate class="mt-2 truncate px-1 font-mono text-xs text-hint">${ui.esc(input.planFilePath)}</p>` : ''}
            <div data-plan-feedback hidden class="mt-3">${ui.textarea({ name: 'plan-feedback', rows: 3, placeholder: 'What should change in the plan?' })}</div>
            ${requestMeta(r)}`;
        const footer = `${ui.button('Keep planning', { variant: 'ghost', size: 'sm', attrs: 'data-plan="keep"' })}
            ${always ? ui.button(always.label.replace(/^Allow/, 'Approve'), { size: 'sm', attrs: 'data-plan="always"' }) : ''}
            ${ui.button('Approve', { icon: 'check', variant: 'primary', size: 'sm', attrs: 'data-plan="approve" data-focus' })}`;
        const li = append(cardFrame(m.request_id, 'list-checks', 'Approve the plan?', '', body, footer));
        md.render(li.querySelector('article'), String(input.plan || ''), { version: m.request_id });
        li.addEventListener('click', (e) => {
            const b = e.target.closest('[data-plan]');
            if (!b || b.disabled) return;
            const box = li.querySelector('[data-plan-feedback]');
            if (b.dataset.plan === 'keep') {
                if (box.hidden) {
                    box.hidden = false;
                    b.querySelector('span').textContent = 'Send feedback';
                    box.querySelector('textarea').focus();
                    return;
                }
                const note = box.querySelector('textarea').value.trim();
                decide(m.request_id, { behavior: 'deny', message: note || 'Keep planning.' });
            } else if (b.dataset.plan === 'always') {
                decide(m.request_id, { behavior: 'allow', updatedInput: input, updatedPermissions: r.permission_suggestions });
            } else {
                decide(m.request_id, { behavior: 'allow', updatedInput: input });
            }
        });
        return li;
    };

    const questionCard = (m) => {
        const qs = m.request.input?.questions || [];
        const li = append(cardFrame(m.request_id, 'message-circle-question', ui.esc(qs[0]?.question || 'Question'), '', '', ''));
        li._q = { step: 0, focus: null, clicked: false, answers: qs.map(() => ({ picked: [], other: '', otherOn: false })) };
        drawQuestion(li, m);
        li.addEventListener('click', (e) => onQuestion(li, m, e));
        li.addEventListener('ui-change', (e) => onPick(li, m, e.detail));
        li.addEventListener('input', (e) => {
            if (!e.target.matches('[data-q-other-text]')) return;
            li._q.answers[li._q.step].other = e.target.value;
            drawQuestionFooter(li, m);
        });
        li.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.target.matches('[data-q-other-text]')) {
                e.preventDefault();
                li.querySelector('[data-q-act="next"], [data-q-act="submit"]')?.click();
            }
        });
        const preview = (e) => {
            const opt = e.target.closest?.('[data-card-body] [role="radio"], [data-card-body] [role="checkbox"]');
            if (!opt || opt.dataset.value === 'other' || li._q.focus === opt.dataset.value) return;
            li._q.focus = opt.dataset.value;
            drawPreview(li, m);
        };
        li.addEventListener('mouseover', preview);
        li.addEventListener('focusin', preview);
        return li;
    };

    const answered = (a) => a.picked.length > 0 || (a.otherOn && a.other.trim() !== '');
    const answerText = (a) => [...a.picked, ...(a.otherOn && a.other.trim() ? [a.other.trim()] : [])].join(', ');

    const checkTile = (o) => ui.checkbox({ name: `q-pick:${o.value}`, label: o.label, hint: o.hint, checked: o.on, card: true, attrs: `data-value="${o.value}"` });

    const drawQuestion = (li, m) => {
        const qs = m.request.input.questions;
        const st = li._q;
        const q = qs[st.step];
        const a = st.answers[st.step];
        const options = (q.options || []).map((o, i) => ({ value: String(i), label: o.label, hint: o.description, on: a.picked.includes(o.label) }));
        const other = { value: 'other', label: 'Other', hint: 'Type your own answer', on: a.otherOn };
        li.querySelector('[data-card-title]').textContent = q.question;
        const choices = q.multiSelect
            ? `<p class="mb-2 px-1 text-xs text-hint">Pick any that apply.</p><div class="grid grid-cols-1 gap-2 sm:grid-cols-2">${[...options, other].map(checkTile).join('')}</div>`
            : ui.choices({ name: 'q-answer', value: [...options, other].find((o) => o.on)?.value, columns: 2, options: [...options, other] });
        li.querySelector('[data-card-body]').innerHTML = `<div data-q-steps class="mb-3 flex flex-wrap gap-1.5 empty:hidden"></div>${choices}<input name="question-other" data-q-other-text hidden class="${ui.cls.input} mt-2" value="${ui.esc(a.other)}" placeholder="Your answer" spellcheck="true" autocomplete="off"><div data-q-preview class="mt-3 empty:hidden"></div>`;
        const radios = [...li.querySelectorAll('[data-card-body] [role="radio"]')];
        if (radios.length && !radios.some((r) => r.tabIndex === 0)) radios[0].tabIndex = 0;
        li.querySelector('[data-card-body] [role="radio"][tabindex="0"], [data-card-body] [role="checkbox"]')?.setAttribute('data-focus', '');
        drawAnswer(li, m);
        ui.icons(li);
    };

    const drawAnswer = (li, m) => {
        const qs = m.request.input.questions;
        const st = li._q;
        const a = st.answers[st.step];
        const steps = li.querySelector('[data-q-steps]');
        steps.innerHTML = qs.length > 1 ? qs.map((x, i) => `<button type="button" data-q-step="${i}" class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${ui.cls.focus} ${i === st.step ? 'bg-lead-soft text-lead-text' : 'bg-control text-body hover:bg-raised'}">${answered(st.answers[i]) ? '<i data-icon="check" class="size-3"></i>' : ''}${ui.esc(x.header || `Question ${i + 1}`)}</button>`).join('') : '';
        ui.icons(steps);
        li.querySelector('[data-q-other-text]').hidden = !a.otherOn;
        drawPreview(li, m);
        drawQuestionFooter(li, m);
    };

    const drawPreview = (li, m) => {
        const q = m.request.input.questions[li._q.step];
        const a = li._q.answers[li._q.step];
        const options = q.options || [];
        const o = li._q.focus === null ? options.find((x) => x.label === a.picked[0]) : options[Number(li._q.focus)];
        const host = li.querySelector('[data-q-preview]');
        if (host) host.innerHTML = o?.preview ? well(ui.esc(o.preview), 'max-h-64') : '';
    };

    const drawQuestionFooter = (li, m) => {
        const qs = m.request.input.questions;
        const st = li._q;
        const last = st.step === qs.length - 1;
        const footer = li.querySelector('[data-decide]');
        footer.innerHTML = `${ui.button('Dismiss', { variant: 'ghost', size: 'sm', attrs: 'data-q-act="dismiss"' })}
            ${st.step > 0 ? ui.button('Back', { variant: 'ghost', size: 'sm', icon: 'chevron-left', attrs: 'data-q-act="back"' }) : ''}
            ${last
                ? ui.button('Submit', { icon: 'check', variant: 'primary', size: 'sm', disabled: !st.answers.every(answered), attrs: 'data-q-act="submit"' })
                : ui.button('Next', { icon: 'chevron-right', size: 'sm', disabled: !answered(st.answers[st.step]), attrs: 'data-q-act="next"' })}`;
        ui.icons(footer);
    };

    const onPick = (li, m, { name, value }) => {
        const a = current().approvals.get(m.request_id);
        if (!a || a.resolved || a.busy) return;
        const qs = m.request.input.questions;
        const st = li._q;
        const options = qs[st.step].options || [];
        const ans = st.answers[st.step];
        const clicked = st.clicked;
        st.clicked = false;
        st.focus = null;
        if (name === 'q-answer') {
            ans.otherOn = value === 'other';
            ans.picked = ans.otherOn ? [] : [options[Number(value)].label];
            if (clicked && !ans.otherOn && st.step < qs.length - 1) {
                st.step += 1;
                return drawQuestion(li, m);
            }
        } else if (name?.startsWith('q-pick:')) {
            const key = name.slice('q-pick:'.length);
            const label = options[Number(key)]?.label;
            if (key === 'other') ans.otherOn = value;
            else ans.picked = value ? [...ans.picked, label] : ans.picked.filter((x) => x !== label);
        } else return;
        drawAnswer(li, m);
        if (clicked && ans.otherOn) li.querySelector('[data-q-other-text]')?.focus();
    };

    const onQuestion = (li, m, e) => {
        const a = current().approvals.get(m.request_id);
        if (!a || a.resolved || a.busy) return;
        const qs = m.request.input.questions;
        const st = li._q;
        st.clicked = Boolean(e.target.closest('[data-card-body] [role="radio"], [data-card-body] [role="checkbox"]'));
        const step = e.target.closest('[data-q-step]');
        const act = e.target.closest('[data-q-act]');
        if (step) st.step = Number(step.dataset.qStep);
        else if (act?.dataset.qAct === 'back') st.step -= 1;
        else if (act?.dataset.qAct === 'next') st.step += 1;
        else if (act?.dataset.qAct === 'dismiss') return decide(m.request_id, { behavior: 'deny', message: 'The user dismissed the question.' });
        else if (act?.dataset.qAct === 'submit') {
            const answers = Object.fromEntries(qs.map((x, i) => [x.question, answerText(st.answers[i])]));
            return decide(m.request_id, { behavior: 'allow', updatedInput: { ...m.request.input, answers } });
        } else return;
        st.focus = null;
        drawQuestion(li, m);
        li.querySelector('[data-q-other-text]:not([hidden])')?.focus();
    };

    const optionsOf = (p) => {
        const titled = p.oneOf || p.anyOf;
        if (Array.isArray(titled)) return titled.map((o) => ({ value: String(o.const), label: o.title || String(o.const) }));
        return Array.isArray(p.enum) ? p.enum.map((v, i) => ({ value: String(v), label: p.enumNames?.[i] || String(v) })) : null;
    };

    const picksOf = (p) => (p.type === 'array' ? optionsOf(p.items || {}) : null);

    const pickError = (p, count, required) => {
        if (!count) return required ? 'Required' : '';
        if (count < p.minItems) return `Pick at least ${p.minItems}`;
        return count > p.maxItems ? `Pick at most ${p.maxItems}` : '';
    };

    const elicitationCard = (m) => {
        const r = m.request;
        const id = m.request_id;
        const name = r.title || r.display_name || r.mcp_server_name || '';
        const title = ui.esc(ansi(name || 'MCP server'));
        const sub = name ? `<p class="mt-0.5 text-xs text-hint">${ui.esc(r.mcp_server_name && r.mcp_server_name !== name ? `MCP server ${r.mcp_server_name}` : 'MCP server')}</p>` : '';
        const show = (footer) => {
            const li = append(cardFrame(id, 'plug', title, sub, body, footer));
            const message = li.querySelector('[data-el-message]');
            if (message) md.render(message, ansi(r.message), { breaks: true, literal: true, untrusted: true }).then(() => current() && keepDown());
            return li;
        };
        let body = r.message ? `<article data-el-message class="markdown-body chat-tile mb-3"><p class="whitespace-pre-wrap">${ui.esc(ansi(r.message))}</p></article>` : '';
        let footer;
        const link = ['http:', 'https:'].includes(URL.parse(r.url || '')?.protocol) ? r.url : '';
        if (r.mode === 'url') {
            if (link) body += `<a href="${ui.esc(link)}" target="_blank" rel="noopener noreferrer" class="block rounded-2xl bg-well px-4 py-3 font-mono text-xs wrap-anywhere text-info-text hover:underline ${ui.cls.focus}">${ui.esc(link)}</a>`;
            else if (r.url) body += `<p class="rounded-2xl bg-well px-4 py-3 font-mono text-xs wrap-anywhere text-body">${ui.esc(r.url)}</p>`;
            footer = `${ui.button('Decline', { variant: 'ghost', size: 'sm', attrs: 'data-el="decline"' })}${link ? ui.button('Open link', { icon: 'external-link', size: 'sm', attrs: 'data-el="open"' }) : ''}${ui.button('Done', { icon: 'check', variant: 'primary', size: 'sm', attrs: 'data-el="accept" data-focus' })}`;
        } else {
            const schema = r.requested_schema || {};
            const props = schema.properties || {};
            const order = r.property_order?.length ? r.property_order : Object.keys(props);
            const required = new Set(schema.required || []);
            const field = (key) => {
                const p = props[key] || {};
                const label = `${p.title || key}${required.has(key) ? ' *' : ''}`;
                const name = `el:${id}:${key}`;
                const options = optionsOf(p);
                const picks = picksOf(p);
                let control;
                if (picks) control = `<div data-name="${ui.esc(name)}" class="grid grid-cols-1 gap-2 sm:grid-cols-2">${picks.map((o) => ui.checkbox({ name: `${name}:${o.value}`, label: o.label, checked: !!p.default?.includes?.(o.value), card: true, attrs: `data-value="${ui.esc(o.value)}"` })).join('')}</div>`;
                else if (options) control = ui.select({ name, value: p.default !== undefined ? String(p.default) : '', placeholder: 'Choose', options });
                else if (p.type === 'boolean') control = `<span class="flex h-10 items-center">${ui.toggle({ name, checked: !!p.default, label })}</span>`;
                else if (p.type === 'number' || p.type === 'integer') control = ui.input({ name, value: p.default ?? '', attrs: 'inputmode="decimal"' });
                else control = ui.input({ name, type: p.format === 'email' ? 'email' : 'text', value: p.default ?? '' });
                const html = ui.field(label, control, { hint: ui.esc(p.description || ''), group: p.type === 'boolean' || !!picks, labelCls: 'text-sm text-strong' });
                return picks ? `<div class="sm:col-span-2">${html}</div>` : html;
            };
            body += `<div class="grid gap-3 sm:grid-cols-2">${order.map(field).join('')}</div>`;
            footer = `${ui.button('Decline', { variant: 'ghost', size: 'sm', attrs: 'data-el="decline"' })}${ui.button('Submit', { icon: 'check', variant: 'primary', size: 'sm', attrs: 'data-el="accept" data-focus' })}`;
            const li = show(footer);
            li.addEventListener('click', (e) => {
                const b = e.target.closest('[data-el]');
                if (!b || b.disabled) return;
                if (b.dataset.el === 'decline') return decide(id, { action: 'decline' });
                const content = {};
                let invalid = null;
                for (const key of order) {
                    const p = props[key] || {};
                    const box = li.querySelector(`[data-name="${CSS.escape(`el:${id}:${key}`)}"]`);
                    if (picksOf(p)) {
                        const picked = [...box.querySelectorAll('[aria-checked="true"]')].map((c) => c.dataset.value);
                        const error = pickError(p, picked.length, required.has(key));
                        ui.invalid(box, error);
                        if (error) invalid ??= box.querySelector('button');
                        else if (picked.length) content[key] = picked;
                        continue;
                    }
                    const raw = ui.value(li, `el:${id}:${key}`);
                    let v = raw;
                    if (p.type === 'number' || p.type === 'integer') v = raw.trim() === '' ? undefined : Number(raw);
                    else if (p.type !== 'boolean' && raw === '') v = undefined;
                    if (Number.isNaN(v)) {
                        invalid ??= box;
                        if (box) ui.invalid(box, 'Enter a number');
                    } else if (v === undefined && required.has(key)) {
                        invalid ??= box;
                        if (box) ui.invalid(box, 'Required');
                    } else if (box) ui.invalid(box);
                    if (v !== undefined) content[key] = v;
                }
                if (invalid) invalid.focus();
                else decide(id, { action: 'accept', content });
            });
            return li;
        }
        const li = show(footer);
        li.addEventListener('click', (e) => {
            const b = e.target.closest('[data-el]');
            if (!b || b.disabled) return;
            if (b.dataset.el === 'open') return window.open(link, '_blank', 'noopener,noreferrer');
            decide(id, { action: b.dataset.el });
        });
        return li;
    };

    const setBusy = (el, on) => el.querySelectorAll('button, input, textarea').forEach((b) => { b.disabled = on; });

    const decide = async (id, payload) => {
        const a = current().approvals.get(id);
        if (!a || a.resolved || a.busy) return;
        a.busy = true;
        setBusy(a.el, true);
        const cur = current();
        try {
            await api.answer(current().name, id, payload);
            if (cur === current()) resolveApproval({ request_id: id, response: payload });
        } catch (err) {
            if (cur !== current()) return;
            a.busy = false;
            if (a.resolved) return;
            setBusy(a.el, false);
            if (/no such pending/i.test(err.message)) return;
            ui.toast(`Answer failed: ${err.message}`, { kind: 'error' });
        }
    };

    const outcome = (r, data) => {
        if (data.cancelled) return ['Withdrawn', 'neutral', 'undo-2'];
        const res = data.response || {};
        if (r.subtype === 'elicitation') return { accept: ['Submitted', 'success', 'check'], decline: ['Declined', 'danger', 'x'] }[res.action] || ['Cancelled', 'neutral', 'x'];
        const allow = res.behavior === 'allow';
        if (r.tool_name === 'AskUserQuestion') return allow ? ['Answered', 'success', 'check'] : ['Dismissed', 'neutral', 'x'];
        if (r.tool_name === 'ExitPlanMode') return allow ? ['Approved', 'success', 'check'] : ['Kept planning', 'neutral', 'pencil'];
        if (data.expired) return ['Denied, no answer', 'neutral', 'clock'];
        if (!allow) return ['Denied', 'danger', 'x'];
        const perms = res.updatedPermissions || [];
        if (perms[0]?.type === 'setMode' && perms[0].mode === 'acceptEdits') return ['Allowed, accepting edits', 'success', 'check'];
        return perms.length ? ['Always allowed', 'success', 'check-check'] : ['Allowed', 'success', 'check'];
    };

    const resolveApproval = (data) => {
        const a = current().approvals.get(data.request_id);
        if (!a || a.resolved) return;
        a.resolved = true;
        const r = a.request.request || {};
        const res = data.response || {};
        if (data.expired || (res.behavior === 'allow' && !['AskUserQuestion', 'ExitPlanMode'].includes(r.tool_name))) a.el.dataset.step = '';
        const card = a.el.querySelector('[data-card]');
        card.classList.replace('bg-pending-faint', 'bg-tile');
        const [label, tone, icon] = outcome(r, data);
        const answers = r.tool_name === 'AskUserQuestion' ? res.updatedInput?.answers : null;
        if (answers) {
            const qs = r.input?.questions || [];
            a.el.querySelector('[data-card-title]').textContent = qs.length > 1 ? `${qs.length} questions` : qs[0]?.question || 'Question';
            a.el.querySelector('[data-card-body]').innerHTML = `<dl class="flex flex-col gap-2">${qs.map((q) => `<div class="flex flex-wrap items-baseline gap-2">${qs.length > 1 ? `<dt>${ui.chip(q.header || q.question)}</dt>` : ''}<dd class="min-w-0 text-sm text-strong wrap-anywhere">${ui.esc(answers[q.question] ?? '')}</dd></div>`).join('')}</dl>`;
        } else if (r.tool_name === 'AskUserQuestion') {
            a.el.querySelector('[data-card-body]').classList.add('opacity-50');
        }
        const note = res.behavior === 'deny' && r.tool_name === 'ExitPlanMode' && res.message ? `<p class="mr-auto min-w-0 text-xs text-hint italic wrap-anywhere">${ui.esc(res.message)}</p>` : '';
        a.el.querySelectorAll('[data-plan-feedback]').forEach((f) => { f.hidden = true; });
        a.el.querySelector('[data-expires]')?.remove();
        setBusy(a.el.querySelector('[data-card-body]'), true);
        const footer = a.el.querySelector('[data-decide]');
        footer.innerHTML = `${note}${ui.chip(label, { tone, icon })}`;
        ui.icons(a.el);
        ui.cursor.resolveAt();
    };

    return { approval, resolveApproval };
};
