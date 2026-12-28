const api = (() => {
    const enc = encodeURIComponent;
    const project = (name) => `/api/projects/${enc(name)}`;

    const unreachable = () => new Error('claudex is not reachable');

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

        state: () => get('/api/state'),
        repos: () => get('/api/repos'),

        start: (req) => post('/api/sessions', req),
        command: (req) => post('/api/sessions/command', req),
        stop: (name) => post(`${project(name)}/stop`),
        restart: (name) => post(`${project(name)}/restart`),
        setConnectors: (name, connectors, servers) => put(`${project(name)}/connectors`, { connectors, servers }),

        clean: (name) => post(`${project(name)}/clean`),
        presetStatus: (name) => get(`${project(name)}/presets`),
        applyPresets: (name, presets, existing) => put(`${project(name)}/presets`, { presets, existing }),

        history: (name) => get(`${project(name)}/history`),
        shell: (name, command) => post(`${project(name)}/shell`, { command }),
        prompt: (name, text, files = []) => {
            const form = new FormData();
            form.append('text', text);
            for (const f of files) form.append('files', f);
            return post(`${project(name)}/prompt`, form);
        },
        answer: (name, id, payload) => post(`${project(name)}/approvals/${enc(id)}`, payload),
        interrupt: (name) => post(`${project(name)}/interrupt`),
        stopTask: (name, id) => post(`${project(name)}/tasks/${enc(id)}/stop`),
        taskOutput: (name, id) => get(`${project(name)}/tasks/${enc(id)}/output`),
        setModel: (name, model) => put(`${project(name)}/model`, { model }),
        setEffort: (name, effort) => put(`${project(name)}/effort`, { effort }),
        setPermissionMode: (name, mode) => put(`${project(name)}/permission-mode`, { mode }),
        setSchedule: (name, task) => put(`${project(name)}/schedule`, task),
        stopSchedule: (name) => del(`${project(name)}/schedule`),
        setCompaction: (name, compaction) => put(`${project(name)}/compaction`, compaction),
        stopCompaction: (name) => del(`${project(name)}/compaction`),
        sendLater: (name, message) => post(`${project(name)}/later`, message),
        sendLaterNow: (name, id) => post(`${project(name)}/later/${enc(id)}/send`),
        removeLater: (name, id) => del(`${project(name)}/later/${enc(id)}`),
        sendSequence: (name, snippet) => post(`${project(name)}/sequences`, { snippet }),
        resumeSequence: (name, id) => post(`${project(name)}/sequences/${enc(id)}/resume`),
        skipSequence: (name, id) => post(`${project(name)}/sequences/${enc(id)}/skip`),
        removeSequence: (name, id) => del(`${project(name)}/sequences/${enc(id)}`),

        tree: (name, path = '') => get(`${project(name)}/tree${path ? `?path=${enc(path)}` : ''}`),
        git: (name, latest = false) => get(`${project(name)}/git${latest ? '?latest=1' : ''}`),
        file: (name, path) => get(`${project(name)}/file?path=${enc(path)}`),
        rawUrl: (name, path) => `${project(name)}/raw?path=${enc(path)}`,
        createFile: (name, path, content) => post(`${project(name)}/files`, { path, content }),
        upload: (name, folder, files, { overwrite = false, onProgress } = {}) => {
            const form = new FormData();
            form.append('folder', folder || '');
            for (const f of files) form.append('files', f);
            return send(`${project(name)}/upload${overwrite ? '?overwrite=1' : ''}`, form, onProgress);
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
        setDictationRules: (rules) => put('/api/dictation/rules', { rules }),
    };
})();
