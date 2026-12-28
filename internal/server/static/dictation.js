const dictation = (() => {
    const RATE = 16000;
    const CHUNK = 4096;
    const MAX_BYTES = 2 * 60 * 60 * RATE * 2;
    const BARS = 20;
    const PENDING = 1 << 20;

    let view = null;
    let rec = null;
    const landed = new Map();

    const changed = () => document.dispatchEvent(new Event('dictation-change'));
    const seconds = (bytes) => bytes / (RATE * 2);
    const root = () => views.chat.footer();

    const set = (next) => {
        view = next;
        changed();
    };

    const load = async () => {
        try {
            set(await api.dictation());
        } catch {}
    };

    const microphone = async (r) => {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
        r.stream = stream;
        if (rec !== r) return release(r);
        // Without a silent sink, Chromium records nothing when the machine has no working speaker.
        r.context = new AudioContext({ sampleRate: RATE, sinkId: { type: 'none' } });
        await r.context.audioWorklet.addModule('/static/recorder.js');
        if (rec !== r) return release(r);
        r.node = new AudioWorkletNode(r.context, 'recorder', { numberOfOutputs: 0 });
        r.node.port.onmessage = (e) => take(r, e.data);
        r.context.createMediaStreamSource(stream).connect(r.node);
        await r.context.resume();
        if (rec !== r) return release(r);
        stream.getAudioTracks()[0].addEventListener('ended', () => {
            if (rec !== r || r.phase !== 'recording') return;
            ui.toast('The microphone was disconnected. The recording so far is being transcribed.', { kind: 'warning', icon: 'mic' });
            stop();
        });
        r.lock = await navigator.wakeLock?.request('screen').catch(() => null);
    };

    const release = (r) => {
        r.stream?.getTracks().forEach((t) => t.stop());
        r.context?.close().catch(() => {});
        r.lock?.release().catch(() => {});
        r.stream = r.context = r.node = r.lock = null;
    };

    const take = (r, { audio, last }) => {
        if (audio.byteLength) {
            r.chunks.push(audio);
            r.bytes += audio.byteLength;
        }
        if (last) {
            r.whole = true;
            release(r);
        } else {
            const pcm = new Int16Array(audio);
            let sum = 0;
            for (const v of pcm) sum += v * v;
            r.levels.push(Math.min(1, Math.sqrt(sum / pcm.length) / 4000));
            r.levels.shift();
            tick();
            if (r.phase === 'recording' && r.bytes >= MAX_BYTES) {
                ui.toast('A dictation stops at 2 hours. This one is being transcribed.', { kind: 'warning', icon: 'mic' });
                stop();
            }
        }
        pump(r);
    };

    const pump = (r) => {
        const ws = r.ws;
        if (!r.ready || ws?.readyState !== WebSocket.OPEN) return;
        while (r.sent < r.bytes && ws.bufferedAmount < PENDING) {
            const chunk = r.chunks[Math.floor(r.sent / CHUNK)];
            ws.send(chunk);
            r.sent += chunk.byteLength;
        }
        if (r.sent < r.bytes) return setTimeout(() => { if (r.ws === ws) pump(r); }, 50);
        if (r.whole && !r.told) {
            r.told = true;
            ws.send(JSON.stringify({ t: 'stop' }));
        }
    };

    const connect = (r) => {
        const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/projects/${encodeURIComponent(r.project)}/dictate`);
        ws.binaryType = 'arraybuffer';
        r.ws = ws;
        r.ready = r.told = false;
        ws.addEventListener('open', () => ws.send(JSON.stringify({ t: 'start', id: r.id, replies: r.replies })));
        ws.addEventListener('message', (e) => { if (r.ws === ws) hear(r, JSON.parse(e.data)); });
        ws.addEventListener('close', (e) => {
            if (r.ws !== ws) return;
            r.ws = null;
            r.ready = false;
            if (e.code === 4401) app.signedOut();
            if (rec !== r || r.phase === 'failed') return;
            r.lost = true;
            r.wait = Math.min(10000, (r.wait || 500) * 2);
            r.timer = setTimeout(() => connect(r), r.wait);
            changed();
        });
    };

    const hear = (r, m) => {
        if (m.t === 'ready') {
            r.id = m.id;
            r.sent = m.received || 0;
            r.pieces = [];
            r.ready = true;
            r.lost = false;
            r.wait = 0;
            pump(r);
            changed();
        } else if (m.t === 'piece') {
            r.pieces.push(m.piece);
        } else if (m.t === 'refused' || m.state === 'failed') {
            if (seconds(r.bytes) > 5) return broken(r, m.msg);
            cancel();
            ui.toast(m.msg[0].toUpperCase() + m.msg.slice(1), { kind: 'warning', icon: 'mic' });
        } else if (m.state === 'done') {
            finish(r);
        }
    };

    const hangUp = (r) => {
        clearTimeout(r.timer);
        const ws = r.ws;
        r.ws = null;
        if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'close' }));
        ws?.close();
    };

    const broken = (r, message) => {
        hangUp(r);
        release(r);
        r.id = '';
        r.phase = 'failed';
        r.error = message;
        r.whole = true;
        changed();
    };

    const finish = (r) => {
        hangUp(r);
        rec = null;
        const text = r.pieces.map((p) => p.text).join(' ').trim();
        if (!text) {
            changed();
            return ui.toast('No speech was heard', { kind: 'warning', icon: 'mic' });
        }
        landed.set(r.project, { raw: r.pieces.map((p) => p.raw).join(' '), notes: r.pieces.map((p) => p.note).filter(Boolean), parts: r.pieces.length, bytes: r.bytes });
        const seen = views.chat.receive(r.project, text);
        if (!seen) ui.toast(`Dictation added to ${r.project}`, { kind: 'success', action: { label: 'Open', onClick: () => app.go(`#/project/${encodeURIComponent(r.project)}`) } });
        changed();
    };

    const start = async (project) => {
        if (rec) return;
        if (!navigator.mediaDevices) return ui.toast('The microphone works only on HTTPS or localhost.', { kind: 'warning', icon: 'mic' });
        landed.delete(project);
        const r = { project, phase: 'opening', id: '', chunks: [], bytes: 0, sent: 0, pieces: [], levels: Array(BARS).fill(0), replies: views.chat.replies() };
        rec = r;
        changed();
        connect(r);
        try {
            await microphone(r);
        } catch (err) {
            release(r);
            if (rec !== r) return;
            hangUp(r);
            rec = null;
            changed();
            const why = err.name === 'NotAllowedError' ? 'The browser blocked the microphone. Allow it for this site.' : err.name === 'NotFoundError' ? 'No microphone was found.' : `The microphone did not start: ${err.message}`;
            return ui.toast(why, { kind: 'error', icon: 'mic' });
        }
        if (rec !== r || r.phase !== 'opening') return;
        r.phase = 'recording';
        changed();
    };

    const stop = () => {
        const r = rec;
        if (!r || r.phase !== 'recording') return;
        r.phase = 'finishing';
        if (r.node) r.node.port.postMessage('stop');
        changed();
    };

    const cancel = () => {
        const r = rec;
        if (!r) return;
        rec = null;
        hangUp(r);
        release(r);
        changed();
    };

    const discard = async () => {
        const r = rec;
        if (!r) return;
        if (seconds(r.bytes) > 30) {
            const yes = await ui.confirm({ title: 'Discard this dictation?', icon: 'trash-2', danger: true, confirmLabel: 'Discard', message: `${fmt.dur(seconds(r.bytes) * 1000)} of speech is lost.` });
            if (!yes || rec !== r) return;
        }
        cancel();
    };

    const retry = () => {
        const r = rec;
        if (r?.phase !== 'failed') return;
        Object.assign(r, { phase: 'finishing', error: '', lost: false, wait: 0 });
        connect(r);
        changed();
    };

    const toggle = async (project) => {
        if (rec?.phase === 'recording') return stop();
        if (rec) return;
        if (!view?.ready) await load();
        if (view && !view.ready) return app.go('#/settings/dictation');
        start(project);
    };

    const tick = () => {
        const host = root();
        if (!rec || !host || document.visibilityState !== 'visible' || ui.modal.stack.length) return;
        const time = host.querySelector('[data-dictation-time]');
        if (!time) return;
        const text = fmt.dur(seconds(rec.bytes) * 1000);
        if (time.textContent !== text) time.textContent = text;
        host.querySelectorAll('[data-dictation-bar]').forEach((bar, i) => { bar.style.transform = `scaleY(${Math.max(0.12, rec.levels[i])})`; });
    };

    const line = (lead, text, actions) => `<div class="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 py-1 pl-3 text-sm">${lead}${text}<span class="ml-auto flex shrink-0 items-center gap-1.5">${actions}</span></div>`;
    const spinner = () => ui.spinner('size-4 shrink-0 text-mauve');

    const recordingHtml = (name) => {
        const here = rec.project === name;
        const open = here ? '' : ui.button('Open', { size: 'sm', variant: 'ghost', action: 'dictation-open' });
        const drop = here ? ui.button('Cancel', { size: 'sm', variant: 'ghost', action: 'dictation-discard' }) : '';
        const elsewhere = here ? '' : ` <span class="text-overlay1">in ${ui.esc(rec.project)}</span>`;
        if (rec.phase === 'opening') return line(spinner(), '<span class="text-subtext0">Waiting for the microphone</span>', `${open}${drop}`);
        if (rec.phase === 'finishing') return line(spinner(), `<span class="text-subtext0">${rec.lost ? 'Reconnecting' : 'Transcribing'}${elsewhere}</span>`, `${open}${drop}`);
        if (rec.phase === 'failed') {
            return line('<i data-icon="circle-alert" class="size-4 shrink-0 text-red"></i>', `<span class="min-w-0 flex-1 wrap-anywhere text-subtext0">The dictation${elsewhere} was not transcribed: ${ui.esc(rec.error)}</span>`,
                `${ui.button('Discard', { size: 'sm', variant: 'ghost', action: 'dictation-discard' })}${ui.button('Try again', { icon: 'rotate-cw', size: 'sm', action: 'dictation-retry' })}`);
        }
        const bars = rec.levels.map(() => '<span data-dictation-bar class="h-5 w-0.5 rounded-full bg-mauve transition-transform duration-100"></span>').join('');
        const time = `<span class="flex items-center gap-2"><span data-dictation-time class="text-text tabular-nums"></span>${here ? '' : `<span class="text-subtext0">Recording${elsewhere}</span>`}</span>`;
        return line(ui.dot('red', { pulse: true }), `${time}<span aria-hidden="true" class="flex items-center gap-0.5">${bars}</span>${rec.lost ? '<span class="text-xs ink-peach">Reconnecting. Still recording.</span>' : ''}`,
            `${open}${drop}${ui.button('Stop', { icon: 'square', size: 'sm', action: 'dictation-stop' })}`);
    };

    const landedHtml = (name) => {
        const l = landed.get(name);
        const failed = l.notes.length;
        const note = failed ? `<span data-tip="${ui.esc(l.notes[0])}" class="flex min-w-0 items-center gap-1.5 text-xs ink-peach"><i data-icon="triangle-alert" class="size-3.5 shrink-0"></i>${failed === l.parts ? 'Not cleaned up' : `${failed} of ${l.parts} parts not cleaned up`}</span>` : '';
        return line('<i data-icon="check" class="size-4 shrink-0 text-green"></i>', `<span class="text-subtext0">Dictated ${fmt.dur(seconds(l.bytes) * 1000)}</span>${note}`,
            `${ui.button('Raw transcript', { size: 'sm', variant: 'ghost', action: 'dictation-raw' })}${ui.iconButton('x', { tip: 'Dismiss', size: 'sm', action: 'dictation-dismiss' })}`);
    };

    ui.on('dictation-toggle', () => toggle(app.params[0]));
    ui.on('dictation-stop', stop);
    ui.on('dictation-discard', discard);
    ui.on('dictation-retry', retry);
    ui.on('dictation-open', () => rec && app.go(`#/project/${encodeURIComponent(rec.project)}`));
    ui.on('dictation-dismiss', () => {
        landed.delete(app.params[0]);
        changed();
    });
    ui.on('dictation-raw', () => {
        const l = landed.get(app.params[0]);
        if (!l) return;
        const m = ui.modal.open({
            title: 'Raw transcript',
            icon: 'scroll-text',
            body: `${l.notes.length ? `<div class="pb-3">${ui.banner({ tone: 'peach', icon: 'triangle-alert', body: [...new Set(l.notes)].map(ui.esc).join('<br>') })}</div>` : ''}<p class="text-sm leading-relaxed whitespace-pre-wrap text-subtext0 select-text">${ui.esc(l.raw)}</p>`,
            footer: ui.button('Copy', { icon: 'copy', attrs: 'data-copy-raw' }),
        });
        m.el.querySelector('[data-copy-raw]').addEventListener('click', async () => {
            await ui.copy(l.raw);
            m.close();
            ui.toast('Raw transcript copied', { kind: 'success' });
        });
    });

    window.addEventListener('beforeunload', (e) => { if (rec) e.preventDefault(); });
    window.addEventListener('pagehide', () => { if (rec) hangUp(rec); });

    return {
        load,
        set,
        toggle,
        view: () => view,
        enabled: () => Boolean(view?.enabled),
        ready: () => Boolean(view?.enabled && view.ready),
        tick,
        clear(name) {
            if (landed.delete(name)) changed();
        },
        barHtml: (name) => (rec && (rec.project === name || rec.phase !== 'failed') ? recordingHtml(name) : landed.has(name) ? landedHtml(name) : ''),
        micHtml(ok) {
            if (!view?.enabled && !rec) return '';
            const on = rec?.phase === 'recording';
            const tip = on ? 'Stop dictating' : rec ? `Dictation is running in ${rec.project}` : view && !view.ready ? 'Set up dictation' : 'Dictate';
            return ui.iconButton('mic', { tip, variant: on ? 'danger' : 'secondary', size: 'sm', action: 'dictation-toggle', disabled: !on && (!ok || Boolean(rec)) });
        },
    };
})();
