const api = (() => {
    const enc = encodeURIComponent;
    const project = (id) => `/api/projects/${enc(id)}`;

    const unreachable = () => new Error('ClaudeX is not reachable');

    const parse = (status, statusText, text) => {
        let data = null;
        try {
            data = text ? JSON.parse(text) : null;
        } catch {}
        if (status < 200 || status > 299) throw Object.assign(new Error(data?.error || text.trim() || `${status} ${statusText}`), { status, data, field: data?.field });
        return data;
    };

    const checked = (url, status, statusText, text) => {
        if (status === 401 && !url.startsWith('/api/auth/login')) {
            app.signedOut();
            throw Object.assign(new Error('Signed out'), { status });
        }
        return parse(status, statusText, text);
    };

    const request = async (method, url, body, signal) => {
        const init = { method, signal };
        if (body instanceof FormData) init.body = body;
        else if (body !== undefined) {
            init.headers = { 'Content-Type': 'application/json' };
            init.body = JSON.stringify(body);
        }
        let res;
        try {
            res = await fetch(url, init);
        } catch {
            throw unreachable();
        }
        return checked(url, res.status, res.statusText, await res.text());
    };

    const send = (url, form, onProgress) => new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', url);
        xhr.upload.addEventListener('progress', (e) => onProgress?.(e.loaded, e.lengthComputable ? e.total : null));
        xhr.addEventListener('load', () => {
            try {
                resolve(checked(url, xhr.status, xhr.statusText, xhr.responseText));
            } catch (err) {
                reject(err);
            }
        });
        xhr.addEventListener('error', () => reject(unreachable()));
        xhr.send(form);
    });

    const get = (url) => request('GET', url);
    const post = (url, body, signal) => request('POST', url, body, signal);
    const put = (url, body) => request('PUT', url, body);
    const del = (url, body) => request('DELETE', url, body);

    return {
        auth: {
            setupStatus: () => get('/api/auth/setup'),
            setup: (token, username, password) => post('/api/auth/setup', { token, username, password }),
            login: (username, password) => post('/api/auth/login', { username, password }),
            code: (code) => post('/api/auth/login/code', { code }),
            me: () => get('/api/auth/me'),
            logout: () => post('/api/auth/logout'),
            password: (current, password) => post('/api/auth/password', { current, password }),
            mfaBegin: () => post('/api/auth/mfa'),
            mfaEnable: (secret, code) => put('/api/auth/mfa', { secret, code }),
            mfaRemove: (password) => del('/api/auth/mfa', { password }),
            log: () => get('/api/auth/log'),
        },

        state: (branches) => get(`/api/state${branches ? '?branches=1' : ''}`),
        repos: () => get('/api/repos'),
        lookRoot: (path, signal) => post('/api/roots/look', { path }, signal),
        addRoot: (path) => post('/api/roots', { path }),
        removeRoot: (id) => del(`/api/roots/${enc(id)}`),

        start: (req) => post('/api/sessions', req),
        command: (req) => post('/api/sessions/command', req),
        stop: (id) => post(`${project(id)}/stop`),
        opened: (id) => post(`${project(id)}/opened`),
        restart: (id) => post(`${project(id)}/restart`),
        setConnectors: (id, connectors, servers) => put(`${project(id)}/connectors`, { connectors, servers }),

        clean: (id) => post(`${project(id)}/clean`),
        presetStatus: (id) => get(`${project(id)}/presets`),
        applyPresets: (id, presets, existing) => put(`${project(id)}/presets`, { presets, existing }),

        history: (id) => get(`${project(id)}/history`),
        shell: (id, command) => post(`${project(id)}/shell`, { command }),
        prompt: (id, text, files = []) => {
            const form = new FormData();
            form.append('text', text);
            for (const f of files) form.append('files', f);
            return post(`${project(id)}/prompt`, form);
        },
        answer: (id, item, payload) => post(`${project(id)}/approvals/${enc(item)}`, payload),
        interrupt: (id) => post(`${project(id)}/interrupt`),
        stopTask: (id, item) => post(`${project(id)}/tasks/${enc(item)}/stop`),
        taskOutput: (id, item) => get(`${project(id)}/tasks/${enc(item)}/output`),
        setModel: (id, model) => put(`${project(id)}/model`, { model }),
        setEffort: (id, effort) => put(`${project(id)}/effort`, { effort }),
        setPermissionMode: (id, mode) => put(`${project(id)}/permission-mode`, { mode }),
        setSchedule: (id, task) => put(`${project(id)}/schedule`, task),
        stopSchedule: (id) => del(`${project(id)}/schedule`),
        setCompaction: (id, compaction) => put(`${project(id)}/compaction`, compaction),
        stopCompaction: (id) => del(`${project(id)}/compaction`),
        sendLater: (id, message) => post(`${project(id)}/later`, message),
        sendLaterNow: (id, item) => post(`${project(id)}/later/${enc(item)}/send`),
        removeLater: (id, item) => del(`${project(id)}/later/${enc(item)}`),
        sendSequence: (id, snippet) => post(`${project(id)}/sequences`, { snippet }),
        resumeSequence: (id, item) => post(`${project(id)}/sequences/${enc(item)}/resume`),
        skipSequence: (id, item) => post(`${project(id)}/sequences/${enc(item)}/skip`),
        removeSequence: (id, item) => del(`${project(id)}/sequences/${enc(item)}`),

        tree: (id, path = '') => get(`${project(id)}/tree${path ? `?path=${enc(path)}` : ''}`),
        git: (id, latest = false) => get(`${project(id)}/git${latest ? '?latest=1' : ''}`),
        file: (id, path) => get(`${project(id)}/file?path=${enc(path)}`),
        rawUrl: (id, path) => `${project(id)}/raw?path=${enc(path)}`,
        createFile: (id, path, content) => post(`${project(id)}/files`, { path, content }),
        upload: (id, folder, files, { overwrite = false, onProgress } = {}) => {
            const form = new FormData();
            form.append('folder', folder || '');
            for (const f of files) form.append('files', f);
            return send(`${project(id)}/upload${overwrite ? '?overwrite=1' : ''}`, form, onProgress);
        },

        machine: () => get('/api/machine'),
        version: () => get('/api/version'),
        checkUpdate: () => get('/api/update'),
        update: (tag) => post('/api/update', { tag }),
        agyModels: () => get('/api/agy/models'),
        agyApplyDefaults: () => post('/api/agy/apply-defaults'),
        agyClearGlobals: (items) => post('/api/agy/clear-globals', { items }),

        settings: () => get('/api/settings'),
        usage: (refresh) => get(`/api/usage${refresh ? '?refresh=1' : ''}`),
        applyDefaults: (dir) => post('/api/accounts/apply-defaults', { dir }),
        defaults: (agent) => get(`/api/defaults?agent=${enc(agent)}`),
        setDefault: (agent, key, value) => put(`/api/defaults?agent=${enc(agent)}`, { key, value }),
        resetDefault: (agent, key) => del(`/api/defaults?agent=${enc(agent)}&key=${enc(key)}`),
        restoreDefaults: (agent) => post(`/api/defaults/restore?agent=${enc(agent)}`),
        refreshSchema: (agent) => post(`/api/defaults/refresh?agent=${enc(agent)}`),
        adoptKey: (dir, key) => post('/api/accounts/adopt', { dir, key }),
        removeKey: (dir, key) => post('/api/accounts/remove-key', { dir, key }),
        clearGlobals: (dir, items) => post('/api/accounts/clear-globals', { dir, items }),
        lookRemotePreset: (source, signal) => post('/api/presets/remote/look', { source }, signal),
        addRemotePreset: (source) => post('/api/presets/remote', { source }),
        pinRemotePreset: (name, pinned) => post('/api/presets/remote/pin', { name, pinned }),
        updateRemotePreset: (name) => post('/api/presets/remote/update', { name }),
        removeRemotePreset: (name) => post('/api/presets/remote/remove', { name }),
        mcpServers: () => get('/api/mcp/servers'),
        addMcpServer: (server) => post('/api/mcp/servers', server),
        updateMcpServer: (name, server) => put(`/api/mcp/servers/${enc(name)}`, server),
        removeMcpServer: (name) => del(`/api/mcp/servers/${enc(name)}`),
        startMcpSignIn: (name, paste) => post(`/api/mcp/servers/${enc(name)}/sign-in`, { paste }),
        finishMcpSignIn: (address) => post('/api/mcp/sign-in', { address }),
        mcpSignOut: (name) => post(`/api/mcp/servers/${enc(name)}/sign-out`),
        snippets: () => get('/api/snippets'),
        addSnippet: (snippet) => post('/api/snippets', snippet),
        updateSnippet: (id, snippet) => put(`/api/snippets/${enc(id)}`, snippet),
        deleteSnippet: (id) => del(`/api/snippets/${enc(id)}`),
        useSnippet: (id) => post(`/api/snippets/${enc(id)}/use`),
        dictation: () => get('/api/dictation'),
        enableDictation: (enabled) => put('/api/dictation/enabled', { enabled }),
        addSpeechModel: (url) => post('/api/dictation/models', { url }),
        downloadSpeechModel: (id) => post(`/api/dictation/models/${enc(id)}/download`),
        cancelSpeechModel: (id) => del(`/api/dictation/models/${enc(id)}/download`),
        pickSpeechModel: (id) => post(`/api/dictation/models/${enc(id)}/use`),
        removeSpeechModel: (id) => del(`/api/dictation/models/${enc(id)}`),
        saveDictationWord: (word) => post('/api/dictation/words', word),
        removeDictationWord: (word) => del(`/api/dictation/words?word=${enc(word)}`),
        importDictationWords: () => post('/api/dictation/words/import'),
        dictationHistory: () => get('/api/dictation/history'),
    };
})();
