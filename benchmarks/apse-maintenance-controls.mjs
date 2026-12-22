/**
 * Drive event-loop turns while a controller has queued work but no active task.
 * The controller may be waiting on its unref'd cooldown timer; a promise alone
 * does not keep Node alive or provide a completion signal for that timer.
 */
export async function waitForMaintenanceDrain({
  getTask,
  hasQueuedWork,
  beforeTurn = () => {},
  advanceTurn = () => new Promise((resolve) => setImmediate(resolve)),
  maxTurns = 100_000,
}) {
  let turns = 0;
  while (getTask() || hasQueuedWork()) {
    beforeTurn();
    if (++turns > maxTurns) throw Error("Automatic maintenance did not reach a terminal state");
    const task = getTask();
    if (task) await task;
    else await advanceTurn();
  }
  return turns;
}
