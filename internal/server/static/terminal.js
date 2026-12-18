const term = {
    xterm: null,
    ready: null,
    fit: null,
    frame: null,
    ws: null,
    alive: false,
    epoch: 0,
    pending: 0,
    paused: false,
    font: 14,
    altBase: {
        Minus: '-_', Equal: '=+', BracketLeft: '[{', BracketRight: ']}', Backslash: '\\|', Semicolon: ';:', Quote: '\'"', Backquote: '`~', Comma: ',<', Period: '.>', Slash: '/?',
        Digit1: '1!', Digit2: '2@', Digit3: '3#', Digit4: '4$', Digit5: '5%', Digit6: '6^', Digit7: '7&', Digit8: '8*', Digit9: '9(', Digit0: '0)',
    },

    palette() {
        const css = getComputedStyle(document.documentElement);
        const v = (n) => css.getPropertyValue(`--ctp-${n}`).trim();
        const light = ui.theme?.light();
        return {
            background: v('crust'),
            foreground: v('text'),
            cursor: light ? `${v('mauve')}99` : v('mauve'),
            cursorAccent: v('crust'),
            selectionBackground: `${v('mauve')}59`,
            selectionInactiveBackground: `${v('overlay0')}40`,
            scrollbarSliderBackground: `${v('overlay0')}99`,
            scrollbarSliderHoverBackground: v('overlay1'),
            scrollbarSliderActiveBackground: v('overlay1'),
            black: v(light ? 'subtext1' : 'surface1'),
            red: v('red'),
            green: v('green'),
            yellow: v('yellow'),
            blue: v('blue'),
            magenta: v('pink'),
            cyan: v('teal'),
            white: v(light ? 'surface2' : 'subtext0'),
            brightBlack: v(light ? 'subtext0' : 'surface2'),
            brightRed: v('maroon'),
            brightGreen: v('green'),
            brightYellow: v('peach'),
            brightBlue: v('sapphire'),
            brightMagenta: v('mauve'),
            brightCyan: v('sky'),
            brightWhite: v(light ? 'surface1' : 'subtext1'),
        };
    },

    async create() {
        await Promise.all([
            ui.load('/static/css/xterm.css', ...['xterm', 'addon-webgl', 'addon-fit', 'addon-clipboard', 'addon-web-links', 'addon-unicode11'].map((f) => `/static/js/${f}.js`)),
            ...['"JetBrains Mono"', '"Symbols Nerd Font Mono"'].map((f) => document.fonts.load(`${term.font}px ${f}`)),
        ]);
        const frame = document.createElement('section');
        frame.className = 'group/term relative h-full overflow-hidden rounded-3xl bg-crust ring-1 ring-surface0';
        frame.innerHTML = `
            <div class="absolute inset-0 py-3 pr-1.5 pl-4"><div data-term-host data-cursor="text" class="size-full cursor-text text-[14px]"></div></div>
            <div data-term-pill class="absolute top-3 right-3 z-10 flex gap-0.5 rounded-full bg-mantle p-1 ring-1 ring-surface0 transition-opacity duration-300 group-data-quiet/term:opacity-30 md:group-data-docked/term:hidden"><span class="md:hidden">${ui.iconButton('server', { tip: 'Machine', size: 'sm', action: 'term-machine', attrs: 'data-tip-side="left"' })}</span><span data-term-controls></span></div>`;
        term.frame = frame;
        ui.icons(frame.querySelector('[data-term-pill]'));

        const x = new Terminal({
            fontFamily: '"JetBrains Mono", "Symbols Nerd Font Mono", monospace',
            fontSize: term.font,
            lineHeight: 1.2,
            cursorStyle: 'bar',
            cursorWidth: 2,
            cursorBlink: false,
            cursorInactiveStyle: 'bar',
            scrollback: 5000,
            drawBoldTextInBrightColors: false,
            macOptionIsMeta: true,
            macOptionClickForcesSelection: true,
            rescaleOverlappingGlyphs: true,
            allowProposedApi: true,
            minimumContrastRatio: ui.theme?.light() ? 3 : 1,
            theme: term.palette(),
        });
        term.xterm = x;
        term.fit = new FitAddon.FitAddon();
        x.loadAddon(term.fit);
        x.loadAddon(new Unicode11Addon.Unicode11Addon());
        x.unicode.activeVersion = '11';
        x.loadAddon(new WebLinksAddon.WebLinksAddon());
        x.loadAddon(new ClipboardAddon.ClipboardAddon(undefined, {
            readText: () => '',
            writeText: async (_, text) => {
                const focused = x.textarea === document.activeElement;
                await ui.copy(text);
                if (focused) x.focus();
                ui.toast('Copied from the terminal', { kind: 'success', icon: 'clipboard-check' });
            },
        }));
        for (const osc of [10, 11, 12]) x.parser.registerOscHandler(osc, (data) => data !== '?');
        x.parser.registerCsiHandler({ intermediates: ' ', final: 'q' }, (params) => {
            const p = typeof params[0] === 'number' ? params[0] : 0;
            x.options.cursorStyle = p === 0 || p >= 5 ? 'bar' : p <= 2 ? 'block' : 'underline';
            x.options.cursorBlink = false;
            return true;
        });

        x.open(frame.querySelector('[data-term-host]'));
        try {
            const gl = new WebglAddon.WebglAddon();
            gl.onContextLoss(() => gl.dispose());
            x.loadAddon(gl);
        } catch {}
        x.onData((data) => term.send({ t: 'input', data, e: term.epoch }));
        x.onResize(({ cols, rows }) => term.send({ t: 'resize', cols, rows, e: term.epoch }));
        x.attachCustomKeyEventHandler((e) => {
            if (e.type !== 'keydown' || !e.altKey || e.ctrlKey || e.metaKey) return true;
            const letter = /^Key([A-Z])$/.exec(e.code);
            const k = letter ? (e.shiftKey ? letter[1] : letter[1].toLowerCase()) : term.altBase[e.code]?.[e.shiftKey ? 1 : 0];
            if (!k) return true;
            e.preventDefault();
            term.send({ t: 'input', data: `\x1b${k}`, e: term.epoch });
            return false;
        });
        term.bar(frame);
        term.fade(frame);
        new ResizeObserver(() => requestAnimationFrame(() => term.frame.isConnected && term.fit.fit())).observe(frame);
        window.addEventListener('themechange', () => {
            x.options.theme = term.palette();
            x.options.minimumContrastRatio = ui.theme?.light() ? 3 : 1;
        });
    },

    send(msg) {
        if (term.ws?.readyState === WebSocket.OPEN) term.ws.send(JSON.stringify(msg));
    },

    connect() {
        const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/terminal`);
        ws.binaryType = 'arraybuffer';
        term.ws = ws;
        let beat;
        ws.addEventListener('open', () => {
            beat = setInterval(() => term.send({ t: 'hb' }), 30000);
            term.start();
        });
        ws.addEventListener('message', (e) => {
            if (e.data instanceof ArrayBuffer) {
                term.receive(new Uint8Array(e.data));
                return;
            }
            const msg = JSON.parse(e.data);
            if (msg.t === 'started') term.started(msg.epoch);
            else if (msg.t === 'exited') term.ended(msg.epoch);
            else if (msg.t === 'error') term.xterm.write(`\x1b[0m\r\n\x1b[31m[${msg.msg}]\x1b[0m\r\n`);
        });
        ws.addEventListener('close', (e) => {
            clearInterval(beat);
            if (term.ws === ws) {
                term.ws = null;
                if (term.alive) term.ended(term.epoch);
            }
            if (e.code === 4401) app.signedOut();
        });
    },

    receive(data) {
        term.pending += data.length;
        if (!term.paused && term.pending > 1 << 20) {
            term.paused = true;
            term.send({ t: 'pause', e: term.epoch });
        }
        term.xterm.write(data, () => {
            term.pending -= data.length;
            if (term.paused && term.pending < 256 << 10) {
                term.paused = false;
                term.send({ t: 'resume', e: term.epoch });
            }
        });
    },

    start() {
        if (!term.ws) return term.connect();
        if (term.frame.isConnected) term.fit.fit();
        term.send({ t: 'start', cols: term.xterm.cols, rows: term.xterm.rows });
    },

    started(epoch) {
        term.epoch = epoch;
        term.alive = true;
        term.paused = false;
        term.xterm.reset();
        term.xterm.write('\x1b[?25h');
        term.send({ t: 'resize', cols: term.xterm.cols, rows: term.xterm.rows, e: epoch });
        term.controls();
        term.xterm.focus();
    },

    ended(epoch) {
        term.epoch = epoch;
        term.alive = false;
        delete term.frame.dataset.quiet;
        term.xterm.write('\x1b[0m\r\n\x1b[2m[session ended]\x1b[0m\r\n\x1b[?25l');
        term.xterm.scrollToBottom();
        term.controls();
    },

    controls() {
        for (const host of new Set([...term.frame.querySelectorAll('[data-term-controls]'), ...document.querySelectorAll('[data-term-controls]')])) {
            const look = { size: host.dataset.size || 'sm', attrs: `data-tip-side="${host.dataset.tipSide || 'left'}"` };
            host.innerHTML = term.alive
                ? ui.iconButton('square', { tip: 'Stop session', variant: 'danger', action: 'term-stop', ...look })
                : ui.iconButton('play', { tip: 'Start session', variant: 'primary', action: 'term-start', ...look });
            ui.icons(host);
        }
        ui.cursor.resolveAt();
    },

    fade(frame) {
        let timer;
        const pill = frame.querySelector('[data-term-pill]');
        const quiet = () => {
            if ('quiet' in frame.dataset) return;
            clearTimeout(timer);
            if (term.alive && !pill.matches(':hover, :has(:focus-visible)')) frame.dataset.quiet = '';
        };
        const wake = () => {
            delete frame.dataset.quiet;
            clearTimeout(timer);
            timer = setTimeout(quiet, 1500);
        };
        frame.addEventListener('pointermove', wake);
        frame.addEventListener('pointerdown', wake);
        frame.addEventListener('pointerleave', (e) => e.pointerType === 'mouse' && quiet());
        frame.addEventListener('focusin', (e) => pill.contains(e.target) && wake());
        frame.addEventListener('keydown', (e) => pill.contains(e.target) || quiet(), true);
    },

    bar(frame) {
        let timer;
        let held = false;
        let touched = 0;
        const rail = () => frame.querySelector('.xterm-scrollable-element > .scrollbar.vertical');
        const hide = () => {
            if (held || rail()?.matches(':hover')) {
                timer = setTimeout(hide, 900);
                return;
            }
            frame.dataset.bar = 'off';
        };
        const show = () => {
            frame.dataset.bar = 'on';
            clearTimeout(timer);
            timer = setTimeout(hide, 900);
        };
        frame.dataset.bar = 'off';
        frame.addEventListener('pointerenter', show);
        frame.addEventListener('pointermove', (e) => {
            if (frame.getBoundingClientRect().right - e.clientX < 24) show();
        });
        frame.addEventListener('wheel', () => { touched = performance.now(); }, { capture: true, passive: true });
        frame.addEventListener('keydown', (e) => {
            if (e.shiftKey && (e.key === 'PageUp' || e.key === 'PageDown')) touched = performance.now();
        }, true);
        frame.addEventListener('pointerdown', (e) => {
            if (!e.target.closest('.scrollbar')) return;
            held = true;
            show();
        }, true);
        window.addEventListener('pointerup', () => {
            if (!held) return;
            held = false;
            show();
        });
        term.xterm.onScroll(() => {
            if (performance.now() - touched < 1000) show();
        });
    },
};

ui.on('term-stop', () => term.send({ t: 'stop' }));
ui.on('term-start', () => term.start());
