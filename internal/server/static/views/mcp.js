views.mcp = (() => {
    const CALLBACK = '/mcp-callback';
    const STATUS = {
        local: ['Runs locally', 'neutral'],
        ready: ['Ready', 'green'],
        signedIn: ['Signed in', 'green'],
        signedOut: ['Signed out', 'peach'],
    };

    let list = null;
    let failed = '';
    let changed = () => {};
    let picking = false;
    const busy = new Set();

    const esc = ui.esc;
    const find = (name) => list?.find((x) => x.name === name);
    const target = (x) => x.url || [x.command, ...(x.args || [])].join(' ');
    const lines = (pairs, sep) => Object.entries(pairs || {}).map(([k, v]) => `${k}${sep}${v}`).join('\n');

    const take = (next) => {
        list = next;
        failed = '';
        changed();
    };

    const load = async () => {
        try {
            const next = await api.mcpServers();
            if (JSON.stringify(next) !== JSON.stringify(list)) take(next);
        } catch (err) {
            if (err.status === 401) return;
            if (list) return ui.toast(`Refreshing the MCP servers failed: ${err.message}`, { kind: 'error' });
            failed = err.message;
            changed();
        }
    };

    const row = (x) => {
        const [label, tone] = STATUS[x.status];
        const pending = busy.has(x.name);
        const attrs = `data-name="${esc(x.name)}"`;
        return `<li class="flex flex-wrap items-center gap-3 rounded-2xl bg-surface0/50 p-3">
            ${ui.tile(x.type === 'stdio' ? 'terminal' : 'globe', 'neutral')}
            <div class="min-w-32 flex-1">
                <h4 data-tip="${esc(x.name)}" data-tip-truncate class="${ui.cls.rowText} text-sm font-medium text-text">${esc(x.name)}</h4>
                <p data-tip="${esc(target(x))}" data-tip-truncate class="truncate font-mono text-xs text-overlay1">${esc(target(x))}</p>
            </div>
            <span class="ml-auto flex shrink-0 items-center gap-2">
                ${ui.status(label, tone)}
                ${x.status === 'signedOut' ? ui.button(pending ? 'Signing in' : 'Sign in', { icon: pending ? 'loader-circle' : 'log-in', spin: pending, disabled: pending, size: 'sm', variant: 'primary', action: 'mcp-sign-in', attrs }) : ''}
                ${ui.iconButton('ellipsis', { tip: 'Actions', size: 'sm', action: 'mcp-menu', disabled: pending, attrs: `${attrs} aria-haspopup="menu" aria-expanded="false"` })}
            </span>
        </li>`;
    };

    const body = () => {
        if (!list && failed) return ui.empty({ icon: 'circle-alert', title: 'Could not load the MCP servers', hint: esc(failed), action: ui.button('Retry', { icon: 'refresh-cw', action: 'mcp-retry' }) });
        if (!list) return `<p class="flex flex-1 items-center justify-center py-10 text-overlay1">${ui.spinner('size-5')}</p>`;
        if (!list.length) return ui.empty({ icon: 'plug', title: 'No MCP servers yet', hint: 'Add one here, then pick it when starting a session or with the Connectors button on a project page.', action: ui.button('Add server', { icon: 'plus', variant: 'primary', action: 'mcp-add' }) });
        return `<ul class="grid gap-3 xl:grid-cols-2">${list.map(row).join('')}</ul>`;
    };

    const actions = () => (list?.length ? ui.button('Add server', { icon: 'plus', size: 'sm', action: 'mcp-add', collapse: true }) : '');

    const parsePairs = (text, sep, field, example) => {
        const out = {};
        for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
            const at = line.indexOf(sep);
            if (at < 1) throw Object.assign(new Error(`Write each line as ${example}`), { field });
            out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
        }
        return out;
    };

    const edit = (server) => {
        let type = server?.type || 'http';
        const m = ui.modal.open({
            title: server ? `Edit ${server.name}` : 'Add an MCP server',
            icon: server ? 'pencil' : 'plus',
            body: `<form id="mcp-form" novalidate class="flex flex-col gap-4 pt-1">
                ${server ? '' : `${ui.segmented({ name: 'type', value: type, full: true, options: [{ value: 'http', label: 'Remote', icon: 'globe' }, { value: 'stdio', label: 'Local command', icon: 'terminal' }] })}
                ${ui.field('Name', ui.input({ name: 'name', placeholder: 'suno', mono: true, attrs: 'autofocus autocapitalize="off"' }))}`}
                <div data-mcp-fields class="flex flex-col gap-4"></div>
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button(server ? 'Save' : 'Add server', { icon: 'check', variant: 'primary', type: 'submit', attrs: 'form="mcp-form"' })}`,
        });
        const form = m.el.querySelector('form');
        const fields = form.querySelector('[data-mcp-fields]');
        const get = (name) => form.querySelector(`[data-name="${name}"]`).value;
        const draw = () => {
            fields.innerHTML = type === 'http'
                ? `${ui.field('Address', ui.input({ name: 'url', value: server?.url || '', placeholder: 'https://api.suno.com/mcp', mono: true, attrs: 'inputmode="url"' }))}
                    ${ui.field('Headers', ui.textarea({ name: 'headers', rows: 2, mono: true, value: lines(server?.headers, ': '), placeholder: 'Authorization: Bearer KEY' }), { hint: 'One per line, for a server that takes an API key. Leave empty for a server you sign in to.' })}
                    ${ui.disclosure('<span class="text-sm text-text">OAuth client</span>', `<div class="flex flex-col gap-4 pt-2">
                        <p class="px-1 text-sm text-subtext0">Only for a server that does not let claudex register itself. Create a client with that service, with <span class="font-mono wrap-anywhere text-text">${esc(location.origin + CALLBACK)}</span> as its redirect address.</p>
                        ${ui.field('Client ID', ui.input({ name: 'clientId', value: server?.clientId || '', mono: true }))}
                        ${ui.field('Client secret', ui.input({ name: 'clientSecret', type: 'password', value: server?.clientSecret || '', mono: true, autocomplete: 'off' }))}
                    </div>`, { open: Boolean(server?.clientId) })}`
                : `${ui.field('Command', ui.input({ name: 'command', value: server?.command || '', placeholder: 'npx', mono: true }))}
                    ${ui.field('Arguments', ui.textarea({ name: 'args', rows: 3, mono: true, value: (server?.args || []).join('\n'), placeholder: '@playwright/mcp@latest' }), { hint: 'One per line' })}
                    ${ui.field('Environment', ui.textarea({ name: 'env', rows: 2, mono: true, value: lines(server?.env, '='), placeholder: 'NAME=value' }), { hint: 'One per line' })}`;
            ui.icons(fields);
            ui.cursor.resolveAt();
        };
        draw();
        const read = () => {
            const base = { name: server?.name || get('name').trim(), type };
            if (type === 'stdio') return { ...base, command: get('command'), args: get('args').split('\n').map((l) => l.trim()).filter(Boolean), env: parsePairs(get('env'), '=', 'env', 'NAME=value') };
            return { ...base, url: get('url'), headers: parsePairs(get('headers'), ':', 'headers', 'Name: value'), clientId: get('clientId'), clientSecret: get('clientSecret') };
        };
        m.el.addEventListener('ui-change', (e) => {
            if (e.detail.name !== 'type') return;
            type = e.detail.value;
            draw();
        });
        m.el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) m.close(); });
        m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const r = await ui.submit(m, async () => {
                const next = read();
                return server ? api.updateMcpServer(server.name, next) : api.addMcpServer(next);
            });
            if (r.ok) take(r.result);
        });
    };

    const paste = (name, url, refused) => {
        const m = ui.modal.open({
            title: `Sign in to ${name}`,
            icon: 'log-in',
            size: 'sm',
            body: `<form id="mcp-paste-form" novalidate class="flex flex-col gap-4 pt-1">
                ${refused ? ui.banner({ tone: 'peach', icon: 'info', body: `${esc(name)} does not accept ${esc(location.origin)} as a return address, so the last step is a paste.` }) : ''}
                <ol class="flex list-decimal flex-col gap-2 pl-5 text-sm leading-relaxed text-subtext0">
                    <li>Open the sign-in page and approve.</li>
                    <li>The browser ends on a page that does not load. Copy its whole address.</li>
                    <li>Paste the address here.</li>
                </ol>
                <span>${ui.button('Open the sign-in page', { icon: 'external-link', attrs: 'data-open' })}</span>
                ${ui.field('Address', ui.input({ name: 'address', placeholder: 'http://127.0.0.1:…/callback?code=…', mono: true }))}
            </form>`,
            footer: `${ui.button('Cancel', { variant: 'ghost', attrs: 'data-close' })}${ui.button('Finish sign-in', { icon: 'check', variant: 'primary', type: 'submit', attrs: 'form="mcp-paste-form"' })}`,
        });
        m.el.addEventListener('click', (e) => {
            if (e.target.closest('[data-close]')) m.close();
            if (e.target.closest('[data-open]')) window.open(url, '_blank', 'noopener');
        });
        m.el.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') ui.invalid(e.target); });
        m.el.querySelector('form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const r = await ui.submit(m, () => api.finishMcpSignIn(m.el.querySelector('[data-name="address"]').value));
            if (!r.ok) return;
            ui.toast(`Signed in to ${r.result.name}`, { kind: 'success' });
            load();
        });
    };

    const signIn = async (name, byPaste = false) => {
        busy.add(name);
        changed();
        try {
            const r = await api.startMcpSignIn(name, byPaste);
            if (r.paste) paste(name, r.url, !byPaste);
            else window.open(r.url, '_blank', 'noopener');
        } catch (err) {
            if (err.status !== 401) ui.toast(`Sign-in to ${name} failed: ${err.message}`, { kind: 'error' });
        }
        busy.delete(name);
        changed();
    };

    const finish = async (address) => {
        try {
            const r = await api.finishMcpSignIn(address);
            ui.toast(`Signed in to ${r.name}`, { kind: 'success' });
        } catch (err) {
            if (err.status === 401) throw err;
            ui.toast(`The MCP sign-in failed: ${err.message}`, { kind: 'error' });
        }
    };

    const signOut = async (name) => {
        const yes = await ui.confirm({ title: `Sign out of ${name}?`, icon: 'log-out', confirmLabel: 'Sign out', message: `Deletes claudex's token for ${esc(name)}. Sessions using it lose access until you sign in again.` });
        if (!yes) return;
        const r = await app.act('Sign out', () => api.mcpSignOut(name), { success: `Signed out of ${name}`, refresh: false });
        if (r.ok) take(r.result);
    };

    const remove = async (name) => {
        const yes = await ui.confirm({ title: `Remove ${name}?`, icon: 'trash-2', danger: true, confirmLabel: 'Remove', message: `Deletes ${esc(name)} and its sign-in from claudex, and takes it out of every project.` });
        if (!yes) return;
        const r = await app.act('Remove', () => api.removeMcpServer(name), { success: `Removed ${name}` });
        if (r.ok) take(r.result);
    };

    const checklist = (chosen) => list.map((x) => ui.checkbox({ name: `mcp:${x.name}`, label: x.name, hint: x.status === 'signedOut' ? 'Signed out. Sign in under Settings > MCP.' : target(x), checked: chosen.has(x.name) })).join('');

    const field = (name, chosen) => ui.field('MCP servers', ui.select({
        name,
        value: picks(chosen),
        multiple: true,
        icon: 'plug',
        placeholder: 'None',
        options: list.map((x) => ({ value: x.name, label: x.name, tag: x.status === 'signedOut' ? 'Signed out' : '' })),
    }));

    const picks = (chosen) => list?.filter((x) => chosen.has(x.name)).map((x) => x.name);

    const toggle = (chosen, { name, value }) => {
        const server = name?.match(/^mcp:(.+)$/)?.[1];
        if (server && value) chosen.add(server);
        else if (server) chosen.delete(server);
    };

    const pick = async (p) => {
        if (picking) return;
        picking = true;
        await load();
        if (!list) {
            picking = false;
            return ui.toast(`Loading the MCP servers failed: ${failed}`, { kind: 'error' });
        }
        const agy = agent.agy(p);
        const chosen = new Set(p.mcpPicked);
        const before = Boolean(p.connectors) && !agy;
        let connectors = before;
        const servers = list.length
            ? checklist(chosen)
            : '<p class="px-3 py-2 text-sm text-overlay1">None yet. Add one under Settings > MCP.</p>';
        const m = ui.modal.open({
            title: agy ? 'MCP servers' : 'Connectors',
            icon: 'cable',
            subtitle: esc(p.name),
            size: 'sm',
            onClose: () => { picking = false; },
            body: `<div class="-mx-3 flex flex-col gap-4">
                ${agy ? '' : ui.switch({ name: 'claude-connectors', label: 'claude.ai connectors', hint: 'The ones set up in your claude.ai account', checked: before })}
                <section class="flex flex-col gap-1">${agy ? '' : `<h3 class="${ui.cls.label} px-3">MCP servers</h3>`}${servers}</section>
                ${p.active ? '<p class="px-3 text-sm text-subtext0">Saving restarts the session with --continue.</p>' : ''}
            </div>`,
            footer: `${ui.button('Manage servers', { icon: 'settings-2', variant: 'ghost', attrs: 'data-manage' })}${ui.button(p.active ? 'Save and restart' : 'Save', { icon: 'check', variant: 'primary', disabled: true, attrs: 'data-submit' })}`,
        });
        const go = m.el.querySelector('[data-submit]');
        const submit = async () => {
            const r = await ui.submit(m, () => api.setConnectors(p.name, connectors, picks(chosen)));
            if (!r.ok) return;
            ui.toast(r.result.restarted ? `Connectors changed, restarted ${p.name} with --continue` : `Connectors saved for ${p.name}`, { kind: 'success' });
            app.refresh();
        };
        m.el.addEventListener('ui-change', (e) => {
            if (e.detail.name === 'claude-connectors') connectors = e.detail.value;
            else toggle(chosen, e.detail);
            go.disabled = connectors === before && chosen.size === p.mcpPicked.length && p.mcpPicked.every((x) => chosen.has(x));
        });
        m.el.addEventListener('click', (e) => {
            if (e.target.closest('[data-manage]')) {
                m.close();
                app.go('#/settings/mcp');
            } else if (e.target.closest('[data-submit]') && !go.disabled) {
                submit();
            }
        });
    };

    window.addEventListener('focus', () => { if (app.current === 'settings') load(); });

    ui.on('mcp-add', () => edit());
    ui.on('mcp-retry', load);
    ui.on('mcp-sign-in', (b) => signIn(b.dataset.name));
    ui.on('mcp-menu', (b) => {
        const { name } = b.dataset;
        const x = find(name);
        ui.menu(b, [
            ...(x.status === 'signedIn' ? [{ icon: 'log-in', label: 'Sign in again', onSelect: () => signIn(name) }] : []),
            ...(['signedIn', 'signedOut'].includes(x.status) ? [{ icon: 'link-2', label: 'Sign in by pasting the address', hint: 'For a service that refuses the return address', onSelect: () => signIn(name, true) }] : []),
            { icon: 'pencil', label: 'Edit', onSelect: () => edit(find(name)) },
            ...(x.status === 'signedIn' ? [{ icon: 'log-out', label: 'Sign out', onSelect: () => signOut(name) }] : []),
            { icon: 'trash-2', label: 'Remove', danger: true, onSelect: () => remove(name) },
        ]);
    });

    return {
        CALLBACK,
        body,
        actions,
        load,
        finish,
        pick,
        field,
        picks,
        count: () => list?.length,
        stamp: () => JSON.stringify([list, failed]),
        failure: () => (list ? '' : failed),
        onChange: (fn) => { changed = fn; },
    };
})();
