(() => {
    const AWAY = 60 * 60 * 1000;
    let el = null;
    let away = 0;

    views.terminal = {
        mount(root) {
            el = root;
            clearTimeout(away);
            root.innerHTML = '<div data-term-slot class="h-full"></div>';
            (async () => {
                try {
                    await (term.ready ??= term.create().catch((err) => {
                        term.ready = null;
                        throw err;
                    }));
                } catch (err) {
                    ui.toast(`Terminal failed: ${err.message}`, { kind: 'error' });
                    return;
                }
                if (el !== root) return;
                root.querySelector('[data-term-slot]').replaceWith(term.frame);
                term.fit.fit();
                term.controls();
                if (term.alive) term.xterm.focus();
                else term.frame.querySelector('[data-term-controls] button')?.focus();
            })();
        },

        unmount() {
            term.frame?.remove();
            clearTimeout(away);
            away = setTimeout(() => term.ws?.close(), AWAY);
            el = null;
        },
    };
})();
