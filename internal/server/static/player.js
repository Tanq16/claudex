const player = {
    rates: [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2],
    root: null,
    el: null,
    video: false,
    seeking: false,
    pointer: 'mouse',
    idleTimer: 0,
    tap: null,
    tapTimer: 0,
    flash: 0,
    flashTimer: 0,

    part: (name) => player.root.querySelector(`[data-player-${name}]`),

    controls(video) {
        const ghost = `inline-flex h-10 min-w-10 shrink-0 items-center justify-center rounded-full transition-colors ${video ? 'text-text hover:bg-surface0/50' : 'text-subtext0 hover:bg-surface0 hover:text-text'} ${ui.cls.focus}`;
        const swap = (state, off, on, cls) => `<i data-icon="${off}" class="${cls} ${state === 'playing' ? 'translate-x-px group-data-playing/player:hidden' : 'group-data-silent/player:hidden'}"></i><i data-icon="${on}" class="hidden ${cls} ${state === 'playing' ? 'group-data-playing/player:block' : 'group-data-silent/player:block'}"></i>`;
        const track = video ? '[--track:color-mix(in_oklab,var(--ctp-text)_22%,transparent)]' : '';
        const time = `min-w-10 shrink-0 text-xs tabular-nums ${video ? 'text-subtext1' : 'text-overlay1'}`;
        return `
            <div class="flex items-center gap-3 px-2">
                <span data-player-time class="${time} text-right">0:00</span>
                ${ui.seek({ attrs: 'name="player-seek" data-player-seek', cls: video ? track : 'in-[.light]:[--fill:color-mix(in_oklab,var(--ctp-mauve)_60%,transparent)]' })}
                <span data-player-duration class="${time}">--:--</span>
            </div>
            <div class="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
                <div class="flex min-w-0 items-center gap-1">
                    <button type="button" data-action="player-mute" data-tip="Mute" aria-label="Mute" class="${ghost}">${swap('silent', 'volume-2', 'volume-x', 'size-[18px]')}</button>
                    <span class="flex w-20 items-center max-md:hidden pointer-coarse:hidden">${ui.seek({ label: 'Volume', attrs: 'name="player-volume" data-player-volume', cls: `[--fill:var(--ctp-text)] ${track}` })}</span>
                </div>
                <button type="button" data-action="player-toggle" aria-label="Play" class="inline-flex size-12 items-center justify-center rounded-full bg-mauve text-crust transition-colors hover:bg-mauve/85 ${video ? '' : 'in-[.light]:bg-mauve/75 in-[.light]:hover:bg-mauve/65'} ${ui.cls.focus}">${swap('playing', 'play', 'pause', 'size-5 fill-current')}</button>
                <div class="flex items-center justify-end"><button type="button" data-action="player-speed" data-tip="Playback speed" aria-label="Playback speed, 1x" aria-haspopup="menu" aria-expanded="false" class="${ghost} px-2 text-sm font-semibold tabular-nums">1x</button></div>
            </div>`;
    },

    view(f) {
        const attrs = `src="${ui.esc(f.url)}" preload="metadata"`;
        const root = `data-player tabindex="0" aria-label="${ui.esc(f.path)}"`;
        const focus = 'outline-none select-none focus-visible:ring-2 focus-visible:ring-mauve/40';
        if (f.kind === 'audio') return `<section ${root} class="group/player flex min-h-0 flex-1 flex-col items-center justify-center gap-8 rounded-b-3xl p-6 ${focus}">
            <audio ${attrs}></audio>
            <span class="grid aspect-square h-[min(14rem,40%)] place-items-center rounded-3xl bg-base"><i data-icon="file-music" class="size-16 text-sapphire"></i></span>
            <div class="flex w-full max-w-xl flex-col gap-4">${player.controls(false)}</div>
        </section>`;
        return `<section ${root} class="dark group/player relative min-h-0 flex-1 overflow-hidden rounded-b-3xl bg-crust text-text [&.idle]:cursor-none ${focus}">
            <div class="absolute inset-0 flex items-center justify-center [container-type:size]">
                <div data-player-frame class="aspect-[var(--ar)] w-[min(100cqw,calc(100cqh*var(--ar)))] [--ar:1.7778]"><video ${attrs} playsinline class="size-full bg-black object-contain"></video></div>
            </div>
            <div data-player-loading hidden class="pointer-events-none absolute inset-0 grid place-items-center">${ui.spinner('size-8')}</div>
            <div data-player-flash class="pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full bg-crust/70 px-4 py-2 text-sm font-semibold tabular-nums opacity-0 backdrop-blur-sm transition-opacity duration-200"></div>
            <div data-player-controls class="absolute inset-x-0 bottom-0 flex flex-col gap-1.5 bg-linear-to-t from-crust/90 via-crust/50 to-transparent px-3 pt-16 pb-3 transition-opacity duration-200 group-[.idle]/player:pointer-events-none group-[.idle]/player:opacity-0 sm:px-4">${player.controls(true)}</div>
        </section>`;
    },

    open(host, f) {
        const last = player.el;
        for (const t of [player.idleTimer, player.tapTimer, player.flashTimer]) clearTimeout(t);
        host.innerHTML = player.view(f);
        const root = player.root = host.querySelector('[data-player]');
        const v = player.el = root.querySelector('video, audio');
        player.video = f.kind === 'video';
        player.seeking = false;
        player.tap = null;
        if (last) Object.assign(v, { volume: last.volume, muted: last.muted });

        ['play', 'pause'].forEach((t) => v.addEventListener(t, () => {
            player.renderState();
            player.wake();
        }));
        ['timeupdate', 'durationchange', 'loadedmetadata'].forEach((t) => v.addEventListener(t, player.renderProgress));
        v.addEventListener('volumechange', player.renderVolume);
        v.addEventListener('ratechange', player.renderSpeed);

        const seek = player.part('seek');
        seek.addEventListener('input', () => {
            player.seeking = true;
            player.renderTime(seek.value);
        });
        seek.addEventListener('change', () => {
            player.seeking = false;
            if (Number(seek.max)) v.currentTime = Number(seek.value);
            player.wake();
        });
        player.part('volume').addEventListener('input', (e) => {
            v.muted = false;
            v.volume = Number(e.target.value);
        });
        root.addEventListener('keydown', player.key);
        if (player.video) player.surface(root, v);
        player.renderVolume();
        return v;
    },

    surface(root, v) {
        const loading = player.part('loading');
        v.addEventListener('loadedmetadata', () => {
            if (v.videoWidth && v.videoHeight) player.part('frame').style.setProperty('--ar', v.videoWidth / v.videoHeight);
        });
        v.addEventListener('waiting', () => { loading.hidden = false; });
        ['playing', 'canplay', 'pause', 'emptied', 'error'].forEach((t) => v.addEventListener(t, () => { loading.hidden = true; }));
        root.addEventListener('focusin', (e) => { if (e.target !== root) player.wake(); });
        root.addEventListener('pointerdown', (e) => {
            player.pointer = e.pointerType;
            if (e.target.closest('[data-player-controls]')) player.wake();
        });
        ['pointermove', 'pointerleave'].forEach((t) => root.addEventListener(t, (e) => { if (e.pointerType === 'mouse') player.wake(); }));
        root.addEventListener('click', (e) => {
            if (e.target.closest('button, [data-seek]')) return;
            if (player.pointer === 'mouse') player.toggle();
            else player.tapAt((e.clientX - root.getBoundingClientRect().left) / root.offsetWidth);
        });
    },

    toggle() {
        if (player.el.paused) player.el.play().catch(() => {});
        else player.el.pause();
    },

    mute() {
        const v = player.el;
        const silent = v.muted || !v.volume;
        if (!v.volume) v.volume = 1;
        v.muted = !silent;
    },

    skip(delta) {
        const v = player.el;
        v.currentTime = Math.max(0, Math.min(v.currentTime + delta, Number.isFinite(v.duration) ? v.duration : Infinity));
        if (!player.video) return;
        const flash = player.part('flash');
        const showing = !flash.classList.contains('opacity-0');
        player.flash = showing && Math.sign(player.flash) === Math.sign(delta) ? player.flash + delta : delta;
        flash.textContent = `${player.flash > 0 ? '+' : '-'}${Math.abs(player.flash)}s`;
        flash.classList.toggle('left-[12%]', delta < 0);
        flash.classList.toggle('right-[12%]', delta > 0);
        flash.classList.remove('opacity-0');
        clearTimeout(player.flashTimer);
        player.flashTimer = setTimeout(() => flash.classList.add('opacity-0'), 700);
    },

    wake() {
        if (!player.video) return;
        player.root.classList.remove('idle');
        clearTimeout(player.idleTimer);
        player.idleTimer = setTimeout(() => {
            const { root, el } = player;
            const controls = player.part('controls');
            const held = controls.querySelector(':focus-visible') || (matchMedia('(hover: hover)').matches && controls.matches(':hover'));
            if (!root.isConnected || el.paused || player.seeking || ui.popover.current || held) return;
            root.classList.add('idle');
            if (root.matches(':hover')) ui.cursor.show(false);
        }, 3000);
    },

    tapAt(at) {
        const side = at < 0.3 ? -1 : at > 0.7 ? 1 : 0;
        const now = performance.now();
        const last = player.tap;
        player.tap = { side, at: now };
        clearTimeout(player.tapTimer);
        if (side && last?.side === side && now - last.at < 300) return player.skip(side * 10);
        const flip = () => {
            if (player.root.classList.contains('idle')) player.wake();
            else player.root.classList.add('idle');
        };
        if (side) player.tapTimer = setTimeout(flip, 300);
        else flip();
    },

    key(e) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === ' ' && e.target.closest('button')) return;
        if (e.key.startsWith('Arrow') && e.target.matches('[data-player-volume]')) return;
        const step = e.shiftKey ? 30 : 10;
        const action = {
            ' ': player.toggle,
            k: player.toggle,
            m: player.mute,
            ArrowLeft: () => player.skip(-step),
            ArrowRight: () => player.skip(step),
        }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
        if (!action) return;
        e.preventDefault();
        action();
        player.wake();
    },

    renderState() {
        const playing = !player.el.paused;
        player.root.toggleAttribute('data-playing', playing);
        player.root.querySelector('[data-action="player-toggle"]').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    },

    renderTime(sec) {
        const time = player.part('time');
        const text = ui.clock(sec);
        if (time.textContent === text) return;
        time.textContent = text;
        player.part('seek').setAttribute('aria-valuetext', text);
    },

    renderProgress() {
        if (player.seeking) return;
        const { currentTime, duration } = player.el;
        const d = Number.isFinite(duration) ? duration : 0;
        ui.setSeek(player.part('seek'), Math.min(currentTime, d), d);
        player.renderTime(currentTime);
        const total = player.part('duration');
        const text = d ? ui.clock(d) : '--:--';
        if (total.textContent !== text) total.textContent = text;
    },

    renderVolume() {
        const v = player.el;
        const silent = v.muted || !v.volume;
        ui.setSeek(player.part('volume'), v.muted ? 0 : v.volume, 1);
        player.root.toggleAttribute('data-silent', silent);
        const b = player.root.querySelector('[data-action="player-mute"]');
        b.dataset.tip = silent ? 'Unmute' : 'Mute';
        b.setAttribute('aria-label', b.dataset.tip);
    },

    renderSpeed() {
        const b = player.root.querySelector('[data-action="player-speed"]');
        b.textContent = `${player.el.playbackRate}x`;
        b.setAttribute('aria-label', `Playback speed, ${b.textContent}`);
    },
};
ui.on('player-toggle', () => player.toggle());
ui.on('player-mute', () => player.mute());
ui.on('player-speed', (b) => ui.menu(b, player.rates.map((r) => ({
    label: `${r}x`,
    checked: r === player.el.playbackRate,
    onSelect: () => { player.el.playbackRate = r; },
})), { width: 140 }));
