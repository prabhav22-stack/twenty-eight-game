/**
 * RenderQueue - Serialized Presentation & Authoritative State Reconciliation
 * Eliminates race-prone boolean mutexes (animatingTrick, dealingAnimationActive, etc.)
 * by serializing visual transitions into typed Promise tasks with hard failsafe timeouts.
 */
export class RenderQueue {
    constructor(uiController = null) {
        this.ui = uiController;
        this.queue = [];
        this.isProcessing = false;
        this.latestAuthoritativeState = null;
        this.currentTask = null;
        this.taskTimeoutId = null;

        // Auto-reconcile on visibility change (mobile app background / foreground)
        this._boundVisibilityHandler = () => this.reconcileOnVisibilityChange();
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', this._boundVisibilityHandler);
        }
        this._idleResolvers = [];
    }

    destroy() {
        this.clear();
        if (typeof document !== 'undefined' && this._boundVisibilityHandler) {
            document.removeEventListener('visibilitychange', this._boundVisibilityHandler);
            this._boundVisibilityHandler = null;
        }
    }

    _resolveIdleWaiters() {
        if (!this._idleResolvers || this._idleResolvers.length === 0) return;
        const waiters = this._idleResolvers;
        this._idleResolvers = [];
        for (let i = 0; i < waiters.length; i++) {
            try { waiters[i](); } catch (e) {}
        }
    }

    setUIController(uiController) {
        this.ui = uiController;
    }

    /**
     * Stores incoming authoritative state from WebRTC/Engine immediately.
     * Never dropped even if animations are currently running.
     */
    pushAuthoritativeState(state) {
        if (!state) return;
        const currentSeq = this.latestAuthoritativeState ? (this.latestAuthoritativeState.stateSeq || 0) : -1;
        const newSeq = (state.stateSeq !== undefined) ? state.stateSeq : (currentSeq + 1);

        if (!this.latestAuthoritativeState || newSeq >= currentSeq) {
            this.latestAuthoritativeState = state;
        }
    }

    /**
     * Enqueues a visual transition task.
     * @param {string} taskType - 'DEAL_1' | 'BID_UPDATE' | 'DEAL_2' | 'PLAY_CARD' | 'REVEAL_TRUMP' | 'SWEEP_TRICK' | 'ROUND_OVER'
     * @param {Function} taskFn - Function returning a Promise (e.g. GSAP timeline completion)
     * @param {object} options - { timeoutMs, stateSeq }
     */
    enqueue(taskType, taskFn, options = {}) {
        const timeoutMs = options.timeoutMs || 4000;
        const stateSeq = (options.stateSeq !== undefined) 
            ? options.stateSeq 
            : (this.latestAuthoritativeState ? (this.latestAuthoritativeState.stateSeq || 0) : 0);

        const task = {
            id: Math.random().toString(36).substring(2, 9),
            type: taskType,
            fn: taskFn,
            timeoutMs,
            stateSeq
        };

        this.queue.push(task);
        if (!this.isProcessing) {
            this.processNext();
        }
    }

    async processNext() {
        if (this.queue.length === 0) {
            this.isProcessing = false;
            this.currentTask = null;
            this._resolveIdleWaiters();
            return;
        }

        this.isProcessing = true;
        const task = this.queue.shift();
        this.currentTask = task;

        // If client skipped multiple states (e.g. browser throttled rAF while tabbed out),
        // flush stale intermediate animations and snap directly to the latest state.
        const latestSeq = (this.latestAuthoritativeState && typeof this.latestAuthoritativeState.stateSeq === 'number')
            ? this.latestAuthoritativeState.stateSeq
            : NaN;
        if (Number.isFinite(latestSeq) && Number.isFinite(task.stateSeq) && (latestSeq - task.stateSeq > 2)) {
            console.warn(`[RenderQueue] State skipped ahead (${task.stateSeq} -> ${latestSeq}). Flushing stale animation queue.`);
            const latestState = this.latestAuthoritativeState;
            this.clear();
            if (this.ui && typeof this.ui.renderStaticBoard === 'function') {
                try { this.ui.renderStaticBoard(latestState); } catch (err) {
                    console.error('[RenderQueue] Error in renderStaticBoard during flush:', err);
                }
            }
            return;
        }

        let completed = false;
        const done = () => {
            if (completed) return;
            completed = true;
            if (this.taskTimeoutId) {
                clearTimeout(this.taskTimeoutId);
                this.taskTimeoutId = null;
            }
            if (this.currentTask !== task) return;
            this.processNext();
        };

        // Hard failsafe timeout: background tabs in iOS Safari / Android Chrome will never deadlock
        this.taskTimeoutId = setTimeout(() => {
            console.warn(`[RenderQueue] Task '${task.type}' timed out after ${task.timeoutMs}ms. Resuming queue.`);
            done();
        }, task.timeoutMs);

        try {
            const res = task.fn();
            if (res && typeof res.then === 'function') {
                res.then(done).catch(err => {
                    console.error(`[RenderQueue] Error in '${task.type}':`, err);
                    done();
                });
            } else {
                done();
            }
        } catch (err) {
            console.error(`[RenderQueue] Exception in '${task.type}':`, err);
            done();
        }
    }

    clear() {
        if (this.taskTimeoutId) {
            clearTimeout(this.taskTimeoutId);
            this.taskTimeoutId = null;
        }
        this.queue = [];
        this.isProcessing = false;
        this.currentTask = null;
        this._resolveIdleWaiters();
    }

    reconcileOnVisibilityChange() {
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
            if (this.latestAuthoritativeState) {
                const latestState = this.latestAuthoritativeState;
                this.clear();
                if (typeof window !== 'undefined' && window.gsap) {
                    try { window.gsap.killTweensOf('.card, .card-flyer, #trick-meta-cluster, #dramatic-reveal'); } catch (e) {}
                }
                if (this.ui && typeof this.ui.renderStaticBoard === 'function') {
                    try { this.ui.renderStaticBoard(latestState); } catch (err) {
                        console.error('[RenderQueue] Error in renderStaticBoard on visibilitychange:', err);
                    }
                }
            }
        }
    }

    whenIdle() {
        if (!this.isProcessing && this.queue.length === 0) return Promise.resolve();
        return new Promise(resolve => {
            this._idleResolvers.push(resolve);
        });
    }
}
