/**
 * dds.worker.js - Web Worker for TwentyEightDDS Minimax Solving
 * Offloads heavy par and counterfactual equity calculations off the main UI thread.
 */
import { TwentyEightDDS } from './TwentyEightDDS.js';

self.onmessage = function (e) {
    const data = (e && e.data && typeof e.data === 'object') ? e.data : {};
    const { id, type, payload } = data;
    try {
        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.hands) || payload.hands.length < 4) {
            self.postMessage({ id, success: false, error: 'Invalid worker payload: hands array of length 4 required' });
            return;
        }
        if (type === 'SOLVE_PAR') {
            const { hands, lead, trumpSuitIdx, trumpRevealed } = payload;
            const par = TwentyEightDDS.solvePar(hands, lead, trumpSuitIdx, Boolean(trumpRevealed));
            self.postMessage({ id, success: true, result: par });
        } else if (type === 'EVAL_EQUITIES') {
            const { hands, turnPlayer, trickCards, trumpSuitIdx, trumpRevealed, candidateCards, options } = payload;
            const equities = TwentyEightDDS.evaluateMoveEquities(
                hands, turnPlayer, trickCards, trumpSuitIdx, Boolean(trumpRevealed), candidateCards, options
            );
            self.postMessage({ id, success: true, result: equities });
        } else if (type === 'EVAL_TRICK_INCREMENTAL') {
            // Incremental evaluation of a single trick during the round
            const { hands, lead, trumpSuitIdx, trumpRevealed } = payload;
            const par = TwentyEightDDS.solvePar(hands, lead, trumpSuitIdx, Boolean(trumpRevealed));
            self.postMessage({ id, success: true, result: { par } });
        } else {
            self.postMessage({ id, success: false, error: `Unknown worker task type: ${type}` });
        }
    } catch (err) {
        self.postMessage({ id, success: false, error: (err && err.message) ? err.message : String(err) });
    }
};
